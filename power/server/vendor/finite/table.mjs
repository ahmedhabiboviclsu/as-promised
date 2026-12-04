// Pure authoring operations on a finite table. Each function returns a new table.
// Rows are authored as drafts. Only approveRow (a named human) makes one live.
// Row order never affects behaviour: priority is the explicit `overrides` list.

import { FiniteError } from './errors.mjs';
import { overrideTarget } from './validate.mjs';
import { hashOf } from './hash.mjs';

export const TABLE_FORMAT = 'finite-table/1';
const isScalar = (v) => ['string', 'number', 'boolean'].includes(typeof v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const clone = (v) => structuredClone(v);
const nonEmpty = (s) => typeof s === 'string' && s.trim() !== '';

export function createBlankTable(name = 'untitled') {
  return { format: TABLE_FORMAT, name, fields: {}, derived: {}, outcomes: [], rows: [], precedents: [] };
}

function checkValues(name, values) {
  if (!Array.isArray(values) || values.length === 0 || !values.every(isScalar)) {
    throw new FiniteError('bad-domain', `"${name}" needs a non-empty list of string, number or yes/no values.`);
  }
  const seen = new Set(values.map((v) => JSON.stringify(v)));
  if (seen.size !== values.length) throw new FiniteError('duplicate-value', `"${name}" lists a value twice.`);
}
const nameTaken = (t, n) => has(t.fields, n) || has(t.derived, n);

export function addField(table, name, values, meta = {}) {
  if (!nonEmpty(name)) throw new FiniteError('empty-name', 'A field needs a name.');
  if (nameTaken(table, name)) throw new FiniteError('duplicate-field', `"${name}" already exists.`);
  checkValues(name, values);
  const t = clone(table);
  t.fields[name] = { values: [...values] };
  for (const k of ['prompt', 'reason', 'source']) if (meta[k] !== undefined) t.fields[name][k] = String(meta[k]);
  return t;
}

/** Edit a field's prompt, reason, source or (when no row or precedent uses a removed value) its values. */
export function updateField(table, name, patch) {
  if (!has(table.fields, name)) throw new FiniteError('unknown-field', `No field "${name}".`);
  const t = clone(table);
  const f = t.fields[name];
  if (patch.values !== undefined) {
    checkValues(name, patch.values);
    for (const v of f.values.filter((x) => !patch.values.includes(x))) {
      const row = t.rows.find((r) => r.when && r.when[name] === v);
      const pre = t.precedents.find((p) => p.facts[name] === v);
      if (row || pre) {
        throw new FiniteError('value-in-use', `Cannot drop ${name} = ${JSON.stringify(v)}: ${row ? `row "${row.id}"` : `precedent "${pre.id}"`} uses it.`);
      }
    }
    f.values = [...patch.values];
  }
  for (const k of ['prompt', 'reason', 'source']) if (patch[k] !== undefined) f[k] = String(patch[k]);
  return t;
}

export function removeField(table, name) {
  if (!has(table.fields, name)) throw new FiniteError('unknown-field', `No field "${name}".`);
  const row = table.rows.find((r) => r.when && has(r.when, name));
  if (row) throw new FiniteError('field-in-use', `Row "${row.id}" tests "${name}".`);
  if (table.precedents.length) throw new FiniteError('field-in-use', `Saved precedents record "${name}"; precedents are never rewritten.`);
  const t = clone(table);
  delete t.fields[name];
  return t;
}

export function addDerived(table, name, values) {
  if (!nonEmpty(name)) throw new FiniteError('empty-name', 'A derived fact needs a name.');
  if (nameTaken(table, name)) throw new FiniteError('duplicate-field', `"${name}" already exists.`);
  checkValues(name, values);
  const t = clone(table);
  t.derived[name] = { values: [...values] };
  return t;
}

export function addOutcome(table, outcome) {
  if (!nonEmpty(outcome)) throw new FiniteError('bad-outcome', 'An outcome must be a non-empty string.');
  if (table.outcomes.includes(outcome)) throw new FiniteError('duplicate-outcome', `Outcome "${outcome}" already exists.`);
  const t = clone(table);
  t.outcomes.push(outcome);
  return t;
}

function nextId(table, prefix) {
  const used = new Set(table.rows.map((r) => r.id));
  let n = 1;
  while (used.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}
export const nextRowId = (table, prefix = 'R') => nextId(table, prefix);

const normOverride = (o) => (typeof o === 'string' ? { target: o, approvedBy: null } : { target: o.target, approvedBy: o.approvedBy || null });

/** Add a draft row. `row` = { id?, when, effect, source, overrides? }. */
export function addRow(table, row) {
  const id = row.id ?? nextId(table, 'R');
  if (table.rows.some((r) => r.id === id)) throw new FiniteError('duplicate-row', `Row id "${id}" already exists.`);
  const t = clone(table);
  t.rows.push({
    id,
    when: clone(row.when ?? {}),
    effect: clone(row.effect),
    source: row.source ?? '',
    overrides: (row.overrides ?? []).map(normOverride),
    status: 'draft',
    approvedBy: null,
  });
  return t;
}

const LOGIC = ['when', 'effect', 'overrides'];
/** Patch a row. Changing logic returns an approved row to draft: a human must approve it again. */
export function updateRow(table, id, patch) {
  const i = table.rows.findIndex((r) => r.id === id);
  if (i < 0) throw new FiniteError('unknown-row', `No row "${id}".`);
  const t = clone(table);
  const r = t.rows[i];
  for (const k of LOGIC) if (patch[k] !== undefined) r[k] = k === 'overrides' ? patch[k].map(normOverride) : clone(patch[k]);
  if (patch.source !== undefined) {
    r.source = String(patch.source);
    delete r.confirmed;
  }
  if (LOGIC.some((k) => patch[k] !== undefined) && r.status === 'approved') {
    r.status = 'draft';
    r.approvedBy = null;
  }
  return t;
}

export function removeRow(table, id) {
  if (!table.rows.some((r) => r.id === id)) throw new FiniteError('unknown-row', `No row "${id}".`);
  const by = table.rows.filter((r) => (r.overrides ?? []).some((o) => overrideTarget(o) === id));
  if (by.length) throw new FiniteError('row-in-use', `Row "${by[0].id}" overrides "${id}". Remove that priority first.`, { rows: by.map((r) => r.id) });
  const t = clone(table);
  t.rows = t.rows.filter((r) => r.id !== id);
  return t;
}

/** A named human makes a draft row live. The row must pass validation first (checked by the caller via validateTable). */
export function approveRow(table, id, { approvedBy } = {}) {
  if (!nonEmpty(approvedBy)) throw new FiniteError('needs-approver', 'Approving a row needs the name of the person approving.');
  const i = table.rows.findIndex((r) => r.id === id);
  if (i < 0) throw new FiniteError('unknown-row', `No row "${id}".`);
  if (!nonEmpty(table.rows[i].source)) throw new FiniteError('missing-source', `Row "${id}" needs a source statement before approval.`);
  const t = clone(table);
  t.rows[i].status = 'approved';
  t.rows[i].approvedBy = approvedBy;
  return t;
}

/** Record that `winner` takes priority over `loser`. Needs a named human; refuses a cycle. */
export function setPriority(table, winner, loser, { approvedBy } = {}) {
  if (!nonEmpty(approvedBy)) throw new FiniteError('needs-approver', 'A priority needs the name of the person approving it.');
  const ids = new Set(table.rows.map((r) => r.id));
  if (!ids.has(winner) || !ids.has(loser)) throw new FiniteError('unknown-row', 'Both rows must exist.');
  if (winner === loser) throw new FiniteError('self-override', 'A row cannot take priority over itself.');
  const reach = (from, goal, seen = new Set()) => {
    if (from === goal) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    const r = table.rows.find((x) => x.id === from);
    return (r.overrides ?? []).some((o) => reach(overrideTarget(o), goal, seen));
  };
  if (reach(loser, winner)) throw new FiniteError('override-cycle', `"${loser}" already takes priority over "${winner}" (directly or through others).`);
  const t = clone(table);
  const r = t.rows.find((x) => x.id === winner);
  r.overrides = (r.overrides ?? []).filter((o) => overrideTarget(o) !== loser).map(normOverride);
  r.overrides.push({ target: loser, approvedBy });
  return t;
}

export function clearPriority(table, winner, loser) {
  const t = clone(table);
  const r = t.rows.find((x) => x.id === winner);
  if (!r) throw new FiniteError('unknown-row', `No row "${winner}".`);
  r.overrides = (r.overrides ?? []).filter((o) => overrideTarget(o) !== loser);
  return t;
}

/** Reorder rows for display. Never changes any outcome. */
export function reorderRows(table, order) {
  const ids = table.rows.map((r) => r.id);
  if (order.length !== ids.length || !ids.every((i) => order.includes(i))) {
    throw new FiniteError('bad-order', 'The new order must list every row exactly once.');
  }
  const t = clone(table);
  t.rows = order.map((id) => t.rows.find((r) => r.id === id));
  return t;
}

/** Save an owner-approved precedent. The expected outcome is never defaulted: the owner must supply it. */
export function savePrecedent(table, { id, facts, expected, approvedBy, source } = {}) {
  if (expected === undefined || expected === null || expected === '') {
    throw new FiniteError('needs-expected', 'Say what outcome you intend for these facts before saving them as a precedent.');
  }
  if (!nonEmpty(approvedBy)) throw new FiniteError('needs-approver', 'A precedent needs the name of the person who approved it.');
  if (!table.outcomes.includes(expected)) throw new FiniteError('unknown-outcome', `"${expected}" is not a declared outcome.`);
  for (const n of Object.keys(table.fields)) {
    if (!has(facts ?? {}, n)) throw new FiniteError('incomplete-facts', `A precedent needs a value for "${n}".`, { field: n });
    if (!table.fields[n].values.includes(facts[n])) throw new FiniteError('value-out-of-domain', `${n} = ${JSON.stringify(facts[n])} is not allowed.`, { field: n });
  }
  for (const k of Object.keys(facts)) if (!has(table.fields, k)) throw new FiniteError('unknown-field', `Unknown field "${k}".`, { field: k });
  const same = table.precedents.find((p) => sameFacts(p.facts, facts, table));
  if (same) {
    if (same.expected === expected) return table;
    throw new FiniteError('precedent-conflict', `Precedent "${same.id}" already promises ${same.expected} for these facts. Ask the owner before saving a different outcome.`, { precedent: same.id });
  }
  const pid = id ?? (() => { const used = new Set(table.precedents.map((p) => p.id)); let n = 1; while (used.has(`P${n}`)) n++; return `P${n}`; })();
  if (table.precedents.some((p) => p.id === pid)) throw new FiniteError('duplicate-precedent', `Precedent id "${pid}" already exists.`);
  const t = clone(table);
  t.precedents.push({ id: pid, facts: clone(facts), expected, approvedBy, ...(source ? { source } : {}) });
  return t;
}
export const sameFacts = (a, b, table) => Object.keys(table.fields).every((n) => a[n] === b[n]);

/** Apply a UI operation record { type, ...args } to a table. */
export function edit(table, op) {
  switch (op.type) {
    case 'addField': return addField(table, op.name, op.values, op);
    case 'updateField': return updateField(table, op.name, op);
    case 'removeField': return removeField(table, op.name);
    case 'addDerived': return addDerived(table, op.name, op.values);
    case 'addOutcome': return addOutcome(table, op.outcome);
    case 'addRow': return addRow(table, op.row);
    case 'updateRow': return updateRow(table, op.id, op.patch);
    case 'removeRow': return removeRow(table, op.id);
    case 'approveRow': return approveRow(table, op.id, op);
    case 'setPriority': return setPriority(table, op.winner, op.loser, op);
    case 'clearPriority': return clearPriority(table, op.winner, op.loser);
    case 'reorderRows': return reorderRows(table, op.order);
    case 'savePrecedent': return savePrecedent(table, op);
    default: throw new FiniteError('unknown-op', `Unknown edit "${op.type}".`);
  }
}

/** Order-independent form used for fingerprints: rows and precedents sorted by id. */
export function canonicalTable(table) {
  const t = clone(table);
  t.rows = [...t.rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((r) => ({
    ...r,
    overrides: (r.overrides ?? []).map(normOverride).sort((a, b) => (a.target < b.target ? -1 : 1)),
  }));
  t.precedents = [...(t.precedents ?? [])].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return t;
}
export const policyId = (table) => hashOf(canonicalTable(table));

// ---- Interchange -----------------------------------------------------------

/**
 * Export to the policy document shape: book.rules[].effect is {decide} or {set, value}.
 * `source` is a readable listing of the same statements.
 */
export function exportPolicyDocument(table) {
  const c = canonicalTable(table);
  const book = {
    name: c.name,
    inputs: Object.fromEntries(Object.entries(c.fields).map(([k, f]) => [k, [...f.values]])),
    derived: Object.fromEntries(Object.entries(c.derived).map(([k, f]) => [k, [...f.values]])),
    outcomes: [...c.outcomes],
    rules: c.rows.map((r) => ({
      id: r.id, source: r.source, when: clone(r.when), effect: clone(r.effect),
      overrides: r.overrides.map((o) => o.target), status: r.status,
    })),
    precedents: c.precedents.map((p) => ({ id: p.id, facts: clone(p.facts), expected: p.expected })),
  };
  const source = `# ${c.name}\n\n${c.rows.map((r) => `${r.id}. ${r.source}`).join('\n\n')}\n`;
  return { book, source };
}

/** Import a policy document (effect {decide}/{set,value} or legacy then {decide}/{derive}). Domains of derived facts and outcomes are inferred when absent. */
export function importPolicyDocument(doc) {
  const book = doc?.book ?? doc;
  if (!book || typeof book !== 'object' || typeof book.inputs !== 'object') throw new FiniteError('bad-document', 'Document has no `book.inputs`.');
  const t = createBlankTable(book.name ?? 'imported');
  for (const [k, v] of Object.entries(book.inputs)) t.fields[k] = { values: [...v] };
  const derivedVals = new Map();
  const outcomes = new Set(book.outcomes ?? []);
  const rows = (book.rules ?? []).map((r) => {
    let effect = r.effect;
    if (!effect && r.then) {
      if ('decide' in r.then) effect = { decide: r.then.decide };
      else {
        const [[f, v]] = Object.entries(r.then.derive ?? {});
        if (Object.keys(r.then.derive).length > 1) throw new FiniteError('unsupported', `Rule "${r.id}" derives several facts; split it into one row per fact.`);
        effect = { set: f, value: v };
      }
    }
    if (effect && 'decide' in effect) outcomes.add(effect.decide);
    if (effect && 'set' in effect) {
      if (!derivedVals.has(effect.set)) derivedVals.set(effect.set, new Set());
      derivedVals.get(effect.set).add(effect.value);
    }
    return { id: r.id, when: clone(r.when ?? {}), effect, source: r.source ?? '', overrides: (r.overrides ?? []).map(normOverride), status: r.status ?? 'draft', approvedBy: r.approvedBy ?? null };
  });
  const declared = Array.isArray(book.derived) ? Object.fromEntries(book.derived.map((n) => [n, undefined])) : (book.derived ?? {});
  for (const [name, spec] of Object.entries(declared)) {
    const vals = Array.isArray(spec) ? spec : spec?.values;
    const set = derivedVals.get(name) ?? new Set();
    for (const r of rows) if (name in r.when) set.add(r.when[name]);
    derivedVals.set(name, new Set([...(vals ?? []), ...set]));
  }
  for (const [k, vs] of derivedVals) t.derived[k] = { values: [...vs] };
  for (const p of book.precedents ?? []) outcomes.add(p.expected);
  t.outcomes = [...outcomes];
  t.rows = rows;
  t.precedents = (book.precedents ?? []).map((p) => ({ id: p.id, facts: clone(p.facts), expected: p.expected, approvedBy: p.approvedBy ?? null }));
  return t;
}
