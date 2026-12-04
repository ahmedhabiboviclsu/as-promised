// The /review desk without a DOM: one session object that holds the owner's work and exposes every action as a
// plain async function. The DOM view (review-view.mjs) only calls these and repaints; tests and other callers can
// use them directly. Nothing here approves anything on its own: an approval is recorded only when `approve(name)`
// is called with a non-empty name on a review that passes right now. That approval is bound to the exact version it was given for
// (reviewIdentity below) and is dropped the moment the work on screen is any other version.
import {
  WorkbenchError, readBaseline, renderSource, appendRuleToSource, checkedBook, bookDigest, textDigest, parseJsonText, isObj, clone, sameFacts,
} from './book.mjs';
import { prepare, factsAt, explain, explainWhereDefined } from './engine.mjs';
import { planRepair, newScopeState, choose, undo, summarize, pickScope, buildProposal, suggestConditions } from './scope.mjs';
import { assess, explainBoth, readProposal } from './amend.mjs';
import { buildReceipt, verifyReceipt, readReceipt, compareWithReceipt, reviewBody, approvalDigest, receiptApprovalDigest } from './receipt.mjs';
import { buildLink, replayLink } from './link.mjs';
import { isFixtureId, archiveLinkFor, FIXTURE_IDS } from './archive.mjs';
import { buildOfflineHtml } from './offline.mjs';
import { rcReadV1Receipt, rcVerifyV1Receipt } from '../replay-compat-model.mjs';

export const STORE_KEY = 'loom.review.saved.v1';
export const MAX_SAVED = 20;
const pretty = (v) => `${JSON.stringify(v, null, 2)}\n`;
export const slug = (s) => String(s || 'policy').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'policy';

/** Outcomes a book can decide, in rule order, plus those its promises expect. */
export function outcomesOf(book) {
  const out = [];
  for (const r of book.rules ?? []) if (isObj(r.then) && typeof r.then.decide === 'string' && !out.includes(r.then.decide)) out.push(r.then.decide);
  for (const p of book.precedents ?? []) if (typeof p.expected === 'string' && !out.includes(p.expected)) out.push(p.expected);
  return out;
}

const firstFacts = (book) => Object.fromEntries(Object.entries(book.inputs).map(([k, v]) => [k, v[0]]));

/**
 * @param env.fetchJson async (path) => parsed JSON (throws on HTTP errors)
 * @param env.checker  the public checker module ({preparePolicy}) or null
 * @param env.storage  Storage-like or null     env.now () => ISO text
 * @param env.engineSource async () => text of replay-compat-engine.mjs (only needed for the offline page)
 */
export function createReviewSession(env = {}) {
  const now = env.now ?? (() => new Date().toISOString());
  const listeners = new Set();
  const S = {
    mode: 'amendment', example: null, exampleEdition: null, exampleSummary: '',
    baseline: null, repair: null, protect: [],
    plan: null, planError: '', scope: newScopeState(), ruleSource: null, ruleId: null, teachOpen: false,
    proposalText: '', sourceText: '', proposalFrom: 'none', proposalEdited: false, sourceEdited: false,
    facts: {}, assessment: null, assessError: '',
    // The facts a verified receipt selected (its authenticated selection). The live Why opens on them. Null when no verified receipt is open.
    selection: null,
    // approval: { by, at, digest } and only while digest is the fingerprint of the review on screen. approvalNote says why one is gone.
    approval: null, approvalNote: '', saved: null, replay: null, reopened: null, comparison: null, notice: '', error: '',
    // The verified negative review state (a reopened archived receipt whose failing review was recalculated), the rule that a
    // saved promise must be carried unchanged once such a review is edited, and where the work came from.
    denial: null, carry: false, handoff: null,
  };
  const emit = (what) => { for (const fn of listeners) fn(what, S); };
  const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
  const fail = (e) => { S.error = e instanceof Error ? e.message : String(e); S.notice = ''; emit('message'); return { ok: false, error: S.error, code: e?.code }; };
  const say = (text) => { S.notice = text; S.error = ''; emit('message'); };
  /** The refusal for a denied review: the same words from every path that could record a name or write a receipt. */
  const denied = (head) => {
    const d = S.denial;
    const why = d.blockers.length ? d.blockers.join('; ') : d.summary;
    return { ...fail(new WorkbenchError('denied-receipt', `${head}: this review is a verified denial (${why}). Edit the proposal or start a new review from the baseline, and let every check pass first.`)), blockers: d.blockers.map((message) => ({ code: 'denied-receipt', message })) };
  };

  // ---- derived -------------------------------------------------------------------------------------------------
  const prepared = () => (S.baseline ? prepare(S.baseline.book) : null);

  function replan() {
    S.plan = null; S.planError = '';
    const p = prepared();
    if (!p?.ok || !S.repair) return;
    try {
      const protect = S.protect.filter((c) => c.expected);
      if (!S.repair.expected) { S.planError = 'Choose the result you want for the repair case.'; return; }
      if (!protect.length) { S.planError = 'Choose a case to protect and the result it must keep.'; return; }
      S.plan = planRepair(p, { repair: S.repair, protect }, { ruleId: S.ruleId ?? undefined });
      if (S.plan.status === 'already-satisfied') S.planError = S.plan.notes.join(' ');
    } catch (e) { S.planError = e.message; }
  }

  let rev = 0; // counts every change of the work on screen; an async result that began under an older value is stale
  let loadSeq = 0; // counts baseline switches; a slower example fetch that began before one never replaces the newer work
  let loadCalls = 0; // counts example requests; only the newest one may be applied

  /** Everything an approval is about, for the review on screen: null when there is no proposal to describe. */
  const bodyNow = () => {
    const a = S.assessment;
    if (!S.baseline || !a?.proposalBook) return null;
    return reviewBody({ assessment: a, baseline: { book: S.baseline.book, source: S.baseline.source ?? '' }, proposal: { book: a.proposalBook, source: S.sourceText }, cases: a.promises, example: S.example });
  };
  /**
   * The identity of the review on screen: the fingerprint of its baseline, proposal, wording, chosen and saved expectations and every
   * recalculated result. Null unless this review passes right now, so only a passing, specific review has one. An approval is
   * authority only while it carries exactly this value; a name and a time alone are never authority.
   */
  function reviewIdentity() {
    if (S.denial || !S.assessment?.canSave) return null;
    const body = bodyNow();
    return body ? approvalDigest(body) : null;
  }
  /** After any change: an approval or a sealed result that no longer describes the work on screen is dropped, never carried over. */
  function reconcile() {
    rev += 1;
    const now = reviewIdentity();
    if (S.approval && S.approval.digest !== now) {
      S.approvalNote = `The approval by ${S.approval.by} was withdrawn: it covered a version that is no longer on screen${now ? '' : ', and the review does not pass now'}. This is a new review and needs a fresh approval.`;
      S.approval = null;
    }
    if (S.saved) {
      const body = bodyNow();
      if (!body || receiptApprovalDigest(S.saved.receipt) !== approvalDigest(body)) S.saved = null;
    }
  }

  function compute() {
    S.assessment = null; S.assessError = '';
    if (!S.baseline) return;
    if (!S.proposalText.trim()) return;
    try {
      const cases = {
        repair: S.repair?.expected ? { id: S.repair.id, facts: S.repair.facts, expected: S.repair.expected } : null,
        protect: S.protect.filter((c) => c.expected).map((c) => ({ id: c.id, facts: c.facts, expected: c.expected })),
      };
      S.assessment = assess({
        baseline: { book: S.baseline.book, source: S.baseline.source },
        // Every saved promise of the baseline must be carried unchanged in the proposal, in every owner review: a dropped or renamed
        // promise blocks Approve and Save (the same rule as the root `approve` and the signed review), not only a reopened denial.
        proposal: { text: S.proposalText, source: S.sourceText }, cases, checker: env.checker ?? null, requireCarried: true,
      });
    } catch (e) { S.assessError = e.message; }
  }
  function recompute() { compute(); reconcile(); }

  const refresh = (what = 'all') => { replan(); recompute(); emit(what); };

  function setBaseline(b, { example = null } = {}) {
    const p = prepare(b.book);
    loadSeq += 1; rev += 1;
    S.baseline = { ...b, prepared: undefined };
    if (!p.ok) { S.baseline.invalid = p.errors; }
    S.example = example; S.facts = p.ok ? firstFacts(b.book) : {}; S.selection = null;
    S.scope = newScopeState(); S.ruleSource = null; S.ruleId = null; S.teachOpen = false; S.saved = null; S.approval = null; S.approvalNote = ''; S.replay = null; S.reopened = null; S.comparison = null; S.denial = null; S.carry = false; S.handoff = null;
    S.proposalText = ''; S.sourceText = S.baseline.source ?? ''; S.proposalFrom = 'none'; S.proposalEdited = false; S.sourceEdited = false;
    const prec = b.book.precedents ?? [];
    S.repair = { id: 'repair', facts: firstFacts(b.book), expected: '' };
    S.protect = [prec.length ? { id: prec[0].id, facts: clone(prec[0].facts), expected: prec[0].expected } : { id: 'protect', facts: firstFacts(b.book), expected: '' }];
  }

  // ---- actions -------------------------------------------------------------------------------------------------

  /**
   * An archived `precedent-loom/review-1` receipt (replay-compat interoperable verifier). It is recomputed with the
   * portable engine; only a receipt that recomputes exactly restores its books. Native receipts take the path below.
   */
  function openV1Receipt(receipt) {
    const v = rcVerifyV1Receipt(receipt);
    S.reopened = { verification: v, receipt };
    if (!v.ok) {
      emit('reopen');
      return { ...fail(new WorkbenchError('receipt-invalid', `The receipt does not recalculate: ${v.checks.filter((c) => !c.ok).map((c) => c.detail).join(' ')}`)), verification: v };
    }
    setBaseline({ name: receipt.base.book.name, book: receipt.base.book, digest: bookDigest(receipt.base.book), source: receipt.base.source, kind: 'receipt', checked: true, sourceFrom: 'receipt', notes: [] });
    if (receipt.candidate) { S.proposalText = pretty(receipt.candidate.book); S.sourceText = receipt.candidate.source; S.proposalFrom = 'receipt'; }
    S.facts = { ...receipt.selected };
    S.selection = receipt.selected ? { ...receipt.selected } : null;
    // A verdict receipt is a ruling for one set of facts: it opens in the verdict view with those facts. An amendment keeps the change desk.
    S.mode = receipt.kind === 'verdict' ? 'verdict' : 'amendment';
    S.reopened = { verification: v, receipt };
    // The common negative state is set before anything is painted, so no button, heading or reducer can run on a stale "ready".
    if (v.denial) { S.denial = denialOf(receipt, v); S.carry = true; }
    refresh('baseline');
    emit('mode');
    emit('reopen');
    if (v.denial) say(`Reopened the ${receipt.kind} receipt (${receipt.verifier}). Its evidence was recalculated and matches: the review was denied (${S.denial.summary}). It cannot be approved or saved, and nothing was approved.`);
    else if (receipt.kind === 'verdict') say(`Reopened the verdict receipt (${receipt.verifier}). Its ruling was recalculated and matches; the facts it recorded are selected.`);
    else say(`Reopened the ${receipt.kind} receipt (${receipt.verifier}). Its evidence was recalculated and matches.`);
    return { ok: true, verification: v };
  }

  /** What a verified denial says, in the owner's terms: the lost case (with its facts and expectation), the failed expectation, the source finding. */
  function denialOf(receipt, v) {
    const ev = v.recomputed.evidence;
    const promises = new Map((receipt.base?.book?.precedents ?? []).map((p) => [p.id, p]));
    const lost = ev.lost.map((id) => ({ id, facts: promises.get(id)?.facts ?? null, expected: promises.get(id)?.expected ?? null }));
    const failures = ev.failures.map((f) => ({ id: f.id, expected: f.expected, actual: f.actual }));
    const sources = ev.sources.map((s) => ({ id: s.id, why: s.why, affected: s.affected }));
    const unadjudicated = (v.unadjudicated ?? []).map((u) => ({ facts: u.facts, outcome: u.outcome ?? null, before: u.before ?? null }));
    const bits = [
      ...lost.map((l) => `lost case ${l.id}`),
      ...failures.map((f) => `case ${f.id} expects ${f.expected} but gets ${f.actual ?? 'no decision'}`),
      ...sources.map((s) => `clause ${s.id} source ${s.why}, ${s.affected} assignment${s.affected === 1 ? '' : 's'} affected`),
      ...unadjudicated.slice(0, 5).map((u) => {
        const at = Object.entries(u.facts).map(([k, x]) => `${k}=${x}`).join(', ');
        return u.before === null ? `the new assignment ${at} (outside the previous domain) has no case that adjudicates it` : `the changed assignment ${at} (${u.before} before, ${u.outcome ?? 'no decision'} now) has no case that adjudicates it`;
      }),
      ...(unadjudicated.length > 5 ? [`and ${unadjudicated.length - 5} more changed or new assignment(s) have no case that adjudicates them`] : []),
    ];
    return { fingerprint: receipt.fingerprint, kind: receipt.kind, receipt, lost, failures, sources, unadjudicated, blockers: [...v.adoption.blockers], summary: bits.join('; ') || 'the recalculated review did not pass' };
  }

  /** The owner changed the denied work: the denial no longer describes it, so every check starts again (saved promises must now be carried unchanged). */
  function leaveDenial() {
    if (!S.denial) return;
    S.denial = null;
    S.notice = 'You changed the denied proposal. The earlier denial no longer applies to this work: every promise is checked again, and each saved promise must be in the proposal unchanged before it can be approved or saved.';
    S.error = '';
    emit('denial');
  }
  const actions = {
    state: S, subscribe,

    async listExamples() { return (await env.fetchJson('/api/review/examples')).examples; },

    /**
     * Open a registered fixture (shipping, airline-broad, airline-narrow, kiro-narrow, airline-active) and, with
     * `teach`, open the teach interaction on it: the "Where should the new rule apply?" chooser, with every
     * candidate scope listed. This is what /review?fixture=<id>&teach=1 does on arrival, with no click.
     */
    async openFixture(id, { teach = false } = {}) {
      if (!isFixtureId(id)) return fail(new WorkbenchError('unknown-fixture', `There is no fixture "${id}". Choose one of ${FIXTURE_IDS.join(', ')}.`));
      const r = await actions.loadExample(id);
      if (r.ok && teach) actions.openTeach();
      return r;
    },

    /** Open the teach interaction (the scope chooser) for the work on screen. Loading anything else closes it again. */
    openTeach() {
      if (!S.baseline) return fail(new WorkbenchError('no-baseline', 'Open a baseline first.'));
      S.mode = 'amendment'; S.teachOpen = true; emit('teach');
      return { ok: true };
    },

    async loadExample(id) {
      const started = loadSeq; const call = ++loadCalls;
      try {
        const ex = await env.fetchJson(`/api/review/example/${encodeURIComponent(id)}`);
        // The newest request wins, and anything that switched the baseline while this was loading is newer work: a stale answer is dropped.
        if (call !== loadCalls || started !== loadSeq) return { ok: false, stale: true, error: 'A newer review was opened while this example was loading; the older answer was dropped.' };
        setBaseline({ name: ex.baseline.book.name, book: ex.baseline.book, digest: ex.baseline.sha256, source: ex.baseline.source, kind: 'example', checked: true, sourceFrom: 'example', notes: [ex.notice].filter(Boolean) }, { example: id });
        S.exampleEdition = ex.edition; S.exampleSummary = ex.summary ?? ''; S.exampleTitle = ex.title; S.exampleApprovals = ex.approvals ?? null;
        S.repair = { id: ex.scenario.repair.id ?? 'repair', facts: clone(ex.scenario.repair.facts), expected: ex.scenario.repair.expected };
        S.protect = [{ id: ex.scenario.protect.id ?? 'protect', facts: clone(ex.scenario.protect.facts), expected: ex.scenario.protect.expected }];
        if (ex.proposal) {
          S.proposalText = pretty(ex.proposal.book); S.sourceText = ex.proposal.source; S.proposalFrom = 'example';
        }
        S.mode = 'amendment';
        refresh('baseline');
        say(`Loaded the example "${ex.title}". ${ex.proposal ? 'Its proposal is checked against every case below.' : 'Choose where the new rule should apply.'}`);
        return { ok: true };
      } catch (e) { return fail(e); }
    },

    /** Baseline JSON text: checked {sha256, book}, raw book, policy document, or finite table/exhibit. */
    importBaseline(text, name = '') {
      try {
        const b = readBaseline(text);
        const hasSource = typeof b.source === 'string';
        setBaseline({ name: b.book.name, book: b.book, digest: b.digest, source: hasSource ? b.source : renderSource(b.book), kind: b.kind, checked: b.checked, sourceFrom: hasSource ? 'file' : 'generated', notes: b.notes, fileName: name }, { example: null });
        if (b.scenario) {
          S.repair = { id: 'repair', facts: clone(b.scenario.repair.facts), expected: b.scenario.repair.expected };
          S.protect = [{ id: 'protect', facts: clone(b.scenario.protect.facts), expected: b.scenario.protect.expected }];
        }
        refresh('baseline');
        const p = prepared();
        if (!p.ok) return fail(new WorkbenchError('invalid-book', `The baseline was read but has errors. First: ${p.errors[0].message}`));
        say(`Read ${b.kind === 'checked' ? 'the checked baseline (its fingerprint matches)' : `the ${b.kind} baseline`} "${b.book.name}": ${b.book.rules.length} rules.${b.checked ? '' : ' It carries no fingerprint.'}`);
        return { ok: true, kind: b.kind, checked: b.checked };
      } catch (e) { return fail(e); }
    },

    /** Labeled Markdown for the baseline. */
    importBaselineSource(text) {
      if (!S.baseline) return fail(new WorkbenchError('no-baseline', 'Open the baseline JSON first.'));
      leaveDenial();
      S.baseline.source = String(text); S.baseline.sourceFrom = 'file';
      if (!S.sourceEdited && S.proposalFrom === 'none') S.sourceText = String(text);
      refresh('baseline');
      say('Read the baseline Markdown. It is checked against the book rule by rule.');
      return { ok: true };
    },

    setMode(mode) {
      if (mode !== 'verdict' && mode !== 'amendment') return fail(new WorkbenchError('bad-mode', 'The mode is verdict or amendment.'));
      S.mode = mode; emit('mode'); return { ok: true };
    },

    setFact(name, value) { S.facts = { ...S.facts, [name]: value }; emit('facts'); },
    setFacts(facts) { S.facts = { ...facts }; emit('facts'); },

    /** role: 'repair' or {protect: index}. patch: {facts?, expected?, id?} */
    setCase(which, patch) {
      if (which === 'repair') S.repair = { ...S.repair, ...patch, facts: { ...S.repair.facts, ...(patch.facts ?? {}) } };
      else {
        const i = which.protect ?? 0;
        S.protect = S.protect.map((c, j) => (j === i ? { ...c, ...patch, facts: { ...c.facts, ...(patch.facts ?? {}) } } : c));
      }
      S.scope = newScopeState();
      refresh('cases');
      return { ok: true };
    },
    addProtect() {
      const i = S.protect.length + 1;
      S.protect = [...S.protect, { id: `protect-${i}`, facts: firstFacts(S.baseline.book), expected: '' }];
      refresh('cases'); return { ok: true };
    },
    removeProtect(i) {
      if (S.protect.length <= 1) return fail(new WorkbenchError('needs-protect', 'Keep at least one protected case.'));
      S.protect = S.protect.filter((_, j) => j !== i); S.scope = newScopeState(); refresh('cases'); return { ok: true };
    },

    chooseScope(field, choice) { S.scope = choose(S.scope, field, choice); emit('scope'); return { ok: true, summary: actions.scopeSummary() }; },
    undoScope() { S.scope = undo(S.scope); emit('scope'); return { ok: true, summary: actions.scopeSummary() }; },
    resetScope() { S.scope = newScopeState(); emit('scope'); return { ok: true }; },
    scopeSummary() { return S.plan ? summarize(S.plan, S.scope) : null; },
    suggestions() { return S.plan ? suggestConditions(S.plan) : null; },

    setRuleWording(text) {
      S.ruleSource = String(text).trim() === '' ? null : String(text);
      emit('wording');
      return { ok: true };
    },

    /** Turn the owner's scope into the proposal book and Markdown. `key` picks one listed scope; otherwise the narrowest survivor of the choices. */
    useScope(key) {
      if (!S.plan || S.plan.status !== 'ready') return fail(new WorkbenchError('no-plan', S.planError || 'Choose both cases and their expected results first.'));
      leaveDenial();
      const sum = summarize(S.plan, S.scope);
      const scope = key ? S.plan.scopes.find((s) => s.key === key && s.plausible) : pickScope(sum);
      if (!scope) return fail(new WorkbenchError('scope-open', sum.count ? `${sum.count} scopes still differ in what they change (${sum.changedMin} to ${sum.changedMax} decisions). Choose for the open fields, or pick one scope from the list.` : 'No plausible scope matches your choices. Press Undo.'));
      const book = buildProposal(S.baseline.book, S.plan, scope.fields, { source: S.ruleSource ?? undefined });
      const rule = book.rules[book.rules.length - 1];
      S.proposalText = pretty(book);
      S.sourceText = appendRuleToSource(S.baseline.source ?? renderSource(S.baseline.book), rule);
      S.proposalFrom = 'scope'; S.proposalEdited = false; S.sourceEdited = false; S.chosenScope = scope.key;
      S.saved = null;
      recompute(); emit('proposal');
      say(`Built the proposal: ${rule.id} applies when ${scope.text}. Check the impact below before saving.`);
      return { ok: true, scope, rule };
    },

    /**
     * The owner's explicit decision that one changed assignment is meant to give the result the proposal gives: a case that names exactly
     * those facts is added to the proposal. Nothing is chosen for the owner: the facts must be listed as unadjudicated by the review on
     * screen, and a case that already names them with another result is refused, not replaced.
     */
    adjudicateChange(facts, { id } = {}) {
      const a = S.assessment;
      if (!a?.proposalBook) return fail(new WorkbenchError('no-proposal', 'Build a proposal first.'));
      const row = (a.unadjudicated ?? []).find((r) => sameFacts(r.facts, facts));
      if (!row) return fail(new WorkbenchError('not-open', 'No unadjudicated change has exactly these facts.'));
      if (row.after.kind !== 'decided') return fail(new WorkbenchError('no-decision', 'The proposal gives no decision for these facts. Change its rules first; a case cannot expect a missing decision.'));
      const book = clone(a.proposalBook);
      const named = (book.precedents ?? []).filter((p) => sameFacts(p.facts, row.facts));
      if (named.some((p) => p.expected !== row.after.outcome)) return fail(new WorkbenchError('case-contradicts', `A case already names these facts and expects ${named[0].expected}, but the proposal gives ${row.after.outcome}. Keep that expectation and change the rules, or ask the owner.`));
      const ids = new Set((book.precedents ?? []).map((p) => p.id));
      let pid = id ?? `adjudicate-${(book.precedents ?? []).length + 1}`;
      for (let n = 2; ids.has(pid); n++) pid = `${id ?? 'adjudicate'}-${n}`;
      book.precedents = [...(book.precedents ?? []), { id: pid, facts: clone(row.facts), expected: row.after.outcome }];
      leaveDenial();
      S.proposalText = pretty(book); S.proposalEdited = true; S.saved = null;
      recompute(); emit('proposal');
      say(`Recorded your decision: ${Object.entries(row.facts).map(([k, v]) => `${k}=${v}`).join(', ')} gives ${row.after.outcome}. Approval still needs your name on the version on screen.`);
      return { ok: true, id: pid };
    },

    editProposal(text) { leaveDenial(); S.proposalText = String(text); S.proposalEdited = true; S.proposalFrom = 'manual'; S.saved = null; recompute(); emit('assessment'); return { ok: true }; },
    editSource(text) { leaveDenial(); S.sourceText = String(text); S.sourceEdited = true; S.saved = null; recompute(); emit('assessment'); return { ok: true }; },
    importProposal(text) {
      try {
        const book = readProposal(text);
        leaveDenial();
        S.proposalText = pretty(book); S.proposalEdited = false; S.proposalFrom = 'import'; S.saved = null;
        if (!S.sourceEdited && !S.sourceText) S.sourceText = renderSource(book);
        recompute(); emit('proposal'); say(`Read the proposal "${book.name}" with ${book.rules.length} rules.`);
        return { ok: true };
      } catch (e) { return fail(e); }
    },
    importProposalSource(text) { leaveDenial(); S.sourceText = String(text); S.sourceEdited = true; recompute(); emit('proposal'); say('Read the proposal Markdown.'); return { ok: true }; },
    /** Put the proposal's wording into the Markdown exactly, replacing the Markdown text. */
    regenerateSource() {
      try { const book = readProposal(S.proposalText); leaveDenial(); S.sourceText = renderSource(book); S.sourceEdited = false; recompute(); emit('proposal'); say('Rewrote the Markdown from the book. Check that it still says what you mean.'); return { ok: true }; } catch (e) { return fail(e); }
    },

    approve(name) {
      const by = String(name ?? '').trim();
      if (S.denial) return denied('Approval not recorded');
      // Only a review that passes right now, as a specific version, can be approved. Every button, key and caller ends here.
      const identity = reviewIdentity();
      if (!identity) {
        const a = S.assessment;
        const why = !S.baseline ? 'Open a baseline first.' : !a ? 'Build a proposal first: there is nothing specific to approve yet.' : `This review does not pass (${a.blockers[0]?.message ?? 'it has errors'}). Every check must pass first.`;
        return { ...fail(new WorkbenchError('approval-not-ready', `Approval not recorded: ${why}`)), blockers: a?.blockers ?? [] };
      }
      if (!by) return fail(new WorkbenchError('needs-approver', 'Type your name to approve. An approval is only recorded under a named person.'));
      S.approval = { by, at: now(), digest: identity }; S.approvalNote = ''; S.saved = null; emit('approval'); say(`Approval recorded for ${by}. Save to put it in the receipt.`); return { ok: true };
    },
    withdrawApproval() { S.approval = null; S.approvalNote = ''; S.saved = null; emit('approval'); return { ok: true }; },
    /** The reviewer field changed: an approval under another name is not the one now typed, so it is withdrawn. */
    noteReviewer(name) {
      if (!S.approval || String(name ?? '').trim() === S.approval.by) return { ok: true };
      S.approvalNote = `The approval by ${S.approval.by} was withdrawn because the reviewer name changed. Approve again under the name you mean.`;
      S.approval = null; S.saved = null; emit('approval');
      return { ok: true, withdrawn: true };
    },

    save() {
      if (!S.assessment) return fail(new WorkbenchError('nothing-to-save', 'There is no proposal to save yet.'));
      // A reopened v1 receipt that is a verified denial stays denied until the proposal or its Markdown is changed.
      if (S.denial) return denied('Not saved');
      if (!S.assessment.canSave) return { ...fail(new WorkbenchError('blocked', `Not saved: ${S.assessment.blockers[0].message}`)), blockers: S.assessment.blockers };
      const a = S.assessment;
      // The approval goes into the receipt only if it is for exactly this version, recomputed now. Otherwise this saves with no approval.
      const identity = reviewIdentity();
      let approval = S.approval;
      if (approval && approval.digest !== identity) {
        S.approvalNote = `The approval by ${approval.by} was withdrawn: it covered a version that is not the one being saved. Nothing was carried over.`;
        S.approval = null; approval = null;
      }
      const receipt = buildReceipt({
        assessment: a, baseline: { book: S.baseline.book, source: S.baseline.source ?? '' }, proposal: { book: a.proposalBook, source: S.sourceText },
        cases: a.promises, approval, now, example: S.example,
      });
      S.saved = { receipt, candidateText: pretty(checkedBook(a.proposalBook)), sourceText: S.sourceText, at: now() };
      try {
        const list = actions.listSaved().filter((x) => x.id !== receipt.sha256);
        list.unshift({ id: receipt.sha256, title: `${a.proposalBook.name} (${receipt.proposal.sha256.slice(0, 8)})`, savedAt: S.saved.at, receipt });
        env.storage?.setItem(STORE_KEY, JSON.stringify(list.slice(0, MAX_SAVED)));
      } catch { /* storage unavailable or full: files can still be downloaded */ }
      emit('saved'); say(`Saved. The receipt records ${receipt.approval.recorded ? `an approval by ${receipt.approval.by}` : 'no approval'}.`);
      return { ok: true, receipt };
    },

    /** Receipt for a blocked proposal: a finding to hand to the owner. Never an approval. */
    findingReceipt() {
      const a = S.assessment;
      if (!a?.proposalBook) return fail(new WorkbenchError('nothing-to-save', 'There is no valid proposal to describe.'));
      return { ok: true, receipt: buildReceipt({ assessment: a, baseline: { book: S.baseline.book, source: S.baseline.source ?? '' }, proposal: { book: a.proposalBook, source: S.sourceText }, cases: a.promises, approval: null, now, example: S.example }) };
    },

    listSaved() {
      try { const v = JSON.parse(env.storage?.getItem(STORE_KEY) ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
    },

    /** Files the owner can download. Candidate and Markdown only exist after a successful save. */
    files(kind) {
      const base = slug(S.baseline?.name);
      // The original policy is always available once it is open: the checked book and its labeled Markdown, exactly as read.
      if (kind === 'baseline') return S.baseline ? { name: `${base}.baseline.json`, text: pretty(checkedBook(S.baseline.book)), type: 'application/json' } : null;
      if (kind === 'baselineSource') return S.baseline ? { name: `${base}.baseline.md`, text: S.baseline.source ?? renderSource(S.baseline.book), type: 'text/markdown' } : null;
      // A verified denial is valid evidence: its own receipt can be taken away, labeled as denied. Nothing else is a result of it.
      if (S.denial) return kind === 'receipt' ? { name: `${base}.denied.receipt.json`, text: pretty(S.denial.receipt), type: 'application/json' } : null;
      if (kind === 'receipt') {
        const r = S.saved?.receipt ?? (actions.findingReceipt().receipt ?? null);
        if (!r) return null;
        return { name: `${base}.receipt.json`, text: pretty(r), type: 'application/json' };
      }
      if (!S.saved) return null;
      if (kind === 'candidate') return { name: `${base}.candidate.json`, text: S.saved.candidateText, type: 'application/json' };
      if (kind === 'source') return { name: `${base}.candidate.md`, text: S.saved.sourceText, type: 'text/markdown' };
      return null;
    },

    async offlineHtml() {
      if (!S.saved) throw new WorkbenchError('not-saved', 'Save the amendment first.');
      const saved = S.saved; const at = rev;
      const engineSource = await env.engineSource();
      // The work may have changed while the engine text was loading: a page for the old version must not be handed out as the new one.
      if (S.saved !== saved || at !== rev) throw new WorkbenchError('stale', 'The review changed while the page was being built. Save it again and download once more.');
      const r = S.saved.receipt; const a = S.assessment;
      return buildOfflineHtml({
        title: `${S.baseline.name}: amendment review`, engineSource,
        baseline: { book: S.baseline.book, source: S.baseline.source ?? '', sha256: bookDigest(S.baseline.book), sourceSha256: textDigest(S.baseline.source ?? '') },
        proposal: { book: a.proposalBook, source: S.sourceText, sha256: bookDigest(a.proposalBook), sourceSha256: textDigest(S.sourceText) },
        cases: a.promises.map((p) => ({ id: p.id, facts: p.facts, expected: p.expected })), receipt: r, facts: S.repair?.facts,
        note: 'Choose any facts below. This page recomputes the baseline and the proposal with the engine inside this file. Nothing is sent anywhere.',
      });
    },

    /**
     * Public links that replay from the server's published books. Empty when this work is not a public fixture or edition.
     * A loaded historical fixture gets archive links (zero-based public index, receipt fingerprint, see archive.mjs): the
     * receipt is sealed again from the books on screen, which must be the fixture's books byte for byte. A published
     * edition that is not a fixture gets the earlier edition links.
     */
    async links({ only = null } = {}) {
      const out = {};
      if (S.denial) return out; // a denied review has nothing to publish
      const at = rev;
      const want = (k) => !only || only === k; // only: 'verdict' or 'amendment' computes just that link
      try {
        const p = S.baseline ? prepared() : null;
        const fixture = S.example && isFixtureId(S.example) ? S.example : null;
        if (fixture && p?.ok) {
          const ar = await env.fetchJson(`/api/review/archive/${encodeURIComponent(fixture)}`);
          if (want('verdict') && bookDigest(S.baseline.book) === bookDigest(ar.verdict.book) && S.baseline.source === ar.verdict.source) {
            out.verdict = archiveLinkFor(ar, { kind: 'verdict', facts: S.facts }).link;
          }
          const am = ar.amendment;
          if (want('amendment') && am && S.assessment?.proposalBook && bookDigest(S.baseline.book) === bookDigest(am.base.book) && bookDigest(S.assessment.proposalBook) === bookDigest(am.candidate.book) && S.sourceText === am.candidate.source && S.repair) {
            out.amendment = archiveLinkFor(ar, { kind: 'amendment', facts: S.repair.facts }).link;
          }
        }
        if (!out.verdict && !out.amendment && S.baseline && p?.ok) {
          const editions = (await env.fetchJson('/api/review/editions')).editions;
          const idx = (facts) => { let at = 0; for (const n of p.c.inputNames) at = at * p.c.domains.get(n).length + p.c.domains.get(n).indexOf(facts[n]); return at + 1; };
          const pub = editions.find((e) => e.sha256 === bookDigest(S.baseline.book));
          if (pub && want('verdict')) out.verdict = buildLink({ edition: pub.edition, kind: 'verdict', index: idx(S.facts), sha256: pub.sha256 });
          const ed = want('amendment') && S.exampleEdition ? await env.fetchJson(`/api/review/edition/${S.exampleEdition}`) : null;
          if (ed?.amendment && S.assessment?.proposalBook) {
            const digest = bookDigest(S.assessment.proposalBook);
            const pick = ['broad', 'scoped'].find((k) => ed.amendment[k] && bookDigest(ed.amendment[k].book) === digest);
            if (pick && S.repair) out.amendment = buildLink({ edition: ed.edition, kind: 'amendment', index: idx(S.repair.facts), sha256: digest });
          }
        }
      } catch { /* no public edition reachable: no link */ }
      return at === rev ? out : {}; // links computed for work that has since changed describe nothing on screen
    },

    async replay(text) {
      const r = await replayLink(text, {
        checker: env.checker ?? null,
        fetchArchive: async (id) => {
          try { return await env.fetchJson(`/api/review/archive/${encodeURIComponent(id)}`); } catch (err) { throw Object.assign(new Error(err.status === 404 ? `There is no archived fixture "${id}".` : err.message), { code: err.status === 404 ? 'unknown-edition' : 'fetch-failed' }); }
        },
        fetchEdition: async (e) => {
          try { return await env.fetchJson(`/api/review/edition/${encodeURIComponent(e)}`); } catch (err) { throw Object.assign(new Error(err.status === 404 ? `There is no published edition "${e}".` : err.message), { code: err.status === 404 ? 'unknown-edition' : 'fetch-failed' }); }
        },
      });
      S.replay = r; emit('replay');
      return r;
    },

    /** Reopen a receipt (from a file or local storage). Restores both books and Markdown only if it recalculates. */
    openReceipt(text) {
      const v1 = rcReadV1Receipt(text);
      if (v1) return openV1Receipt(v1);
      try {
        const receipt = readReceipt(text);
        const v = verifyReceipt(receipt, { checker: env.checker ?? null });
        S.reopened = { verification: v, receipt };
        if (!v.ok) { emit('reopen'); return { ...fail(new WorkbenchError('receipt-invalid', `The receipt does not recalculate: ${v.checks.filter((c) => !c.ok).map((c) => c.detail).join(' ')}`)), verification: v }; }
        const ev = receipt.evidence;
        setBaseline({ name: ev.baselineBook.name, book: ev.baselineBook, digest: bookDigest(ev.baselineBook), source: ev.baselineSource, kind: 'receipt', checked: true, sourceFrom: 'receipt', notes: [] }, { example: receipt.example ?? null });
        const rep = (receipt.cases ?? []).find((c) => c.role === 'repair');
        const pro = (receipt.cases ?? []).filter((c) => c.role === 'protect');
        if (rep) S.repair = { id: rep.id, facts: clone(rep.facts), expected: rep.expected };
        if (pro.length) S.protect = pro.map((c) => ({ id: c.id, facts: clone(c.facts), expected: c.expected }));
        S.selection = receipt.selected ? { ...receipt.selected } : null;
        S.proposalText = pretty(ev.proposalBook); S.sourceText = ev.proposalSource; S.proposalFrom = 'receipt';
        S.approval = v.approval?.bound ? { by: v.approval.by, at: v.approval.at, digest: v.approval.digest } : null;
        // A recorded approval that is not bound to this exact passing version stays readable in the receipt but never becomes authority.
        S.approvalNote = v.approval?.recorded && !v.approval.bound ? `The receipt records an approval by ${v.approval.by || 'no one'}, but it is not authority for this version (${v.approval.why}). It can be read; it cannot be carried into this work or sealed again.` : '';
        S.reopened = { verification: v, receipt };
        S.mode = 'amendment';
        refresh('baseline');
        S.saved = { receipt, candidateText: pretty(checkedBook(ev.proposalBook)), sourceText: ev.proposalSource, at: receipt.createdAt };
        emit('saved'); say('Reopened the receipt. Every verdict in it was recalculated and matches.');
        return { ok: true, verification: v };
      } catch (e) { return fail(e); }
    },

    reopenSaved(id) {
      const item = actions.listSaved().find((x) => x.id === id);
      if (!item) return fail(new WorkbenchError('not-found', 'That saved amendment is no longer in this browser.'));
      return actions.openReceipt(item.receipt);
    },

    /** Compare files the owner has now with the receipt of the open work. files: {baselineText?, proposalText?, baselineSource?, proposalSource?} */
    compareFiles(files) {
      const receipt = S.saved?.receipt ?? S.reopened?.receipt;
      if (!receipt) return fail(new WorkbenchError('no-receipt', 'Save or reopen a receipt first; the comparison is against it.'));
      try {
        const parse = (t) => (t === undefined ? undefined : (() => { const d = parseJsonText(t, 'A file'); return isObj(d.book) ? d.book : d; })());
        S.comparison = compareWithReceipt(receipt, { baselineBook: parse(files.baselineText), proposalBook: parse(files.proposalText), baselineSource: files.baselineSource, proposalSource: files.proposalSource });
        emit('comparison'); return { ok: true, comparison: S.comparison };
      } catch (e) { return fail(e); }
    },

    /**
     * The one answer to "can this review be approved or saved?", read by every button, heading and reducer.
     * state: 'none' (nothing to judge yet), 'denied' (a reopened receipt whose recalculated review failed: nothing can be
     * approved or saved until the owner edits the proposal or starts a new review), 'blocked' (this work has blockers) or 'ready'.
     */
    reviewState() {
      if (!S.baseline) return { state: 'none', canSave: false, canApprove: false, denial: null, blockers: [] };
      if (S.denial) return { state: 'denied', canSave: false, canApprove: false, denial: S.denial, blockers: S.denial.blockers.map((message) => ({ code: 'denied-receipt', message })) };
      const a = S.assessment;
      if (!a) return { state: 'none', canSave: false, canApprove: false, denial: null, blockers: [] };
      return { state: a.canSave ? 'ready' : 'blocked', canSave: a.canSave, canApprove: a.canSave, denial: null, blockers: a.blockers };
    },
    /** The fingerprint an approval of the work on screen would be bound to, or null when nothing can be approved now. */
    reviewIdentity,

    /** Leave a denied review on purpose: keep the baseline, drop the denied proposal, and start again from the baseline's own promises. */
    startNewReview() {
      if (!S.baseline) return fail(new WorkbenchError('no-baseline', 'Open a baseline first.'));
      const keep = { ...S.baseline };
      const example = S.example;
      setBaseline(keep, { example });
      S.mode = 'amendment';
      refresh('baseline');
      emit('mode');
      say('Started a new review from the same baseline. The earlier denial is not carried over: choose the cases and build the proposal, and every promise is checked again.');
      return { ok: true };
    },

    /** The ruling a reopened verdict receipt recorded, for the facts it selected. */
    reopenedRuling() {
      const r = S.reopened?.receipt;
      if (!r || r.kind !== 'verdict' || !S.reopened.verification?.ok) return null;
      const ev = r.evidence ?? {};
      return { decided: ev.kind === 'decision', outcome: ev.outcome ?? null, deciding: ev.deciding ?? [], selected: r.selected, fingerprint: r.fingerprint };
    },

    /**
     * Take authored work straight from the /review/new builder, with no file in between. The baseline, the amended book, their
     * Markdown, the owner's wording, the expectations and the selected facts arrive as objects. Nothing is approved by this call.
     * h: { baseline: {name, book, source}, proposal: {book, source}, cases: {repair, protect[]}, facts, wording, origin }
     */
    adoptHandoff(h) {
      try {
        if (!h?.baseline?.book || !h?.proposal?.book) throw new WorkbenchError('bad-handoff', 'A hand-off needs the baseline and the amended book.');
        const book = clone(h.baseline.book);
        const p = prepare(book);
        setBaseline({ name: book.name, book, digest: bookDigest(book), source: h.baseline.source ?? renderSource(book), kind: 'builder', checked: true, sourceFrom: 'builder', notes: [] }, { example: null });
        if (!p.ok) { S.baseline.invalid = p.errors; }
        const first = firstFacts(book);
        const rep = h.cases?.repair ?? null;
        S.repair = rep ? { id: rep.id ?? 'repair', facts: { ...first, ...clone(rep.facts) }, expected: rep.expected ?? '' } : { id: 'repair', facts: { ...first }, expected: '' };
        const pro = (h.cases?.protect ?? []).map((c) => ({ id: c.id ?? 'protect', facts: { ...first, ...clone(c.facts) }, expected: c.expected ?? '' }));
        if (pro.length) S.protect = pro;
        S.proposalText = pretty(h.proposal.book); S.sourceText = h.proposal.source ?? renderSource(h.proposal.book); S.proposalFrom = 'builder';
        S.ruleSource = h.wording ?? null;
        S.facts = { ...first, ...clone(h.facts ?? rep?.facts ?? {}) };
        S.handoff = { origin: h.origin ?? 'builder', by: h.approvedBy ?? null };
        S.mode = 'amendment';
        refresh('baseline');
        emit('mode');
        say(`Received the amendment from the ${S.handoff.origin} directly: the original baseline, the changed book, the wording, the expectations and the selected facts. Nothing is approved yet.`);
        return { ok: true };
      } catch (e) { return fail(e); }
    },

    explainFacts(facts) { const a = S.assessment; return a?.after?.ok ? explainBoth(a, facts) : { before: S.baseline ? explainWhereDefined(prepared(), facts) : null, after: null }; },
    verdictFor(facts) { const p = prepared(); return p?.ok ? explainWhereDefined(p, facts) : null; },
    factsAtIndex(i) { return factsAt(prepared().c, i - 1); },
    refresh,
  };
  return actions;
}
