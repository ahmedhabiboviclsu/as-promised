// Assess an amendment: a baseline book against a proposal book (and their labeled Markdown), the cases the
// owner expects, every saved promise, and every assignment. Pure. The public checker (src/audit.mjs, loaded
// by the caller) is optional and, when given, must agree with the portable engine on every promise.
import { parseJsonText, canonical, textDigest, bookDigest, sourceErrors, checkSource, describeFinding, WorkbenchError, isObj, sameFacts } from './book.mjs';
import { prepare, compareAll, compareExtended, isDomainExtension, sameInputs, checkCases, explain, explainWhereDefined, structure, labelOf, LIMIT } from './engine.mjs';

/** Parse the proposal JSON text. Accepts a raw book, {book}, or a checked {sha256, book} (a changed checked file is refused). */
export function readProposal(text) {
  const doc = typeof text === 'string' ? parseJsonText(text, 'The proposal') : text;
  if (!isObj(doc)) throw new WorkbenchError('not-a-book', 'The proposal must be a JSON object.');
  const book = isObj(doc.book) ? doc.book : doc;
  if (isObj(doc.book) && 'sha256' in doc) {
    const actual = bookDigest(book);
    if (String(doc.sha256).toLowerCase() !== actual) throw new WorkbenchError('digest-mismatch', `The checked proposal was changed: it records ${String(doc.sha256).slice(0, 12)}… but its book hashes to ${actual.slice(0, 12)}….`);
  }
  if (!isObj(book.inputs) || !Array.isArray(book.rules)) throw new WorkbenchError('not-a-book', 'The proposal needs `inputs` and `rules`.');
  return book;
}

/** Added, removed and changed rules between two books, by rule id. */
export function diffBooks(a, b) {
  const am = new Map(a.rules.map((r) => [r.id, r]));
  const bm = new Map(b.rules.map((r) => [r.id, r]));
  const added = b.rules.filter((r) => !am.has(r.id)).map((r) => r.id);
  const removed = a.rules.filter((r) => !bm.has(r.id)).map((r) => r.id);
  const changed = [];
  for (const [id, r] of bm) {
    const o = am.get(id);
    if (!o) continue;
    const parts = [];
    if (canonical(o.when ?? {}) !== canonical(r.when ?? {})) parts.push('conditions');
    if (canonical(o.then) !== canonical(r.then)) parts.push('outcome');
    if (canonical(o.overrides ?? []) !== canonical(r.overrides ?? [])) parts.push('priority');
    if (o.status !== r.status) parts.push('status');
    if (o.source !== r.source) parts.push('wording');
    if (parts.length) changed.push({ id, parts });
  }
  const inputsChanged = canonical(a.inputs) !== canonical(b.inputs);
  return { added, removed, changed, inputsChanged, unchanged: !added.length && !removed.length && !changed.length && !inputsChanged };
}

const mergeCases = (lists) => {
  const out = []; const byFacts = new Map(); const conflicts = [];
  for (const { role, items } of lists) {
    for (const c of items) {
      const k = canonical(c.facts);
      const prior = byFacts.get(k);
      if (prior) {
        if (prior.expected !== c.expected) conflicts.push({ a: prior, b: { ...c, role } });
        continue;
      }
      const item = { id: c.id, role, facts: c.facts, expected: c.expected };
      byFacts.set(k, item);
      out.push(item);
    }
  }
  return { cases: out, conflicts };
};

const publicStatus = (checker, book, cases) => {
  try {
    const prepared = checker.preparePolicy({ book, source: '' });
    const rows = prepared.audit({ candidate: { book: { precedents: cases.map((c) => ({ id: c.id, facts: c.facts, expected: c.expected })) } } }).cases;
    return { ok: true, rows };
  } catch (e) {
    return { ok: false, message: String(e?.message ?? e) };
  }
};

/**
 * @param o.baseline { book, source? }  o.proposal { book | text, source? }
 * @param o.cases  { repair:{id?,facts,expected}|null, protect:[{id?,facts,expected}] }  chosen by the owner
 * @param o.checker optional { preparePolicy } from /core/audit.mjs
 * @param o.requireCarried when true, every saved promise of the baseline must also be in the proposal book, unchanged
 *   (id, facts and expected result). Used once a review that lost a promise has been edited, so it cannot pass by omission.
 */
export function assess({ baseline, proposal, cases = {}, checker = null, limit = LIMIT, withStructure = false, requireCarried = false }) {
  const blockers = []; const warnings = [];
  const before = prepare(baseline.book);
  if (!before.ok) blockers.push({ code: 'baseline-invalid', message: `The baseline has errors. First: ${before.errors[0].message}` });
  let propBook = proposal.book;
  if (!propBook) {
    try { propBook = readProposal(proposal.text); } catch (e) { propBook = null; blockers.push({ code: e.code ?? 'proposal-invalid', message: e.message }); }
  }
  const after = propBook ? prepare(propBook) : null;
  if (after && !after.ok) blockers.push({ code: 'proposal-invalid', message: `The proposal has ${after.errors.length} error(s). First: ${after.errors[0].message}`, diagnostics: after.errors });
  for (const w of after?.warnings ?? []) warnings.push({ code: w.code, message: w.message });

  const result = {
    before, after, proposalBook: propBook, blockers, warnings,
    proposalDigest: propBook ? bookDigest(propBook) : null, baselineDigest: bookDigest(baseline.book),
    diff: propBook ? diffBooks(baseline.book, propBook) : null,
    impacts: null, unadjudicated: [], unadjudicatedNew: [], promises: [], sourceFindings: { baseline: [], proposal: [] }, checker: { used: false, message: '' },
  };

  // Source Markdown: exact wording for every rule, in both files.
  if (baseline.source !== undefined) {
    result.sourceFindings.baseline = checkSource(baseline.book, baseline.source);
    for (const f of result.sourceFindings.baseline.filter((x) => x.severity === 'error')) blockers.push({ code: f.code, message: `Baseline Markdown: ${describeFinding(f)}`, rule: f.rule, where: 'baseline' });
  }
  if (propBook && proposal.source !== undefined) {
    result.sourceFindings.proposal = checkSource(propBook, proposal.source);
    for (const f of result.sourceFindings.proposal.filter((x) => x.severity === 'error')) blockers.push({ code: f.code, message: `Proposal Markdown: ${describeFinding(f)}`, rule: f.rule, where: 'proposal' });
    for (const f of result.sourceFindings.proposal.filter((x) => x.severity !== 'error')) warnings.push({ code: f.code, message: describeFinding(f) });
  } else if (propBook && proposal.source === undefined) blockers.push({ code: 'source-missing-file', message: 'Add the labeled Markdown source for the proposal. A save needs wording that matches the book exactly.' });

  if (!before.ok || !after?.ok) { result.canSave = false; return result; }

  // Expectations: chosen cases, then the baseline's saved promises, then the proposal's own.
  const chosen = [];
  if (cases.repair) chosen.push({ ...cases.repair, id: cases.repair.id ?? 'repair' });
  const protectList = (cases.protect ?? []).map((c, i) => ({ ...c, id: c.id ?? (cases.protect.length > 1 ? `protect-${i + 1}` : 'protect') }));
  const merged = mergeCases([
    { role: 'repair', items: chosen },
    { role: 'protect', items: protectList },
    { role: 'saved', items: baseline.book.precedents ?? [] },
    { role: 'proposal', items: propBook.precedents ?? [] },
  ]);
  if (requireCarried) {
    const carried = new Map((propBook.precedents ?? []).map((p) => [p.id, p]));
    for (const p of baseline.book.precedents ?? []) {
      const q = carried.get(p.id);
      if (!q || canonical(q.facts) !== canonical(p.facts) || q.expected !== p.expected) blockers.push({ code: 'promise-not-carried', message: `Saved promise ${p.id} is not in the proposal unchanged (same facts and same expected result). Put it back; an earlier promise is never dropped or reworded.`, id: p.id });
    }
  }
  for (const c of merged.conflicts) blockers.push({ code: 'cases-contradict', message: `${c.a.id} expects ${c.a.expected} and ${c.b.id} expects ${c.b.expected} for the same facts. Keep the earlier expectation and ask the owner.` });
  const b = checkCases(before, merged.cases);
  const a = checkCases(after, merged.cases);
  let pub = null;
  if (checker) {
    pub = publicStatus(checker, propBook, merged.cases);
    result.checker = { used: pub.ok, message: pub.ok ? 'The public checker (src/audit.mjs) recalculated every expectation.' : `The public checker could not read the proposal: ${pub.message}` };
    if (!pub.ok) warnings.push({ code: 'checker-unavailable', message: result.checker.message });
  } else result.checker = { used: false, message: 'The public checker was not available; only the portable engine was used.' };
  result.promises = merged.cases.map((c, i) => {
    const pubRow = pub?.ok ? pub.rows[i] : null;
    const pubStat = pubRow ? pubRow.status : null;
    const agree = pubStat === null || pubStat === a[i].status;
    return {
      id: c.id, role: c.role, facts: c.facts, expected: c.expected,
      before: { status: b[i].status, actual: b[i].actual, deciding: b[i].deciding },
      after: { status: a[i].status, actual: a[i].actual, deciding: a[i].deciding },
      publicAfter: pubStat, agree,
      reversed: b[i].status === 'upheld' && a[i].status !== 'upheld',
    };
  });
  const claimed = new Set([...(baseline.book.precedents ?? []), ...(propBook.precedents ?? [])].map((c) => canonical({ f: c.facts, e: c.expected })));
  for (const p of result.promises) {
    if (!p.agree) blockers.push({ code: 'engines-disagree', message: `The public checker says ${p.publicAfter} for ${p.id}, but the portable engine says ${p.after.status}. Neither is trusted until they agree.` });
    if (p.reversed) blockers.push({ code: 'promise-reversed', message: `Promise ${p.id} expected ${p.expected}, but the proposal gives ${p.after.actual ?? p.after.status}. Keep the earlier expectation; change the proposal.`, id: p.id });
    else if (p.after.status !== 'upheld' && (p.role === 'repair')) blockers.push({ code: 'repair-not-met', message: `The repair case ${p.id} still does not give ${p.expected} (${p.after.actual ?? p.after.status}).`, id: p.id });
    else if (p.after.status !== 'upheld') {
      // A precedent the baseline saved or the proposal itself carries is a claim the owner approved, so it must hold in the proposal even
      // when it was never met before. Only an exploratory case chosen on the desk and not saved in either book stays advisory.
      const detail = `Promise ${p.id} expects ${p.expected}, but the proposal gives ${p.after.actual ?? p.after.status}${p.before.status === 'upheld' ? '' : ' (it was not met before either)'}.`;
      if (claimed.has(canonical({ f: p.facts, e: p.expected }))) blockers.push({ code: 'promise-unmet', message: `${detail} A saved or claimed precedent must be met before this can be approved or saved. Keep the expectation and change the rules, or ask the owner.`, id: p.id });
      else warnings.push({ code: 'promise-unmet', message: `Promise ${p.id} was not met before and is still not met (${p.after.actual ?? p.after.status}).` });
    }
  }

  // Every assignment. Identical domains are paired one to one. A domain extension (new values only) pairs the proposal's assignments
  // with the baseline's where the baseline can decide them, and every other assignment is newly reachable. Any other input change is a
  // migration review, which this desk does not approve.
  const sameDomains = sameInputs(before, after);
  const extension = !sameDomains && isDomainExtension(before, after);
  if (!sameDomains && !extension) blockers.push({ code: 'inputs-changed', message: 'The proposal removes or renames an input or a value, or adds an input. That needs a separate migration review; it cannot be approved here.' });
  try {
    result.impacts = sameDomains ? compareAll(before, after, { limit }) : extension ? compareExtended(before, after, { limit }) : compareAll(before, after, { limit });
    if (result.impacts.comparable) {
      const broke = result.impacts.changed.filter((r) => r.before.kind === 'decided' && r.after.kind !== 'decided');
      if (broke.length) blockers.push({ code: 'new-break', message: `${broke.length} case(s) that had a decision fall into a conflict or have none. First: ${Object.entries(broke[0].facts).map(([k, v]) => `${k}=${v}`).join(', ')}.` });
      // Every assignment whose result differs (a value the baseline never listed, or one it decided differently) is adjudicated by the
      // owner and by nobody else: a case of the proposal that names exactly its facts and expects the result the proposal gives.
      // This is the `changes[].expected` contract of the public `preview` report; the offline replay (rcVerifyReview) applies the same rule.
      const named = propBook.precedents ?? [];
      const open = result.impacts.changed.filter((row) => {
        const here = named.filter((p) => sameFacts(p.facts, row.facts));
        return !(row.after.kind === 'decided' && here.length > 0 && here.every((p) => p.expected === row.after.outcome));
      });
      result.unadjudicated = open;
      result.unadjudicatedNew = open.filter((row) => row.before.kind === 'unavailable');
      const describe = (rows) => {
        const list = rows.slice(0, 3).map((u) => Object.entries(u.facts).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', '));
        return `${list.join('; ')}${rows.length > 3 ? ` and ${rows.length - 3} more` : ''}`;
      };
      if (result.unadjudicatedNew.length) {
        blockers.push({ code: 'unadjudicated-assignment', message: `${result.unadjudicatedNew.length} new assignment(s) lie outside the previous domain and no case of the proposal names them with the result it gives: ${describe(result.unadjudicatedNew)}. Add a case for each, with the result the proposal gives.`, rows: result.unadjudicatedNew.map((u) => u.facts) });
      }
      const sharedOpen = open.filter((row) => row.before.kind !== 'unavailable');
      if (sharedOpen.length) {
        const first = sharedOpen.slice(0, 3).map((u) => `${Object.entries(u.facts).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ')} (${labelOf(u.before)} to ${labelOf(u.after)})`);
        blockers.push({ code: 'unadjudicated-assignment', message: `${sharedOpen.length} changed assignment(s) have no case of the proposal that names them with the result it gives: ${first.join('; ')}${sharedOpen.length > 3 ? ` and ${sharedOpen.length - 3} more` : ''}. Add a case for each, with the result the proposal gives, or change the rules so the result stays.`, rows: sharedOpen.map((u) => u.facts) });
      }
    }
  } catch (e) {
    if (e.code !== 'bound-exceeded') throw e;
    result.impacts = { comparable: false, reason: e.message, total: 0, changed: [], reworded: 0, explanationOnly: [], unchanged: 0, transitions: [] };
    blockers.push({ code: 'bound-exceeded', message: e.message });
  }
  if (withStructure) {
    try { result.structure = { before: structure(before, { limit }), after: structure(after, { limit }) }; } catch (e) { if (e.code !== 'bound-exceeded') throw e; }
  }
  result.canSave = blockers.length === 0;
  return result;
}

/** Explain one set of facts under both books. */
export function explainBoth(assessment, facts) {
  return {
    before: assessment.before.ok ? explainWhereDefined(assessment.before, facts) : null,
    after: assessment.after?.ok ? explain(assessment.after, facts) : null,
  };
}

export const blockerText = (b) => b.message;
export { sameFacts, textDigest };
