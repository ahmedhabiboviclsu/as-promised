// Public rate authoring (browser-safe): a rates CSV or an edited workspace becomes { title, before, after, profile, facts }:
// two generic, editable `loom-typed-1` policies (dated lookup tables, one cited step), the review profile of named cases
// and sample facts. Built on typed/public-runtime.mjs and typed/public-review.mjs only. No node imports, no file access.
//
//   readRates(text) / formatRatesCsv(model)     the CSV <-> model (typed/public-author-rates.mjs)
//   analyzeRatesCsv(text)                       -> { ok, issues, errors, warnings, bounds, summary, model, workspace, report }
//   authorRates(text)                           -> { title, before, after, profile, facts }   (throws AuthorError RATES_INVALID)
//   authorWorkspace(object)                     the same shape, validated again (throws AuthorError BAD_WORKSPACE)
//   authorInput(text)                           a CSV or a workspace JSON text, told apart by its first character
//   sealWorkspace(ws) / checkWorkspaceReceipt   loom-typed-receipt-1 of the review, and its replay
//   detectRatesFormat(text) / draftFromRates    adapter for a browser author control
import { compilePublicTyped } from './public-runtime.mjs';
import { ReviewError, deepEqual, plainClone } from './public-review-model.mjs';
import { replayTypedReceipt, reviewPublicTyped, sealTypedReview } from './public-review.mjs';
import { hashJson } from './public-review-hash.mjs';
import { parseJsonText } from './errors.mjs';
import { LIMITS, AuthorError, displayMoney, fail, isObj, parseCsv, utf8Length } from './public-author-core.mjs';
import { HEADER, OUTPUT, STEP, TABLE, buildWorkspace, formatRatesCsv, readRates } from './public-author-rates.mjs';

export { AuthorError, LIMITS, HEADER, OUTPUT, STEP, TABLE, buildWorkspace, formatRatesCsv, readRates };
export { currencyExponent, displayMoney, formatAmount, parseAmount, parseCsv, csvCell } from './public-author-core.mjs';
export { DEFAULT_TEMPLATE, ratesTemplate, templateEol, templateInfo, templateModel, templateNames } from './public-author-templates.mjs';

export const WORKSPACE_KEYS = Object.freeze(['title', 'before', 'after', 'profile', 'facts']);
// Members a workspace may also carry. `description` is optional free text (a historic export writes one). It is kept, in
// its place after the title, and is not part of any review or receipt.
export const OPTIONAL_WORKSPACE_KEYS = Object.freeze(['description']);
export const MAX_DESCRIPTION_CHARS = 10_000;
export const WORKSPACE_FORMAT = 'loom-typed-workspace-1';

const reasonOf = (e) => (e && typeof e.message === 'string' ? e.message : String(e));

// ---- workspace -------------------------------------------------------------------------------------------------

function workspaceProblem(message, detail) { return new AuthorError('BAD_WORKSPACE', message, detail); }

// Validates a workspace object and returns { workspace, report }: the workspace is a fresh copy with the five
// members (and the optional description); the report is the public review of before -> after over the profile (a failing report is a finding, not an
// error). Throws AuthorError BAD_WORKSPACE with the reason when a member is missing, malformed or does not compile.
export function authorWorkspaceDetailed(doc) {
  if (!isObj(doc)) throw workspaceProblem('a workspace is a JSON object with title, before, after, profile and facts');
  for (const k of Object.keys(doc)) {
    if (k === 'format' && doc.format === WORKSPACE_FORMAT) continue;
    if (!WORKSPACE_KEYS.includes(k) && !OPTIONAL_WORKSPACE_KEYS.includes(k)) throw workspaceProblem(`unknown member ${JSON.stringify(k)}; a workspace has ${WORKSPACE_KEYS.join(', ')} and optionally ${OPTIONAL_WORKSPACE_KEYS.join(', ')}`, { member: k });
  }
  for (const k of WORKSPACE_KEYS) if (doc[k] === undefined) throw workspaceProblem(`the workspace has no "${k}"`, { member: k });
  if (typeof doc.title !== 'string' || doc.title.trim() === '' || doc.title.length > LIMITS.maxTitleChars) throw workspaceProblem(`title must be a non-empty string of at most ${LIMITS.maxTitleChars} characters`, { member: 'title' });
  if (doc.description !== undefined && (typeof doc.description !== 'string' || doc.description.length > MAX_DESCRIPTION_CHARS)) throw workspaceProblem(`description must be text of at most ${MAX_DESCRIPTION_CHARS} characters`, { member: 'description' });
  for (const k of ['before', 'after', 'profile', 'facts']) if (!isObj(doc[k])) throw workspaceProblem(`"${k}" must be a JSON object`, { member: k });
  let ws;
  try {
    ws = {
      title: doc.title,
      ...(doc.description !== undefined ? { description: doc.description } : {}),
      before: plainClone(doc.before, 'before policy', LIMITS.maxPolicyBytes),
      after: plainClone(doc.after, 'after policy', LIMITS.maxPolicyBytes),
      profile: plainClone(doc.profile, 'profile', LIMITS.maxProfileBytes),
      facts: plainClone(doc.facts, 'facts', LIMITS.maxProfileBytes),
    };
  } catch (e) {
    if (e instanceof ReviewError) throw workspaceProblem(e.message, { code: e.code, ...(e.detail ?? {}) });
    throw e;
  }
  const compiled = {};
  for (const side of ['before', 'after']) {
    try { compiled[side] = compilePublicTyped(ws[side]); } catch (e) {
      if (typeof e?.code === 'string') throw workspaceProblem(`the ${side} policy does not compile: ${reasonOf(e)}`, { side, code: e.code });
      throw e;
    }
  }
  let report;
  try { report = reviewPublicTyped(ws.before, ws.after, ws.profile); } catch (e) {
    if (e instanceof ReviewError) throw workspaceProblem(`the review cannot run: ${e.message}`, { code: e.code, ...(e.detail ?? {}) });
    throw e;
  }
  for (const side of ['before', 'after']) {
    try { compiled[side].evaluatePartial(ws.facts); } catch (e) {
      if (e?.code === 'BAD_INPUT') throw workspaceProblem(`the facts do not fit the ${side} policy: ${reasonOf(e)}`, { side, code: e.code });
      if (typeof e?.code !== 'string') throw e;
      // any other coded error is a policy outcome for these facts (for example no rate on that date), not a malformed workspace
    }
  }
  return { workspace: ws, report };
}
export const authorWorkspace = (doc) => authorWorkspaceDetailed(doc).workspace;

// ---- rates CSV -------------------------------------------------------------------------------------------------

function summarize(model) {
  const categories = [...new Set(model.rates.map((r) => r.category))];
  return {
    title: model.title, currency: model.currency, categoryField: model.categoryField, dateField: model.dateField,
    categories,
    rateRows: model.rates.length,
    protectedCases: model.cases.filter((c) => c.kind === 'protected').length,
    expectedCases: model.cases.filter((c) => c.kind === 'expected').length,
    changes: model.rates.filter((r) => r.proposed !== null && r.proposed !== r.current).map((r) => ({ category: r.category, from: r.from, through: r.through, current: r.current, proposed: r.proposed })),
  };
}

// Reads a rates CSV and reports everything wrong with it without throwing for content: malformed values, gaps, overlaps,
// unknown categories, duplicates and the byte bounds. `workspace` and `report` are present only when `ok`.
export function analyzeRatesCsv(text) {
  const read = readRates(typeof text === 'string' ? text : '');
  const issues = read.issues.slice();
  const bounds = { ...read.bounds };
  let workspace = null, report = null;
  if (typeof text !== 'string') issues.push({ severity: 'error', code: 'CSV_MALFORMED', message: 'the CSV must be text' });
  const hasErrors = () => issues.some((i) => i.severity === 'error');
  if (read.model && !hasErrors()) {
    try {
      const built = buildWorkspace(read.model);
      bounds.beforeBytes = utf8Length(JSON.stringify(built.before));
      bounds.afterBytes = utf8Length(JSON.stringify(built.after));
      bounds.profileBytes = utf8Length(JSON.stringify(built.profile));
      bounds.maxPolicyBytes = LIMITS.maxPolicyBytes;
      bounds.maxProfileBytes = LIMITS.maxProfileBytes;
      for (const [side, bytes, limit] of [['before', bounds.beforeBytes, LIMITS.maxPolicyBytes], ['after', bounds.afterBytes, LIMITS.maxPolicyBytes], ['profile', bounds.profileBytes, LIMITS.maxProfileBytes]]) {
        if (bytes > limit) issues.push({ severity: 'error', code: 'TOO_LARGE', message: `the ${side} ${side === 'profile' ? 'profile' : 'policy'} would be ${bytes} bytes; the limit is ${limit}`, bytes, limit, member: side });
      }
      if (!hasErrors()) {
        const done = authorWorkspaceDetailed(built);
        workspace = done.workspace;
        report = done.report;
      }
    } catch (e) {
      if (e instanceof AuthorError) issues.push({ severity: 'error', code: e.code === 'BAD_WORKSPACE' ? 'POLICY_REJECTED' : e.code, message: e.message, ...(e.detail ? { detail: e.detail } : {}) });
      else throw e;
    }
  }
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  return { ok: errors.length === 0 && workspace !== null, issues, errors, warnings, bounds, summary: read.model ? summarize(read.model) : null, model: read.model, lines: read.lines ?? null, workspace, report };
}

// Throws AuthorError RATES_INVALID (detail: { issues, bounds }) unless the CSV is valid. Returns { workspace, report, analysis }.
export function authorRatesDetailed(text) {
  const analysis = analyzeRatesCsv(text);
  if (!analysis.ok) {
    const first = analysis.errors.slice(0, 3).map((e) => e.message).join('; ');
    const code = analysis.errors[0]?.code === 'TOO_LARGE' ? 'TOO_LARGE' : 'RATES_INVALID';
    throw new AuthorError(code, `the rates CSV has ${analysis.errors.length} error${analysis.errors.length === 1 ? '' : 's'}: ${first}${analysis.errors.length > 3 ? '; ...' : ''}`, { issues: analysis.issues, bounds: analysis.bounds });
  }
  return { workspace: analysis.workspace, report: analysis.report, analysis };
}
export const authorRates = (text) => authorRatesDetailed(text).workspace;

// ---- either input ----------------------------------------------------------------------------------------------

// A text that starts (after a byte order mark and white space) with "{" is a workspace JSON; anything else is a rates CSV.
export const looksLikeWorkspace = (text) => typeof text === 'string' && /^\uFEFF?\s*\{/.test(text);

// -> { kind: 'csv' | 'workspace', workspace, report, analysis? }
export function authorInput(text) {
  if (typeof text !== 'string') fail('BAD_INPUT', 'the input must be text');
  if (looksLikeWorkspace(text)) {
    const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    let doc;
    try { doc = parseJsonText(body, 'workspace'); } catch (e) { throw workspaceProblem(reasonOf(e), { code: e.code ?? 'BAD_JSON' }); }
    return { kind: 'workspace', ...authorWorkspaceDetailed(doc) };
  }
  const r = authorRatesDetailed(text);
  return { kind: 'csv', workspace: r.workspace, report: r.report, analysis: r.analysis };
}

// The reviewer's view of a workspace, read from the workspace and its review report only: one row per rate id with the
// current and proposed amount, the category and window and the cited source; one entry per named case with its kind
// (protected: an earlier promise the baseline holds; expected: a case the proposal adjusts), the expected amount, the
// amount and the deciding row and clause of each policy, and whether the review keeps it. `lineById` (optional, from a CSV)
// adds the CSV line of each rate row. The verdict is the report's: passed, the counts and each failure. Browser-safe.
export function describeWorkspace(ws, report = null, lineById = null) {
  // The output and the money currency are the workspace's own. A rates workspace names them OUTPUT and TABLE; any other
  // workspace (the owner form, or another typed policy) names its own output and money input.
  const outputs = Object.keys(ws.before?.outputs ?? {});
  const OUT = outputs.includes(OUTPUT) ? OUTPUT : (outputs[0] ?? OUTPUT);
  const moneyInput = Object.values(ws.before?.inputs ?? {}).find((s) => s?.type === 'money');
  const currency = ws.before?.tables?.[TABLE]?.valueType?.currency ?? moneyInput?.currency ?? 'USD';
  const money = (v) => (v === null || v === undefined ? null : displayMoney(v, currency));
  const decided = (policy, facts) => {
    try {
      const r = compilePublicTyped(policy).evaluate(facts, { trace: true });
      const clause = r.deciding[OUT];
      const step = r.trace.find((t) => t.id === clause);
      const rec = (step?.resources ?? []).find((x) => x.op === 'lookup');
      const row = rec?.row ? { id: rec.row.id, source: rec.row.source, from: rec.row.from ?? null, through: rec.row.through ?? null, value: rec.row.value } : null;
      return { value: r.outputs[OUT], display: money(r.outputs[OUT]), clause: clause ?? null, clauseSource: step?.source ?? '', row, error: null };
    } catch (e) {
      return { value: null, display: null, clause: null, clauseSource: '', row: null, error: e?.code ?? 'ERROR' };
    }
  };
  const failures = (report?.failures ?? []).map((f) => ({ code: f.code ?? null, id: f.id, message: f.message ?? f.reason }));

  const byId = new Map();
  const before = ws.before.tables?.[TABLE]?.rows ?? [], after = ws.after.tables?.[TABLE]?.rows ?? [];
  for (const r of before) byId.set(r.id, { id: r.id, category: r.key, from: r.from ?? null, through: r.through ?? null, current: r.value, proposed: null, source: r.source ?? '' });
  for (const r of after) {
    const e = byId.get(r.id) ?? { id: r.id, category: r.key, from: r.from ?? null, through: r.through ?? null, current: null, proposed: null, source: r.source ?? '' };
    e.proposed = r.value;
    if (r.source !== undefined) e.source = r.source;
    byId.set(r.id, e);
  }
  const rows = [...byId.values()].map((e) => ({
    ...e,
    line: lineById?.get(e.id) ?? null,
    currentDisplay: money(e.current), proposedDisplay: money(e.proposed),
    changed: e.current !== e.proposed,
  }));

  const protectedIds = new Set((ws.before.precedents ?? []).map((p) => p.id));
  const cases = ws.profile.cases.map((c) => {
    const expected = c.expected?.[OUT] ?? null;
    const b = decided(ws.before, c.facts), a = decided(ws.after, c.facts);
    const kind = protectedIds.has(c.id) ? 'protected' : 'expected';
    const fails = failures.filter((f) => f.id === c.id);
    const passed = fails.length === 0 && (expected === null || a.value === expected);
    return {
      id: c.id, kind, facts: c.facts, expected, expectedDisplay: money(expected),
      before: b, after: a, changed: b.value !== a.value,
      passed, failures: fails.map((f) => f.code),
    };
  });
  const verdict = report
    ? { passed: report.passed, total: report.total, changed: report.changed, unchanged: report.unchanged, failures }
    : null;
  return { title: ws.title, currency, output: OUT, rows, cases, verdict };
}

// ---- receipt ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

// The loom-typed-receipt-1 of the review of a workspace. typed/public-review.mjs replayTypedReceipt (and the public-review
// command `replay`) verifies it.
export function sealWorkspace(ws) {
  try { return sealTypedReview(ws.before, ws.after, ws.profile); } catch (e) {
    if (e instanceof ReviewError) throw workspaceProblem(`the review cannot be sealed: ${e.message}`, { code: e.code });
    throw e;
  }
}

// -> { ok, fingerprintValid, mismatches, passed, matchesWorkspace } from replayTypedReceipt; matchesWorkspace tells whether
// the receipt is about these exact policies and profile.
export function checkWorkspaceReceipt(receipt, ws) {
  const r = replayTypedReceipt(receipt);
  const same = ws ? isObj(receipt) && deepEqual(receipt.before, ws.before) && deepEqual(receipt.after, ws.after) && deepEqual(receipt.profile, ws.profile) : null;
  return { ok: r.ok, fingerprintValid: r.fingerprintValid, mismatches: r.mismatches, passed: r.passed, matchesWorkspace: same };
}

// ---- adapter for a browser author control ------------------------------------------------------------------------

// 'original' = this module's rates CSV (has a type column and current/proposed/expected), 'native' = the calculator's own
// dated rates CSV (output,from,to,amount,percent,source), 'unknown' otherwise.
export function detectRatesFormat(text) {
  if (typeof text !== 'string') return 'unknown';
  const first = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/, 1)[0].slice(0, 4000);
  let head;
  try { head = parseCsv(first)[0]; } catch { return 'unknown'; }
  if (!head) return 'unknown';
  const names = new Set(head.cells.map((c) => c.trim().toLowerCase()));
  if (names.has('type') && names.has('from') && (names.has('current') || names.has('proposed') || names.has('expected'))) return 'original';
  if (names.has('from') && names.has('source') && (names.has('amount') || names.has('percent'))) return 'native';
  return 'unknown';
}

// The author control's "working policy" shape: { policy, base } (the proposed policy and the current one it amends), plus the
// profile, facts and review. Throws AuthorError RATES_INVALID with the issue list.
export function draftFromRates(text) {
  const { workspace, report, analysis } = authorRatesDetailed(text);
  return {
    title: workspace.title, policy: workspace.after, base: workspace.before, profile: workspace.profile, facts: workspace.facts, report, analysis,
    fingerprint: hashJson(workspace.after), baseFingerprint: hashJson(workspace.before),
  };
}

