// Compiler for public loom-typed-1 policies. One pass validates shapes, references, cycles and types
// and builds closures; nothing here runs per evaluation. Browser-safe (no node imports).
import { fail, TypedError } from './errors.mjs';
import { gcd, roundDiv, toSafe } from './numeric.mjs';
import { formatDate, parseCalendars, parseDate, checkDay, versionFor, isWorkingDay, addWorkingDays, workingDaysBetween } from './dates.mjs';
import {
  badPolicy, buildSpec, describe, FIELD_VALIDATORS, isObj, publicType, same, serializer, T_BOOL, T_DATE, T_INT, tMoney, tQty, tStr, unify, validName, typeKind, MAX_SCALE,
} from './public-schema.mjs';

// Thrown (and caught by evaluatePartial) when evaluation needs an input that was not supplied. A missing answer is
// ordinary control flow, so this is a plain object and not an Error: constructing an Error captures a stack trace,
// which dominated the cost of every partial evaluation. Genuine failures stay TypedError / Error instances.
export class NeedInput {
  constructor(name) { this.input = name; }
}

const ovf = (what) => fail('OVERFLOW', `integer overflow in ${what}`);
// Context for the ordered public diagnostics only. Set on the error object when an operation throws, so the success path
// allocates nothing. Native messages, codes and own properties are unchanged.
const explorationErrorContext = new WeakMap();
export const explorationContextOf = (error) => explorationErrorContext.get(error);
const safe = Number.isSafeInteger;
const NUMERIC = new Set(['int', 'money', 'qty']);
const ORDERED = new Set(['int', 'money', 'qty', 'date']);
const CMP = new Set(['eq', 'ne', 'lt', 'le', 'gt', 'ge']);
const OP_ALIAS = { lte: 'le', gte: 'ge' }; // accepted spellings, compiled as le / ge

// Fields each public op accepts besides "op". Anything else is rejected at prepare time (kind "unknown-field").
const ROUND = ['rounding', 'increment'];
const OP_KEYS = new Map(Object.entries({
  ref: ['ref', 'name'],
  add: ['args'], sub: ['args'], mul: ['args'], min: ['args'], max: ['args'], and: ['args'], or: ['args'],
  eq: ['args', 'a', 'b'], ne: ['args', 'a', 'b'], lt: ['args', 'a', 'b'], le: ['args', 'a', 'b'], gt: ['args', 'a', 'b'], ge: ['args', 'a', 'b'],
  not: ['args', 'a'], if: ['args', 'cond', 'if', 'then', 'else'],
  daysBetween: ['args', 'from', 'to'], addDays: ['args', 'date', 'days'],
  rateBps: ['args', 'amount', 'bps', ...ROUND], divide: ['args', 'numerator', 'denominator', ...ROUND],
  scaleByRatio: ['args', 'amount', 'numerator', 'denominator', ...ROUND],
  convertQuantity: ['args', 'quantity', 'arg', 'from', 'to', 'numerator', 'denominator', ...ROUND],
  tierPrice: ['args', 'quantity', 'arg', 'currency', 'tiers', 'basis', ...ROUND], tiers: ['args', 'quantity', 'arg', 'currency', 'tiers', 'basis', ...ROUND],
  sum: ['list', 'field', 'where'], count: ['list', 'field', 'where'], any: ['list', 'field', 'where'],
  lookup: ['table', 'args', 'date', 'on', 'key', 'fallback', 'default'],
  isWorkingDay: ['calendar', 'args', 'date'], addWorkingDays: ['calendar', 'args', 'date', 'days'], workingDaysBetween: ['calendar', 'args', 'from', 'to'],
  choose: ['branches', 'cases', 'fallback'],
}).map(([k, v]) => [k, new Set(v)]));
const BOOK_KEYS = new Set(['format', 'name', 'inputs', 'steps', 'outputs', 'tables', 'calendars', 'resources', 'precedents', 'primaryGoal', 'fieldLabels', 'questions']);
const STEP_KEYS = new Set(['id', 'source', 'expr']);
const UNIT_KEYS = new Set(['unit', 'scale', 'dimension']);
const TIER_KEYS = new Set(['upTo', 'price', 'per']);
const BRANCH_KEYS = new Set(['when', 'clause', 'then']);
const CLAUSE_KEYS = new Set(['clause', 'then']);
function onlyKeys(obj, allowed, path, what) {
  for (const k of Object.keys(obj)) if (!allowed.has(k)) badPolicy(path, `unknown field "${k}" in ${what}`, 'unknown-field');
}
// Optional dimensional basis of a tierPrice quantity: {unit, scale?, dimension?}. It does not change the price. Its
// shape is checked here, and tierOp checks every field it gives against the argument's quantity type. The bundled
// calculation-policies documents always give all three (the strict reader in calculation-policies/test requires it).
function checkBasis(basis, path) {
  if (basis === undefined) return;
  if (!isObj(basis) || typeof basis.unit !== 'string' || !basis.unit) badPolicy(path, 'basis must be a unit object {unit, scale?, dimension?}');
  onlyKeys(basis, UNIT_KEYS, path, 'basis unit object');
  if (basis.scale !== undefined && (!safe(basis.scale) || basis.scale < 1 || basis.scale > MAX_SCALE)) badPolicy(path, `basis.scale must be an integer denominator 1..${MAX_SCALE}`, 'bounds');
  if (basis.dimension !== undefined && (typeof basis.dimension !== 'string' || !basis.dimension)) badPolicy(path, 'basis.dimension must be a non-empty string');
}
const DATES_CAP = 32;

// Owner-authored metadata. Stored as written: the whole policy is copied, fingerprinted and snapshotted, so these fields
// affect the digest. They are checked here so a bad field fails at prepare time, not inside a consultation.
const MAX_QUESTIONS = 64;
const TEXT_MAX = 4096;
const LABEL_MAX = 160;
const MAX_LABELS = 128;
const QUESTION_KEYS = new Set(['prompt', 'reason', 'clause']);
function checkMetadata(policy, inputs, steps, outputs) {
  const text = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
  // An optional field is absent or well formed. An explicit null is not a way to say none: it is rejected.
  if (policy.primaryGoal !== undefined
    && (typeof policy.primaryGoal !== 'string' || !outputs.has(policy.primaryGoal))) {
    badPolicy('primaryGoal', `must name an output (${[...outputs.keys()].join(', ')})`, 'missing-ref');
  }
  if (policy.fieldLabels !== undefined) {
    if (!isObj(policy.fieldLabels)) badPolicy('fieldLabels', 'must be an object keyed by input or output name');
    const entries = Object.entries(policy.fieldLabels);
    if (entries.length > MAX_LABELS) badPolicy('fieldLabels', `at most ${MAX_LABELS} labels`, 'bounds');
    for (const [k, v] of entries) {
      const p = `fieldLabels.${k}`;
      if (!inputs.has(k) && !outputs.has(k)) badPolicy(p, 'names neither an input nor an output', 'missing-ref');
      if (typeof v !== 'string' || v.trim().length === 0 || v.length > LABEL_MAX) badPolicy(p, `label must be 1..${LABEL_MAX} characters`, 'bounds');
    }
  }
  if (policy.questions !== undefined) {
    if (!isObj(policy.questions)) badPolicy('questions', 'must be an object keyed by input name');
    const keys = Object.keys(policy.questions);
    if (keys.length > MAX_QUESTIONS) badPolicy('questions', `at most ${MAX_QUESTIONS} questions`, 'bounds');
    for (const k of keys) {
      const p = `questions.${k}`;
      if (!inputs.has(k)) badPolicy(p, 'is not an existing input', 'missing-ref');
      const q = policy.questions[k];
      if (!isObj(q)) badPolicy(p, 'must be an object {prompt, reason, clause?}');
      onlyKeys(q, QUESTION_KEYS, p, 'a question');
      if (!text(q.prompt, TEXT_MAX)) badPolicy(`${p}.prompt`, `prompt must be non-blank text of at most ${TEXT_MAX} characters`, 'bounds');
      if (!text(q.reason, TEXT_MAX)) badPolicy(`${p}.reason`, `reason must be non-blank text of at most ${TEXT_MAX} characters`, 'bounds');
      if (q.clause !== undefined && (typeof q.clause !== 'string' || !steps.has(q.clause))) badPolicy(`${p}.clause`, 'clause must name an existing step', 'missing-ref');
    }
  }
}

const MODE_ALIAS = {
  floor: 'floor', ceil: 'ceil', ceiling: 'ceil', towardZero: 'towardZero', down: 'towardZero', truncate: 'towardZero', trunc: 'towardZero',
  halfUp: 'halfUp', half_up: 'halfUp', halfAwayFromZero: 'halfUp', half_away_from_zero: 'halfUp',
  halfEven: 'halfEven', half_even: 'halfEven', bankers: 'halfEven', awayFromZero: 'awayFromZero', away_from_zero: 'awayFromZero',
};
export const DEFAULT_ROUNDING = 'halfUp'; // ties away from zero, symmetric for negative values

// round((n/d)/inc)*inc, rounded once. Returns the safe-integer value and, on request, the reduced exact ratio.
function ratio(n, d, mode, inc, wantExact) {
  if (d === 0n) fail('DIVIDE_BY_ZERO', 'division by zero');
  if (d < 0n) { n = -n; d = -d; }
  const dd = d * inc;
  const q = mode === 'awayFromZero' ? roundDiv(n, dd, n < 0n ? 'floor' : 'ceil') : roundDiv(n, dd, mode);
  const value = toSafe(q * inc);
  let exact;
  if (wantExact) { const g = gcd(n, d) || 1n; exact = d / g === 1n ? `${n / g}` : `${n / g}/${d / g}`; }
  return { value, exact };
}


function addEv(ev, kind, rec) { (ev[kind] ??= []).push(rec); }

// ---------------------------------------------------------------- resources

function collect(policy, key, kind) {
  const out = new Map();
  const add = (name, v, p) => {
    if (out.has(name)) badPolicy(p, `duplicate ${kind} ${JSON.stringify(name)}`, 'duplicate');
    out.set(name, v);
  };
  const top = policy[key];
  if (top !== undefined && top !== null) {
    if (Array.isArray(top)) top.forEach((v, i) => { if (!isObj(v) || typeof v.name !== 'string') badPolicy(`${key}[${i}]`, 'must be an object with a name'); add(v.name, v, `${key}[${i}]`); });
    else if (isObj(top)) for (const [k, v] of Object.entries(top)) add(k, v, `${key}.${k}`);
    else badPolicy(key, 'must be an object keyed by name');
  }
  const res = policy.resources;
  if (res !== undefined && res !== null) {
    if (Array.isArray(res)) res.forEach((v, i) => { if (isObj(v) && v.kind === kind && typeof v.name === 'string') add(v.name, v, `resources[${i}]`); });
    else if (isObj(res) && res[key] !== undefined) {
      const r = res[key];
      if (Array.isArray(r)) r.forEach((v, i) => { if (!isObj(v) || typeof v.name !== 'string') badPolicy(`resources.${key}[${i}]`, 'must be an object with a name'); add(v.name, v, `resources.${key}[${i}]`); });
      else if (isObj(r)) for (const [k, v] of Object.entries(r)) add(k, v, `resources.${key}.${k}`);
    }
  }
  return out;
}

function buildTables(policy) {
  const out = new Map();
  for (const [name, t] of collect(policy, 'tables', 'table')) {
    const p = `tables.${name}`;
    if (!isObj(t)) badPolicy(p, 'must be an object');
    if (!Array.isArray(t.rows) || t.rows.length === 0) badPolicy(p, 'rows must be a non-empty array');
    const vt = t.valueType ?? t.value_type;
    if (vt === undefined) badPolicy(p, 'valueType is required');
    const vs = typeof vt === 'string'
      ? { type: vt, currency: t.currency, unit: t.unit, scale: t.scale, values: vt === 'enum' ? t.values : undefined } : vt;
    const b = buildSpec(vs, `${p}.valueType`);
    if (b.ty.t === 'list' || b.ty.t === 'record') badPolicy(p, 'table values must be scalar');
    const keyed = t.rows.some((r) => isObj(r) && r.key !== undefined);
    const groups = new Map();
    t.rows.forEach((r, i) => {
      const rp = `${p}.rows[${i}]`;
      if (!isObj(r)) badPolicy(rp, 'must be an object');
      if (keyed && typeof r.key !== 'string') badPolicy(rp, 'key must be a string on every row when any row has a key');
      const id = r.id === undefined ? `${name}[${i}]` : r.id;
      if (typeof id !== 'string' || !id) badPolicy(rp, 'id must be a non-empty string');
      let from = -Infinity, through = Infinity;
      if (r.from !== undefined) { from = parseDate(r.from); if (from === null) badPolicy(rp, 'from must be a real date YYYY-MM-DD', 'bounds'); }
      const th = r.through ?? r.to;
      if (th !== undefined) { through = parseDate(th); if (through === null) badPolicy(rp, 'through must be a real date YYYY-MM-DD', 'bounds'); }
      if (through < from) badPolicy(rp, 'through is before from', 'bounds');
      let value;
      try { value = b.validate(r.value, `${rp}.value`); } catch (e) { if (e instanceof TypedError) badPolicy(rp, e.message.replace(/^[^:]*: /, ''), 'type'); throw e; }
      const k = keyed ? r.key : '';
      const list = groups.get(k) ?? [];
      list.push({ id, source: typeof r.source === 'string' ? r.source : '', from, through, value, raw: r.value });
      groups.set(k, list);
    });
    let gaps = 0; // interior holes between dated rows of one key (rows i-1 and i do not touch)
    for (const [k, list] of groups) {
      list.sort((a, c) => a.from - c.from);
      for (let i = 1; i < list.length; i++) {
        if (list[i].from <= list[i - 1].through) badPolicy(p, `rows ${list[i - 1].id} and ${list[i].id} overlap${keyed ? ` for key ${JSON.stringify(k)}` : ''}`, 'overlap');
        if (list[i].from > list[i - 1].through + 1) gaps++;
      }
    }
    let fallback = null;
    if (t.fallback !== undefined) {
      const f = t.fallback;
      if (!isObj(f)) badPolicy(`${p}.fallback`, 'must be an object {value, id?, source?}');
      for (const k of Object.keys(f)) if (k !== 'value' && k !== 'id' && k !== 'source') badPolicy(`${p}.fallback`, `unknown field "${k}"`, 'unknown-field');
      if (f.id !== undefined && (typeof f.id !== 'string' || !f.id)) badPolicy(`${p}.fallback`, 'id must be a non-empty string');
      if (f.source !== undefined && typeof f.source !== 'string') badPolicy(`${p}.fallback`, 'source must be a string');
      let value;
      try { value = b.validate(f.value, `${p}.fallback.value`); } catch (e) { if (e instanceof TypedError) badPolicy(`${p}.fallback`, e.message.replace(/^[^:]*: /, ''), 'type'); throw e; }
      fallback = { id: f.id ?? 'fallback', source: f.source ?? '', value, raw: f.value };
    }
    out.set(name, { name, version: t.version === undefined ? null : t.version, ty: b.ty, ser: serializer(b.ty), keyed, groups, gaps, fallback, used: 0, usedWithFallback: 0 });
  }
  return out;
}

function buildCalendars(policy) {
  const raw = {};
  for (const [name, cal] of collect(policy, 'calendars', 'calendar')) {
    const p = `calendars.${name}`;
    if (!isObj(cal)) badPolicy(p, 'must be an object');
    const norm = (v, vp) => {
      if (!isObj(v)) badPolicy(vp, 'must be an object');
      const o = { ...v };
      if (v.weekend !== undefined) {
        if (!Array.isArray(v.weekend)) badPolicy(vp, 'weekend must be an array of ISO weekday numbers 1..7 (1 = Monday, 7 = Sunday)');
        o.weekend = v.weekend.map((w) => {
          if (typeof w === 'number') {
            if (!Number.isInteger(w) || w < 1 || w > 7) badPolicy(vp, `weekend day ${w} is outside ISO 1..7 (1 = Monday, 7 = Sunday)`, 'bounds');
            return w % 7;
          }
          return w;
        });
      }
      return o;
    };
    raw[name] = Array.isArray(cal.versions) ? { ...cal, versions: cal.versions.map((v, i) => norm(v, `${p}.versions[${i}]`)) } : norm(cal, p);
  }
  let cals;
  try { cals = parseCalendars(raw); } catch (e) { if (e instanceof TypedError) badPolicy('calendars', e.message, 'shape'); throw e; }
  // Annotate each parsed version with its declared source text and the ISO weekend list used in evidence.
  for (const [name, cal] of cals) {
    const rc = raw[name];
    const list = Array.isArray(rc.versions) ? rc.versions : [rc];
    for (const rv of list) {
      const f = rv.from ?? rv.effective ?? rv.effectiveFrom;
      const label = rv.version ?? (f ?? 'default');
      const v = cal.versions.find((x) => x.label === label);
      if (v) v.source = typeof rv.source === 'string' ? rv.source : '';
    }
    for (const v of cal.versions) {
      v.source ??= '';
      v.isoWeekend = [1, 2, 3, 4, 5, 6, 0].filter((d) => (v.weekend >> d) & 1).map((d) => (d === 0 ? 7 : d));
    }
  }
  return cals;
}

// Evidence scans (only run when a trace is requested). Same counting semantics as dates.mjs.
// countedDates lists the first DATES_CAP working days in traversal order (descending when the walk goes backward);
// omittedCount is how many more were counted. holidays are always listed in ascending date order.
function scanBetween(cal, from, to) {
  const lo = Math.min(from, to), hi = Math.max(from, to), reverse = to < from;
  const dates = [], holidays = [];
  let counted = 0;
  for (let i = 0; i < hi - lo; i++) {
    const d = reverse ? hi - i : lo + 1 + i;
    const v = versionFor(cal, d);
    if (v.holidays.has(d)) holidays.push(formatDate(d));
    if (isWorkingDay(cal, d)) { counted++; if (dates.length < DATES_CAP) dates.push(formatDate(d)); }
  }
  if (reverse) holidays.reverse();
  return { counted, dates, holidays };
}
function scanAdd(cal, start, n) {
  const dates = [], holidays = [];
  const step = n > 0 ? 1 : -1;
  let left = Math.abs(n), counted = 0, d = start;
  while (left > 0) {
    d += step;
    const v = versionFor(cal, d);
    if (v.holidays.has(d)) holidays.push(formatDate(d));
    if (isWorkingDay(cal, d)) { left--; counted++; if (dates.length < DATES_CAP) dates.push(formatDate(d)); }
  }
  if (step < 0) holidays.reverse();
  return { counted, dates, holidays };
}

// ---------------------------------------------------------------- policy

export function compilePolicy(policy) {
  if (!isObj(policy)) badPolicy('policy', 'must be a JSON object');
  if (policy.format !== undefined && policy.format !== 'loom-typed-1') badPolicy('format', `expected "loom-typed-1", got ${JSON.stringify(policy.format)}`);
  onlyKeys(policy, BOOK_KEYS, 'policy', 'the policy book');
  if (policy.name !== undefined && typeof policy.name !== 'string') badPolicy('name', 'must be a string');

  // inputs
  const rawInputs = policy.inputs ?? {};
  const entries = Array.isArray(rawInputs)
    ? rawInputs.map((s, i) => { if (!isObj(s)) badPolicy(`inputs[${i}]`, 'must be an object'); return [s.name ?? s.id, s]; })
    : isObj(rawInputs) ? Object.entries(rawInputs) : badPolicy('inputs', 'must be an object keyed by name (or an array of {name,...})');
  const inputs = new Map(), inputList = [];
  for (const [name, spec] of entries) {
    if (!validName(name)) badPolicy('inputs', `bad input name ${JSON.stringify(name)}`);
    if (inputs.has(name)) badPolicy(`inputs.${name}`, 'duplicate input', 'duplicate');
    const b = buildSpec(spec, `inputs.${name}`);
    const rec = { name, idx: inputList.length, ty: b.ty, validate: b.validate, allowed: b.allowed };
    inputs.set(name, rec);
    inputList.push(rec);
  }

  // steps
  if (!Array.isArray(policy.steps) || policy.steps.length === 0) badPolicy('steps', 'must be a non-empty array of {id, source, expr}');
  const steps = new Map(), stepList = [];
  policy.steps.forEach((s, i) => {
    const p = `steps[${i}]`;
    if (!isObj(s)) badPolicy(p, 'must be an object');
    onlyKeys(s, STEP_KEYS, p, 'a step');
    if (!validName(s.id)) badPolicy(p, `bad step id ${JSON.stringify(s.id)}`);
    if (typeof s.source !== 'string') badPolicy(`${p}(${s.id})`, 'source must be a string');
    if (s.expr === undefined) badPolicy(`${p}(${s.id})`, 'expr is required');
    if (steps.has(s.id) || inputs.has(s.id)) badPolicy(p, `id ${s.id} is already used by a step or an input`, 'duplicate');
    const rec = { id: s.id, idx: stepList.length, source: s.source, expr: s.expr, state: 0, ty: null, ser: null, fn: null, choose: false };
    steps.set(s.id, rec);
    stepList.push(rec);
  });

  // outputs
  if (!isObj(policy.outputs) || Object.keys(policy.outputs).length === 0) badPolicy('outputs', 'must be a non-empty object mapping output name to step id');
  const outputs = new Map();
  for (const [name, id] of Object.entries(policy.outputs)) {
    if (typeof id !== 'string' || !steps.has(id)) badPolicy(`outputs.${name}`, `refers to unknown step ${JSON.stringify(id)}`, 'missing-ref');
    outputs.set(name, steps.get(id).idx);
  }

  const calendars = buildCalendars(policy);
  const tables = buildTables(policy);
  checkMetadata(policy, inputs, steps, outputs);
  const stack = [];
  let owner = -1;

  const stepVal = (c, i) => (c.memo[i] !== undefined ? c.memo[i] : runStep(rt, c, i));

  function stepNode(rec, path) {
    if (rec.state === 1) badPolicy(path, `circular reference: ${[...stack.slice(stack.indexOf(rec.id)), rec.id].join(' -> ')}`, 'circular');
    if (rec.state === 0) {
      rec.state = 1;
      stack.push(rec.id);
      const savedOwner = owner;
      owner = rec.idx;
      const node = ex(rec.expr, null, `step ${rec.id}`);
      owner = savedOwner;
      stack.pop();
      rec.ty = node.ty;
      rec.fn = node.fn;
      rec.choose = node.choose === true;
      if (rec.ty.t === 'list' || rec.ty.t === 'record') badPolicy(`step ${rec.id}`, 'a step must produce a scalar value', 'type');
      rec.ser = serializer(rec.ty);
      rec.state = 2;
    }
    return rec;
  }

  const want = (node, pred, label, path) => { if (!pred(node.ty)) badPolicy(path, `${label}, got ${describe(node.ty)}`, 'type'); return node; };
  const isInt = (t) => t.t === 'int';
  const isDate = (t) => t.t === 'date';
  // A ratio is two integers, two money values in one currency, or two quantities with the same dimension, unit and
  // scale. Anything else (mixed kinds, currencies, units, scales or dimensions) is refused at preparation.
  function sameRatioPair(a, b, path) {
    if (isInt(a) && isInt(b)) return;
    if ((a.t === 'money' || a.t === 'qty') && same(a, b)) return;
    badPolicy(path, `numerator and denominator must be two integers, two money values in one currency, or two quantities with the same dimension, unit and scale; got ${describe(a)} and ${describe(b)}`, 'type');
  }

  // positional args (args: [...]) with named-key fallbacks
  function operands(e, names, path, item) {
    let list;
    if (Array.isArray(e.args)) {
      if (e.args.length !== names.length) badPolicy(path, `args must have exactly ${names.length} expressions (${names.join(', ')})`);
      list = e.args;
    } else {
      list = names.map((n) => { if (e[n] === undefined) badPolicy(path, `${n} is required (or give args: [${names.join(', ')}])`); return e[n]; });
    }
    return list.map((x, i) => ex(x, item, `${path}.${names[i]}`));
  }
  function nary(e, path, item, min) {
    if (!Array.isArray(e.args) || e.args.length < min) badPolicy(path, `args must be an array of ${min}+ expressions`);
    return e.args.map((x, i) => ex(x, item, `${path}.args[${i}]`));
  }
  function modeOf(e, path) {
    const r = e.rounding ?? DEFAULT_ROUNDING;
    const m = typeof r === 'string' ? MODE_ALIAS[r] : undefined;
    if (!m) badPolicy(path, `rounding must be one of ${Object.keys(MODE_ALIAS).join(', ')}`, 'rounding');
    return m;
  }
  function incOf(e, path) {
    if (e.increment === undefined) return 1n;
    if (!safe(e.increment) || e.increment <= 0) badPolicy(path, 'increment must be a positive safe integer', 'bounds');
    return BigInt(e.increment);
  }

  function ex(e, item, path) {
    if (typeof e === 'string') { const v = e; return { ty: tStr([v]), fn: () => v, str: true, v }; }
    if (typeof e === 'boolean') return { ty: T_BOOL, fn: () => e };
    if (typeof e === 'number') {
      if (!safe(e)) badPolicy(path, `number literal ${e} must be a safe integer (decimals are not allowed; use minor units)`, 'bounds');
      return { ty: T_INT, fn: () => e };
    }
    if (!isObj(e)) badPolicy(path, 'expression must be a string, boolean, safe integer or object');
    if (e.op === undefined) return literalOrRef(e, path);
    if (typeof e.op !== 'string') badPolicy(path, 'op must be a string');
    const eop = OP_ALIAS[e.op] ?? e.op;
    const allowed = OP_KEYS.get(eop);
    if (allowed) for (const k of Object.keys(e)) if (k !== 'op' && !allowed.has(k)) badPolicy(path, `unknown field "${k}" in ${e.op} expression`, 'unknown-field');
    return operation(e, eop, item, `${path}<${e.op}>`);
  }

  function literalOrRef(e, path) {
    if (e.ref !== undefined) {
      for (const k of Object.keys(e)) if (k !== 'ref') badPolicy(path, `unknown field "${k}" in a ref`, 'unknown-field');
      const name = e.ref;
      if (typeof name !== 'string') badPolicy(path, 'ref must be a name');
      if (inputs.has(name)) {
        const r = inputs.get(name);
        if (r.ty.t === 'list') badPolicy(path, `list input ${name} can only be used by sum/count/any`, 'type');
        const i = r.idx;
        return { ty: r.ty, fn: (c) => { const v = c.in[i]; if (v === undefined) throw new NeedInput(name); return v; } };
      }
      if (steps.has(name)) { const rec = stepNode(steps.get(name), `ref ${name}`); const i = rec.idx; return { ty: rec.ty, fn: (c) => (c.memo[i] !== undefined ? c.memo[i] : runStep(rt, c, i)) }; }
      return badPolicy(path, `unknown reference ${JSON.stringify(name)}`, 'missing-ref');
    }
    const keys = Object.keys(e);
    const only = (...allowed) => { for (const k of keys) if (!allowed.includes(k)) badPolicy(path, `unknown field "${k}" in literal`); };
    if (e.money !== undefined) {
      only('money', 'currency');
      if (!safe(e.money)) badPolicy(path, 'money must be a safe integer of minor units (decimal amounts are not accepted)', 'bounds');
      if (typeof e.currency !== 'string' || !e.currency) badPolicy(path, 'currency is required for a money literal');
      const v = e.money;
      return { ty: tMoney(e.currency), fn: () => v };
    }
    if (e.quantity !== undefined) {
      only('quantity', 'unit', 'scale', 'dimension');
      const b = buildSpec({ type: 'quantity', unit: e.unit, scale: e.scale, dimension: e.dimension }, path);
      if (!safe(e.quantity)) badPolicy(path, 'quantity must be a safe integer in 1/scale units', 'bounds');
      const v = e.quantity;
      return { ty: b.ty, fn: () => v };
    }
    if (e.date !== undefined) {
      only('date');
      const d = parseDate(e.date);
      if (d === null) badPolicy(path, 'date must be a real date YYYY-MM-DD', 'bounds');
      return { ty: T_DATE, fn: () => d };
    }
    return badPolicy(path, 'expression object needs "op", "ref", "money", "quantity" or "date"');
  }

  function operation(e, op, item, here) {
    switch (op) {
      case 'ref': return literalOrRef({ ref: e.ref ?? e.name }, here);
      case 'add': case 'sub': {
        const args = nary(e, here, item, 2);
        let ty = args[0].ty;
        if (!NUMERIC.has(ty.t)) badPolicy(here, `${op} does not accept ${describe(ty)}`, 'type');
        for (let i = 1; i < args.length; i++) ty = unify(ty, args[i].ty, `${here}.args[${i}]`);
        const f = args.map((a) => a.fn), plus = op === 'add';
        if (f.length === 2) {
          const [a, b] = f;
          return { ty, fn: plus ? (c) => { const r = a(c) + b(c); if (!safe(r)) ovf('add'); return r; } : (c) => { const r = a(c) - b(c); if (!safe(r)) ovf('sub'); return r; } };
        }
        return { ty, fn: (c) => { let r = f[0](c); for (let i = 1; i < f.length; i++) { r = plus ? r + f[i](c) : r - f[i](c); if (!safe(r)) ovf(op); } return r; } };
      }
      case 'mul': {
        const args = nary(e, here, item, 2);
        args.forEach((a, i) => want(a, (t) => NUMERIC.has(t.t), 'mul needs numeric operands', `${here}.args[${i}]`));
        const nonInt = args.filter((a) => !isInt(a.ty));
        if (nonInt.length > 1) badPolicy(here, 'mul accepts at most one money/quantity operand; the rest must be integers', 'type');
        const f = args.map((a) => a.fn);
        return { ty: nonInt[0]?.ty ?? T_INT, fn: (c) => { let r = f[0](c); for (let i = 1; i < f.length; i++) { r *= f[i](c); if (!safe(r)) ovf('mul'); } return r; } };
      }
      case 'min': case 'max': {
        const args = nary(e, here, item, 2);
        let ty = args[0].ty;
        if (!ORDERED.has(ty.t)) badPolicy(here, `${op} does not accept ${describe(ty)}`, 'type');
        for (let i = 1; i < args.length; i++) ty = unify(ty, args[i].ty, `${here}.args[${i}]`);
        const f = args.map((a) => a.fn), isMin = op === 'min';
        return { ty, fn: (c) => { let r = f[0](c); for (let i = 1; i < f.length; i++) { const x = f[i](c); if (isMin ? x < r : x > r) r = x; } return r; } };
      }
      case 'eq': case 'ne': case 'lt': case 'le': case 'gt': case 'ge': {
        if (!CMP.has(op)) break;
        const [a, b] = operands(e, ['a', 'b'], here, item);
        if (!same(a.ty, b.ty)) badPolicy(here, `cannot compare ${describe(a.ty)} with ${describe(b.ty)}`, 'type');
        if (a.ty.t === 'str') {
          for (const [x, y] of [[a, b], [b, a]]) if (x.str && y.ty.values && !y.ty.values.includes(x.v)) badPolicy(here, `${JSON.stringify(x.v)} is not a possible value (${y.ty.values.join(', ')})`, 'type');
        }
        if (op !== 'eq' && op !== 'ne' && !ORDERED.has(a.ty.t)) badPolicy(here, `${op} does not accept ${describe(a.ty)}`, 'type');
        const x = a.fn, y = b.fn;
        switch (op) {
          case 'eq': return { ty: T_BOOL, fn: (c) => x(c) === y(c) };
          case 'ne': return { ty: T_BOOL, fn: (c) => x(c) !== y(c) };
          case 'lt': return { ty: T_BOOL, fn: (c) => x(c) < y(c) };
          case 'le': return { ty: T_BOOL, fn: (c) => x(c) <= y(c) };
          case 'gt': return { ty: T_BOOL, fn: (c) => x(c) > y(c) };
          default: return { ty: T_BOOL, fn: (c) => x(c) >= y(c) };
        }
      }
      case 'and': case 'or': {
        const args = nary(e, here, item, 2);
        args.forEach((a, i) => want(a, (t) => t.t === 'bool', `${op} needs booleans`, `${here}.args[${i}]`));
        const f = args.map((a) => a.fn);
        return op === 'and'
          ? { ty: T_BOOL, fn: (c) => { for (let i = 0; i < f.length; i++) if (!f[i](c)) return false; return true; } }
          : { ty: T_BOOL, fn: (c) => { for (let i = 0; i < f.length; i++) if (f[i](c)) return true; return false; } };
      }
      case 'not': {
        const [a] = operands(e, ['a'], here, item);
        want(a, (t) => t.t === 'bool', 'not needs a boolean', here);
        const f = a.fn;
        return { ty: T_BOOL, fn: (c) => !f(c) };
      }
      case 'if': {
        const [k, t, f] = Array.isArray(e.args) ? operands(e, ['cond', 'then', 'else'], here, item) : operands({ cond: e.cond ?? e.if, then: e.then, else: e.else }, ['cond', 'then', 'else'], here, item);
        want(k, (x) => x.t === 'bool', 'condition must be boolean', here);
        const kf = k.fn, tf = t.fn, ff = f.fn;
        return { ty: unify(t.ty, f.ty, here), fn: (c) => (kf(c) ? tf(c) : ff(c)) };
      }
      case 'daysBetween': {
        const [a, b] = operands(e, ['from', 'to'], here, item);
        want(a, isDate, 'from must be a date', here); want(b, isDate, 'to must be a date', here);
        const x = a.fn, y = b.fn;
        return { ty: T_INT, fn: (c) => y(c) - x(c) };
      }
      case 'addDays': {
        const [d, n] = operands(e, ['date', 'days'], here, item);
        want(d, isDate, 'date must be a date', here); want(n, isInt, 'days must be an integer', here);
        const x = d.fn, y = n.fn;
        return { ty: T_DATE, fn: (c) => { const r = x(c) + y(c); if (!safe(r)) ovf('addDays'); return checkDay(r, 'addDays result'); } };
      }
      case 'rateBps': case 'divide': case 'scaleByRatio': return ratioOp(e, op, item, here);
      case 'convertQuantity': return convertOp(e, item, here);
      case 'tierPrice': case 'tiers': return tierOp(e, item, here);
      case 'sum': case 'count': case 'any': return aggOp(e, op, here);
      case 'lookup': return lookupOp(e, item, here);
      case 'isWorkingDay': case 'addWorkingDays': case 'workingDaysBetween': return calOp(e, op, item, here);
      case 'choose': return chooseOp(e, item, here);
      default: break;
    }
    return badPolicy(here, `unknown op ${JSON.stringify(op)}`, 'unknown-op');
  }

  function ratioOp(e, op, item, here) {
    const mode = modeOf(e, here), inc = incOf(e, here), incN = Number(inc);
    let n, d, ty, dConst = null, meta = null;
    if (op === 'rateBps') {
      const [amount, bps] = operands(e, ['amount', 'bps'], here, item);
      want(amount, (t) => NUMERIC.has(t.t), 'amount must be integer, money or quantity', here);
      want(bps, isInt, 'bps must be an integer', here);
      const a = amount.fn, b = bps.fn;
      ty = amount.ty; dConst = 10000n;
      n = (c) => BigInt(a(c)) * BigInt(b(c));
    } else if (op === 'scaleByRatio') {
      const [amount, num, den] = operands(e, ['amount', 'numerator', 'denominator'], here, item);
      want(amount, (t) => NUMERIC.has(t.t), 'amount must be integer, money or quantity', here);
      sameRatioPair(num.ty, den.ty, here);
      const a = amount.fn, x = num.fn; const y = den.fn;
      ty = amount.ty;
      n = (c) => BigInt(a(c)) * BigInt(x(c));
      d = (c) => BigInt(y(c));
      meta = { numeratorType: publicType(num.ty), denominatorType: publicType(den.ty), num: x, den: y, amount: a };
    } else {
      const [num, den] = operands(e, ['numerator', 'denominator'], here, item);
      want(num, (t) => NUMERIC.has(t.t), 'numerator must be numeric', here);
      want(den, (t) => NUMERIC.has(t.t), 'denominator must be numeric', here);
      if (isInt(den.ty)) ty = num.ty;
      else if (same(num.ty, den.ty)) ty = T_INT;
      else badPolicy(here, `cannot divide ${describe(num.ty)} by ${describe(den.ty)}`, 'type');
      const x = num.fn, y = den.fn;
      n = (c) => BigInt(x(c));
      d = (c) => BigInt(y(c));
      meta = { numeratorType: publicType(num.ty), denominatorType: publicType(den.ty), num: x, den: y };
    }
    if (meta === null) return { ty, fn: (c) => ratio(n(c), dConst, mode, inc, false).value }; // rateBps: no evidence row
    const resultType = publicType(ty);
    // Record key order (the public signed shape). divide: op, numerator, denominator, numeratorType, denominatorType,
    // resultType, rounding, increment, result. scaleByRatio: op, numerator, numeratorType, denominator, denominatorType,
    // rounding, increment, result, resultType (the amount type, since the result has the amount's type), amount.
    return { ty, fn: (c) => {
      const numerator = n(c);
      const denominator = d(c);
      let value;
      try {
        value = ratio(numerator, denominator, mode, inc, false).value;
      } catch (error) {
        if (error.code === 'OVERFLOW') explorationErrorContext.set(error, { operation: op });
        throw error;
      }
      if (c.ev !== null) {
        const rec = meta.amount === undefined
          ? { op, numerator: meta.num(c), denominator: meta.den(c), numeratorType: meta.numeratorType, denominatorType: meta.denominatorType, resultType, rounding: mode, increment: incN, result: value }
          : { op, numerator: meta.num(c), numeratorType: meta.numeratorType, denominator: meta.den(c), denominatorType: meta.denominatorType, rounding: mode, increment: incN, result: value, resultType, amount: meta.amount(c) };
        addEv(c.ev, 'arithmetic', rec);
      }
      return value;
    } };
  }

  function convertOp(e, item, here) {
    const q = Array.isArray(e.args)
      ? (e.args.length === 1 ? ex(e.args[0], item, `${here}.args[0]`) : badPolicy(here, 'args must have exactly 1 expression (quantity)'))
      : ex(e.quantity ?? e.arg ?? badPolicy(here, 'quantity (or args: [quantity]) is required'), item, `${here}.quantity`);
    want(q, (t) => t.t === 'qty', 'argument must be a quantity', here);
    const unitObj = (u, key) => {
      if (typeof u === 'string') return { unit: u };
      if (!isObj(u) || typeof u.unit !== 'string' || !u.unit) badPolicy(here, `${key} must be a unit object {unit, scale}`);
      onlyKeys(u, UNIT_KEYS, here, `${key} unit object`);
      if (u.scale !== undefined && (!safe(u.scale) || u.scale < 1 || u.scale > MAX_SCALE)) badPolicy(here, `${key}.scale must be an integer denominator 1..${MAX_SCALE}`, 'bounds');
      return u;
    };
    const from = unitObj(e.from, 'from'), to = unitObj(e.to, 'to');
    const fromScale = from.scale ?? q.ty.scale, toScale = to.scale ?? q.ty.scale;
    if (from.unit !== q.ty.unit || fromScale !== q.ty.scale || (from.dimension !== undefined && from.dimension !== q.ty.dim)) badPolicy(here, `from ${from.unit}@${fromScale} does not match the argument ${describe(q.ty)}`, 'type');
    const num = want(ex(e.numerator ?? badPolicy(here, 'numerator is required'), item, `${here}.numerator`), isInt, 'numerator must be an integer', here);
    const den = want(ex(e.denominator ?? badPolicy(here, 'denominator is required'), item, `${here}.denominator`), isInt, 'denominator must be an integer', here);
    const mode = modeOf(e, here), inc = incOf(e, here);
    const ty = tQty(to.unit, toScale, to.dimension ?? q.ty.dim);
    const qf = q.fn, nf = num.fn, df = den.fn;
    const up = BigInt(toScale), down = BigInt(fromScale);
    return { ty, fn: (c) => ratio(BigInt(qf(c)) * BigInt(nf(c)) * up, BigInt(df(c)) * down, mode, inc, false).value };
  }

  function tierOp(e, item, here) {
    const q = Array.isArray(e.args)
      ? (e.args.length === 1 ? ex(e.args[0], item, `${here}.args[0]`) : badPolicy(here, 'args must have exactly 1 expression (quantity)'))
      : ex(e.quantity ?? e.arg ?? badPolicy(here, 'arg (or quantity, or args: [quantity]) is required'), item, `${here}.arg`);
    want(q, (t) => t.t === 'int' || t.t === 'qty', 'quantity must be an integer or quantity (tier bounds are raw units)', here);
    if (typeof e.currency !== 'string' || !e.currency) badPolicy(here, 'currency is required');
    checkBasis(e.basis, `${here}.basis`);
    const bs = e.basis;
    if (bs !== undefined && (q.ty.t !== 'qty' || bs.unit !== q.ty.unit || (bs.scale !== undefined && bs.scale !== q.ty.scale) || (bs.dimension !== undefined && q.ty.dim !== undefined && bs.dimension !== q.ty.dim))) {
      badPolicy(`${here}.basis`, `basis ${bs.dimension ?? '?'}/${bs.unit}@${bs.scale ?? '?'} does not match the argument ${describe(q.ty)}`, 'type');
    }
    if (!Array.isArray(e.tiers) || e.tiers.length === 0) badPolicy(here, 'tiers must be a non-empty array');
    const tiers = [];
    let prev = 0;
    e.tiers.forEach((t, i) => {
      const tp = `${here}.tiers[${i}]`;
      if (!isObj(t)) badPolicy(tp, 'must be an object');
      onlyKeys(t, TIER_KEYS, tp, 'a tier');
      const last = i === e.tiers.length - 1;
      if (t.upTo === null || t.upTo === undefined) { if (!last) badPolicy(tp, 'only the last tier may omit upTo', 'bounds'); }
      else if (!safe(t.upTo) || t.upTo <= prev) badPolicy(tp, `upTo must be a safe integer above ${prev}`, 'bounds');
      if (!safe(t.price) || t.price < 0) badPolicy(tp, 'price must be a non-negative integer in minor units', 'bounds');
      const per = t.per ?? 1;
      if (!safe(per) || per <= 0) badPolicy(tp, 'per must be a positive safe integer', 'bounds');
      tiers.push({ from: BigInt(prev), upTo: t.upTo == null ? null : BigInt(t.upTo), price: BigInt(t.price), per: BigInt(per) });
      prev = t.upTo ?? prev;
    });
    const mode = modeOf(e, here), inc = incOf(e, here);
    const qf = q.fn, cur = e.currency, lastTier = tiers[tiers.length - 1];
    // No arithmetic evidence row: only divide and scaleByRatio emit one.
    return { ty: tMoney(cur), fn: (c) => {
      const total = BigInt(qf(c));
      if (total < 0n) fail('BAD_QUANTITY', 'tierPrice quantity must not be negative');
      let num = 0n, den = 1n;
      for (const t of tiers) {
        if (total <= t.from) break;
        const top = t.upTo === null || total < t.upTo ? total : t.upTo;
        const units = top - t.from;
        num = num * t.per + t.price * units * den;
        den *= t.per;
        if (top === total) break;
      }
      if (lastTier.upTo !== null && total > lastTier.upTo) fail('TIER_EXCEEDED', `quantity ${total} exceeds the last tier bound ${lastTier.upTo}`);
      return ratio(num, den, mode, inc, false).value;
    } };
  }

  function aggOp(e, op, here) {
    const lname = typeof e.list === 'string' ? e.list : isObj(e.list) && typeof e.list.ref === 'string' ? e.list.ref : undefined;
    if (lname === undefined) badPolicy(here, 'list must be the id of a list input');
    const inp = inputs.get(lname);
    if (!inp) badPolicy(here, `unknown list ${JSON.stringify(lname)}`, 'missing-ref');
    if (inp.ty.t !== 'list') badPolicy(here, `${lname} is not a list (it is ${describe(inp.ty)})`, 'type');
    const rec = inp.ty.item;
    const fieldIdx = (f, what) => {
      const i = rec.fields.findIndex((x) => x.name === f);
      if (i < 0) badPolicy(here, `unknown ${what} ${JSON.stringify(f)}; have ${rec.fields.map((x) => x.name).join(', ')}`, 'missing-ref');
      return i;
    };
    let vIdx = -1, ty = T_INT, field;
    if (op === 'sum') {
      if (typeof e.field !== 'string') badPolicy(here, 'sum needs a field');
      vIdx = fieldIdx(e.field, 'field');
      ty = rec.fields[vIdx].type;
      if (!NUMERIC.has(ty.t)) badPolicy(here, `cannot sum ${describe(ty)}; field must be integer, money or quantity`, 'type');
      field = e.field;
    } else {
      if (e.field !== undefined) badPolicy(here, `${op} takes no field (use where)`);
      if (op === 'any') ty = T_BOOL;
    }
    let wIdx = -1, wVal;
    if (e.where !== undefined) {
      const w = e.where;
      if (!isObj(w) || typeof w.field !== 'string' || !('equals' in w)) badPolicy(here, 'where must be {field, equals}');
      for (const k of Object.keys(w)) if (k !== 'field' && k !== 'equals') badPolicy(here, `unknown where key "${k}"`);
      wIdx = fieldIdx(w.field, 'where field');
      const validate = FIELD_VALIDATORS.get(rec)[wIdx];
      try { wVal = validate(w.equals, `${here}.where.equals`); } catch (err) { if (err instanceof TypedError) badPolicy(here, `where.equals: ${err.message.replace(/^[^:]*: /, '')}`, 'type'); throw err; }
    }
    const idx = inp.idx, vser = vIdx >= 0 ? serializer(rec.fields[vIdx].type) : null;
    const wser = wIdx >= 0 ? serializer(rec.fields[wIdx].type) : null, wRaw = wIdx >= 0 ? wser(wVal) : undefined;
    // Evidence per cited item: sum cites the summed field/value; a filtered count/any cites the filter field/value.
    return { ty, fn: (c) => {
      const L = c.in[idx];
      if (L === undefined) throw new NeedInput(lname);
      const rows = c.ev !== null ? [] : null;
      let acc = op === 'any' ? false : 0;
      for (let i = 0; i < L.length; i++) {
        const r = L[i];
        if (wIdx >= 0 && r[wIdx] !== wVal) continue;
        if (op === 'sum') {
          const x = r[vIdx]; acc += x; if (!safe(acc)) ovf('sum');
          if (rows) rows.push({ list: lname, op, index: i, field, value: vser(x) });
        } else {
          if (op === 'count') acc++; else acc = true;
          if (rows) rows.push(wIdx >= 0 ? { list: lname, op, index: i, field: e.where.field, value: wRaw } : { list: lname, op, index: i });
          if (op === 'any' && (!rows || wIdx < 0)) break; // lean runs stop at the first match; evidence on a filtered any cites every matching row
        }
      }
      if (rows && rows.length) (c.ev.items ??= []).push(...rows);
      return acc;
    } };
  }

  function lookupOp(e, item, here) {
    const table = tables.get(e.table);
    if (!table) badPolicy(here, `unknown table ${JSON.stringify(e.table)}`, 'missing-ref');
    let dateE, keyE;
    if (Array.isArray(e.args)) {
      if (e.args.length !== (table.keyed ? 2 : 1)) badPolicy(here, `args must be [${table.keyed ? 'key, date' : 'date'}]`);
      [keyE, dateE] = table.keyed ? e.args : [undefined, e.args[0]];
    } else { dateE = e.date ?? e.on; keyE = e.key; }
    if (dateE === undefined) badPolicy(here, 'on (the effective date) is required');
    const date = want(ex(dateE, item, `${here}.on`), isDate, 'on must be a date', here);
    let key = null;
    if (table.keyed) {
      if (keyE === undefined) badPolicy(here, `table ${table.name} is keyed; key is required`);
      key = want(ex(keyE, item, `${here}.key`), (t) => t.t === 'str', 'key must be a string or enum', here);
    } else if (keyE !== undefined) badPolicy(here, `table ${table.name} has no keys`);
    if (e.fallback !== undefined && e.default !== undefined) badPolicy(here, 'give fallback or default, not both');
    const fbE = e.fallback ?? e.default;
    let fb = null;
    if (fbE !== undefined) {
      fb = ex(fbE, item, `${here}.fallback`);
      if (!same(fb.ty, table.ty)) badPolicy(here, `fallback is ${describe(fb.ty)} but table ${table.name} holds ${describe(table.ty)}`, 'type');
    }
    table.used++;
    if (fb || table.fallback) table.usedWithFallback++;
    const valueType = publicType(table.ty);
    const df = date.fn, kf = key ? key.fn : null, ff = fb ? fb.fn : null, tfb = table.fallback;
    // The key is resolved before the date, so a partial evaluation reports the key as the missing fact first.
    return { ty: table.ty, fn: (c) => {
      const k = kf ? kf(c) : '';
      const d = df(c);
      const list = table.groups.get(k);
      let hit = null;
      if (list) {
        let lo = 0, hi = list.length - 1;
        while (lo <= hi) { const m = (lo + hi) >> 1; if (list[m].from <= d) { hit = list[m]; lo = m + 1; } else hi = m - 1; }
        if (hit !== null && d > hit.through) hit = null;
      }
      let value, row, isFallback = false;
      if (hit !== null) {
        value = hit.value;
        if (c.ev !== null) {
          row = { id: hit.id, source: hit.source, value: hit.raw };
          if (Number.isFinite(hit.from)) row.from = formatDate(hit.from);
          if (Number.isFinite(hit.through)) row.through = formatDate(hit.through);
        }
      } else if (ff !== null) {
        value = ff(c); isFallback = true;
        if (c.ev !== null) row = { id: 'fallback', source: '', value: table.ser(value) };
      } else if (tfb !== null) {
        value = tfb.value; isFallback = true;
        if (c.ev !== null) row = { id: tfb.id, source: tfb.source, value: tfb.raw };
      } else {
        const on = formatDate(d);
        const error = new TypedError('NO_TABLE_ROW', `table ${table.name} has no row${table.keyed ? ` for ${JSON.stringify(k)}` : ''} on ${on}`);
        if (table.keyed) explorationErrorContext.set(error, { table: table.name, key: k, on });
        throw error;
      }
      if (c.ev !== null) {
        const rec = { op: 'lookup', table: table.name, version: table.version, valueType };
        if (table.keyed) rec.key = k;
        rec.on = formatDate(d); rec.row = row; rec.fallback = isFallback;
        addEv(c.ev, 'resources', rec);
      }
      return value;
    } };
  }

  function calOp(e, op, item, here) {
    const cal = calendars.get(e.calendar);
    if (!cal) badPolicy(here, `unknown calendar ${JSON.stringify(e.calendar)}`, 'missing-ref');
    let ty, a, b = null;
    if (op === 'workingDaysBetween') {
      const [x, y] = operands(e, ['from', 'to'], here, item);
      want(x, isDate, 'from must be a date', here); want(y, isDate, 'to must be a date', here);
      ty = T_INT; a = x.fn; b = y.fn;
    } else if (op === 'isWorkingDay') {
      const [x] = operands(e, ['date'], here, item);
      want(x, isDate, 'date must be a date', here);
      ty = T_BOOL; a = x.fn;
    } else {
      const [x, y] = operands(e, ['date', 'days'], here, item);
      want(x, isDate, 'date must be a date', here); want(y, isInt, 'days must be an integer', here);
      ty = T_DATE; a = x.fn; b = y.fn;
    }
    const name = e.calendar;
    // Resource record key order: op, calendar, version, source, weekend, start, end, value, countedDates, omittedCount, holidays[, offset]
    const record = (x, end, value, ver, scan, offset) => {
      const rec = { op, calendar: name, version: ver.label, source: ver.source, weekend: ver.isoWeekend.slice(), start: formatDate(x), end: formatDate(end), value,
        countedDates: scan.dates, omittedCount: scan.counted - scan.dates.length, holidays: scan.holidays };
      if (offset !== undefined) rec.offset = offset;
      return rec;
    };
    return { ty, fn: (c) => {
      const x = a(c);
      let r;
      if (op === 'isWorkingDay') r = isWorkingDay(cal, x);
      else if (op === 'addWorkingDays') { const k = b(c); if (!safe(k)) ovf(op); r = addWorkingDays(cal, x, k); }
      else r = workingDaysBetween(cal, x, b(c));
      if (c.ev !== null) {
        const ver = versionFor(cal, x);
        let rec;
        if (op === 'isWorkingDay') rec = record(x, x, r, ver, { dates: r ? [formatDate(x)] : [], counted: r ? 1 : 0, holidays: ver.holidays.has(x) ? [formatDate(x)] : [] });
        else if (op === 'addWorkingDays') {
          const k = b(c);
          rec = record(x, r, formatDate(r), ver, k === 0 ? { dates: [], counted: 0, holidays: [] } : scanAdd(cal, x, k), k);
        } else {
          const y = b(c);
          rec = record(x, y, r, ver, scanBetween(cal, x, y));
        }
        addEv(c.ev, 'resources', rec);
      }
      return r;
    } };
  }

  function chooseOp(e, item, here) {
    const raw = e.branches ?? e.cases;
    if (!Array.isArray(raw) || raw.length === 0) badPolicy(here, 'branches must be a non-empty array of {when, clause}');
    const self = owner;
    const target = (clause, then, bp) => {
      if (typeof clause !== 'string' || !clause) badPolicy(bp, 'clause must be the name of a step');
      if (steps.has(clause)) { const rec = stepNode(steps.get(clause), `${bp}.clause`); return { step: rec.idx, ty: rec.ty, then: null }; }
      if (then !== undefined) { const t = ex(then, item, `${bp}.then`); return { step: -1, ty: t.ty, then: t.fn }; }
      return badPolicy(bp, `clause ${JSON.stringify(clause)} is not a step`, 'missing-ref');
    };
    const branches = raw.map((b, i) => {
      const bp = `${here}.branches[${i}]`;
      if (!isObj(b)) badPolicy(bp, 'must be an object');
      onlyKeys(b, BRANCH_KEYS, bp, 'a branch');
      if (b.when === undefined) badPolicy(bp, 'when is required');
      const when = want(ex(b.when, item, `${bp}.when`), (t) => t.t === 'bool', 'when must be boolean', bp);
      return { when: when.fn, ...target(b.clause, b.then, bp) };
    });
    if (e.fallback === undefined) badPolicy(here, 'fallback (a step name) is required');
    const fbRaw = e.fallback;
    const fb = typeof fbRaw === 'string' ? target(fbRaw, undefined, `${here}.fallback`)
      : isObj(fbRaw) && fbRaw.op === undefined && fbRaw.clause !== undefined ? (onlyKeys(fbRaw, CLAUSE_KEYS, `${here}.fallback`, 'a fallback clause'), target(fbRaw.clause, fbRaw.then, `${here}.fallback`))
        : badPolicy(`${here}.fallback`, 'must be the name of a step');
    let ty = branches[0].ty;
    for (let i = 1; i < branches.length; i++) ty = unify(ty, branches[i].ty, `${here}.branches[${i}]`);
    ty = unify(ty, fb.ty, `${here}.fallback`);
    const take = (c, br) => {
      if (br.step >= 0) { const v = stepVal(c, br.step); c.lastLeaf = c.leaf[br.step]; return v; }
      const v = br.then(c); c.lastLeaf = self; return v;
    };
    return { ty, choose: true, fn: (c) => {
      for (let i = 0; i < branches.length; i++) if (branches[i].when(c)) return take(c, branches[i]);
      return take(c, fb);
    } };
  }

  const rt = { policy, name: policy.name ?? null, inputs: inputList, inputMap: inputs, steps: stepList, outputs, tables, calendars };
  for (const s of stepList) stepNode(s, `step ${s.id}`);
  // A table with an interior gap between dated rows needs a fallback: its own, or one on every lookup that reads it.
  for (const [name, t] of tables) {
    if (t.gaps > 0 && t.fallback === null && t.usedWithFallback < Math.max(t.used, 1)) {
      badPolicy(`tables.${name}`, `has ${t.gaps} interior gap(s) between dated rows; add a fallback to the table or to every lookup of it`, 'gap');
    }
  }
  return rt;
}

// ---------------------------------------------------------------- execution

export function newCtx(values, nSteps, wantTrace) {
  return { in: values, memo: new Array(nSteps), leaf: new Array(nSteps), ev: null, wantTrace, trace: wantTrace ? [] : null, lastLeaf: -1, needStep: undefined };
}

export function runStep(rt, c, i) {
  const st = rt.steps[i];
  const prev = c.ev;
  c.ev = c.wantTrace ? {} : null;
  let v;
  try { v = st.fn(c); } catch (err) {
    c.ev = prev;
    if (err instanceof TypedError) { if (err.step === undefined) err.step = st.id; } else if (err instanceof NeedInput && c.needStep === undefined) c.needStep = st.id; // innermost asking step
    throw err;
  }
  const ev = c.ev;
  c.ev = prev;
  c.memo[i] = v;
  c.leaf[i] = st.choose ? c.lastLeaf : i;
  if (c.wantTrace) {
    const row = { id: st.id, source: st.source, value: st.ser(v) };
    if (ev.items) row.items = ev.items;
    if (ev.resources) row.resources = ev.resources;
    if (ev.arithmetic) row.arithmetic = ev.arithmetic;
    c.trace.push(row);
  }
  return v;
}
