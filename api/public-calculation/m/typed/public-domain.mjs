// Declared value lists for the public scalar types. Browser-safe (no node imports).
//
// An owner may restrict an integer, money, quantity, date, boolean or enum input (or a list item field) to an explicit
// list: `{ "type": "date", "values": ["2026-01-02", "2026-01-14"] }`. The list is the whole domain. It is checked once,
// when the policy is prepared, and then used two ways:
//   * validation: a compile-time Set of internal values (integers, day numbers, booleans, strings) answers
//     "is this input allowed?" in O(1). A type without `values` has no Set and keeps the lean range-only path.
//   * enumeration: the authored list, in authored order, is the domain for exhaustive review and consultation.
//
// A valid list is an actual array of 1..MAX_DECLARED_VALUES distinct entries, each well typed for the kind (safe integer,
// real YYYY-MM-DD date, boolean, string) and inside any declared min/max. Duplicates are refused, never merged: a list
// that says the same value twice is a mistake the owner should see. Order is kept as written.
import { parseDate } from './dates.mjs';

export const MAX_DECLARED_VALUES = 4096;

const KINDS = { integer: 'integer', int: 'integer', money: 'money', quantity: 'quantity', boolean: 'boolean', bool: 'boolean', date: 'date', enum: 'enum', list: 'list', record: 'record' };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export const typeKind = (spec) => (isObj(spec) && typeof spec.type === 'string' && Object.hasOwn(KINDS, spec.type) ? KINDS[spec.type] : undefined);
export const SCALAR_KINDS = Object.freeze(['integer', 'money', 'quantity', 'date', 'boolean', 'enum']);

const WHAT = { integer: 'safe integers', money: 'safe integers of minor units', quantity: 'safe integers of scaled units', date: 'real YYYY-MM-DD dates', boolean: 'booleans', enum: 'strings' };

// Parses spec.values for a scalar of the given kind. `reject(message, kind)` must throw.
// -> undefined when no list is declared, else { raw, internal, set }:
//      raw       frozen public values in authored order (dates as 'YYYY-MM-DD'), never shared with the caller's policy
//      internal  the same values as the runtime holds them (day numbers for dates), authored order
//      set       Set of the internal values
export function declaredValues(kind, spec, reject) {
  const list = spec.values;
  if (list === undefined) return undefined;
  if (!Array.isArray(list)) return reject(`values must be an array of ${WHAT[kind]}`, 'type');
  if (list.length === 0) return reject('values must not be empty; an owner list needs at least one value', 'bounds');
  if (list.length > MAX_DECLARED_VALUES) return reject(`values has ${list.length} entries; at most ${MAX_DECLARED_VALUES} are allowed`, 'bounds');
  let lo; let hi; let loText; let hiText;
  if (kind === 'date') {
    if (spec.min !== undefined) { lo = typeof spec.min === 'string' ? parseDate(spec.min) : null; loText = spec.min; }
    if (spec.max !== undefined) { hi = typeof spec.max === 'string' ? parseDate(spec.max) : null; hiText = spec.max; }
    if (lo === null || hi === null) return reject('min and max must be real YYYY-MM-DD dates', 'bounds');
  } else if (kind === 'integer' || kind === 'money' || kind === 'quantity') {
    if (spec.min !== undefined) { lo = spec.min; loText = String(lo); }
    if (spec.max !== undefined) { hi = spec.max; hiText = String(hi); }
    if ((lo !== undefined && !Number.isSafeInteger(lo)) || (hi !== undefined && !Number.isSafeInteger(hi))) return reject('min and max must be safe integers', 'bounds');
  }
  const raw = new Array(list.length);
  const internal = new Array(list.length);
  const set = new Set();
  for (let i = 0; i < list.length; i++) {
    const v = Object.hasOwn(list, i) ? list[i] : undefined;
    let x;
    switch (kind) {
      case 'date': x = typeof v === 'string' ? parseDate(v) : null; break;
      case 'boolean': x = typeof v === 'boolean' ? v : null; break;
      case 'enum': x = typeof v === 'string' ? v : null; break;
      default: x = typeof v === 'number' && Number.isSafeInteger(v) ? v : null;
    }
    if (x === null) return reject(`values[${i}] is ${JSON.stringify(v) ?? 'missing'}, but values must be ${WHAT[kind]}`, 'type');
    if (lo !== undefined && x < lo) return reject(`values[${i}] ${JSON.stringify(v)} is ${kind === 'date' ? 'before' : 'below'} min ${loText}`, 'bounds');
    if (hi !== undefined && x > hi) return reject(`values[${i}] ${JSON.stringify(v)} is ${kind === 'date' ? 'after' : 'above'} max ${hiText}`, 'bounds');
    if (set.has(x)) return reject(`values[${i}] ${JSON.stringify(v)} repeats an earlier entry; list each value once`, 'duplicate');
    set.add(x);
    internal[i] = x;
    raw[i] = v; // a date that parsed is already in its canonical YYYY-MM-DD spelling, which formatDate would only rebuild
  }
  return { raw: Object.freeze(raw), internal: Object.freeze(internal), set };
}

// Message for a valid-in-type input that is not on the owner's list.
export function unlistedMessage(v, raw) {
  const shown = raw.length <= 8 ? raw.map((x) => JSON.stringify(x)).join(', ') : `${raw.slice(0, 8).map((x) => JSON.stringify(x)).join(', ')}, ... (${raw.length} values)`;
  return `${JSON.stringify(v)} is not one of the allowed values ${shown}`;
}
