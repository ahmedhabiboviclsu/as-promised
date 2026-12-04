// Static types and raw-value validators for inputs, list items and table values.
// Internal representation: integer/money/quantity = safe integer (minor / scaled units),
// date = day number, boolean, string, record = array in field order, list = frozen array of items.
import { fail } from './errors.mjs';
import { formatDate, parseDate } from './dates.mjs';

export const T_INT = Object.freeze({ t: 'int' });
export const T_BOOL = Object.freeze({ t: 'bool' });
export const T_DATE = Object.freeze({ t: 'date' });
export const tMoney = (cur) => ({ t: 'money', cur });
export const tQty = (dim, unit, scale) => ({ t: 'qty', dim, unit, scale });
export const tStr = (values) => ({ t: 'str', values });

export function describe(ty) {
  switch (ty.t) {
    case 'money': return `money(${ty.cur})`;
    case 'qty': return `quantity(${ty.dim}/${ty.unit}@${ty.scale})`;
    case 'str': return ty.values ? `enum(${ty.values.join('|')})` : 'string';
    case 'list': return `list<${describe(ty.item)}>`;
    case 'record': return `record{${ty.fields.map((f) => f.name).join(',')}}`;
    default: return ty.t === 'int' ? 'integer' : ty.t === 'bool' ? 'boolean' : ty.t;
  }
}
export function same(a, b) {
  if (a.t !== b.t) return false;
  if (a.t === 'money') return a.cur === b.cur;
  if (a.t === 'qty') return a.dim === b.dim && a.unit === b.unit && a.scale === b.scale;
  return true;
}
export function unify(a, b, what) {
  if (!same(a, b)) fail('BAD_POLICY', `${what}: type mismatch, ${describe(a)} vs ${describe(b)}`);
  if (a.t === 'str') return tStr(a.values && b.values ? [...new Set([...a.values, ...b.values])] : null);
  return a;
}
export function serializer(ty) {
  switch (ty.t) {
    case 'money': return (v) => ({ minor: v, currency: ty.cur });
    case 'qty': return (v) => ({ scaled: v, unit: ty.unit, scale: ty.scale, dimension: ty.dim });
    case 'date': return formatDate;
    default: return (v) => v;
  }
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const NAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
export const validName = (s) => typeof s === 'string' && NAME.test(s);
const bad = (path, msg) => fail('BAD_INPUT', `${path}: ${msg}`);
const badSpec = (path, msg) => fail('BAD_POLICY', `${path}: ${msg}`);

function optInt(spec, key, path) {
  if (spec[key] === undefined) return undefined;
  if (!Number.isSafeInteger(spec[key])) badSpec(path, `${key} must be a safe integer`);
  return spec[key];
}

function safeScaled(str, scale, path) {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(str);
  if (!m) bad(path, `quantity value ${JSON.stringify(str)} is not a decimal string`);
  const frac = m[3] ?? '';
  if (frac.length > scale) bad(path, `quantity value ${str} has more than ${scale} decimal places; it would need rounding`);
  const big = BigInt(m[2] + frac.padEnd(scale, '0')) * (m[1] ? -1n : 1n);
  if (big > BigInt(Number.MAX_SAFE_INTEGER) || big < -BigInt(Number.MAX_SAFE_INTEGER)) bad(path, 'quantity is outside the safe integer range');
  return Number(big);
}

// spec -> { ty, validate(raw, path) -> internal }. opts.bareMoney lets table rows give plain minor units.
export function buildSpec(spec, path, opts = {}) {
  if (!isObj(spec)) badSpec(path, 'type spec must be an object');
  switch (spec.type) {
    case 'integer': {
      const min = optInt(spec, 'min', path), max = optInt(spec, 'max', path);
      return { ty: T_INT, validate(v, p) {
        if (!Number.isSafeInteger(v)) bad(p, `expected a safe integer, got ${JSON.stringify(v)}`);
        if (min !== undefined && v < min) bad(p, `${v} is below min ${min}`);
        if (max !== undefined && v > max) bad(p, `${v} is above max ${max}`);
        return v;
      } };
    }
    case 'money': {
      const cur = spec.currency;
      if (typeof cur !== 'string' || !/^[A-Za-z0-9_]{1,12}$/.test(cur)) badSpec(path, 'money needs a currency code');
      const min = optInt(spec, 'min', path), max = optInt(spec, 'max', path);
      return { ty: tMoney(cur), validate(v, p) {
        let minor;
        if (opts.bareMoney && typeof v === 'number') minor = v;
        else {
          if (!isObj(v)) bad(p, `money must be {"minor": <integer minor units>, "currency": "${cur}"}, got ${JSON.stringify(v)}`);
          for (const k of Object.keys(v)) if (k !== 'minor' && k !== 'currency') bad(p, `unknown money field "${k}"; money is {"minor","currency"} in integer minor units, never decimal dollars`);
          if (v.currency !== cur) bad(p, `currency ${JSON.stringify(v.currency)} does not match ${cur}`);
          minor = v.minor;
        }
        if (!Number.isSafeInteger(minor)) bad(p, `money minor units must be a safe integer, got ${JSON.stringify(minor)} (decimal dollars are not accepted)`);
        if (min !== undefined && minor < min) bad(p, `${minor} is below min ${min}`);
        if (max !== undefined && minor > max) bad(p, `${minor} is above max ${max}`);
        return minor;
      } };
    }
    case 'boolean':
      return { ty: T_BOOL, validate(v, p) { if (typeof v !== 'boolean') bad(p, `expected boolean, got ${JSON.stringify(v)}`); return v; } };
    case 'date': {
      // Optional finite range: `min` and `max` are real YYYY-MM-DD dates (inclusive).
      const bound = (key) => {
        if (spec[key] === undefined) return undefined;
        const d = typeof spec[key] === 'string' ? parseDate(spec[key]) : null;
        if (d === null) badSpec(path, `${key} must be a real YYYY-MM-DD date`);
        return d;
      };
      const lo = bound('min'), hi = bound('max');
      if (lo !== undefined && hi !== undefined && lo > hi) badSpec(path, `min ${spec.min} is after max ${spec.max}`);
      return { ty: T_DATE, validate(v, p) {
        const d = parseDate(v);
        if (d === null) bad(p, `expected a real date YYYY-MM-DD, got ${JSON.stringify(v)}`);
        if (lo !== undefined && d < lo) bad(p, `${v} is before min ${spec.min}`);
        if (hi !== undefined && d > hi) bad(p, `${v} is after max ${spec.max}`);
        return d;
      } };
    }
    case 'enum': {
      if (!Array.isArray(spec.values) || spec.values.length === 0 || spec.values.some((x) => typeof x !== 'string')) badSpec(path, 'enum needs a non-empty values array of strings');
      const values = [...new Set(spec.values)];
      return { ty: tStr(values), validate(v, p) {
        if (typeof v !== 'string' || !values.includes(v)) bad(p, `${JSON.stringify(v)} is not one of ${values.join(', ')}`);
        return v;
      } };
    }
    case 'quantity': {
      const { dimension, unit, scale } = spec;
      if (typeof dimension !== 'string' || typeof unit !== 'string' || !dimension || !unit) badSpec(path, 'quantity needs dimension and unit');
      if (!Number.isInteger(scale) || scale < 0 || scale > 9) badSpec(path, 'quantity scale must be an integer 0..9');
      const min = optInt(spec, 'min', path), max = optInt(spec, 'max', path);
      return { ty: tQty(dimension, unit, scale), validate(v, p) {
        if (!isObj(v)) bad(p, `quantity must be {"scaled": <integer>, "unit": "${unit}"} or {"value": "<decimal>", "unit": "${unit}"}`);
        for (const k of Object.keys(v)) if (!['scaled', 'value', 'unit'].includes(k)) bad(p, `unknown quantity field "${k}"`);
        if (v.unit !== unit) bad(p, `unit ${JSON.stringify(v.unit)} does not match ${unit}`);
        if ((v.scaled === undefined) === (v.value === undefined)) bad(p, 'give exactly one of "scaled" or "value"');
        let n;
        if (v.scaled !== undefined) {
          if (!Number.isSafeInteger(v.scaled)) bad(p, `scaled must be a safe integer, got ${JSON.stringify(v.scaled)}`);
          n = v.scaled;
        } else {
          if (typeof v.value !== 'string') bad(p, '"value" must be a decimal string (use "scaled" for integers)');
          n = safeScaled(v.value, scale, p);
        }
        if (min !== undefined && n < min) bad(p, `${n} is below min ${min}`);
        if (max !== undefined && n > max) bad(p, `${n} is above max ${max}`);
        return n;
      } };
    }
    case 'list': {
      if (!Number.isSafeInteger(spec.maxItems) || spec.maxItems < 0) badSpec(path, 'list needs a non-negative integer maxItems');
      const item = buildItem(spec.items, `${path}.items`);
      const maxItems = spec.maxItems;
      return { ty: { t: 'list', item: item.ty, max: maxItems }, validate(v, p) {
        if (!Array.isArray(v)) bad(p, 'expected an array');
        if (v.length > maxItems) bad(p, `${v.length} items exceed maxItems ${maxItems}`);
        const out = new Array(v.length);
        for (let i = 0; i < v.length; i++) out[i] = item.validate(v[i], `${p}[${i}]`);
        return Object.freeze(out);
      } };
    }
    default:
      return badSpec(path, `unknown type ${JSON.stringify(spec.type)}; use integer, money, boolean, date, enum, quantity or list`);
  }
}

const SCALAR = new Set(['integer', 'money', 'boolean', 'date', 'enum', 'quantity']);
function buildItem(items, path) {
  if (!isObj(items)) badSpec(path, 'list items must be an object');
  if (items.type === 'record' || (items.type === undefined && isObj(items.fields))) return buildRecord(items.fields, path);
  if (SCALAR.has(items.type)) return buildSpec(items, path);
  if (items.type === undefined) return buildRecord(items, path); // bare field map
  return badSpec(path, `unsupported list item type ${JSON.stringify(items.type)}`);
}
function buildRecord(fields, path) {
  if (!isObj(fields) || Object.keys(fields).length === 0) badSpec(path, 'record needs at least one field');
  const names = Object.keys(fields);
  const built = names.map((n) => {
    if (!validName(n)) badSpec(path, `bad field name ${JSON.stringify(n)}`);
    const b = buildSpec(fields[n], `${path}.${n}`);
    if (b.ty.t === 'list') badSpec(`${path}.${n}`, 'nested lists are not supported');
    return b;
  });
  const ty = { t: 'record', fields: names.map((name, i) => ({ name, type: built[i].ty })) };
  return { ty, validate(v, p) {
    if (!isObj(v)) bad(p, 'expected an object');
    for (const k of Object.keys(v)) if (!(k in fields)) bad(p, `unknown field "${k}"`);
    const out = new Array(names.length);
    for (let i = 0; i < names.length; i++) {
      if (!(names[i] in v)) bad(`${p}.${names[i]}`, 'missing field');
      out[i] = built[i].validate(v[names[i]], `${p}.${names[i]}`);
    }
    return Object.freeze(out);
  } };
}
