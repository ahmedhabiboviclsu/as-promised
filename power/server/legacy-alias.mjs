// The scope engine seen in the book's own field order.
//
// finite/scope-fast.mjs numbers an assignment with the input fields sorted by name (last field fastest). The published
// teach_exception protocol numbers it in the full Cartesian book: the fields in the order the book declares them, the
// last declared field varying fastest. Both orders give the engine the same facts and the same scopes; only the
// numbering and the tie between equally good questions differ.
//
// The engine is not modified. It is handed the same book with its input fields renamed to aliases that sort in the
// declared order (`field_0`, `field_1`, ...), and everything it returns is renamed back, so its own search, bounds and
// checks decide every answer. Nothing here chooses a question or a scope.
import { isObject } from './errors.mjs';

const byCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const domainOf = (spec) => (Array.isArray(spec) ? spec : isObject(spec) && Array.isArray(spec.values) ? spec.values : []);
export const declaredOrder = (book) => Object.keys(book.inputs);
export const sortedOrder = (book) => Object.keys(book.inputs).sort(byCode);

/** The number of an assignment among the fields in `order` (last field fastest), or -1 when a value is not in its domain. */
export function indexOfFacts(book, order, facts) {
  let index = 0;
  for (const field of order) {
    const domain = domainOf(book.inputs[field]);
    const at = domain.indexOf(facts[field]);
    if (at < 0) return -1;
    index = index * domain.length + at;
  }
  return index;
}

/** The facts of assignment `index` among the fields in `order`, written in the book's declared field order. */
export function factsAtIndex(book, order, index) {
  const at = new Map();
  let rest = index;
  for (let i = order.length - 1; i >= 0; i--) {
    const domain = domainOf(book.inputs[order[i]]);
    at.set(order[i], domain[rest % domain.length]);
    rest = Math.floor(rest / domain.length);
  }
  return Object.fromEntries(declaredOrder(book).map((f) => [f, at.get(f)]));
}

/** `book` with its input fields renamed to aliases that sort in declared order, and the way back. */
function aliasing(book) {
  const fields = declaredOrder(book);
  const text = JSON.stringify(book);
  const width = String(Math.max(0, fields.length - 1)).length;
  const make = (prefix) => fields.map((_, i) => `${prefix}${String(i).padStart(width, '0')}`);
  let prefix = 'field_';
  let aliases = make(prefix);
  // An alias must appear nowhere in the book, so it cannot be mistaken for a derived fact, an outcome or a sentence.
  while (aliases.some((a) => text.includes(a))) {
    prefix += '_';
    aliases = make(prefix);
  }
  const to = new Map(fields.map((f, i) => [f, aliases[i]]));
  const from = new Map(fields.map((f, i) => [aliases[i], f]));
  const pattern = fields.length === 0 ? null : new RegExp(aliases.map(escapeRe).join('|'), 'g');
  const rename = (o) => (isObject(o) ? Object.fromEntries(Object.entries(o).map(([k, v]) => [to.get(k) ?? k, v])) : o);
  const back = (v) => {
    if (typeof v === 'string') return pattern ? v.replace(pattern, (m) => from.get(m)) : v;
    if (Array.isArray(v)) return v.map(back);
    if (isObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [back(k), back(x)]));
    return v;
  };
  const aliased = {
    ...book,
    inputs: rename(book.inputs),
    ...(Array.isArray(book.rules) ? { rules: book.rules.map((r) => (isObject(r) && isObject(r.when) ? { ...r, when: rename(r.when) } : r)) } : {}),
    ...(Array.isArray(book.precedents) ? { precedents: book.precedents.map((p) => (isObject(p) && isObject(p.facts) ? { ...p, facts: rename(p.facts) } : p)) } : {}),
  };
  return { aliased, rename, back };
}

/**
 * A prepared interview in the book's declared order. `S` is finite/scope-fast.mjs. `inspect(history, options)` takes
 * answers as { index, change } with the declared-order index and returns the engine's inspection with the book's own
 * field names. An error the engine raises is raised with the book's field names too.
 */
export function declaredInterview(S, { book, source }, { fix, preserve, expected }, incumbent, options) {
  const { aliased, rename, back } = aliasing(book);
  const unalias = (fn) => {
    try {
      return fn();
    } catch (e) {
      if (e && typeof e === 'object') {
        if (typeof e.message === 'string') e.message = back(e.message);
        for (const key of ['details', 'detail']) if (e[key] !== undefined) e[key] = back(e[key]);
      }
      throw e;
    }
  };
  const iv = unalias(() => S.prepareScopeInterview({ book: aliased, ...(source === undefined ? {} : { source }) }, { fix: rename(fix), preserve: rename(preserve), expected }, incumbent, options));
  return { inspect: (history, opts) => unalias(() => back(iv.inspect(history, opts))) };
}
