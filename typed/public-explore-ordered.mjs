// Public typed exploration in the ordered root contract: the one-input what-if (typed-what-if) and the two-revision
// probe (typed-probe) as the root CLI reports them. Browser-safe: no node imports, works offline.
//
//   whatIfOrderedTyped(program, supplied, { goal?, limit? })
//     -> { scope, goal, before, limit, tested, candidateCount, exhaustive, alternatives, errors }
//   probeOrderedTyped(before, after, seed, { pairs?, limit? })
//     -> { scope, tested, unchanged, changed, invalid, witnesses, errors, truncated }
//
// Credit: the search order (landmarks, candidate lists, rotation over the facts, anti-diagonal pair cells and pair tiers,
// the report shapes) is adapted from Precedent Loom's earlier prototype (src/typed-explore.ts and src/typed-dependencies.ts),
// MIT License, Copyright (c) 2026 Precedent Loom contributors.
// Evaluation, validation, consultation and finite-domain enumeration are this checkout's own modules.
// The rich reports (probeChangesTyped, whatIfInputsTyped) and the native search (whatIfTyped) are separate functions.
//
// Ordering rules, all deterministic:
//   landmarks      integer literals and dates of every step, table and calendar, in depth-first order, per revision (first 512 of each).
//                  A rateBps with a numeric literal rate adds the half-period of its rate when that half-period is an integer.
//   candidates     per fact, never the seed value and never a duplicate, every value valid for the declaration, at most 256.
//                  Lists: [], first record, all but the first, then the list plus its first record at the end.
//                  Numbers: anchors (seed, declared min, declared max, landmarks) each with -1, 0, +1. Dates: the same with days.
//   what-if        facts in lexicographic order of their names. A finite domain of at most 257 values is listed in full.
//                  Otherwise candidates are used. Comparisons against a supplied fact add the opposing operand to its landmarks.
//   probe          single-fact changes rotate over the declared inputs of the before revision. With pairs, two-fact changes
//                  alternate with the singles, a pair first. Pairs are ordered in three tiers: co-occurring inputs of an edited
//                  step's closure, co-occurring inputs of a step that depends on an edited step, then all other pairs.
//                  Inside a pair, cells run along anti-diagonals.

import { fail } from './public-explore-core.mjs';
import { explorationContextOf } from './public-compile.mjs';
import { bind } from './public-explore-prepare.mjs';
import { consultPreparedTyped } from './public-explore-consult.mjs';
import { acceptable } from './public-explore-eval.mjs';
import { typeKind } from './public-domain.mjs';
import { domainSize, enumerateDomains } from './public-review-domain.mjs';
import { isObj } from './public-schema.mjs';

const DEFAULT_LIMIT = 96;
const MAX_LIMIT = 256;
const MAX_LANDMARKS = 512;
const MAX_CANDIDATES = 256;
const MAX_FINITE_COLUMN = 257;
const DAY = 86400000;
const DATE = /^\d{4}-\d\d-\d\d$/;
const TARIFF_MESSAGE = 'A marginal tariff requires a nonnegative quantity';

function optionsOf(options, known) {
  if (options === undefined || options === null) return {};
  if (typeof options !== 'object' || Array.isArray(options)) fail('BAD_ARGUMENT', 'options must be an object');
  for (const k of Object.keys(options)) {
    if (!known.includes(k)) fail('BAD_ARGUMENT', `options.${k}: unknown option; known options are ${known.join(', ')}`);
  }
  return options;
}

function budget(limit) {
  if (limit === undefined) return DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) fail('BAD_ARGUMENT', `limit must be an integer from 1 to ${MAX_LIMIT}`);
  return limit;
}

// The reason text of one failed alternative. Each rule rewrites one known native failure into the ordered wording, from the
// error's code, the step that threw it (error.step, set once by the runtime) or the context the compiler saved for it.
// Anything else keeps its native message.
function diagnostic(error) {
  if (error?.code === 'BAD_QUANTITY' && error.message === 'tierPrice quantity must not be negative') return TARIFF_MESSAGE;
  if (error?.code === 'DIVIDE_BY_ZERO' && error.step !== undefined) return `Division by zero in step ${error.step}`;
  if (error?.code === 'OVERFLOW') {
    if (String(error.message).includes('addDays result')) return 'Date out of supported range';
    if (String(error.message).includes('addWorkingDays result')) return 'Working-day result outside the supported date range';
    if (explorationContextOf(error)?.operation !== undefined && error.step !== undefined) return `Integer overflow in step ${error.step}`;
    if (/integer overflow in|is outside the safe integer range/.test(String(error.message))) return 'Integer overflow';
  }
  if (error?.code === 'NO_TABLE_ROW') {
    const context = explorationContextOf(error);
    if (context !== undefined) return `No active row in ${context.table} for key ${context.key} on ${context.on}`;
  }
  return error instanceof Error ? error.message : String(error);
}

// One-sided declarations take the implicit extremes of their type: dates 0001-01-01 and 9999-12-31, numbers the safe range.
// The enumerator itself requires both bounds, so the bounds are filled only for this one-field enumeration.
function withImplicitBounds(spec) {
  const kind = typeKind(spec);
  if (kind === 'list') {
    const item = spec.items ?? spec.fields;
    const fields = item.type === 'record' || (item.type === undefined && isObj(item.fields)) ? item.fields : item;
    return { ...spec, items: Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, withImplicitBounds(field)])) };
  }
  if (spec.values || kind === 'boolean' || kind === 'enum') return spec;
  const date = kind === 'date';
  return {
    ...spec,
    min: spec.min ?? (date ? '0001-01-01' : Number.MIN_SAFE_INTEGER),
    max: spec.max ?? (date ? '9999-12-31' : Number.MAX_SAFE_INTEGER),
  };
}

// Every value of a finite fact when there are at most `limit` of them, in enumeration order. Otherwise null.
function finiteChoices(input, limit) {
  const policy = { inputs: { [input.name]: withImplicitBounds(input.spec) } };
  try {
    if (domainSize(policy) > limit) return null;
    return enumerateDomains(policy).map((facts) => facts[input.name]);
  } catch (error) {
    if (error?.code === 'NOT_FINITE' || error?.code === 'TOO_MANY_COMBINATIONS') return null;
    throw error;
  }
}

function datesNear(value) {
  const epoch = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(epoch) ? [-1, 0, 1].map((n) => new Date(epoch + n * DAY).toISOString().slice(0, 10)) : [];
}

function gcd(a, b) {
  while (b) {
    const rem = a % b;
    a = b;
    b = rem;
  }
  return Math.abs(a);
}

// Numeric and date landmarks of the given books, in depth-first insertion order (steps, then tables, then calendars).
function landmarks(books) {
  const numbers = new Set([0, 1, -1]);
  const dates = new Set();
  function collect(value) {
    if (typeof value === 'number') {
      if (numbers.size < MAX_LANDMARKS) numbers.add(value);
      return;
    }
    if (typeof value === 'string' && DATE.test(value)) {
      if (dates.size < MAX_LANDMARKS) dates.add(value);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(collect);
      return;
    }
    if (!isObj(value)) return;
    if (value.op === 'rateBps' && Array.isArray(value.args) && typeof value.args[1] === 'number') {
      // The rate repeats with period 10000 / gcd(rate, 10000) in the amount. An even period has an exact half-cent tie at its half.
      const period = 10000 / gcd(value.args[1], 10000);
      if (period % 2 === 0 && numbers.size < MAX_LANDMARKS) numbers.add(period / 2);
    }
    Object.values(value).forEach(collect);
  }
  for (const book of books) {
    for (const step of book.steps) collect(step.expr);
    collect(book.tables);
    collect(book.calendars);
  }
  return { numbers, dates };
}

// Alternatives for one fact, never the seed value, valid for its declaration, at most MAX_CANDIDATES of them.
function candidates(domain, original, points, input) {
  const out = [];
  const seen = new Set([JSON.stringify(original)]);
  const add = (value) => {
    if (out.length >= MAX_CANDIDATES || !acceptable(input, value)) return;
    const key = JSON.stringify(value);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(value);
    }
  };
  if (domain.type === 'list') {
    if (Array.isArray(original)) {
      add([]);
      add(original.slice(0, 1));
      add(original.slice(1));
      if (original.length < (domain.maxItems ?? domain.max) && original.length) add([...original, original[0]]);
    }
  } else if (domain.values) {
    domain.values.forEach(add);
  } else if (input.ty.t === 'bool') {
    add(false);
    add(true);
  } else if (domain.type === 'date') {
    for (const date of [String(original), ...points.dates, domain.min, domain.max]) {
      if (date) datesNear(date).forEach(add);
    }
  } else if (domain.type !== 'enum') {
    for (const n of [Number(original), domain.min, domain.max, ...points.numbers]) {
      if (typeof n === 'number') for (const d of [0, -1, 1]) add(n + d);
    }
  }
  return out;
}

// Round r takes the r-th choice of every column that has one, columns in order.
function* singleChanges(columns) {
  const longest = Math.max(0, ...columns.map((c) => c.choices.length));
  for (let i = 0; i < longest; i++) {
    for (const c of columns) if (i < c.choices.length) yield [[c.key, c.choices[i]]];
  }
}

// A comparison such as amount > allowance can move when a step calculates the allowance. For each supplied fact compared
// directly with an operand, collect the operand: a literal, a supplied fact, or a value from the baseline evidence trace.
function caseThresholds(book, facts, trace) {
  const known = new Map(Object.entries(facts));
  for (const step of trace) known.set(step.id, step.value);
  const points = new Map();
  const add = (input, operand) => {
    if (!isObj(input) || typeof input.ref !== 'string' || !Object.hasOwn(facts, input.ref)) return;
    const value = isObj(operand)
      ? typeof operand.ref === 'string' ? known.get(operand.ref) : operand.date ?? operand.money ?? operand.quantity
      : operand;
    if (typeof value !== 'number' && !(typeof value === 'string' && DATE.test(value))) return;
    const found = points.get(input.ref) ?? { numbers: new Set(), dates: new Set() };
    if (typeof value === 'number') found.numbers.add(value);
    else found.dates.add(value);
    points.set(input.ref, found);
  };
  const visit = (node) => {
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (!isObj(node)) return;
    if (['eq', 'lt', 'lte', 'gt', 'gte'].includes(String(node.op)) && Array.isArray(node.args)) {
      add(node.args[0], node.args[1]);
      add(node.args[1], node.args[0]);
    }
    Object.values(node).forEach(visit);
  };
  for (const step of book.steps) visit(step.expr);
  return points;
}

// Anti-diagonal order over a grid of choices: (0,0), then (0,1), (1,0), then (0,2), (1,1), (2,0) and so on.
function* pairChanges(a, b) {
  for (let sum = 0; sum < a.choices.length + b.choices.length - 1; sum++) {
    const from = Math.max(0, sum - b.choices.length + 1);
    const through = Math.min(sum, a.choices.length - 1);
    for (let i = from; i <= through; i++) yield [[a.key, a.choices[i]], [b.key, b.choices[sum - i]]];
  }
}

// Round robin over streams: each live stream yields one item per round, until every stream is exhausted.
function* alternate(streams) {
  let active = streams;
  while (active.length) {
    const next = [];
    for (const stream of active) {
      const item = stream.next();
      if (!item.done) {
        yield item.value;
        next.push(stream);
      }
    }
    active = next;
  }
}

// Input sets of the edited steps and of the steps that depend on them, per revision. Index 0: direct, 1: dependent.
function changedClauseInputs(left, right) {
  const sides = [left, right];
  const expressions = sides.map(({ compiled }) => new Map(compiled.book.steps.map((step) => [step.id, JSON.stringify(step.expr)])));
  const edited = new Set([...expressions[0].keys(), ...expressions[1].keys()].filter((id) => expressions[0].get(id) !== expressions[1].get(id)));
  const direct = [];
  const dependent = [];
  if (edited.size) {
    for (const { compiled, P } of sides) {
      for (const { id } of compiled.book.steps) {
        const reach = P.closure(id);
        if (edited.has(id)) direct.push(new Set(reach.inputs));
        else if (reach.steps.some((ref) => edited.has(ref))) dependent.push(new Set(reach.inputs));
      }
    }
  }
  return [direct, dependent];
}

/**
 * One supplied input at a time, in the ordered root contract. `goal` names one output; without it every output of the
 * policy is observed (even when the policy names a primaryGoal). Unsupplied facts are never filled in.
 */
export function whatIfOrderedTyped(program, suppliedFacts, options = {}) {
  const opts = optionsOf(options, ['goal', 'limit']);
  const limit = budget(opts.limit);
  const { compiled, P } = bind(program);
  const consult = (facts, evidence = false) => consultPreparedTyped(compiled, facts, { goal: opts.goal, evidence });
  const before = consult(suppliedFacts, true);
  const facts = suppliedFacts;
  const byField = caseThresholds(compiled.book, facts, before.evidence.trace);
  const points = landmarks([compiled.book]);

  let finite = true;
  const columns = Object.keys(facts).sort().map((key) => {
    const input = P.inputByName.get(key);
    const original = facts[key];
    const all = finiteChoices(input, MAX_FINITE_COLUMN);
    if (all) {
      const fields = input.ty.t === 'list' ? input.ty.item.fields.map((f) => f.name).sort() : undefined;
      const current = JSON.stringify(original, fields);
      return { key, choices: all.filter((value) => JSON.stringify(value, fields) !== current) };
    }
    finite = false;
    const focused = byField.get(key);
    const thresholds = focused
      ? { numbers: new Set([...focused.numbers, ...points.numbers]), dates: new Set([...focused.dates, ...points.dates]) }
      : points;
    return { key, choices: candidates(input.spec, original, thresholds, input) };
  });

  const sources = new Map(compiled.book.steps.map((step) => [step.id, step.source]));
  const answer = ({ outputs, deciding, needed, nextQuestion }) => ({
    outputs,
    clauses: Object.fromEntries(Object.entries(deciding).map(([key, id]) => [key, { id, source: sources.get(id) }])),
    needed,
    nextQuestion,
  });
  const keys = opts.goal === undefined ? P.outputNames : [opts.goal];
  const alternatives = [];
  const errors = [];
  let tested = 0;
  for (const [[field, to]] of singleChanges(columns)) {
    if (tested >= limit) break;
    tested++;
    try {
      const after = consult({ ...facts, [field]: to });
      const changedOutputs = keys.filter((key) => before.outputs[key] !== after.outputs[key]
        || before.deciding[key] !== after.deciding[key]
        || before.needed[key] !== after.needed[key]);
      if (changedOutputs.length || before.nextQuestion !== after.nextQuestion) {
        alternatives.push({ field, from: facts[field], to, changedOutputs, after: answer(after) });
      }
    } catch (error) {
      errors.push({ field, to, reason: diagnostic(error) });
    }
  }
  const candidateCount = columns.reduce((n, column) => n + column.choices.length, 0);
  return {
    scope: 'one supplied input at a time',
    goal: opts.goal ?? null,
    before: answer(before),
    limit,
    tested,
    candidateCount,
    exhaustive: finite && tested === candidateCount && errors.length === 0,
    alternatives,
    errors,
  };
}

/**
 * Evaluates both revisions on the complete seed and on one-fact (and with `pairs`, two-fact) variants of it. Each variant
 * whose outputs differ between the revisions is a witness; a variant one revision rejects or fails to evaluate is an error.
 */
export function probeOrderedTyped(beforeProgram, afterProgram, seed, options = {}) {
  const opts = optionsOf(options, ['pairs', 'limit']);
  const limit = budget(opts.limit);
  if (opts.pairs !== undefined && typeof opts.pairs !== 'boolean') fail('BAD_ARGUMENT', 'pairs must be true or false');
  const pairs = opts.pairs === true;
  const left = bind(beforeProgram);
  const right = bind(afterProgram);
  const L = left.compiled;
  const R = right.compiled;
  // Both revisions evaluate the complete seed first, so a refused seed fails here with its own code.
  L.evaluate(seed, { trace: false });
  R.evaluate(seed, { trace: false });

  const found = landmarks([L.book, R.book]);
  const columns = left.P.inputs.map((input) => ({
    key: input.name,
    choices: candidates(input.spec, seed[input.name], found, input),
  }));
  let potential = columns.reduce((n, c) => n + c.choices.length, 0);
  const tiers = [[], [], []];
  if (pairs) {
    const groups = changedClauseInputs(left, right);
    for (let i = 0; i < columns.length; i++) {
      for (const b of columns.slice(i + 1)) {
        const a = columns[i];
        if (!a.choices.length || !b.choices.length) continue;
        potential += a.choices.length * b.choices.length;
        const level = groups.findIndex((tier) => tier.some((group) => group.has(a.key) && group.has(b.key)));
        tiers[level < 0 ? 2 : level].push(pairChanges(a, b));
      }
    }
  }
  function* paired() {
    for (const tier of tiers) yield* alternate(tier);
  }
  const changes = pairs ? alternate([paired(), singleChanges(columns)]) : singleChanges(columns);

  const witnesses = [];
  const errors = [];
  let tested = 0;
  for (const change of changes) {
    if (tested >= limit) break;
    const fields = change.map(([key]) => key);
    const candidate = { ...seed, ...Object.fromEntries(change) };
    tested++;
    try {
      const a = L.evaluate(candidate, { trace: false }).outputs;
      const b = R.evaluate(candidate, { trace: false }).outputs;
      const changedOutputs = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => a[key] !== b[key]);
      if (changedOutputs.length) witnesses.push({ field: fields[0], fields, facts: candidate, before: a, after: b, changedOutputs });
    } catch (error) {
      errors.push({ field: fields[0], fields, facts: candidate, reason: diagnostic(error) });
    }
  }
  return {
    scope: pairs ? 'one- and two-input boundary probes' : 'one-input boundary probes',
    tested,
    unchanged: tested - witnesses.length - errors.length,
    changed: witnesses.length,
    invalid: errors.length,
    witnesses,
    errors,
    truncated: potential > limit || columns.some((c) => c.choices.length === MAX_CANDIDATES),
  };
}
