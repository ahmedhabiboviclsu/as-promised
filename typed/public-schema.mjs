// Public loom-typed-1 schema layer: type descriptors and raw-value validators.
// Browser-safe (no node imports). Raw public values are scalars:
//   integer/money/quantity = safe integer (money in minor units, quantity in 1/scale units),
//   date = 'YYYY-MM-DD', enum = string, boolean, list = bounded array of records.
// Internally dates are day numbers and a record is a frozen array in field order.
import { fail } from './errors.mjs';
import { formatDate, parseDate } from './dates.mjs';
import { declaredValues, typeKind, unlistedMessage } from './public-domain.mjs';

export { typeKind };

export const T_INT = Object.freeze({ t: 'int' });
export const T_BOOL = Object.freeze({ t: 'bool' });
export const T_DATE = Object.freeze({ t: 'date' });
export const tMoney = (cur) => ({ t: 'money', cur });
export const tQty = (unit, scale, dim) => (dim === undefined ? { t: 'qty', unit, scale } : { t: 'qty', unit, scale, dim });
export const tStr = (values) => ({ t: 'str', values });

// record type -> per-field raw validators (used to check where.equals literals)
export const FIELD_VALIDATORS = new WeakMap();
// record type -> per-field declared value lists (frozen public values in authored order, or undefined)
export const FIELD_DOMAINS = new WeakMap();
export const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const NAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
export const validName = (s) => typeof s === 'string' && NAME.test(s);
const CODE = /^[A-Za-z0-9_]{1,12}$/;
export const MAX_SCALE = 1_000_000_000;

export const badPolicy = (path, msg, kind = 'shape') => fail('BAD_POLICY', `${path}: ${msg}`, { kind, path });
const badInput = (path, msg) => fail('BAD_INPUT', `${path}: ${msg}`, { path });

export function describe(ty) {
  switch (ty.t) {
    case 'money': return `money(${ty.cur})`;
    case 'qty': return `quantity(${ty.unit}@${ty.scale}${ty.dim === undefined ? '' : `,${ty.dim}`})`;
    case 'str': return ty.values ? `enum(${ty.values.join('|')})` : 'string';
    case 'list': return `list<${describe(ty.item)}>`;
    case 'record': return `record{${ty.fields.map((f) => f.name).join(',')}}`;
    default: return ty.t === 'int' ? 'integer' : ty.t === 'bool' ? 'boolean' : ty.t;
  }
}

// Public, JSON-safe descriptor exposed through .outputTypes / .stepTypes / .inputTypes.
export function publicType(ty, allowed) {
  const listed = (d) => (allowed ? { ...d, values: [...allowed] } : d);
  switch (ty.t) {
    case 'int': return listed({ type: 'integer' });
    case 'bool': return listed({ type: 'boolean' });
    case 'date': return listed({ type: 'date' });
    case 'money': return listed({ type: 'money', currency: ty.cur });
    case 'qty': return listed(ty.dim === undefined ? { type: 'quantity', unit: ty.unit, scale: ty.scale } : { type: 'quantity', dimension: ty.dim, unit: ty.unit, scale: ty.scale });
    case 'str': return ty.values ? { type: 'enum', values: [...ty.values] } : { type: 'string' };
    case 'record': { const doms = FIELD_DOMAINS.get(ty); return { type: 'record', fields: Object.fromEntries(ty.fields.map((f, i) => [f.name, publicType(f.type, doms?.[i])])) }; }
    default: return { type: 'list', maxItems: ty.max, items: publicType(ty.item) };
  }
}

// Output and step descriptor: an enum is just {type:'enum'} (the value domain belongs to inputs).
export function publicOutputType(ty) {
  return ty.t === 'str' && ty.values ? { type: 'enum' } : publicType(ty);
}

export function same(a, b) {
  if (a.t !== b.t) return false;
  if (a.t === 'money') return a.cur === b.cur;
  if (a.t === 'qty') return a.unit === b.unit && a.scale === b.scale && a.dim === b.dim;
  return true;
}
export function unify(a, b, what) {
  if (!same(a, b)) badPolicy(what, `type mismatch, ${describe(a)} vs ${describe(b)}`, 'type');
  if (a.t === 'str') return tStr(a.values && b.values ? [...new Set([...a.values, ...b.values])] : null);
  return a;
}

// internal value -> public scalar
export function serializer(ty) { return ty.t === 'date' ? formatDate : (v) => v; }

function optInt(spec, key, path) {
  if (spec[key] === undefined) return undefined;
  if (!Number.isSafeInteger(spec[key])) badPolicy(path, `${key} must be a safe integer`, 'bounds');
  return spec[key];
}
function bounds(spec, path) {
  const min = optInt(spec, 'min', path), max = optInt(spec, 'max', path);
  if (min !== undefined && max !== undefined && min > max) badPolicy(path, `min ${min} is above max ${max}`, 'bounds');
  return [min, max];
}
const rangeCheck = (v, min, max, p) => {
  if (min !== undefined && v < min) badInput(p, `${v} is below min ${min}`);
  if (max !== undefined && v > max) badInput(p, `${v} is above max ${max}`);
  return v;
};

// Declared `values` for a scalar kind: parsed once at preparation, a malformed list is BAD_POLICY.
const declared = (kind, spec, path) => declaredValues(kind, spec, (msg, why) => badPolicy(`${path}.values`, msg, why));
const notListed = (v, p, raw) => badInput(p, unlistedMessage(v, raw));

// spec -> { ty, allowed?, validate(raw, path) -> internal value }
// `allowed` is the frozen list of declared public values in authored order, when the owner declared one. With a list the
// validator adds one Set lookup after the type and range checks; without one it is the lean range check only.
export function buildSpec(spec, path) {
  if (!isObj(spec)) badPolicy(path, 'type spec must be an object');
  const kind = typeKind(spec);
  switch (kind) {
    case 'integer': {
      const [min, max] = bounds(spec, path);
      const dv = declared('integer', spec, path);
      if (dv) {
        return { ty: T_INT, allowed: dv.raw, validate(v, p) {
          if (!Number.isSafeInteger(v)) badInput(p, `expected a safe integer, got ${JSON.stringify(v)}`);
          rangeCheck(v, min, max, p);
          if (!dv.set.has(v)) notListed(v, p, dv.raw);
          return v;
        } };
      }
      return { ty: T_INT, validate(v, p) {
        if (!Number.isSafeInteger(v)) badInput(p, `expected a safe integer, got ${JSON.stringify(v)}`);
        return rangeCheck(v, min, max, p);
      } };
    }
    case 'money': {
      if (typeof spec.currency !== 'string' || !CODE.test(spec.currency)) badPolicy(path, 'money needs a currency code');
      const [min, max] = bounds(spec, path);
      const dv = declared('money', spec, path);
      if (dv) {
        return { ty: tMoney(spec.currency), allowed: dv.raw, validate(v, p) {
          if (!Number.isSafeInteger(v)) badInput(p, `money must be a safe integer of minor units, got ${JSON.stringify(v)}`);
          rangeCheck(v, min, max, p);
          if (!dv.set.has(v)) notListed(v, p, dv.raw);
          return v;
        } };
      }
      return { ty: tMoney(spec.currency), validate(v, p) {
        if (!Number.isSafeInteger(v)) badInput(p, `money must be a safe integer of minor units, got ${JSON.stringify(v)}`);
        return rangeCheck(v, min, max, p);
      } };
    }
    case 'quantity': {
      if (typeof spec.unit !== 'string' || !spec.unit) badPolicy(path, 'quantity needs a unit');
      if (!Number.isSafeInteger(spec.scale) || spec.scale < 1 || spec.scale > MAX_SCALE) badPolicy(path, `quantity scale must be an integer denominator 1..${MAX_SCALE}`, 'bounds');
      const [min, max] = bounds(spec, path);
      if (spec.dimension !== undefined && (typeof spec.dimension !== 'string' || !spec.dimension)) badPolicy(path, 'dimension must be a non-empty string');
      const dv = declared('quantity', spec, path);
      if (dv) {
        return { ty: tQty(spec.unit, spec.scale, spec.dimension), allowed: dv.raw, validate(v, p) {
          if (!Number.isSafeInteger(v)) badInput(p, `quantity must be a safe integer in 1/${spec.scale} ${spec.unit}, got ${JSON.stringify(v)}`);
          rangeCheck(v, min, max, p);
          if (!dv.set.has(v)) notListed(v, p, dv.raw);
          return v;
        } };
      }
      return { ty: tQty(spec.unit, spec.scale, spec.dimension), validate(v, p) {
        if (!Number.isSafeInteger(v)) badInput(p, `quantity must be a safe integer in 1/${spec.scale} ${spec.unit}, got ${JSON.stringify(v)}`);
        return rangeCheck(v, min, max, p);
      } };
    }
    case 'boolean': {
      const dv = declared('boolean', spec, path);
      if (dv) {
        return { ty: T_BOOL, allowed: dv.raw, validate(v, p) {
          if (typeof v !== 'boolean') badInput(p, `expected boolean, got ${JSON.stringify(v)}`);
          if (!dv.set.has(v)) notListed(v, p, dv.raw);
          return v;
        } };
      }
      return { ty: T_BOOL, validate(v, p) { if (typeof v !== 'boolean') badInput(p, `expected boolean, got ${JSON.stringify(v)}`); return v; } };
    }
    case 'date': {
      // Optional finite range: `min` and `max` are real YYYY-MM-DD dates (inclusive). With both, the input has a finite domain.
      const bound = (key) => {
        if (spec[key] === undefined) return undefined;
        const d = typeof spec[key] === 'string' ? parseDate(spec[key]) : null;
        if (d === null) badPolicy(path, `${key} must be a real YYYY-MM-DD date`, 'bounds');
        return d;
      };
      const lo = bound('min'), hi = bound('max');
      if (lo !== undefined && hi !== undefined && lo > hi) badPolicy(path, `min ${spec.min} is after max ${spec.max}`, 'bounds');
      const dv = declared('date', spec, path);
      if (dv) {
        return { ty: T_DATE, allowed: dv.raw, validate(v, p) {
          const d = parseDate(v);
          if (d === null) badInput(p, `expected a real date YYYY-MM-DD, got ${JSON.stringify(v)}`);
          if (lo !== undefined && d < lo) badInput(p, `${v} is before min ${spec.min}`);
          if (hi !== undefined && d > hi) badInput(p, `${v} is after max ${spec.max}`);
          if (!dv.set.has(d)) notListed(v, p, dv.raw);
          return d;
        } };
      }
      return { ty: T_DATE, validate(v, p) {
        const d = parseDate(v);
        if (d === null) badInput(p, `expected a real date YYYY-MM-DD, got ${JSON.stringify(v)}`);
        if (lo !== undefined && d < lo) badInput(p, `${v} is before min ${spec.min}`);
        if (hi !== undefined && d > hi) badInput(p, `${v} is after max ${spec.max}`);
        return d;
      } };
    }
    case 'enum': {
      const dv = declared('enum', spec, path);
      if (!dv || spec.values.some((x) => typeof x !== 'string')) badPolicy(path, 'enum needs a non-empty values array of strings');
      const values = [...dv.raw];
      const set = dv.set;
      return { ty: tStr(values), validate(v, p) {
        if (typeof v !== 'string' || !set.has(v)) badInput(p, `${JSON.stringify(v)} is not one of ${values.join(', ')}`);
        return v;
      } };
    }
    case 'list': {
      const maxItems = spec.maxItems ?? spec.max;
      if (!Number.isSafeInteger(maxItems) || maxItems < 0) badPolicy(path, 'list needs a non-negative integer maxItems', 'bounds');
      if (spec.values !== undefined) badPolicy(`${path}.values`, 'a list input cannot declare values; declare them on its item fields', 'unknown-field');
      const item = buildRecord(spec.items ?? spec.fields, `${path}.items`);
      return { ty: { t: 'list', item: item.ty, max: maxItems }, validate(v, p) {
        if (!Array.isArray(v)) badInput(p, 'expected an array');
        if (v.length > maxItems) badInput(p, `${v.length} items exceed maxItems ${maxItems}`);
        const out = new Array(v.length);
        for (let i = 0; i < v.length; i++) out[i] = item.validate(v[i], `${p}[${i}]`);
        return out;
      } };
    }
    default:
      return badPolicy(path, `unknown type ${JSON.stringify(spec.type)}; use integer, money, quantity, date, enum, boolean or list`);
  }
}

function buildRecord(items, path) {
  let fields = items;
  if (isObj(items) && items.type === 'record') fields = items.fields;
  else if (isObj(items) && items.type !== undefined && typeKind(items) !== undefined && !('fields' in items)) {
    badPolicy(path, 'list items must be records of scalar fields', 'shape');
  } else if (isObj(items) && isObj(items.fields) && items.type === undefined) fields = items.fields;
  if (!isObj(fields) || Object.keys(fields).length === 0) badPolicy(path, 'list items need at least one field');
  const names = Object.keys(fields);
  const built = names.map((n) => {
    if (!validName(n)) badPolicy(path, `bad field name ${JSON.stringify(n)}`);
    const b = buildSpec(fields[n], `${path}.${n}`);
    if (b.ty.t === 'list' || b.ty.t === 'record') badPolicy(`${path}.${n}`, 'nested lists are not supported');
    return b;
  });
  const known = new Set(names);
  const ty = { t: 'record', fields: names.map((name, i) => ({ name, type: built[i].ty })) };
  FIELD_VALIDATORS.set(ty, built.map((b) => b.validate));
  FIELD_DOMAINS.set(ty, built.map((b) => b.allowed));
  return { ty, validate(v, p) {
    if (!isObj(v)) badInput(p, 'expected an object');
    // Fast path: every declared field present and the key count matches, so there is no unknown key.
    let count = 0;
    for (const k in v) { if (Object.hasOwn(v, k)) count++; }
    if (count !== names.length) for (const k of Object.keys(v)) if (!known.has(k)) badInput(p, `unknown field "${k}"`);
    const out = new Array(names.length);
    for (let i = 0; i < names.length; i++) {
      if (!Object.hasOwn(v, names[i])) badInput(`${p}.${names[i]}`, 'missing field');
      out[i] = built[i].validate(v[names[i]], `${p}.${names[i]}`);
    }
    return out;
  } };
}
