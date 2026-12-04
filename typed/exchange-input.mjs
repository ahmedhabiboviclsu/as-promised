// Exchange adapter: turns public loom-typed-1 documents (shorthand literals, positional args, `branches`,
// `where {field,equals}`, unit objects, denominator scales ...) into the native shape that
// analyzePolicy / prepareTyped accept, and shapes native evaluation results back into the public form.
//
//   normalizeExchange(doc, options?)          -> { policy, meta }     pure; policy is a plain native document
//   prepareExchange(doc, options?)            -> exchange             normalize + prepareTyped
//   evaluateExchange(exchange, inputs, opts?) -> public result        also available as exchange.evaluate(inputs, opts?)
//
// Native documents pass through unchanged (normalizeExchange(native).policy deep-equals native).
// The adapter only produces forms that typed/analyze.mjs already understands; it never evaluates anything.
import { fail, parseJsonText } from './errors.mjs';
import { prepareTyped, evaluate } from './index.mjs';

export const EXCHANGE_VERSION = 1;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const bad = (path, msg) => fail('BAD_POLICY', `${path}: ${msg}`);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const first = (o, keys) => { for (const k of keys) if (o[k] !== undefined) return o[k]; return undefined; };

const ROUNDING = {
  floor: 'floor', ceil: 'ceil', ceiling: 'ceil', towardzero: 'towardZero', trunc: 'towardZero', truncate: 'towardZero',
  down: 'towardZero', halfup: 'halfUp', halfeven: 'halfEven', bankers: 'halfEven',
};
function rounding(v) {
  if (typeof v !== 'string') return v;
  return ROUNDING[v.toLowerCase().replace(/[-_ ]/g, '')] ?? v;
}

// Public `scale` is a denominator (1000 = three decimals). Native scale is a digit count 0..9.
// Values 0..9 are read as native digit counts so native documents keep working; >= 10 must be a power of ten.
function scaleDigits(scale, path, mode) {
  if (scale === undefined) return undefined;
  if (!Number.isInteger(scale) || scale < 0) bad(path, `scale must be a non-negative integer, got ${JSON.stringify(scale)}`);
  if (mode === 'digits') return scale;
  if (mode === 'denominator') {
    const d = Math.round(Math.log10(scale));
    if (scale < 1 || 10 ** d !== scale) bad(path, `scale ${scale} is a denominator and must be 1, 10, 100, 1000 ... (a power of ten)`);
    return d;
  }
  if (scale < 10) return scale;
  const d = Math.round(Math.log10(scale));
  if (10 ** d !== scale) bad(path, `scale ${scale} is a denominator and must be a power of ten (10, 100, 1000 ...)`);
  return d;
}

// unit may be a string or {unit|name|id|symbol, dimension, scale}; top-level `units` supplies missing metadata.
function unitInfo(src, ctx, path) {
  const u = src.unit;
  let name = u, dimension = src.dimension, scale = src.scale;
  if (isObj(u)) {
    name = first(u, ['unit', 'name', 'id', 'symbol']);
    dimension = dimension ?? u.dimension;
    scale = scale ?? u.scale;
  }
  if (typeof name !== 'string' || !name) bad(path, 'unit is required (a string or {name, dimension, scale})');
  const meta = isObj(ctx.units?.[name]) ? ctx.units[name] : null;
  if (meta) { dimension = dimension ?? meta.dimension; scale = scale ?? meta.scale; }
  if (typeof dimension !== 'string' || !dimension) dimension = name; // public units carry no dimension; the unit name stands in
  if (scale === undefined) bad(path, `scale is required for unit ${JSON.stringify(name)}`);
  return { unit: name, dimension, scale: scaleDigits(scale, path, ctx.scaleMode) };
}

// ---------------------------------------------------------------- input specs
const TYPE_ALIAS = { int: 'integer', bool: 'boolean', qty: 'quantity', cash: 'money' };

function specOf(s, ctx, path) {
  if (!isObj(s)) bad(path, 'type spec must be an object');
  const out = { ...s };
  if (typeof s.type === 'string') out.type = TYPE_ALIAS[s.type] ?? s.type;
  if (out.type === 'string' && Array.isArray(s.values)) out.type = 'enum';
  if (out.type === 'money') {
    if (out.currency === undefined && s.cur !== undefined) { out.currency = s.cur; delete out.cur; }
  } else if (out.type === 'quantity') {
    const u = unitInfo(s, ctx, path);
    out.unit = u.unit; out.dimension = u.dimension; out.scale = u.scale;
  } else if (out.type === 'list') {
    const maxItems = first(s, ['maxItems', 'max', 'limit']);
    if (maxItems !== undefined) { out.maxItems = maxItems; if (s.max !== undefined && s.maxItems === undefined) delete out.max; if (s.limit !== undefined && s.maxItems === undefined) delete out.limit; }
    let items = first(s, ['items', 'item']);
    if (items === undefined && isObj(s.columns)) items = { type: 'record', fields: s.columns };
    if (has(out, 'item') && s.items === undefined) delete out.item;
    delete out.columns;
    if (items !== undefined) out.items = itemsOf(items, ctx, `${path}.items`);
  }
  return out;
}
const SCALAR = new Set(['integer', 'int', 'money', 'boolean', 'bool', 'date', 'enum', 'quantity', 'qty', 'string']);
function fieldMap(fields, ctx, path) {
  if (!isObj(fields)) bad(path, 'record fields must be an object');
  return Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, specOf(v, ctx, `${path}.${k}`)]));
}
function itemsOf(items, ctx, path) {
  if (!isObj(items)) bad(path, 'list items must be an object');
  if (items.type === 'record') return { ...items, fields: fieldMap(items.fields, ctx, path) };
  if (items.type === undefined && isObj(items.fields)) return { ...items, fields: fieldMap(items.fields, ctx, path) };
  if (typeof items.type === 'string' && SCALAR.has(items.type)) return specOf(items, ctx, path);
  if (items.type === undefined) return fieldMap(items, ctx, path);
  return items;
}
function inputsOf(raw, ctx) {
  if (Array.isArray(raw)) return raw.map((s, i) => specOf(s, ctx, `inputs[${i}]`));
  if (isObj(raw)) return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, specOf(v, ctx, `inputs.${k}`)]));
  return raw;
}

// ---------------------------------------------------------------- expressions
const NARY = new Set(['add', 'sub', 'mul', 'min', 'max']);
const BOOLCMP = new Set(['eq', 'ne', 'lt', 'le', 'gt', 'ge', 'and', 'or', 'not']);
const CMP_KEYS = { equals: 'eq', eq: 'eq', notEquals: 'ne', ne: 'ne', gt: 'gt', gte: 'ge', ge: 'ge', lt: 'lt', lte: 'le', le: 'le' };
const TIER_OPS = new Set(['tierPrice', 'tier', 'tiered']);

function intOf(v, path, what) {
  if (!Number.isSafeInteger(v)) bad(path, `${what} must be a safe integer`);
  return v;
}

function literal(e, ctx, path) {
  if (has(e, 'money') || (has(e, 'minor') && has(e, 'currency'))) {
    const minor = e.money ?? e.minor;
    const cur = e.currency ?? e.cur;
    if (!Number.isSafeInteger(minor)) bad(path, 'money must be a safe integer of minor units (decimal amounts are not accepted)');
    if (typeof cur !== 'string' || !cur) bad(path, 'money needs a currency');
    return { op: 'money', minor, currency: cur };
  }
  if (has(e, 'date')) return { op: 'date', value: e.date };
  if (has(e, 'quantity') || has(e, 'scaled')) {
    const u = unitInfo(e, ctx, path);
    const out = { op: 'quantity', dimension: u.dimension, unit: u.unit, scale: u.scale };
    if (e.scaled !== undefined) out.scaled = e.scaled;
    else {
      const q = e.quantity;
      if (typeof q === 'string') out.value = q;
      else if (Number.isSafeInteger(q)) out.value = String(q);
      else bad(path, 'quantity must be a decimal string or an integer number of whole units (use "scaled" for scaled units)');
    }
    return out;
  }
  return null;
}

// ctx: { owner, units, scaleMode, nested (counter object), tables }
function ex(e, ctx, path) {
  if (e === null || typeof e !== 'object') return e;
  if (Array.isArray(e)) return bad(path, 'expression must not be an array');
  if (e.op === undefined) {
    if (e.ref !== undefined) return { ref: e.ref };
    if (e.item !== undefined && typeof e.item === 'string') return { op: 'item', field: e.item };
    const lit = literal(e, ctx, path);
    if (lit) return lit;
    return bad(path, 'expression object needs "op", "ref", or a money/date/quantity literal');
  }
  const op = e.op;
  const here = `${path}<${op}>`;
  const sub = (v, k) => ex(v, ctx, `${here}.${k}`);
  const args = () => {
    const a = first(e, ['args', 'terms', 'operands']);
    if (!Array.isArray(a)) bad(here, 'args must be an array');
    return a.map((x, i) => sub(x, `args[${i}]`));
  };
  const posArgs = (n) => {
    const a = e.args;
    if (!Array.isArray(a) || a.length !== n) bad(here, `args must be an array of exactly ${n} expressions`);
    return a.map((x, i) => sub(x, `args[${i}]`));
  };
  if (NARY.has(op) || BOOLCMP.has(op)) {
    const out = {};
    for (const [k, v] of Object.entries(e)) if (!['args', 'terms', 'operands', 'arg'].includes(k)) out[k] = v;
    if (op === 'not' && e.arg !== undefined && e.args === undefined) out.args = [sub(e.arg, 'arg')];
    else out.args = args();
    return out;
  }
  switch (op) {
    case 'ref': case 'item': return { ...e };
    case 'money': case 'date': case 'quantity': {
      if (op === 'money' && e.money !== undefined && e.minor === undefined) return literal(e, ctx, here);
      return { ...e };
    }
    case 'if': {
      if (e.args !== undefined) { const [cond, then, otherwise] = posArgs(3); return { op, cond, then, else: otherwise }; }
      return { op, cond: sub(e.cond ?? e.if, 'cond'), then: sub(e.then, 'then'), else: sub(e.else, 'else') };
    }
    case 'choose': return choose(e, ctx, here);
    case 'daysBetween': {
      if (e.args !== undefined) { const [from, to] = posArgs(2); return { op, from, to }; }
      return { op, from: sub(e.from, 'from'), to: sub(e.to, 'to') };
    }
    case 'addDays': {
      if (e.args !== undefined) { const [date, days] = posArgs(2); return { op, date, days }; }
      return { op, date: sub(e.date, 'date'), days: sub(e.days, 'days') };
    }
    case 'weekday': return weekday(e.args !== undefined ? posArgs(1)[0] : sub(e.arg ?? e.date, 'arg'));
    case 'isWorkingDay': {
      if (e.args !== undefined) { const [date] = posArgs(1); return { op, calendar: e.calendar, date }; }
      return { op, calendar: e.calendar, date: sub(e.date, 'date') };
    }
    case 'addWorkingDays': {
      if (e.args !== undefined) { const [date, days] = posArgs(2); return { op, calendar: e.calendar, date, days }; }
      return { op, calendar: e.calendar, date: sub(e.date, 'date'), days: sub(e.days, 'days') };
    }
    case 'workingDaysBetween': {
      if (e.args !== undefined) { const [from, to] = posArgs(2); return { op, calendar: e.calendar, from, to }; }
      return { op, calendar: e.calendar, from: sub(e.from, 'from'), to: sub(e.to, 'to') };
    }
    case 'lookup': {
      const out = { op, table: e.table };
      if (e.args !== undefined) { const [key, date] = posArgs(2); out.key = key; out.date = date; }
      else { out.key = sub(e.key, 'key'); out.date = sub(e.date, 'date'); }
      if (e.default !== undefined) out.default = sub(e.default, 'default');
      return out;
    }
    case 'rateBps': case 'divide': case 'scaleByRatio': return ratio(e, ctx, here);
    case 'convertQuantity': return convert(e, ctx, here);
    case 'sum': case 'count': case 'any': return aggregate(e, ctx, here);
    default:
      if (TIER_OPS.has(op)) return tier(e, ctx, here);
      return generic(e, ctx, here);
  }
}

// Unknown ops: keep every key, normalize anything that looks like an expression so analyze reports the real problem.
function generic(e, ctx, here) {
  const out = {};
  for (const [k, v] of Object.entries(e)) out[k] = (isObj(v) && (v.op !== undefined || v.ref !== undefined)) ? ex(v, ctx, `${here}.${k}`) : v;
  return out;
}

function weekday(arg) {
  // ISO 1..7 (Monday=1, Sunday=7). 1970-01-05 is a Monday; floor division keeps dates before it correct.
  const n = { op: 'daysBetween', from: { op: 'date', value: '1970-01-05' }, to: arg };
  const q = { op: 'divide', numerator: n, denominator: 7, rounding: 'floor' };
  const r = { op: 'sub', args: [n, { op: 'mul', args: [q, 7] }] };
  return { op: 'add', args: [r, 1] };
}

function ratio(e, ctx, here) {
  const op = e.op;
  const sub = (v, k) => ex(v, ctx, `${here}.${k}`);
  const out = { op };
  if (e.rounding !== undefined || e.mode !== undefined) out.rounding = rounding(e.rounding ?? e.mode);
  else if (op === 'rateBps') out.rounding = 'halfUp'; // a rateBps with only op and args rounds half up, as the public runtime does
  if (e.increment !== undefined) out.increment = e.increment;
  let amount = e.amount, num = e.numerator, den = e.denominator, bps = e.bps ?? e.rate ?? e.basisPoints;
  const r = e.ratio ?? e.conversion;
  if (Array.isArray(r) && r.length === 2) { num = num ?? r[0]; den = den ?? r[1]; }
  else if (isObj(r)) { num = num ?? first(r, ['numerator', 'num', 'n']); den = den ?? first(r, ['denominator', 'den', 'd']); }
  if (Array.isArray(e.args)) {
    const a = [...e.args];
    if (op === 'rateBps') { amount = amount ?? a[0]; bps = bps ?? a[1]; }
    else if (op === 'scaleByRatio') { amount = amount ?? a[0]; num = num ?? a[1]; den = den ?? a[2]; }
    else { num = num ?? a[0]; den = den ?? a[1]; }
  }
  if (amount !== undefined) out.amount = sub(amount, 'amount');
  if (op === 'rateBps') { if (bps !== undefined) out.bps = sub(bps, 'bps'); return out; }
  if (num !== undefined) out.numerator = sub(num, 'numerator');
  if (den !== undefined) out.denominator = sub(den, 'denominator');
  return out;
}

function convert(e, ctx, here) {
  const sub = (v, k) => ex(v, ctx, `${here}.${k}`);
  const q = e.arg ?? e.quantity ?? (Array.isArray(e.args) ? e.args[0] : undefined);
  if (q === undefined) bad(here, 'arg (the quantity to convert) is required');
  let num = e.numerator, den = e.denominator;
  const r = first(e, ['ratio', 'factor', 'conversion']);
  if (Array.isArray(r) && r.length === 2) { num = num ?? r[0]; den = den ?? r[1]; }
  else if (isObj(r)) { num = num ?? first(r, ['numerator', 'num', 'n']); den = den ?? first(r, ['denominator', 'den', 'd']); }
  if (isObj(e.unit)) {
    num = num ?? first(e.unit, ['numerator', 'num']) ?? (isObj(e.unit.ratio) ? first(e.unit.ratio, ['numerator', 'num']) : undefined);
    den = den ?? first(e.unit, ['denominator', 'den']) ?? (isObj(e.unit.ratio) ? first(e.unit.ratio, ['denominator', 'den']) : undefined);
  }
  if (num === undefined || den === undefined) bad(here, 'conversion ratio is required: numerator and denominator (or ratio {numerator, denominator})');
  const out = { op: 'convertQuantity', quantity: sub(q, 'arg'), numerator: sub(num, 'numerator'), denominator: sub(den, 'denominator') };
  // Target unit: `to` descriptor {unit, scale, dimension} (public form), or `unit` as a string / {name, dimension, scale}.
  const toD = e.to !== undefined ? (typeof e.to === 'string' ? { unit: e.to } : e.to) : null;
  const fromD = e.from !== undefined ? (typeof e.from === 'string' ? { unit: e.from } : e.from) : null;
  if (toD !== null && !isObj(toD)) bad(here, 'to must be a unit descriptor {unit, scale, dimension}');
  if (fromD !== null && !isObj(fromD)) bad(here, 'from must be a unit descriptor {unit, scale, dimension}');
  const target = toD ?? (isObj(e.unit) ? e.unit : null);
  if (target === null && typeof e.unit !== 'string') bad(here, 'unit is required (a string, {name, dimension, scale}, or a `to` descriptor)');
  const name = target !== null ? first(target, ['unit', 'name', 'id', 'symbol']) : e.unit;
  if (typeof name !== 'string' || !name) bad(here, 'target unit name is required');
  out.unit = name;
  const meta = isObj(ctx.units?.[name]) ? ctx.units[name] : null;
  const dim = e.dimension ?? target?.dimension ?? meta?.dimension;
  const scale = e.scale ?? target?.scale ?? meta?.scale;
  if (dim !== undefined) out.dimension = dim;
  if (scale !== undefined) out.scale = scaleDigits(scale, here, ctx.scaleMode);
  if (fromD !== null) {
    const fname = first(fromD, ['unit', 'name', 'id', 'symbol']);
    if (typeof fname !== 'string' || !fname) bad(here, 'from unit name is required');
    const fmeta = isObj(ctx.units?.[fname]) ? ctx.units[fname] : null;
    const from = { unit: fname };
    const fdim = fromD.dimension ?? fmeta?.dimension, fscale = fromD.scale ?? fmeta?.scale;
    if (fdim !== undefined) from.dimension = fdim;
    if (fscale !== undefined) from.scale = scaleDigits(fscale, here, ctx.scaleMode);
    out.from = from; // checked against the argument's type by analyze
  }
  out.rounding = rounding(e.rounding ?? e.mode);
  if (e.increment !== undefined) out.increment = e.increment;
  return out;
}

function tier(e, ctx, here) {
  const sub = (v, k) => ex(v, ctx, `${here}.${k}`);
  const q = e.arg ?? e.quantity ?? (Array.isArray(e.args) ? e.args[0] : undefined);
  if (q === undefined) bad(here, 'arg (the quantity) is required');
  const currency = e.currency ?? e.cur;
  if (!Array.isArray(e.tiers)) bad(here, 'tiers must be an array');
  const tiers = e.tiers.map((t, i) => {
    const tp = `${here}.tiers[${i}]`;
    if (!isObj(t)) bad(tp, 'must be an object');
    const o = {};
    const upTo = first(t, ['upTo', 'to', 'max', 'limit', 'through', 'below']);
    if (upTo !== undefined) o.upTo = upTo;
    let price = first(t, ['price', 'unitPrice', 'rate', 'amount']);
    if (isObj(price)) {
      const lit = literal(price, ctx, tp);
      if (lit) price = { minor: lit.minor, currency: lit.currency };
    }
    if (price !== undefined) o.price = price;
    const per = first(t, ['per', 'unitSize', 'perUnits']);
    if (per !== undefined) o.per = per;
    return o;
  });
  const out = { op: 'tierPrice', quantity: sub(q, 'arg'), currency, tiers };
  if (e.basis !== undefined) {
    const b = e.basis;
    if (!isObj(b)) bad(`${here}.basis`, 'basis must be {dimension, unit, scale}');
    for (const k of ['dimension', 'unit', 'scale']) if (b[k] === undefined) bad(`${here}.basis`, `basis needs ${k}`);
    if (typeof b.unit !== 'string' || !b.unit) bad(`${here}.basis`, 'basis.unit must be a non-empty string');
    if (typeof b.dimension !== 'string' || !b.dimension) bad(`${here}.basis`, 'basis.dimension must be a non-empty string');
    out.basis = { dimension: b.dimension, unit: b.unit, scale: scaleDigits(b.scale, `${here}.basis`, ctx.scaleMode) }; // checked against the argument by analyze
  }
  if (e.rounding !== undefined || e.mode !== undefined) out.rounding = rounding(e.rounding ?? e.mode);
  if (e.increment !== undefined) out.increment = e.increment;
  return out;
}

// sum/count/any: `list` is the declared list field ID, `field` the item column, `where` a predicate.
function aggregate(e, ctx, here) {
  const op = e.op;
  const out = { op, list: typeof e.list === 'string' ? e.list : ex(e.list, ctx, `${here}.list`) };
  if (e.list === undefined) bad(here, 'list (a declared list field ID) is required');
  if (e.where !== undefined) out.where = predicate(e.where, ctx, `${here}.where`);
  else if (op === 'any') out.where = true; // analyze requires `where` for any
  if (op === 'sum') {
    if (e.value !== undefined) out.value = ex(e.value, ctx, `${here}.value`);
    else out.value = { op: 'item', ...(typeof e.field === 'string' ? { field: e.field } : {}) };
  }
  return out;
}

function predicate(w, ctx, path) {
  if (typeof w === 'boolean') return w;
  if (Array.isArray(w)) return andOf(w.map((p, i) => predicate(p, ctx, `${path}[${i}]`)));
  if (!isObj(w)) return bad(path, 'where must be {field, equals} or an expression');
  if (w.op !== undefined || w.ref !== undefined) return ex(w, ctx, path);
  const conj = [];
  const group = first(w, ['all', 'and']);
  if (group !== undefined) { if (!Array.isArray(group)) bad(path, 'all/and must be an array'); conj.push(andOf(group.map((p, i) => predicate(p, ctx, `${path}.all[${i}]`)))); }
  const alt = first(w, ['any', 'or']);
  if (alt !== undefined) { if (!Array.isArray(alt)) bad(path, 'any/or must be an array'); conj.push(orOf(alt.map((p, i) => predicate(p, ctx, `${path}.any[${i}]`)))); }
  if (w.not !== undefined) conj.push({ op: 'not', args: [predicate(w.not, ctx, `${path}.not`)] });
  if (w.field !== undefined || Object.keys(w).some((k) => k in CMP_KEYS || k === 'in')) {
    const item = { op: 'item', ...(typeof w.field === 'string' ? { field: w.field } : {}) };
    let used = false;
    for (const [k, v] of Object.entries(w)) {
      if (k in CMP_KEYS) { used = true; conj.push({ op: CMP_KEYS[k], args: [item, ex(v, ctx, `${path}.${k}`)] }); }
      else if (k === 'in') {
        used = true;
        if (!Array.isArray(v) || v.length === 0) bad(path, 'in must be a non-empty array');
        conj.push(orOf(v.map((x, i) => ({ op: 'eq', args: [item, ex(x, ctx, `${path}.in[${i}]`)] }))));
      }
    }
    if (!used) conj.push(item); // bare boolean column
  }
  if (conj.length === 0) bad(path, 'where has no recognised condition (field with equals/notEquals/in/gt/gte/lt/lte, all, any, not)');
  return andOf(conj);
}
const andOf = (l) => (l.length === 1 ? l[0] : { op: 'and', args: l });
const orOf = (l) => (l.length === 1 ? l[0] : { op: 'or', args: l });

// Public choose: ordered `branches` of {when, clause = step ID}; `fallback` = another step ID.
// Native clause labels are tagged "<owner>><stepId>" so evaluateExchange can follow the selected chain to its leaf.
function choose(e, ctx, here) {
  const list = e.branches ?? e.cases;
  if (!Array.isArray(list) || list.length === 0) bad(here, 'branches must be a non-empty array');
  if (e.fallback === undefined) bad(here, 'fallback is required');
  const tagged = e.branches !== undefined;
  const owner = ctx.takeOwner();
  const label = (id) => (tagged ? `${owner}>${id}` : id);
  const cases = list.map((b, i) => {
    const bp = `${here}.branches[${i}]`;
    if (!isObj(b)) bad(bp, 'must be an object');
    if (typeof b.clause !== 'string' || !b.clause) bad(bp, 'clause (a step ID) is required');
    const when = ex(b.when ?? b.if, ctx, `${bp}.when`);
    const then = b.then !== undefined ? ex(b.then, ctx, `${bp}.then`) : { ref: b.clause };
    return { when, clause: label(b.clause), then };
  });
  let fallback;
  const f = e.fallback;
  if (tagged && typeof f === 'string') fallback = { clause: label(f), then: { ref: f } };
  else if (isObj(f) && f.op === undefined && f.ref === undefined && f.then === undefined && typeof f.clause === 'string' && !literal(f, ctx, here)) fallback = { clause: label(f.clause), then: { ref: f.clause } };
  else if (isObj(f) && f.op === undefined && f.then !== undefined) fallback = { ...(f.clause !== undefined ? { clause: label(f.clause) } : {}), then: ex(f.then, ctx, `${here}.fallback.then`) };
  else fallback = ex(f, ctx, `${here}.fallback`);
  const out = { op: 'choose', cases, fallback };
  if (e.fallbackClause !== undefined) out.fallbackClause = e.fallbackClause;
  return out;
}

// ---------------------------------------------------------------- document
function calendarsOf(raw) {
  if (!isObj(raw)) return raw;
  const fix = (v) => {
    if (!isObj(v) || !Array.isArray(v.weekend)) return v;
    return { ...v, weekend: v.weekend.map((d) => (d === 7 ? 0 : d)) }; // ISO Sunday=7 -> native Sunday=0
  };
  return Object.fromEntries(Object.entries(raw).map(([k, cal]) => [k, isObj(cal) && Array.isArray(cal.versions) ? { ...cal, versions: cal.versions.map(fix) } : fix(cal)]));
}

function tablesOf(raw, ctx) {
  if (!isObj(raw)) return raw;
  const fix = (o) => (isObj(o) && (o.type === 'quantity' || o.type === 'qty') ? specOf(o, ctx, 'tables') : o);
  return Object.fromEntries(Object.entries(raw).map(([name, t]) => {
    if (!isObj(t)) return [name, t];
    const out = { ...t };
    if (isObj(t.value) && t.value.type) out.value = fix(t.value);
    else if (isObj(t.valueType)) out.valueType = fix(t.valueType);
    else if (t.type === 'quantity' || t.type === 'qty') Object.assign(out, specOf(t, ctx, `tables.${name}`));
    return [name, out];
  }));
}

function outputsOf(raw) {
  if (Array.isArray(raw)) {
    return Object.fromEntries(raw.map((o, i) => {
      if (typeof o === 'string') return [o, o];
      if (isObj(o)) { const id = first(o, ['step', 'ref', 'id']); return [o.name ?? id, id]; }
      return bad(`outputs[${i}]`, 'must be a step ID or {name, step}');
    }));
  }
  if (!isObj(raw)) return raw;
  return Object.fromEntries(Object.entries(raw).map(([name, v]) => [name, isObj(v) ? first(v, ['step', 'ref', 'id', 'from']) ?? v : v]));
}

function stepsOf(raw, ctx, meta) {
  let list = raw;
  if (isObj(raw)) list = Object.entries(raw).map(([id, s]) => (isObj(s) ? { id, ...s } : s));
  if (!Array.isArray(list)) return list;
  return list.map((s, i) => {
    if (!isObj(s)) return s;
    const expr = s.expr ?? s.expression;
    const out = { ...s };
    delete out.expression;
    if (expr === undefined) return out;
    let n = 0, top = true;
    const c = { ...ctx, takeOwner: () => { if (top && isObj(expr) && expr.op === 'choose') { top = false; return s.id; } return `${s.id}#${++n}`; } };
    out.expr = ex(expr, c, `steps[${i}](${s.id}).expr`);
    if (isObj(expr) && expr.op === 'choose' && expr.branches !== undefined) meta.chooseSteps.push(s.id);
    return out;
  });
}

// Document-level reading of `scale: 'auto'`. Native digit counts are 0..9, so any scale of 10 or more proves the
// document uses denominators; then every scale in it is a denominator and 1 means denominator 1 (whole units).
function inferScaleMode(raw) {
  let denominators = false;
  const walk = (v) => {
    if (denominators || v === null || typeof v !== 'object') return;
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (Number.isInteger(v.scale) && v.scale >= 10) { denominators = true; return; }
    Object.values(v).forEach(walk);
  };
  walk(raw);
  return denominators ? 'denominator' : 'auto';
}

// doc: object or JSON text. options.scale: 'auto' (default) | 'denominator' | 'digits'.
export function normalizeExchange(doc, options = {}) {
  const raw = typeof doc === 'string' ? parseJsonText(doc, 'document') : doc;
  if (!isObj(raw)) bad('document', 'must be a JSON object or JSON text');
  const requested = options.scale ?? 'auto';
  if (!['auto', 'denominator', 'digits'].includes(requested)) fail('BAD_ARGUMENT', 'options.scale must be auto, denominator or digits');
  const scaleMode = requested === 'auto' ? inferScaleMode(raw) : requested;
  const ctx = { units: isObj(raw.units) ? raw.units : undefined, scaleMode };
  const meta = { chooseSteps: [], outputs: {} };
  const policy = {};
  for (const [k, v] of Object.entries(raw)) policy[k] = v;
  if (policy.inputs === undefined && policy.fields !== undefined) { policy.inputs = policy.fields; delete policy.fields; }
  if (policy.inputs !== undefined) policy.inputs = inputsOf(policy.inputs, ctx);
  if (policy.steps !== undefined) policy.steps = stepsOf(policy.steps, ctx, meta);
  if (policy.outputs !== undefined) policy.outputs = outputsOf(policy.outputs);
  if (policy.calendars !== undefined) policy.calendars = calendarsOf(policy.calendars);
  if (policy.tables !== undefined) policy.tables = tablesOf(policy.tables, ctx);
  if (isObj(policy.outputs)) meta.outputs = { ...policy.outputs };
  return { policy, meta };
}

// ---------------------------------------------------------------- prepare / evaluate
export function prepareExchange(doc, options = {}) {
  const { policy, meta } = normalizeExchange(doc, options);
  const prepared = prepareTyped(policy);
  const exchange = Object.freeze({
    prepared, policy, meta: Object.freeze(meta),
    evaluate: (inputs, opts) => evaluateExchange(exchange, inputs, opts),
  });
  return exchange;
}

const isMoney = (v) => isObj(v) && Object.keys(v).length === 2 && Number.isSafeInteger(v.minor) && typeof v.currency === 'string';
const plain = (v) => (isMoney(v) ? v.minor : v);

function winnerPath(exchange, name, tags) {
  let id = exchange.meta.outputs[name];
  const path = [id];
  const chooses = new Set(exchange.meta.chooseSteps);
  while (chooses.has(id)) {
    const prefix = `${id}>`;
    const tag = tags.find((t) => typeof t === 'string' && t.startsWith(prefix));
    if (!tag) break;
    id = tag.slice(prefix.length);
    path.push(id);
  }
  return path;
}

function shapeEvidence(list, rawInputs) {
  return list.map((ev) => {
    if (ev.kind !== 'items') return ev;
    const src = isObj(rawInputs) && Array.isArray(rawInputs[ev.list]) ? rawInputs[ev.list] : null;
    const items = ev.items.map((row) => {
      const o = { ...row };
      const it = src?.[row.index];
      if (isObj(it)) for (const k of ['id', 'resource']) if (it[k] !== undefined && o[k] === undefined) o[k] = it[k];
      return o;
    });
    return { ...ev, items };
  });
}

// options: { outputs?: string[], evidence?: 'result' | 'deciding' | 'full' (default 'full') }
// -> { name, fingerprint, outputs, types, deciding?, decidingPath?, trace? }
//   outputs   money flattened to minor units; dates 'YYYY-MM-DD'; quantities stay {scaled,unit,scale,dimension}
//   types     output name -> type description, e.g. 'money(CAD)'
//   deciding  output -> ID of the selected leaf clause (step); decidingPath -> chain from the output step to that leaf
//   trace     [{id, source, value, evidence?}] for executed steps; list evidence rows gain the item's id/resource
export function evaluateExchange(exchange, inputs, options = {}) {
  if (!exchange || !exchange.prepared) fail('BAD_ARGUMENT', 'first argument must come from prepareExchange');
  const evidence = options.evidence ?? 'full';
  const r = evaluate(exchange.prepared, inputs, { ...options, evidence });
  const outputs = {}, types = {};
  for (const [k, v] of Object.entries(r.outputs)) { outputs[k] = plain(v); types[k] = exchange.prepared.outputs[k]; }
  const res = { name: r.name, fingerprint: r.fingerprint, outputs, types };
  if (r.deciding) {
    res.deciding = {}; res.decidingPath = {};
    for (const k of Object.keys(r.deciding)) {
      const path = winnerPath(exchange, k, r.deciding[k]);
      res.decidingPath[k] = path;
      res.deciding[k] = path[path.length - 1];
    }
  }
  if (r.trace) {
    res.trace = r.trace.map((t) => {
      const o = { id: t.id, source: t.source, value: plain(t.value) };
      if (t.evidence) o.evidence = shapeEvidence(t.evidence, inputs);
      return o;
    });
  }
  return res;
}
