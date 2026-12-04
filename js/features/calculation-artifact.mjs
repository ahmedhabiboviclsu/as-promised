// Saved calculation file: the policy, how the form produced it, the ledger
// inputs, and the outcomes recorded at save time. Opening re-runs the engine,
// so a saved result is a claim that gets checked, not a value that is trusted.
import { sha256Hex } from '../lib/sha256.mjs';
import { loomKit } from '../lib/kit.mjs';
import { evaluateRow } from './calculation-ledger.mjs';

export const FORMAT = 'loom-calculation/1';
export const STORAGE_KEY = 'loom.calculations.saved/1';
const { canon } = loomKit(sha256Hex);

export function summarize(outcome) {
  if (outcome.kind === 'run') return `result: ${outcome.report.display}`;
  if (outcome.kind === 'error') return `error: ${outcome.code}`;
  const p = outcome.proof;
  return p.status === 'determined' ? `result: ${p.outcome}` : `${p.status}: ${(p.outcomes ?? []).map((o) => o.outcome).sort().join(' | ')}`;
}

const body = (a) => ({ format: a.format, title: a.title, createdAt: a.createdAt, origin: a.origin, authoring: a.authoring ?? null, policy: a.policy, rows: a.rows, recorded: a.recorded });
export const digestOf = (a) => sha256Hex(canon(body(a)));

// origin: { kind: 'example'|'form'|'file', name }. authoring: { kind, values } for form-built policies.
export function buildArtifact({ title, origin, authoring, policy, rows, outcomes, now = new Date() }) {
  const a = {
    format: FORMAT, title: title || policy.name || 'calculation', createdAt: now.toISOString(),
    origin, authoring: authoring ?? null, policy, rows: structuredClone(rows),
    recorded: Object.fromEntries(rows.map((r, i) => [r.id, summarize(outcomes[i])])),
  };
  a.digest = digestOf(a);
  return a;
}

const strip = (t) => (t.charCodeAt(0) === 0xfeff ? t.slice(1) : t);

// -> { type: 'artifact', artifact } | { type: 'policy', policy }; throws Error with a plain message.
export function parseText(text) {
  let v;
  try { v = JSON.parse(strip(String(text))); } catch { throw new Error('This file is not valid JSON.'); }
  if (v && typeof v === 'object' && v.format === FORMAT) return { type: 'artifact', artifact: v };
  if (v && typeof v === 'object' && !Array.isArray(v) && v.result !== undefined && (v.facts || v.schema)) return { type: 'policy', policy: v };
  throw new Error('This file is neither a saved calculation nor a calculation policy.');
}

// -> { ok, checks:[{id, level:'ok'|'warn'|'fail', message}], prepared }. Never throws for bad files.
export function verifyArtifact(a, api) {
  const checks = [];
  const add = (id, level, message) => checks.push({ id, level, message });
  let prepared = null;
  const shapeOk = a && a.format === FORMAT && a.policy && typeof a.policy === 'object' && Array.isArray(a.rows) && a.rows.every((r) => r && typeof r.id === 'string' && r.facts && typeof r.facts === 'object') && a.recorded && typeof a.recorded === 'object';
  if (!shapeOk) {
    add('shape', 'fail', 'The file does not contain a complete saved calculation.');
    return { ok: false, checks, prepared };
  }
  if (digestOf(a) === a.digest) add('digest', 'ok', 'Policy, inputs and recorded results match the file fingerprint.');
  else add('digest', 'fail', 'The contents do not match the file fingerprint. The file was changed after it was saved.');
  try {
    prepared = api.prepare(a.policy);
    add('policy', 'ok', 'The policy is valid.');
  } catch (e) {
    add('policy', 'fail', `The policy is not valid: ${e.message}`);
    return { ok: false, checks, prepared: null };
  }
  const facts = prepared.describeFacts();
  const changed = [];
  for (const r of a.rows) {
    let now;
    try { now = summarize(evaluateRow(prepared, facts, r)); } catch (e) { now = `failed: ${e.message}`; }
    if (now !== a.recorded[r.id]) changed.push(`${r.label || r.id} (saved "${a.recorded[r.id] ?? 'nothing'}", now "${now}")`);
  }
  if (!changed.length) add('results', 'ok', 'Recalculating every row gives the recorded results.');
  else add('results', 'warn', `Recalculation differs from the recorded results for: ${changed.join('; ')}. The current engine's answer is shown.`);
  return { ok: !checks.some((c) => c.level === 'fail'), checks, prepared };
}

// ---- browser-local storage (storage is injected; null disables) ----
function readAll(storage) {
  try {
    const v = JSON.parse(storage.getItem(STORAGE_KEY) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}
export function saveLocal(storage, artifact) {
  if (!storage) throw new Error('This browser does not allow local storage here. Download the file instead.');
  const all = readAll(storage);
  all[artifact.title] = artifact;
  try { storage.setItem(STORAGE_KEY, JSON.stringify(all)); } catch (e) { throw new Error(`Could not save in this browser: ${e.message}`); }
}
export function listLocal(storage) {
  if (!storage) return [];
  return Object.values(readAll(storage)).filter((a) => a && a.format === FORMAT).map((a) => ({ title: a.title, createdAt: a.createdAt, rows: a.rows?.length ?? 0 }))
    .sort((x, y) => (x.createdAt < y.createdAt ? 1 : -1));
}
export function loadLocal(storage, title) {
  return storage ? readAll(storage)[title] ?? null : null;
}
export function removeLocal(storage, title) {
  if (!storage) return;
  const all = readAll(storage);
  delete all[title];
  storage.setItem(STORAGE_KEY, JSON.stringify(all));
}
