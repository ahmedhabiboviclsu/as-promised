// Source and resource differences between two public policies, and which evaluated cases touch them.
// Browser-safe.
import { deepEqual, isObj, namedResources, stepList } from './public-review-model.mjs';

const textOf = (s) => (s && typeof s.source === 'string' ? s.source : null);

// Textual wording changes only: { id, before: <old source string | null>, after: <new source string | null> }.
// A step whose expression changed but whose source string did not is not a source change. A removed step has
// after null, an added step before null. Order: ascending clause identifier (code-unit order), the one public order every
// new receipt uses, whatever the declaration order or the clause names. `legacy` is the order receipts sealed before that
// rule carry: the steps of the before policy first, then added steps in after order. Replay reads it only as a whole report.
export function sourceChanges(before, after, order = 'canonical') {
  const bs = new Map(stepList(before).map((s) => [s.id, s]));
  const as = new Map(stepList(after).map((s) => [s.id, s]));
  const out = [];
  for (const [id, s] of bs) {
    const a = as.get(id);
    const b = textOf(s), n = a ? textOf(a) : null;
    if (b !== n) out.push({ id, before: b, after: n });
  }
  for (const [id, a] of as) if (!bs.has(id) && textOf(a) !== null) out.push({ id, before: null, after: textOf(a) });
  if (order === 'legacy') return out;
  return out.sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
}

// Ids of every step that differs in wording or expression, was added or was removed (used for case coverage).
export function editedSteps(before, after) {
  const bs = new Map(stepList(before).map((s) => [s.id, s]));
  const as = new Map(stepList(after).map((s) => [s.id, s]));
  const out = [];
  for (const [id, s] of bs) { const a = as.get(id); if (!a || !deepEqual(s.source, a.source) || !deepEqual(s.expr, a.expr)) out.push(id); }
  for (const id of as.keys()) if (!bs.has(id)) out.push(id);
  return out;
}

const labelOf = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : null);
const versionsOf = (c) => (isObj(c) && Array.isArray(c.versions) ? c.versions : isObj(c) ? [c] : []);

// A table's version is its `version`; a calendar's is its `version`, or its version labels joined by "," when it
// is a list of versions.
export function resourceVersion(kind, r) {
  if (!isObj(r)) return null;
  const own = labelOf(r.version);
  if (own !== null || kind === 'table') return own;
  const labels = versionsOf(r).map((v) => labelOf(v?.version)).filter((x) => x !== null);
  return labels.length ? labels.join(',') : null;
}

const rowIdent = (table, r, i) => (isObj(r) && typeof r.id === 'string' ? r.id : isObj(r) && typeof r.name === 'string' ? r.name : `${table}[${i}]`);
const rowRuntimeId = (table, r, i) => (isObj(r) && typeof r.id === 'string' ? r.id : `${table}[${i}]`);
const rowsOf = (t) => (isObj(t) && Array.isArray(t.rows) ? t.rows : []);

// Names of the rows of a table that differ between two revisions (changed, removed or added), by row id (or
// name), in before order and then after order. A row that keeps its value but changes bounds, key or wording counts.
function changedRows(name, b, a) {
  const br = new Map(), ar = new Map();
  rowsOf(b).forEach((r, i) => br.set(rowIdent(name, r, i), r));
  rowsOf(a).forEach((r, i) => ar.set(rowIdent(name, r, i), r));
  const out = [];
  for (const [id, r] of br) if (!ar.has(id) || !deepEqual(r, ar.get(id))) out.push(id);
  for (const id of ar.keys()) if (!br.has(id)) out.push(id);
  return out;
}

// One entry per table or calendar that differs:
//   { kind: 'table' | 'calendar', id, before: <version | null>, after: <version | null>, changedRows: [row names] }
// A calendar has no rows, so its changedRows is []. Tables then calendars, each in before order then added.
export function resourceChanges(before, after) {
  const out = [];
  for (const [key, kind] of [['tables', 'table'], ['calendars', 'calendar']]) {
    const bm = namedResources(before, key, kind), am = namedResources(after, key, kind);
    for (const id of [...bm.keys(), ...[...am.keys()].filter((k) => !bm.has(k))]) {
      const b = bm.get(id), a = am.get(id);
      const entry = { kind, id, before: b ? resourceVersion(kind, b) : null, after: a ? resourceVersion(kind, a) : null, changedRows: kind === 'table' ? changedRows(id, b, a) : [] };
      const differs = !b || !a || !deepEqual(b, a);
      if (differs) out.push(entry);
    }
  }
  return out;
}

// ---- coverage ------------------------------------------------------------------------------------

const resourcesIn = (ev) => (ev ? ev.trace.flatMap((t) => (Array.isArray(t.resources) ? t.resources : [])).filter(isObj) : []);

export const touchesStep = (id, pair) => pair.some((ev) => ev && ev.trace.some((t) => t.id === id));

// Does this evaluated pair read the table or calendar? Resource records name their `table` or `calendar`.
export function touchesResource(entry, pair) {
  for (const r of pair.flatMap(resourcesIn)) {
    if (entry.kind === 'table' && typeof r.table === 'string' && r.table === entry.id) return true;
    if (entry.kind === 'calendar' && typeof r.calendar === 'string' && r.calendar === entry.id) return true;
  }
  return false;
}

// Does this pair read one row of a table (by runtime row id)?
export function touchesRow(table, rowIds, pair) {
  for (const r of pair.flatMap(resourcesIn)) if (r.table === table && isObj(r.row) && rowIds.has(r.row.id)) return true;
  return false;
}

// Runtime row ids behind a changed row name, from either revision.
export function rowRuntimeIds(table, name, b, a) {
  const ids = new Set();
  for (const t of [b, a]) rowsOf(t).forEach((r, i) => { if (rowIdent(table, r, i) === name) ids.add(rowRuntimeId(table, r, i)); });
  return ids;
}
