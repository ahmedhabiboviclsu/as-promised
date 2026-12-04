// The /review/new builder without a DOM. It reuses the finite engine (finite/index.mjs) for authoring, analysis,
// teaching and the edit gate, and the workbench's scope planner for repairs. Every approval needs a typed name.
// Drafts can be edited freely. A baseline is approved, saved, exported as approved and promoted only when the
// approval gate (builder-gate.mjs) passes: one unambiguous deciding row per combination, nothing undecided or in
// conflict, nothing unreachable, and every saved protected case holds. Once a baseline is approved, an edit that
// would reverse one of its protected cases is rejected and leaves the table exactly as it was.
import { WorkbenchError, tableToBook, clone, nextRuleId, canonical, renderSource, bookDigest } from './book.mjs';
import { prepare } from './engine.mjs';
import { planRepair, newScopeState, choose, undo, summarize, pickScope, suggestConditions, whenText } from './scope.mjs';
import { gateTable, caseStatus, factsText } from './builder-gate.mjs';
import { sha256Hex } from '../../lib/sha256.mjs';

export const BUILDER_KEY = 'loom.review.builder.v1';
export const BUILDER_FORMAT = 'loom-builder-baseline/1';
// An unfinished table is kept apart from the approved baseline: another key, another format, no approval, and never read as a baseline.
export const DRAFT_KEY = 'loom.review.builder.draft.v1';
export const DRAFT_FORMAT = 'loom-builder-draft/1';
const DRAFT_NOTE = 'An unfinished draft. It is not owner-reviewed and is never used as an approved baseline.';
const nonEmpty = (s) => typeof s === 'string' && s.trim() !== '';
export const splitChoices = (text) => {
  const out = [];
  for (const part of String(text ?? '').split(/[\n,;]+/)) { const v = part.trim(); if (v && !out.includes(v)) out.push(v); }
  return out;
};

const friendly = (e) => (e && typeof e.message === 'string' ? e.message : String(e));
const sealOf = (obj) => sha256Hex(canonical(obj));
const slug = (s) => String(s || 'policy').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'policy';
/** A rule's sentence is one paragraph of the labeled Markdown: trimmed, and with no blank line inside. */
export function cleanWording(text) {
  const s = String(text ?? '').replace(/\r\n?/g, '\n').trim();
  if (!s) throw new WorkbenchError('missing-source', 'Write the sentence that says what the rule means. It is the rule\'s source text.');
  if (/\n[ \t]*\n/.test(s)) throw new WorkbenchError('bad-wording', 'A rule\'s wording is one paragraph. Remove the blank line inside it.');
  return s;
}
const rejected = (code, message, problems) => Object.assign(new WorkbenchError(code, message, { problems }), { rejected: true });

/**
 * @param env.eng the finite engine API (finite/index.mjs)   env.storage Storage|null   env.now () => ISO text
 */
export function createBuilderSession(env) {
  const eng = env.eng;
  const draftStore = env.draftStorage ?? null; // autosave target for the unfinished table; none unless the host asks for it
  const now = env.now ?? (() => new Date().toISOString());
  const listeners = new Set();
  const gates = new WeakMap();
  const S = {
    table: eng.createBlankTable('My policy'), approver: '', baseline: null, restored: false,
    repair: { facts: {}, expected: '' }, protect: { facts: {}, expected: '' }, scope: newScopeState(), plan: null, planError: '', ruleWording: null,
    teach: null, notice: '', error: '', rejection: null, lastAnalysis: null,
    lastRepair: null, draft: { ok: null, savedAt: null, restored: false, note: '' },
    // Unsaved changes found on top of a restored baseline. They are offered, never applied by themselves.
    pending: null,
  };
  const emit = (what) => { for (const fn of listeners) fn(what, S); };
  const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
  const fail = (e, extra = {}) => { S.error = friendly(e); S.notice = ''; emit('message'); return { ok: false, error: S.error, code: e?.code, ...extra }; };
  const say = (t) => { S.notice = t; S.error = ''; S.rejection = null; emit('message'); };
  const fieldNames = () => Object.keys(S.table.fields);
  const errorsOf = (t) => eng.validateTable(t).filter((d) => d.severity === 'error');

  /** The gate for a table object, computed once per table version. */
  function gateOf(table) {
    if (!gates.has(table)) gates.set(table, gateTable(eng, table));
    return gates.get(table);
  }

  // ---- storage -------------------------------------------------------------------------------------------------
  function restore() {
    try {
      const raw = JSON.parse(env.storage?.getItem(BUILDER_KEY) ?? 'null');
      if (!raw || raw.format !== BUILDER_FORMAT || !raw.table) return false;
      const { seal, ...rest } = raw;
      if (seal !== sealOf(rest)) { S.error = 'The saved baseline in this browser was changed outside the tool, so it was not restored.'; return false; }
      if (eng.policyId(raw.table) !== raw.policyId || errorsOf(raw.table).length) { S.error = 'The saved baseline no longer matches its fingerprint, so it was not restored.'; return false; }
      // Recomputed now, never trusted from the earlier approval: a baseline that fails the gate is not restored.
      const g = gateOf(raw.table);
      if (!g.ok) { S.error = `The saved baseline no longer passes the approval checks, so it was not restored. ${g.blockers[0]?.message ?? ''}`; return false; }
      S.table = raw.table; S.baseline = { table: clone(raw.table), by: raw.approvedBy, at: raw.approvedAt, policyId: raw.policyId };
      S.approver = raw.approvedBy; S.restored = true;
      resetCases();
      return true;
    } catch { return false; }
  }

  // ---- draft ---------------------------------------------------------------------------------------------------
  const isBlank = (t) => !Object.keys(t.fields).length && !Object.keys(t.derived ?? {}).length && !t.outcomes.length && !t.rows.length && !t.precedents.length;
  const draftRecord = () => {
    const rec = {
      format: DRAFT_FORMAT, status: 'draft', note: DRAFT_NOTE, table: clone(S.table), policyId: eng.policyId(S.table),
      baselinePolicyId: S.baseline?.policyId ?? null, lastRepair: S.lastRepair ? clone(S.lastRepair) : null, savedAt: now(),
    };
    return { ...rec, seal: sealOf(rec) };
  };
  /** Check a draft record: the seal, the format and a table the engine reads without errors. Never touches the baseline. */
  function checkDraft(raw) {
    if (!raw || typeof raw !== 'object' || raw.format !== DRAFT_FORMAT || !raw.table) return { ok: false, error: `This is not a ${DRAFT_FORMAT} draft file.` };
    const { seal, ...rest } = raw;
    if (seal !== sealOf(rest)) return { ok: false, error: 'The draft was changed outside the tool, so it was not opened.' };
    try {
      if (eng.policyId(raw.table) !== raw.policyId) return { ok: false, error: 'The draft no longer matches its fingerprint, so it was not opened.' };
      const errors = errorsOf(raw.table);
      if (errors.length) return { ok: false, error: `The draft has errors the builder cannot open. First: ${errors[0].message}` };
    } catch (e) { return { ok: false, error: `The draft could not be read. ${friendly(e)}` }; }
    return { ok: true, draft: raw };
  }
  /**
   * Keep the table as an unapproved draft. It runs after every change when the host gave the session a `draftStorage` (the panel
   * does); an empty table leaves no draft. `explicit` is the owner's own Save draft: it also works with plain `storage`.
   */
  function persistDraft({ explicit = false } = {}) {
    const store = draftStore ?? (explicit ? env.storage : null);
    if (!store && !explicit) return false;
    if (!store) { S.draft = { ok: false, savedAt: null, restored: false, note: 'This browser does not let the page save locally. The draft stays in this tab only; download the draft file to keep it.' }; return false; }
    try {
      if (isBlank(S.table) && S.table.name === 'My policy') { store.removeItem(DRAFT_KEY); S.draft = { ok: null, savedAt: null, restored: false, note: '' }; return true; }
      const rec = draftRecord();
      store.setItem(DRAFT_KEY, JSON.stringify(rec));
      S.draft = { ok: true, savedAt: rec.savedAt, restored: false, note: '' };
      return true;
    } catch (e) { S.draft = { ok: false, savedAt: null, restored: false, note: `The draft could not be saved in this browser (${friendly(e)}). Download the draft file to keep it.` }; return false; }
  }
  /**
   * Bring an unfinished table back. An approved baseline is only ever read from its own sealed record, so a draft can add changes on top of
   * a restored baseline or stand alone, but it is never promoted to a baseline here.
   */
  function restoreDraft(baselineRestored) {
    let raw = null;
    try { raw = JSON.parse((draftStore ?? env.storage)?.getItem(DRAFT_KEY) ?? 'null'); } catch { raw = undefined; }
    if (raw === null) return false;
    const r = raw === undefined ? { ok: false, error: 'A saved draft in this browser could not be read, so it was not restored.' } : checkDraft(raw);
    if (!r.ok) { S.draft = { ok: false, savedAt: null, restored: false, note: r.error }; return false; }
    const d = r.draft;
    if (baselineRestored && d.baselinePolicyId !== S.baseline.policyId) return false; // it belongs to another baseline
    if (baselineRestored && d.policyId === S.baseline.policyId) { S.draft = { ok: true, savedAt: d.savedAt, restored: false, note: '' }; return false; }
    // Changes made after the baseline was approved: the baseline comes back exactly as approved, and the changes are offered.
    if (baselineRestored) { S.pending = { savedAt: d.savedAt, table: d.table, lastRepair: d.lastRepair ?? null, rules: d.table.rows.length }; S.draft = { ok: true, savedAt: d.savedAt, restored: false, note: '' }; return false; }
    S.table = d.table; S.lastRepair = d.lastRepair ?? null;
    S.draft = { ok: true, savedAt: d.savedAt, restored: true, note: '' };
    resetCases();
    return true;
  }

  function resetCases() {
    const first = Object.fromEntries(fieldNames().map((n) => [n, S.table.fields[n].values[0]]));
    S.repair = { facts: { ...first }, expected: '' };
    const p = S.table.precedents[0];
    S.protect = p ? { facts: clone(p.facts), expected: p.expected } : { facts: { ...first }, expected: '' };
    S.scope = newScopeState(); S.plan = null; S.planError = ''; S.teach = null;
  }

  // ---- gate ----------------------------------------------------------------------------------------------------
  /**
   * Problems an edit would cause for the approved baseline's protected cases. The engine's review covers reversed,
   * conflicting and undecided results; a case that becomes ambiguous (two rows, same outcome) is added here.
   */
  function guardProblems(base, candidate) {
    const problems = [...eng.reviewEdit(base, candidate).problems];
    const compiled = eng.compile(candidate);
    for (const p of base.precedents ?? []) {
      if (problems.some((x) => x.id === p.id)) continue;
      const s = caseStatus(eng, compiled, p);
      if (s.status !== 'held') {
        problems.push({ kind: s.status, id: p.id, facts: p.facts, expected: p.expected, message: `Protected case ${p.id} (${factsText(p.facts)}) expects ${p.expected}; this edit makes it ${s.status}.` });
      }
    }
    return problems;
  }

  /** Apply a candidate table. After a baseline is approved, reject anything that breaks one of its protected cases. */
  function commit(candidate, okText) {
    const errors = errorsOf(candidate);
    if (errors.length) throw new WorkbenchError('invalid-table', errors[0].message, { diagnostics: errors });
    const base = S.baseline?.table;
    if (base && (base.precedents ?? []).length) {
      const problems = guardProblems(base, candidate);
      if (problems.length) {
        const text = problems.map((p) => p.message ?? p.kind).join(' ');
        throw rejected('protected-case', `Rejected. This edit would break a protected case. ${text} The table is unchanged.`, problems);
      }
    }
    S.table = candidate;
    S.rejection = null; S.lastAnalysis = null;
    S.pending = null; // an edit replaces the offered changes, as the notice says
    persistDraft();
    replan();
    if (okText) say(okText);
    emit('table');
  }

  const act = (fn) => {
    try { return fn() ?? { ok: true }; } catch (e) {
      const problems = e.rejected ? (e.details?.problems ?? []) : null;
      S.rejection = problems ? { problems } : null;
      return fail(e, problems ? { rejected: true, problems } : {});
    }
  };
  const edit = (op, okText) => act(() => { commit(eng.edit(S.table, op), okText); return { ok: true }; });

  // ---- planning ------------------------------------------------------------------------------------------------
  function replan() {
    S.plan = null; S.planError = '';
    // Keep both cases complete: a field added later starts at its first choice, a removed field disappears.
    for (const c of [S.repair, S.protect]) {
      for (const n of fieldNames()) if (!(n in c.facts) || !S.table.fields[n].values.includes(c.facts[n])) c.facts[n] = S.table.fields[n].values[0];
      for (const n of Object.keys(c.facts)) if (!S.table.fields[n]) delete c.facts[n];
    }
    if (!fieldNames().length || !S.table.rows.some((r) => r.status === 'approved')) { S.planError = 'Define fields and approve at least one rule first.'; return; }
    if (!S.repair.expected || !S.protect.expected) { S.planError = 'Enter the expected result for both cases yourself. They are never filled in for you.'; return; }
    try {
      const book = tableToBook(S.table);
      const p = prepare(book);
      if (!p.ok) { S.planError = p.errors[0].message; return; }
      S.plan = planRepair(p, { repair: { id: 'repair', ...S.repair }, protect: [{ id: 'protect', ...S.protect }] }, { ruleId: nextRuleId(book) });
      if (S.plan.status === 'already-satisfied') S.planError = S.plan.notes.join(' ');
    } catch (e) { S.planError = friendly(e); }
  }

  const reasonLine = (a) => {
    if (a.status === 'none') return 'No baseline is approved yet. Approve it first.';
    if (a.status === 'changed') return 'The table changed after the baseline was approved. Approve it again first.';
    return a.gate.blockers[0]?.message ?? 'The table does not pass the approval checks.';
  };

  const A = {
    state: S, subscribe,
    restore() { const ok = restore(); emit('table'); return ok; },

    setApprover(name) { S.approver = String(name ?? ''); emit('approver'); },
    setName(name) { return act(() => { if (!nonEmpty(name)) throw new WorkbenchError('empty-name', 'Give the policy a name.'); const t = clone(S.table); t.name = name.trim(); commit(t, `Named the policy "${t.name}".`); }); },

    addField({ name, kind = 'choices', values, prompt }) {
      const list = kind === 'yesno' ? [true, false] : splitChoices(values);
      return edit({ type: 'addField', name: String(name ?? '').trim(), values: list, prompt }, `Added ${kind === 'yesno' ? 'a yes/no field' : 'the field'} "${String(name).trim()}".`);
    },
    removeField(name) { return edit({ type: 'removeField', name }, `Removed the field "${name}".`); },
    addOutcome(name) { return edit({ type: 'addOutcome', outcome: String(name ?? '').trim() }, `Added the outcome "${String(name).trim()}".`); },

    /** when: {field: value} (omit a field for "any"). id optional. The rule starts as a draft. */
    addRule({ id, when = {}, outcome, source, overrides = [] }) {
      return act(() => {
        const rid = nonEmpty(id) ? id.trim() : eng.nextRowId(S.table, 'R');
        if (/\s/.test(rid)) throw new WorkbenchError('bad-id', 'A rule id cannot contain spaces. It labels the rule\'s paragraph in the Markdown.');
        if (!nonEmpty(outcome)) throw new WorkbenchError('needs-outcome', 'Choose what this rule decides.');
        const wording = cleanWording(source);
        commit(eng.edit(S.table, { type: 'addRow', row: { id: rid, when, effect: { decide: outcome }, source: wording, overrides } }), `Added rule ${rid} as a draft. It has no effect until you approve it.`);
      });
    },
    /**
     * Correct a rule's conditions, outcome or wording without deleting and recreating it: the id, its priorities and the saved cases stay.
     * An approved rule that is changed becomes a draft again (the approval covered the old text), unless approveAgain is true. Then it
     * is approved again, under the typed name, in the same step. Every protected case and the approval are checked on the result; a
     * change that breaks one is rejected and leaves the table as it was.
     */
    reviseRule(id, { when, outcome, source, approveAgain = false } = {}) {
      return act(() => {
        const row = S.table.rows.find((r) => r.id === id);
        if (!row) throw new WorkbenchError('unknown-row', `There is no rule "${id}".`);
        if (!('decide' in row.effect)) throw new WorkbenchError('derived-rule', `Rule ${id} sets a derived fact; this form edits rules that decide an outcome.`);
        const patch = {};
        if (when !== undefined) { patch.when = {}; for (const [k, v] of Object.entries(when ?? {})) if (v !== '' && v !== undefined && v !== null) patch.when[k] = v; }
        if (outcome !== undefined) {
          if (!nonEmpty(outcome)) throw new WorkbenchError('needs-outcome', 'Choose what this rule decides.');
          if (!S.table.outcomes.includes(outcome)) throw new WorkbenchError('unknown-outcome', `"${outcome}" is not one of the outcomes.`);
          patch.effect = { decide: outcome };
        }
        if (source !== undefined) patch.source = cleanWording(source);
        const changes = (patch.when !== undefined && canonical(patch.when) !== canonical(row.when ?? {})) || (patch.effect !== undefined && patch.effect.decide !== row.effect.decide) || (patch.source !== undefined && patch.source !== row.source);
        if (!changes) { say(`Rule ${id} is unchanged.`); return { ok: true, unchanged: true, status: row.status }; }
        const wasApproved = row.status === 'approved';
        if (approveAgain && wasApproved && !nonEmpty(S.approver)) throw new WorkbenchError('needs-approver', 'Type your name first. The rule is approved again only by a named person.');
        // The approval covered the old wording too, so a wording-only change reopens the rule as well.
        if (patch.when === undefined && patch.effect === undefined) patch.when = clone(row.when ?? {});
        let t = eng.edit(S.table, { type: 'updateRow', id, patch });
        if (approveAgain && wasApproved) t = eng.edit(t, { type: 'approveRow', id, approvedBy: S.approver.trim() });
        const live = t.rows.find((r) => r.id === id).status === 'approved';
        commit(t, live
          ? `Changed rule ${id} and approved it again as ${S.approver.trim()}. Every protected case and the approval were checked again.`
          : `Changed rule ${id}.${wasApproved ? ' It was approved; it is a draft again and decides nothing until you approve it.' : ''} Every protected case and the approval were checked again.`);
        return { ok: true, status: live ? 'approved' : 'draft' };
      });
    },
    /** Return an approved rule to a draft on purpose, so it can be edited. Refused, with the case named, if a protected case needs it. */
    reopenRule(id) {
      return act(() => {
        const row = S.table.rows.find((r) => r.id === id);
        if (!row) throw new WorkbenchError('unknown-row', `There is no rule "${id}".`);
        if (row.status !== 'approved') { say(`Rule ${id} is already a draft.`); return { ok: true, unchanged: true }; }
        commit(eng.edit(S.table, { type: 'updateRow', id, patch: { when: clone(row.when ?? {}) } }), `Reopened rule ${id} as a draft. It decides nothing until you approve it again.`);
        return { ok: true };
      });
    },
    updateRule(id, patch) { return edit({ type: 'updateRow', id, patch }, `Changed rule ${id}. It is a draft again until you approve it.`); },
    removeRule(id) { return edit({ type: 'removeRow', id }, `Removed rule ${id}.`); },
    approveRule(id) {
      if (!nonEmpty(S.approver)) return fail(new WorkbenchError('needs-approver', 'Type your name first. A rule is only approved by a named person.'));
      return edit({ type: 'approveRow', id, approvedBy: S.approver.trim() }, `Rule ${id} approved by ${S.approver.trim()}.`);
    },
    setPriority(winner, loser) {
      if (!nonEmpty(S.approver)) return fail(new WorkbenchError('needs-approver', 'Type your name first. A priority is only recorded under a named person.'));
      return edit({ type: 'setPriority', winner, loser, approvedBy: S.approver.trim() }, `${winner} now takes priority over ${loser}.`);
    },
    clearPriority(winner, loser) { return edit({ type: 'clearPriority', winner, loser }, `${winner} no longer takes priority over ${loser}.`); },

    /** Review: validation, gaps, conflicts, overlaps, unreachable rows, explicit precedence and cycles. */
    review() {
      const t = S.table;
      const diagnostics = eng.validateTable(t);
      const cycles = diagnostics.filter((d) => d.code === 'override-cycle' || d.code === 'derived-cycle').map((d) => d.message);
      const precedence = t.rows.flatMap((r) => (r.overrides ?? []).map((o) => ({ winner: r.id, loser: typeof o === 'string' ? o : o.target, by: typeof o === 'string' ? null : o.approvedBy })));
      let analysis = null; let reason = '';
      if (!fieldNames().length) reason = 'Add at least one field with its choices first.';
      else if (!t.outcomes.length) reason = 'Add at least one outcome first.';
      else if (!errorsOf(t).length) { try { analysis = eng.analyze(t); } catch (e) { reason = friendly(e); } } else reason = 'Fix the errors listed first. The table cannot be analysed with them.';
      return { diagnostics, errors: diagnostics.filter((d) => d.severity === 'error'), cycles, precedence, analysis, reason };
    },

    /** The approval gate for the table as it stands now, and whether the approved baseline still describes it. */
    gate() { return gateOf(S.table); },
    /**
     * status: 'none' (no baseline), 'changed' (the table differs from the approved baseline), 'lapsed' (it matches but
     * no longer passes the gate), or 'current' (matches and passes). Recomputed on every call.
     */
    approval() {
      const gate = gateOf(S.table);
      const status = !S.baseline ? 'none' : S.baseline.policyId !== eng.policyId(S.table) ? 'changed' : gate.ok ? 'current' : 'lapsed';
      return { status, baseline: S.baseline, gate, canApprove: gate.ok };
    },

    /** Combinations that need a decision: gaps and conflicts, with a suggested case to settle each. Expectations are never suggested. */
    suggestCases({ limit = 12 } = {}) {
      if (!fieldNames().length || errorsOf(S.table).length) return [];
      try {
        const c = eng.compile(S.table);
        const all = eng.enumerate(c, { limit: 50000 });
        const have = new Set(S.table.precedents.map((p) => canonical(p.facts)));
        return all.filter((e) => e.kind !== 'decided' && !have.has(canonical(e.facts))).slice(0, limit)
          .map((e) => ({ facts: e.facts, kind: e.kind === 'conflict' ? 'conflict' : 'gap', rows: e.deciding }));
      } catch { return []; }
    },

    /**
     * Save a case as a protected expectation. The expected result and the approver both come from the owner. A saved case
     * that is not settled yet stays a draft entry: the approval gate reports it, and nothing is approved with it.
     */
    saveCase({ facts, expected }) {
      if (!nonEmpty(S.approver)) return fail(new WorkbenchError('needs-approver', 'Type your name first. A protected case records who approved it.'));
      if (!nonEmpty(expected)) return fail(new WorkbenchError('needs-expected', 'Say what result you intend for these facts. It is never filled in for you.'));
      return edit({ type: 'savePrecedent', facts, expected, approvedBy: S.approver.trim() }, 'Saved the case as a protected promise.');
    },

    // ---- repair --------------------------------------------------------------------------------------------------
    setCase(which, patch) {
      const cur = which === 'repair' ? S.repair : S.protect;
      const next = { ...cur, ...patch, facts: { ...cur.facts, ...(patch.facts ?? {}) } };
      if (which === 'repair') S.repair = next; else S.protect = next;
      S.scope = newScopeState(); S.teach = null; replan(); emit('cases'); return { ok: true };
    },
    chooseScope(field, choice) { S.scope = choose(S.scope, field, choice); emit('scope'); return { ok: true }; },
    undoScope() { S.scope = undo(S.scope); emit('scope'); return { ok: true }; },
    resetScope() { S.scope = newScopeState(); emit('scope'); return { ok: true }; },
    scopeSummary() { return S.plan ? summarize(S.plan, S.scope) : null; },
    suggestions() { return S.plan ? suggestConditions(S.plan) : null; },
    setRuleWording(t) { S.ruleWording = nonEmpty(t) ? t : null; },

    /** Ask the finite engine to teach: which plausible rules fit both cases. */
    teach() {
      return act(() => {
        if (!S.repair.expected || !S.protect.expected) throw new WorkbenchError('needs-expected', 'Enter both expected results first.');
        S.teach = { session: eng.startTeaching(S.table, { repair: S.repair, protect: S.protect }) };
        emit('teach');
        return { ok: true, teach: S.teach.session };
      });
    },
    answerTeach(expected) {
      return act(() => {
        const q = S.teach?.session?.question;
        if (!q) throw new WorkbenchError('no-question', 'The engine has no open question.');
        if (!nonEmpty(S.approver)) throw new WorkbenchError('needs-approver', 'Type your name first. An answer is recorded under a named person.');
        S.teach = { session: eng.answerTeaching(S.table, S.teach.session, { facts: q.facts, expected, approvedBy: S.approver.trim() }) };
        emit('teach');
        return { ok: true };
      });
    },
    /** Take a teaching candidate's conditions as the owner's scope choices. */
    useCandidate(id) {
      const c = S.teach?.session?.candidates.find((x) => x.id === id);
      if (!c) return fail(new WorkbenchError('no-candidate', 'That candidate is not available.'));
      let st = newScopeState();
      for (const f of fieldNames()) st = choose(st, f, Object.prototype.hasOwnProperty.call(c.conditions, f) ? 'keep' : 'apply');
      S.scope = st; emit('scope'); return { ok: true };
    },

    /**
     * Promotion: add the new rule for the chosen scope, approved by the typed name, with both cases saved as protected
     * cases. All or nothing: the table changes only if the whole table passes the gate afterwards and any approved
     * baseline still holds.
     */
    applyRepair() {
      return act(() => {
        if (!nonEmpty(S.approver)) throw new WorkbenchError('needs-approver', 'Type your name first. The new rule, its priority and both cases are recorded under it.');
        const plan = S.plan;
        if (!plan || plan.status !== 'ready') throw new WorkbenchError('no-plan', S.planError || 'Enter both cases and their expected results first.');
        const scope = pickScope(summarize(plan, S.scope));
        if (!scope) throw new WorkbenchError('scope-open', 'Choose the scope first: several scopes still change different decisions.');
        const by = S.approver.trim();
        const id = plan.ruleId;
        const source = S.ruleWording ?? `When ${whenText(scope.when)}, the outcome is ${String(S.repair.expected).replace(/_/g, ' ')}.`;
        let t = eng.edit(S.table, { type: 'addRow', row: { id, when: scope.when, effect: { decide: S.repair.expected }, source, overrides: [] } });
        t = eng.edit(t, { type: 'approveRow', id, approvedBy: by });
        for (const loser of plan.overrides) t = eng.edit(t, { type: 'setPriority', winner: id, loser, approvedBy: by });
        t = eng.edit(t, { type: 'savePrecedent', facts: S.repair.facts, expected: S.repair.expected, approvedBy: by, id: `repair-${id}` });
        t = eng.edit(t, { type: 'savePrecedent', facts: S.protect.facts, expected: S.protect.expected, approvedBy: by, id: `protect-${id}` });
        const g = gateOf(t);
        if (!g.ok) throw rejected('promotion-blocked', `Not promoted. With this rule the table still has ${g.blockers.length} problem(s), so nothing was changed. ${g.blockers[0].message}`, g.blockers);
        S.lastRepair = { ruleId: id, wording: source, repair: { id: `repair-${id}`, facts: clone(S.repair.facts), expected: S.repair.expected }, protect: { id: `protect-${id}`, facts: clone(S.protect.facts), expected: S.protect.expected } };
        commit(t, null);
        say(`Added rule ${id} (${whenText(scope.when)}). Approved by ${by}; both cases are now protected.`);
        resetCases();
        emit('table');
        return { ok: true, ruleId: id };
      });
    },

    // ---- baseline ------------------------------------------------------------------------------------------------
    /**
     * The owner's approval of the table and its cases as the original. Refused, with every problem listed, unless the
     * gate passes. Saved to this browser and restored on return only if the gate still passes then.
     */
    approveBaseline() {
      return act(() => {
        if (!nonEmpty(S.approver)) throw new WorkbenchError('needs-approver', 'Type your name first. A baseline is only approved by a named person.');
        const errors = errorsOf(S.table);
        if (errors.length) throw new WorkbenchError('invalid-table', `Fix the errors first. ${errors[0].message}`);
        if (!S.table.rows.some((r) => r.status === 'approved')) throw new WorkbenchError('nothing-approved', 'Approve at least one rule before approving the baseline.');
        const g = gateOf(S.table);
        if (!g.ok) throw rejected('gate-blocked', `Not approved. ${g.blockers.length} problem(s) must be fixed first. The table is unchanged.`, g.blockers);
        const rec = { format: BUILDER_FORMAT, table: clone(S.table), policyId: eng.policyId(S.table), approvedBy: S.approver.trim(), approvedAt: now() };
        const saved = { ...rec, seal: sealOf(rec) };
        if (!env.storage) throw new WorkbenchError('no-storage', 'This browser does not let the page save locally. Nothing was saved.');
        env.storage.setItem(BUILDER_KEY, JSON.stringify(saved));
        S.baseline = { table: clone(S.table), by: rec.approvedBy, at: rec.approvedAt, policyId: rec.policyId };
        S.restored = false;
        persistDraft();
        say(`Baseline approved by ${rec.approvedBy} and saved in this browser with ${S.table.precedents.length} protected case(s). From now on an edit that breaks one is rejected.`);
        emit('table');
      });
    },
    forgetBaseline() { try { env.storage?.removeItem(BUILDER_KEY); } catch { /* ignore */ } S.baseline = null; S.restored = false; persistDraft(); say('Forgot the saved baseline. Edits are no longer checked against it. The table is kept as an unapproved draft.'); emit('table'); return { ok: true }; },

    startBlank() { S.table = eng.createBlankTable('My policy'); S.baseline = null; S.restored = false; S.lastRepair = null; persistDraft(); resetCases(); say('Started a blank policy.'); emit('table'); return { ok: true }; },
    /** The policy file, marked with its approval, only while the approved baseline matches the table and passes the gate. */
    exportPolicy() {
      const a = A.approval();
      if (a.status !== 'current') return fail(new WorkbenchError('not-approved', `Only an approved, complete policy can be exported as approved. ${reasonLine(a)}`, { problems: a.gate.blockers }));
      const file = eng.exportPolicyFile(S.table);
      return { ok: true, file: { ...file, approval: { approvedBy: a.baseline.by, approvedAt: a.baseline.at, policyId: a.baseline.policyId } } };
    },
    book() { return tableToBook(S.table); },

    // ---- drafts ------------------------------------------------------------------------------------------------
    /** Keep the table now as an unapproved draft. It is also kept after every change. */
    saveDraft() {
      const ok = persistDraft({ explicit: true });
      if (!ok) return fail(new WorkbenchError('draft-not-saved', S.draft.note || 'The draft could not be saved.'));
      say(`Draft saved in this browser at ${S.draft.savedAt}. It is not owner-reviewed and is never used as an approved baseline.`);
      emit('draft');
      return { ok: true, savedAt: S.draft.savedAt };
    },
    /** Apply the unsaved changes found on top of the restored baseline. They go through the same checks as any edit. */
    restorePending() {
      return act(() => {
        if (!S.pending) throw new WorkbenchError('no-pending', 'There are no unsaved changes to restore.');
        const p = S.pending;
        commit(clone(p.table), `Restored the unsaved changes saved at ${p.savedAt}. They are a draft on top of the approved baseline: the approval no longer covers them.`);
        S.lastRepair = p.lastRepair; S.draft = { ...S.draft, restored: true };
        persistDraft();
        resetCases();
        emit('table');
        return { ok: true };
      });
    },
    /** Drop the unsaved changes; the table stays as the approved baseline. */
    discardPending() {
      if (!S.pending) return { ok: true };
      S.pending = null;
      persistDraft();
      say('Discarded the unsaved changes. The table is the approved baseline.');
      emit('draft');
      return { ok: true };
    },
    /** The draft as a file: a different format from the approved policy file, with no approval in it. */
    draftFile() {
      const rec = draftRecord();
      return { name: `${slug(S.table.name)}.draft.json`, text: `${JSON.stringify(rec, null, 2)}\n`, type: 'application/json' };
    },
    /** Open a draft file. The table becomes the working table, as a draft; nothing is approved and no baseline is set. */
    openDraftFile(text) {
      return act(() => {
        let raw;
        try { raw = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch (e) { throw new WorkbenchError('bad-json', `The draft file is not valid JSON (${e.message}).`); }
        const r = checkDraft(raw);
        if (!r.ok) throw new WorkbenchError('bad-draft', r.error);
        commit(clone(r.draft.table), `Opened the draft "${r.draft.table.name}". It is a draft: not reviewed and not approved.`);
        S.lastRepair = r.draft.lastRepair ?? null;
        persistDraft();
        resetCases();
        emit('table');
        return { ok: true };
      });
    },

    // ---- amendment hand-off --------------------------------------------------------------------------------------
    /**
     * The authored objects of an amendment, ready for the /review workbench: the approved baseline (as it was approved), the table as it
     * stands now, the Markdown of each, the repair and protect cases the owner entered, the owner's wording and the selected facts.
     * It is refused, with the reason, while there is no approved baseline, the table does not pass the approval checks, or nothing changed.
     */
    handoff() {
      if (!S.baseline) return { ok: false, code: 'no-baseline', error: 'Approve the baseline first. An amendment is compared with the baseline you approved.' };
      const g = gateOf(S.table);
      if (!g.ok) return { ok: false, code: 'gate-blocked', error: `The table does not pass the approval checks yet, so it cannot be reviewed as an amendment. ${g.blockers[0]?.message ?? ''}`, problems: g.blockers };
      const baseBook = tableToBook(S.baseline.table);
      const candBook = tableToBook(S.table);
      if (canonical(baseBook) === canonical(candBook)) return { ok: false, code: 'no-change', error: 'Nothing has changed since the approved baseline. Make a change, such as a new rule or a corrected condition, then review it.' };
      const lr = S.lastRepair;
      // The owner's two cases, as the table carries them now (saved with the repair, or already promised under another id).
      const carried = (c) => {
        const p = c && S.table.precedents.find((x) => canonical(x.facts) === canonical(c.facts) && x.expected === c.expected);
        return p ? { id: p.id, facts: clone(p.facts), expected: p.expected } : null;
      };
      const repair = carried(lr?.repair);
      const protect = [carried(lr?.protect)].filter(Boolean);
      return {
        ok: true, origin: 'builder',
        baseline: { name: baseBook.name, book: baseBook, source: renderSource(baseBook), digest: bookDigest(baseBook) },
        proposal: { name: candBook.name, book: candBook, source: renderSource(candBook), digest: bookDigest(candBook) },
        cases: { repair, protect }, facts: repair ? clone(repair.facts) : null, wording: lr?.wording ?? null,
        approvedBy: S.baseline.by, approvedAt: S.baseline.at,
      };
    },
    /** Files the table can offer on its own: its labeled Markdown (the approved baseline's when there is one) and the draft. */
    files(kind) {
      if (kind === 'originalSource') {
        const book = tableToBook(S.baseline?.table ?? S.table);
        return { name: `${slug(book.name)}.original-source.md`, text: renderSource(book), type: 'text/markdown', of: S.baseline ? 'baseline' : 'table' };
      }
      if (kind === 'draft') return A.draftFile();
      return null;
    },
  };
  const baselineRestored = restore();
  if (draftStore) restoreDraft(baselineRestored);
  replan();
  return A;
}
