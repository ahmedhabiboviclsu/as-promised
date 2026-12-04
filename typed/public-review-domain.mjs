// Finite input domains for exhaustive review. Browser-safe.
//
// A case is one complete set of raw public facts. Values are the scalars the runtime accepts: booleans, enum
// strings, integers (money in minor units, quantity in scaled units), ISO dates and lists of records.
//   any scalar with `values`   exactly those values, in authored order (see public-domain.mjs). The list must be valid:
//                              nonempty, at most 4096 entries, distinct, well typed and inside any min/max. A malformed
//                              list is NOT_FINITE; a repeated entry is refused, never merged.
//   boolean            false, true
//   enum               the declared values, in declared order
//   integer/money/quantity  every integer from min to max inclusive (both required)
//   date               every day from min to max inclusive (both required)
//   list               every list of 0..maxItems records, shortest first; records repeat freely. Each record is
//                      the product of its scalar fields sorted by field name (first name varies slowest).
//                      maxItems 0 is the single empty list, whatever the item fields are.
// Independent inputs are enumerated in lexicographic order of their names (first name varies slowest), whatever order
// the policy declares them in, so the case order depends on the names and the domains only.
// Anything open (no bounds and no values, a list of open records) is NOT_FINITE. More than LIMITS.maxCombinations is
// TOO_MANY_COMBINATIONS; the size is computed before any value is built.
import { LIMITS, fail, inputList, isObj } from './public-review-model.mjs';
import { formatDate, parseDate } from './dates.mjs';
import { declaredValues, typeKind } from './public-domain.mjs';

const MAX = LIMITS.maxCombinations;
const INTLIKE = new Set(['integer', 'money', 'quantity']);
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const notFinite = (name, why) => fail('NOT_FINITE', `input ${name} has no finite domain: ${why}; use examples mode or declare bounds`, { input: name });
const tooMany = (name, n) => fail('TOO_MANY_COMBINATIONS', `input ${name} has ${n} values; exhaustive mode allows at most ${MAX} combinations`, { input: name, limit: MAX });

// -> { size, values() } for a scalar spec. values() returns a fresh array each call.
function scalarDomain(name, spec) {
  const kind = typeKind(spec);
  if (kind !== 'boolean' && kind !== 'enum' && kind !== 'date' && !INTLIKE.has(kind)) return notFinite(name, `type ${String(spec.type)}`);
  const listed = declaredValues(kind, spec, (why) => notFinite(name, `values: ${why}`));
  if (listed) {
    if (listed.raw.length > MAX) return tooMany(name, listed.raw.length);
    return { size: listed.raw.length, values: () => listed.raw.slice() };
  }
  if (kind === 'boolean') return { size: 2, values: () => [false, true] };
  if (kind === 'enum') return notFinite(name, 'enum has no values');
  if (kind === 'date') {
    const lo = typeof spec.min === 'string' ? parseDate(spec.min) : null, hi = typeof spec.max === 'string' ? parseDate(spec.max) : null;
    if (lo === null || hi === null) return notFinite(name, 'date needs real min and max dates (YYYY-MM-DD)');
    if (lo > hi) return notFinite(name, 'min is after max');
    const size = hi - lo + 1;
    if (size > MAX) return tooMany(name, size);
    return { size, values: () => Array.from({ length: size }, (_, i) => formatDate(lo + i)) };
  }
  if (!Number.isSafeInteger(spec.min) || !Number.isSafeInteger(spec.max)) return notFinite(name, `${spec.type} needs both min and max`);
  if (spec.min > spec.max) return notFinite(name, 'min is above max');
  const size = spec.max - spec.min + 1;
  if (size > MAX) return tooMany(name, size);
  return { size, values: () => Array.from({ length: size }, (_, i) => spec.min + i) };
}

// Same reading of `items` as the public schema: a record spec, a field map, or {fields}.
function recordFields(items) {
  if (isObj(items) && items.type === 'record') return items.fields;
  if (isObj(items) && isObj(items.fields) && items.type === undefined) return items.fields;
  return items;
}

function listDomain(name, spec) {
  const max = spec.maxItems ?? spec.max;
  if (!Number.isSafeInteger(max) || max < 0) return notFinite(name, 'list needs a non-negative maxItems');
  if (max === 0) return { size: 1, values: () => [[]] };
  const fields = recordFields(spec.items ?? spec.fields);
  if (!isObj(fields) || Object.keys(fields).length === 0) return notFinite(name, 'list items need scalar fields');
  // Fields are independent, so they are enumerated by name, not by declaration.
  const cols = Object.entries(fields).sort(([a], [b]) => byName(a, b)).map(([f, s]) => {
    if (!isObj(s)) return notFinite(`${name}.${f}`, 'field spec must be an object');
    if (s.type === 'list' || s.type === 'record') return notFinite(`${name}.${f}`, 'nested lists are not supported');
    return { f, d: scalarDomain(`${name}.${f}`, s) };
  });
  let m = 1;
  for (const c of cols) { m *= c.d.size; if (m > MAX) return tooMany(name, `more than ${MAX} item shapes in`); }
  let size = 1, term = 1;
  for (let k = 1; k <= max; k++) { term *= m; size += term; if (size > MAX) return tooMany(name, `more than ${MAX}`); }
  return {
    size,
    values: () => {
      const colValues = cols.map((c) => c.d.values());
      const records = [];
      const idx = new Array(cols.length).fill(0);
      for (let n = 0; n < m; n++) {
        const r = {};
        cols.forEach((c, i) => { r[c.f] = colValues[i][idx[i]]; });
        records.push(r);
        for (let i = cols.length - 1; i >= 0; i--) { if (++idx[i] < colValues[i].length) break; idx[i] = 0; }
      }
      const out = [[]];
      let level = [[]];
      for (let k = 1; k <= max; k++) {
        const next = [];
        for (const prefix of level) for (const r of records) next.push([...prefix, r]);
        out.push(...next);
        level = next;
      }
      return out;
    },
  };
}

const domainOf = (name, spec) => (spec.type === 'list' ? listDomain(name, spec) : scalarDomain(name, spec));

// Inputs by lexicographic name: the enumeration order of independent fields.
const sortedInputs = (policy) => inputList(policy).sort((a, b) => byName(a.name, b.name));

// Number of cases an exhaustive review of this policy evaluates from its domains (throws like enumerateDomains).
export function domainSize(policy) {
  let product = 1;
  for (const { name, spec } of sortedInputs(policy)) {
    product *= domainOf(name, spec).size;
    if (product > MAX) fail('TOO_MANY_COMBINATIONS', `exhaustive mode needs more than ${MAX} combinations`, { limit: MAX });
  }
  return product;
}

// Every combination, input names in lexicographic order (first name varies slowest). Fresh arrays and objects on every call.
export function enumerateDomains(policy) {
  const doms = sortedInputs(policy).map(({ name, spec }) => ({ name, d: domainOf(name, spec) }));
  let product = 1;
  for (const c of doms) {
    product *= c.d.size;
    if (product > MAX) fail('TOO_MANY_COMBINATIONS', `exhaustive mode needs more than ${MAX} combinations`, { limit: MAX });
  }
  const cols = doms.map((c) => c.d.values());
  const rows = [];
  const idx = new Array(doms.length).fill(0);
  for (let n = 0; n < product; n++) {
    const facts = {};
    doms.forEach((c, i) => { facts[c.name] = structuredClone(cols[i][idx[i]]); });
    rows.push(facts);
    for (let i = doms.length - 1; i >= 0; i--) { if (++idx[i] < cols[i].length) break; idx[i] = 0; }
  }
  return rows;
}
