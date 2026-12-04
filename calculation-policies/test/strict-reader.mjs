// An independent, strict reader for the published calculation documents (calculation-policies/*.json and the policies
// embedded in *.review.json). It imports nothing from typed/: it is a second reading of the interchange rules, used
// to accept or reject documents before any evaluator runs.
//
//   readDocument(doc, { exhibit? }) -> { errors: string[], finiteAssignments: number | null }
//
// General rules (every document)
//   - envelope: format "loom-typed-1", name, inputs, steps [{id, source, expr}] and nothing else, outputs {name: stepId}
//   - precedents: each entry has exactly id, facts and optionally expected and deciding. "protected" and "note" are
//     rejected: an embedded precedent is protected by being embedded. facts match the declared inputs.
//   - predicates are ordinary equality (eq); where is {field, equals}; ne is not part of the published documents
//   - money literals are {money, currency}; choose has branches [{when, clause}] and a string fallback
//   - if and rateBps take positional args ([cond, then, else] and [amount, bps]); rateBps carries only op and args
//   - tierPrice uses a singular arg, a basis {dimension, unit, scale}, and every tier states upTo (the last is null)
//   - convertQuantity uses a singular arg and from/to descriptors {dimension, unit, scale}
// Exhibit rules (by document name) are in EXHIBIT_RULES below.

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const keysOf = (o) => Object.keys(o).sort();
const sameKeys = (o, want) => keysOf(o).join() === [...want].sort().join();
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const dayNumber = (s) => {
  const m = typeof s === 'string' ? ISO.exec(s) : null;
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const d = new Date(t);
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? t / 86400000 : null;
};

const ENVELOPE_KEYS = new Set(['format', 'name', 'primaryGoal', 'inputs', 'steps', 'outputs', 'calendars', 'precedents']);
const PRECEDENT_KEYS = new Set(['id', 'facts', 'expected', 'deciding']);
const ROUNDING = new Set(['floor', 'ceil', 'towardZero', 'halfUp', 'halfEven']);
const OPS = new Set(['add', 'sub', 'mul', 'min', 'max', 'eq', 'lt', 'le', 'gt', 'ge', 'and', 'or', 'not', 'if', 'choose', 'daysBetween', 'addDays',
  'addWorkingDays', 'rateBps', 'tierPrice', 'convertQuantity', 'sum', 'count', 'any', 'ref']);

export function readDocument(doc, options = {}) {
  const errors = [];
  const err = (path, msg) => errors.push(`${path}: ${msg}`);
  if (!isObj(doc)) return { errors: ['document: must be an object'], finiteAssignments: null };
  for (const k of Object.keys(doc)) if (!ENVELOPE_KEYS.has(k)) err(k, 'unknown top-level field');
  if (doc.format !== 'loom-typed-1') err('format', 'must be "loom-typed-1"');
  if (typeof doc.name !== 'string' || !doc.name) err('name', 'must be a non-empty string');
  if (!isObj(doc.inputs) || Object.keys(doc.inputs).length === 0) { err('inputs', 'must be a non-empty object'); return { errors, finiteAssignments: null }; }
  if (!Array.isArray(doc.steps) || doc.steps.length === 0) { err('steps', 'must be a non-empty array'); return { errors, finiteAssignments: null }; }
  if (!isObj(doc.outputs)) { err('outputs', 'must be an object'); return { errors, finiteAssignments: null }; }

  // ---- inputs
  const inputs = new Map();
  for (const [name, spec] of Object.entries(doc.inputs)) {
    if (!isObj(spec)) { err(`inputs.${name}`, 'must be an object'); continue; }
    inputs.set(name, spec);
    checkSpec(spec, `inputs.${name}`, err);
  }

  // ---- steps
  const stepIds = new Set();
  doc.steps.forEach((s, i) => {
    const at = `steps[${i}]`;
    if (!isObj(s) || !sameKeys(s, ['id', 'source', 'expr'])) { err(at, 'a step has exactly id, source and expr'); return; }
    if (typeof s.id !== 'string' || !s.id) err(at, 'id must be a non-empty string');
    if (stepIds.has(s.id) || inputs.has(s.id)) err(at, `id ${s.id} is repeated`);
    stepIds.add(s.id);
    if (typeof s.source !== 'string' || !s.source) err(`${at}(${s.id})`, 'source must be a non-empty string');
  });
  const names = new Set([...inputs.keys(), ...stepIds]);
  const ctx = { err, inputs, stepIds, names, lists: new Map([...inputs].filter(([, s]) => s.type === 'list')) };
  doc.steps.forEach((s, i) => { if (isObj(s) && s.expr !== undefined) expr(s.expr, `steps[${i}](${s.id}).expr`, ctx); else if (isObj(s)) err(`steps[${i}]`, 'expr is required'); });

  // ---- outputs
  for (const [name, id] of Object.entries(doc.outputs)) if (typeof id !== 'string' || !stepIds.has(id)) err(`outputs.${name}`, `refers to unknown step ${JSON.stringify(id)}`);
  if (doc.primaryGoal !== undefined && !Object.hasOwn(doc.outputs, doc.primaryGoal)) err('primaryGoal', `${JSON.stringify(doc.primaryGoal)} is not an output`);

  // ---- precedents
  if (doc.precedents !== undefined) {
    if (!Array.isArray(doc.precedents)) err('precedents', 'must be an array');
    else {
      const seen = new Set();
      doc.precedents.forEach((p, i) => {
        const at = `precedents[${i}]`;
        if (!isObj(p)) { err(at, 'must be an object'); return; }
        for (const k of Object.keys(p)) {
          if (k === 'protected' || k === 'note') err(`${at}.${k}`, `"${k}" is not accepted: embedding a precedent protects it`);
          else if (!PRECEDENT_KEYS.has(k)) err(`${at}.${k}`, 'unknown precedent field');
        }
        if (typeof p.id !== 'string' || !p.id) err(at, 'id must be a non-empty string');
        else if (seen.has(p.id)) err(at, `id ${p.id} is repeated`);
        else seen.add(p.id);
        checkFacts(doc, p.facts, `${at}.facts`, err);
        if (p.expected !== undefined) {
          if (!isObj(p.expected) || Object.keys(p.expected).length === 0) err(`${at}.expected`, 'must be a non-empty object of output values');
          else for (const k of Object.keys(p.expected)) if (!Object.hasOwn(doc.outputs, k)) err(`${at}.expected.${k}`, 'is not an output');
        }
        if (p.deciding !== undefined) {
          if (!isObj(p.deciding)) err(`${at}.deciding`, 'must be an object');
          else for (const [k, v] of Object.entries(p.deciding)) {
            if (!Object.hasOwn(doc.outputs, k)) err(`${at}.deciding.${k}`, 'is not an output');
            else if (typeof v !== 'string' || !stepIds.has(v)) err(`${at}.deciding.${k}`, `must be one step id, got ${JSON.stringify(v)}`);
          }
        }
      });
    }
  }

  // ---- exhibit rules
  const rules = EXHIBIT_RULES[doc.name];
  if (rules) rules(doc, err);
  const finiteAssignments = finiteSize(doc.inputs);
  if (options.finite !== undefined && finiteAssignments !== options.finite) err('inputs', `expected ${options.finite} finite assignments, found ${finiteAssignments}`);
  return { errors, finiteAssignments };
}

// Number of assignments when every input is finite (enum, boolean, or a bounded date range); otherwise null.
export function finiteSize(inputsObj) {
  let n = 1;
  for (const spec of Object.values(inputsObj)) {
    if (spec.type === 'enum' && Array.isArray(spec.values)) n *= new Set(spec.values).size;
    else if (spec.type === 'boolean') n *= 2;
    else if (spec.type === 'date' && dayNumber(spec.min) !== null && dayNumber(spec.max) !== null) n *= dayNumber(spec.max) - dayNumber(spec.min) + 1;
    else return null;
  }
  return n;
}

function checkSpec(spec, at, err) {
  switch (spec.type) {
    case 'enum':
      if (!Array.isArray(spec.values) || spec.values.length === 0 || spec.values.some((v) => typeof v !== 'string')) err(at, 'enum needs a non-empty values array of strings');
      break;
    case 'boolean': case 'integer': break;
    case 'money':
      if (typeof spec.currency !== 'string' || !spec.currency) err(at, 'money needs a currency');
      break;
    case 'quantity':
      if (typeof spec.unit !== 'string' || typeof spec.dimension !== 'string' || !Number.isSafeInteger(spec.scale) || spec.scale < 1) err(at, 'quantity needs unit, dimension and an integer scale denominator');
      break;
    case 'date': {
      const lo = spec.min === undefined ? undefined : dayNumber(spec.min), hi = spec.max === undefined ? undefined : dayNumber(spec.max);
      if (lo === null || hi === null) err(at, 'date min and max must be real YYYY-MM-DD dates');
      else if (lo !== undefined && hi !== undefined && lo > hi) err(at, 'date min is after max');
      if (Object.hasOwn(spec, 'values')) err(at, 'a finite date range is declared with min and max');
      break;
    }
    case 'list':
      if (!Number.isSafeInteger(spec.maxItems) || spec.maxItems < 0) err(at, 'list needs maxItems');
      if (!isObj(spec.items) || spec.items.type !== undefined) err(at, 'list items map each field name to its type');
      else for (const [f, s] of Object.entries(spec.items)) { if (isObj(s)) checkSpec(s, `${at}.items.${f}`, err); else err(`${at}.items.${f}`, 'must be a type object'); }
      break;
    default: err(at, `unknown type ${JSON.stringify(spec.type)}`);
  }
}

function checkFacts(doc, facts, at, err) {
  if (!isObj(facts)) { err(at, 'must be an object'); return; }
  for (const k of Object.keys(facts)) if (!Object.hasOwn(doc.inputs, k)) err(`${at}.${k}`, 'is not a declared input');
  for (const [k, spec] of Object.entries(doc.inputs)) {
    if (!Object.hasOwn(facts, k)) { err(`${at}.${k}`, 'is missing'); continue; }
    checkValue(spec, facts[k], `${at}.${k}`, err);
  }
}

function checkValue(spec, v, at, err) {
  const intIn = () => {
    if (!Number.isSafeInteger(v)) return err(at, `expected a safe integer, got ${JSON.stringify(v)}`);
    if (Number.isSafeInteger(spec.min) && v < spec.min) err(at, `${v} is below min ${spec.min}`);
    if (Number.isSafeInteger(spec.max) && v > spec.max) err(at, `${v} is above max ${spec.max}`);
    return undefined;
  };
  switch (spec.type) {
    case 'enum': if (!spec.values?.includes(v)) err(at, `${JSON.stringify(v)} is not one of ${spec.values}`); break;
    case 'boolean': if (typeof v !== 'boolean') err(at, 'expected a boolean'); break;
    case 'integer': case 'money': case 'quantity': intIn(); break;
    case 'date': {
      const d = dayNumber(v);
      if (d === null) err(at, `expected a real date, got ${JSON.stringify(v)}`);
      else {
        if (spec.min !== undefined && d < dayNumber(spec.min)) err(at, `${v} is before min ${spec.min}`);
        if (spec.max !== undefined && d > dayNumber(spec.max)) err(at, `${v} is after max ${spec.max}`);
      }
      break;
    }
    case 'list':
      if (!Array.isArray(v) || v.length > spec.maxItems) { err(at, `expected an array of at most ${spec.maxItems} items`); break; }
      v.forEach((row, i) => {
        if (!isObj(row) || !sameKeys(row, Object.keys(spec.items))) { err(`${at}[${i}]`, `an item has exactly ${Object.keys(spec.items)}`); return; }
        for (const [f, s] of Object.entries(spec.items)) checkValue(s, row[f], `${at}[${i}].${f}`, err);
      });
      break;
    default: break;
  }
}

function expr(e, at, ctx) {
  const { err } = ctx;
  if (typeof e === 'string' || typeof e === 'boolean' || Number.isSafeInteger(e)) return;
  if (!isObj(e)) { err(at, 'expression must be a string, boolean, safe integer or object'); return; }
  if (e.op === undefined) {
    if (e.ref !== undefined) { if (!sameKeys(e, ['ref']) || !ctx.names.has(e.ref)) err(at, `ref ${JSON.stringify(e.ref)} must name an input or step`); return; }
    if (e.money !== undefined) { if (!sameKeys(e, ['money', 'currency']) || !Number.isSafeInteger(e.money) || typeof e.currency !== 'string') err(at, 'a money literal is {money, currency} with integer minor units'); return; }
    err(at, 'object needs op, ref or a money literal');
    return;
  }
  const { op } = e;
  if (!OPS.has(op)) { err(at, `op ${JSON.stringify(op)} is not part of the published documents`); return; }
  const sub = (x, p) => expr(x, `${at}.${p}`, ctx);
  const args = (n) => {
    if (!Array.isArray(e.args) || (n !== undefined && e.args.length !== n)) { err(at, `${op} takes positional args${n ? ` (${n})` : ''}`); return; }
    e.args.forEach((a, i) => sub(a, `args[${i}]`));
  };
  const own = (keys) => { if (!sameKeys(e, keys)) err(at, `${op} has exactly ${keys.join(', ')}; found ${keysOf(e).join(', ')}`); };
  switch (op) {
    case 'add': case 'sub': case 'mul': case 'min': case 'max': case 'and': case 'or': case 'not': own(['op', 'args']); args(); break;
    case 'eq': case 'lt': case 'le': case 'gt': case 'ge': own(['op', 'args']); args(2); break;
    case 'if': own(['op', 'args']); args(3); break;
    case 'daysBetween': case 'addDays': own(['op', 'args']); args(2); break;
    case 'addWorkingDays':
      own(['op', 'calendar', 'args']); args(2);
      break;
    case 'rateBps': own(['op', 'args']); args(2); break;
    case 'choose': {
      own(['op', 'branches', 'fallback']);
      if (!Array.isArray(e.branches) || e.branches.length === 0) { err(at, 'branches must be a non-empty array'); break; }
      e.branches.forEach((b, i) => {
        if (!isObj(b) || !sameKeys(b, ['when', 'clause'])) { err(`${at}.branches[${i}]`, 'a branch is {when, clause}'); return; }
        sub(b.when, `branches[${i}].when`);
        if (!ctx.stepIds.has(b.clause)) err(`${at}.branches[${i}]`, `clause ${JSON.stringify(b.clause)} is not a step`);
      });
      if (!ctx.stepIds.has(e.fallback)) err(at, `fallback ${JSON.stringify(e.fallback)} is not a step`);
      break;
    }
    case 'tierPrice': {
      own(['op', 'arg', 'basis', 'currency', 'rounding', 'tiers']);
      sub(e.arg, 'arg');
      unitDescriptor(e.basis, `${at}.basis`, err);
      if (!ROUNDING.has(e.rounding)) err(at, 'rounding must be named');
      if (!Array.isArray(e.tiers) || e.tiers.length === 0) { err(at, 'tiers must be a non-empty array'); break; }
      let prev = 0;
      e.tiers.forEach((t, i) => {
        const last = i === e.tiers.length - 1;
        if (!isObj(t) || !sameKeys(t, ['upTo', 'price', 'per'])) { err(`${at}.tiers[${i}]`, 'a tier states upTo, price and per'); return; }
        if (last && t.upTo !== null) err(`${at}.tiers[${i}]`, 'the final tier says upTo: null');
        if (!last && !(Number.isSafeInteger(t.upTo) && t.upTo > prev)) err(`${at}.tiers[${i}]`, `upTo must be an integer above ${prev}`);
        if (!last) prev = t.upTo;
        if (!Number.isSafeInteger(t.price) || t.price < 0 || !Number.isSafeInteger(t.per) || t.per < 1) err(`${at}.tiers[${i}]`, 'price and per must be integers');
      });
      break;
    }
    case 'convertQuantity': {
      own(['op', 'arg', 'from', 'to', 'numerator', 'denominator', 'rounding']);
      sub(e.arg, 'arg');
      unitDescriptor(e.from, `${at}.from`, err);
      unitDescriptor(e.to, `${at}.to`, err);
      if (!Number.isSafeInteger(e.numerator) || !Number.isSafeInteger(e.denominator) || e.denominator === 0) err(at, 'numerator and denominator must be integers');
      if (!ROUNDING.has(e.rounding)) err(at, 'rounding must be named');
      break;
    }
    case 'sum': case 'count': case 'any': {
      const want = op === 'sum' ? ['op', 'list', 'field', 'where'] : ['op', 'list', 'where'];
      own(want);
      const list = ctx.lists.get(e.list);
      if (!list) { err(at, `list ${JSON.stringify(e.list)} is not a list input`); break; }
      if (op === 'sum' && !Object.hasOwn(list.items, e.field)) err(at, `field ${JSON.stringify(e.field)} is not an item field`);
      if (!isObj(e.where) || !sameKeys(e.where, ['field', 'equals']) || !Object.hasOwn(list.items, e.where.field)) err(at, 'where is {field, equals} on an item field (ordinary equality)');
      break;
    }
    default: break;
  }
}

function unitDescriptor(u, at, err) {
  if (!isObj(u) || !sameKeys(u, ['dimension', 'unit', 'scale'])) { err(at, 'must be {dimension, unit, scale}'); return; }
  if (typeof u.dimension !== 'string' || !u.dimension || typeof u.unit !== 'string' || !u.unit || !Number.isSafeInteger(u.scale) || u.scale < 1) err(at, 'dimension and unit are strings and scale is an integer denominator');
}

// ---- exhibit rules --------------------------------------------------------------------------------------

const stepOf = (doc, id) => doc.steps.find((s) => s.id === id);
const walk = (v, fn) => { if (Array.isArray(v)) v.forEach((x) => walk(x, fn)); else if (isObj(v)) { fn(v); Object.values(v).forEach((x) => walk(x, fn)); } };

const EXHIBIT_RULES = {
  'library-lending': (doc, err) => finiteDates(doc, err, { due: 1, returned: 4 }, 8),
  'filing-deadlines'(doc, err) {
    finiteDates(doc, err, { filed: 4 }, 8);
    if (!sameKeys(doc.outputs, ['dueOn'])) err('outputs', `the public output is dueOn; found ${keysOf(doc.outputs)}`);
  },
  'invoice-payment'(doc, err) {
    const items = doc.inputs.lines?.items;
    if (!items || !Object.hasOwn(items, 'amount') || Object.hasOwn(items, 'amountCents')) err('inputs.lines', 'the public item input is amount');
    if (!Object.hasOwn(doc.outputs, 'serviceCount') || Object.hasOwn(doc.outputs, 'serviceLines')) err('outputs', 'the public output is serviceCount');
  },
  'travel-reimbursement'(doc, err) {
    for (const [id, want] of [['W1', 'eligible'], ['W2', 'eligible'], ['W3', 'ineligible']]) if (stepOf(doc, id)?.expr !== want) err(`steps.${id}`, `must be the string ${want}`);
    const gate = stepOf(doc, 'Gate')?.expr;
    const byDisruption = isObj(gate) && gate.op === 'choose' && gate.branches.length === 2 && gate.branches.every((b) => b.when?.op === 'eq' && b.when.args?.[0]?.ref === 'disruption');
    if (!byDisruption || gate.branches[0].clause !== 'W1' || gate.branches[1].clause !== 'W2' || gate.fallback !== 'W3') err('steps.Gate', 'selects W1, W2 or W3 by disruption');
    const basis = stepOf(doc, 'Basis')?.expr;
    const test = basis?.args?.[0];
    if (basis?.op !== 'if' || test?.op !== 'eq' || test.args?.[0]?.ref !== 'Gate' || test.args?.[1] !== 'eligible') err('steps.Basis', 'tests Gate equals eligible with ordinary equality');
    for (const id of ['W4', 'W5']) if (stepOf(doc, id)?.expr?.op !== 'rateBps') err(`steps.${id}`, 'must be a rateBps');
  },
  'freight-charges'(doc, err) {
    walk(doc.steps, (e) => {
      if (e.op === 'convertQuantity' && (e.from?.dimension !== 'mass' || e.to?.dimension !== 'mass')) err('steps', 'convertQuantity from and to both have the mass dimension');
    });
    if (!doc.steps.some((s) => s.expr?.op === 'convertQuantity')) err('steps', 'a convertQuantity step is expected');
  },
  'electricity-billing'(doc, err) {
    if (!doc.steps.some((s) => s.expr?.op === 'tierPrice')) err('steps', 'a tierPrice step is expected');
  },
};

function finiteDates(doc, err, ranges, total) {
  for (const [name, days] of Object.entries(ranges)) {
    const s = doc.inputs[name];
    if (!s || s.type !== 'date' || dayNumber(s.min) === null || dayNumber(s.max) === null) err(`inputs.${name}`, 'must declare a finite date range with min and max');
    else if (dayNumber(s.max) - dayNumber(s.min) + 1 !== days) err(`inputs.${name}`, `declares ${dayNumber(s.max) - dayNumber(s.min) + 1} dates; ${days} expected`);
  }
  if (finiteSize(doc.inputs) !== total) err('inputs', `the finite domain has ${finiteSize(doc.inputs)} assignments; ${total} expected`);
}

// Profile rules for exhibits whose published profile is exhaustive (library and calendar).
export function readProfile(profile, doc, { assertions }) {
  const errors = [];
  const err = (p, m) => errors.push(`${p}: ${m}`);
  if (!isObj(profile) || !sameKeys(profile, ['mode', 'cases'])) return ['profile: must be exactly {mode, cases}'];
  if (profile.mode !== 'exhaustive') err('profile.mode', 'must be "exhaustive"');
  if (!Array.isArray(profile.cases) || profile.cases.length !== assertions) err('profile.cases', `expected ${assertions} named assertions`);
  else {
    const ids = new Set();
    profile.cases.forEach((c, i) => {
      if (!isObj(c) || typeof c.id !== 'string' || !c.id || ids.has(c.id)) err(`profile.cases[${i}]`, 'needs a unique id');
      else ids.add(c.id);
      if (!isObj(c.expected)) err(`profile.cases[${i}]`, 'a named assertion carries expected');
      checkFacts(doc, c.facts, `profile.cases[${i}].facts`, err);
      for (const k of Object.keys(c)) if (!['id', 'facts', 'expected', 'deciding'].includes(k)) err(`profile.cases[${i}].${k}`, 'unknown case field');
    });
  }
  return errors;
}

// Every document embedded in a review document, with its path, for the same reading.
export function embeddedPolicies(review) {
  const out = [];
  for (const k of ['after', 'broad']) if (review[k] !== undefined) out.push([k, review[k]]);
  return out;
}
