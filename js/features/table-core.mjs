// Pure helpers for the table panel. No DOM. Every decision (what a table gives, which rules fit,
// what a change does) is delegated to the finite engine passed in as `eng`.
import { humanize } from '../lib/format.mjs';

export const STORE_KEY = 'loom.finite.workspace.v1';
export const MAX_NAME = 120;

/** Choices typed by the owner: one per line, or separated by commas or semicolons. Exact text, trimmed, no duplicates. */
export function splitChoices(text) {
  const out = [];
  for (const part of String(text ?? '').split(/[\n,;]+/)) {
    const v = part.trim();
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

export const say = (v) => humanize(v);
export const fieldNames = (table) => Object.keys(table.fields);
export const isBlank = (table) => Object.keys(table.fields).length === 0 && table.outcomes.length === 0 && table.rows.length === 0 && table.precedents.length === 0;
export const clean = (s) => String(s ?? '').trim();

export function factsText(table, facts) {
  const names = fieldNames(table).filter((n) => facts && facts[n] !== undefined);
  const extra = Object.keys(facts ?? {}).filter((n) => !names.includes(n)).sort();
  return [...names, ...extra].map((n) => `${n} is ${say(facts[n])}`).join(', ') || 'no facts';
}

export function whenText(table, when) {
  const names = fieldNames(table);
  const keys = Object.keys(when ?? {}).sort((a, b) => (names.indexOf(a) < 0 ? 99 : names.indexOf(a)) - (names.indexOf(b) < 0 ? 99 : names.indexOf(b)));
  return keys.length ? keys.map((k) => `${k} is ${say(when[k])}`).join(' and ') : 'always (a default for every case)';
}

export const effectText = (effect) => ('decide' in effect ? `the outcome is ${say(effect.decide)}` : `${effect.set} becomes ${say(effect.value)}`);

/** Plain description of a row's approval state. */
export function rowBadge(row) {
  if (row.status === 'draft') return { kind: 'draft', text: 'Draft, not live' };
  if (row.approvedBy) return { kind: 'ok', text: `Approved by ${row.approvedBy}` };
  return { kind: 'warn', text: 'Approved, no approver recorded' };
}

export function friendly(e) {
  if (e && e.name === 'FiniteError') return e.message;
  if (e instanceof Error) return e.message;
  return String(e);
}

/** What the table gives right now for a full set of facts. */
export function resultOf(eng, table, facts) {
  const c = eng.compile(table);
  const r = eng.evaluate(c, facts);
  if (r.kind === 'decided') return { kind: 'decided', outcome: r.outcome, deciding: r.deciding.map((id) => ({ id, source: c.rowById.get(id).source })) };
  return { kind: r.kind, deciding: r.deciding.map((id) => ({ id, source: c.rowById.get(id).source })) };
}
export const resultText = (r) => (r.kind === 'decided' ? say(r.outcome) : r.kind === 'conflict' ? 'conflict (rows disagree)' : 'no decision (gap)');

export const diagnosticErrors = (eng, table) => eng.validateTable(table).filter((d) => d.severity === 'error');

// ---- Workspace --------------------------------------------------------------

export function blankWorkspace(eng) {
  return {
    title: 'My table',
    table: eng.createBlankTable('My table'),
    approver: '',
    known: {},
    fix: { facts: {}, expected: '' },
    protect: { facts: {}, expected: '' },
    session: null,
    accepted: null,
    exhibit: null,
  };
}

/** Build a workspace from an engine exhibit. Approvals recorded in the exhibit are kept exactly as they are. */
export function workspaceFromExhibit(eng, ex) {
  const errors = diagnosticErrors(eng, ex.table);
  if (errors.length) throw new Error(`The example has errors: ${errors[0].message}`);
  const ws = blankWorkspace(eng);
  ws.title = ex.title;
  ws.table = structuredClone(ex.table);
  ws.fix = { facts: { ...ex.scenario.repair.facts }, expected: ex.scenario.repair.expected };
  ws.protect = { facts: { ...ex.scenario.protect.facts }, expected: ex.scenario.protect.expected };
  ws.exhibit = ex.title;
  return ws;
}

const PERSISTED = ['title', 'table', 'approver', 'known', 'fix', 'protect', 'exhibit'];

export function saveDraft(storage, ws) {
  try {
    storage?.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(PERSISTED.map((k) => [k, ws[k]]))));
  } catch { /* storage unavailable or full: the owner can still save files */ }
}

export function loadDraft(eng, storage) {
  try {
    const raw = JSON.parse(storage?.getItem(STORE_KEY) ?? 'null');
    if (!raw || typeof raw !== 'object' || !raw.table) return null;
    if (diagnosticErrors(eng, raw.table).length) return null;
    return { ...blankWorkspace(eng), ...Object.fromEntries(PERSISTED.filter((k) => raw[k] !== undefined).map((k) => [k, raw[k]])) };
  } catch {
    return null;
  }
}

export function clearDraft(storage) {
  try { storage?.removeItem(STORE_KEY); } catch { /* ignore */ }
}

// ---- Analysis ---------------------------------------------------------------

/** Run the engine's analysis, or say why it cannot run. Never samples: the engine refuses beyond its bound. */
export function safeAnalyze(eng, table) {
  if (fieldNames(table).length === 0) return { ok: false, reason: 'Add at least one field with its choices first.' };
  if (table.outcomes.length === 0) return { ok: false, reason: 'Add at least one outcome first.' };
  try {
    return { ok: true, analysis: eng.analyze(table) };
  } catch (e) {
    return { ok: false, reason: friendly(e), code: e?.code };
  }
}

export const OVERLAP_TEXT = {
  'resolved-by-priority': 'Both apply to the same cases. One has priority, so there is no clash.',
  redundant: 'Both apply to the same cases and say the same thing.',
  conflicting: 'Both apply to the same cases, disagree, and neither has priority.',
};

// ---- Teaching (repair) -------------------------------------------------------

export const caseComplete = (table, c) => fieldNames(table).every((n) => c.facts[n] !== undefined && c.facts[n] !== '') && c.expected !== '' && table.outcomes.includes(c.expected);

export function startRepair(eng, ws) {
  if (!caseComplete(ws.table, ws.fix)) throw new Error('Choose a value for every field and an expected outcome for the case to fix.');
  if (!caseComplete(ws.table, ws.protect)) throw new Error('Choose a value for every field and an expected outcome for the case to protect.');
  return eng.startTeaching(ws.table, {
    repair: { facts: { ...ws.fix.facts }, expected: ws.fix.expected },
    protect: { facts: { ...ws.protect.facts }, expected: ws.protect.expected },
  });
}

/**
 * Build the resolutions for explanations the change would make stale. Each id needs an explicit
 * choice from the owner: { mode: 'keep' } or { mode: 'text', text }.
 */
export function buildResolutions(stale, choices) {
  const out = {};
  const missing = [];
  for (const s of stale) {
    const c = choices[s.id];
    if (c?.mode === 'keep') out[s.id] = { keep: true };
    else if (c?.mode === 'text' && clean(c.text)) out[s.id] = { text: clean(c.text) };
    else missing.push(s.id);
  }
  return { resolutions: out, missing };
}

export function acceptRepair(eng, ws, { candidateId, source, approveOverrides, choices, at }) {
  const session = ws.session;
  const cand = session.candidates.find((c) => c.id === candidateId) ?? session.candidates[0];
  if (!clean(ws.approver)) throw new Error('Type your name at the top first. A change is only approved when a named person approves it.');
  if (!clean(source)) throw new Error('Write the statement that explains the new row, in your own words.');
  if (cand?.row.overrides.length && !approveOverrides) {
    throw new Error(`Approve the priority first: ${cand.row.id} would take priority over ${cand.row.overrides.map((o) => o.target).join(', ')}.`);
  }
  const { resolutions, missing } = buildResolutions(cand?.staleIfAccepted ?? [], choices ?? {});
  if (missing.length) throw new Error(`Decide what to do with the explanation for ${missing.join(', ')}: rewrite it or say it still holds.`);
  const result = eng.acceptCandidate(ws.table, session, {
    candidateId: cand.id, approvedBy: clean(ws.approver), source: clean(source), approveOverrides: Boolean(approveOverrides), staleResolutions: resolutions, at,
  });
  return { ...result, rowId: cand.row.id, before: ws.table };
}

/** A suggested statement derived from a candidate's draft text, for the owner to edit. */
export const suggestedWording = (cand) => String(cand.row.source).replace(/^DRAFT:\s*/, '');

// ---- Consultation -------------------------------------------------------------

export function consult(eng, table, known) {
  const given = Object.fromEntries(Object.entries(known).filter(([n, v]) => v !== '' && v !== undefined && table.fields[n]?.values.includes(v)));
  return { given, result: eng.interview(table, given) };
}
