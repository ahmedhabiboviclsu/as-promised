// Review workbench logic without a browser: books, engine adapter, scopes, amendments, receipts, history links,
// the review API and the builder session (over the real finite/ engine and the real src/audit.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import * as audit from '../../src/audit.mjs';
import * as finite from '../../finite/index.mjs';
import { handleReviewApi, handleNodeRequest, EXAMPLE_IDS } from '../features/review-api.mjs';
import {
  readBaseline, bookDigest, checkedBook, WorkbenchError, canonical, appendRuleToSource, renderSource, nextRuleId, tableToBook, sourceErrors,
} from '../public/js/features/review-workbench/book.mjs';
import { prepare, explain, compareAll, decideAll, checkCases, structure, factsAt } from '../public/js/features/review-workbench/engine.mjs';
import { planRepair, newScopeState, choose, undo, summarize, buildProposal, pickScope } from '../public/js/features/review-workbench/scope.mjs';
import { assess } from '../public/js/features/review-workbench/amend.mjs';
import { buildReceipt, verifyReceipt, compareWithReceipt } from '../public/js/features/review-workbench/receipt.mjs';
import { parseLink, buildLink, replayLink, looksLikeLink } from '../public/js/features/review-workbench/link.mjs';
import { createReviewSession } from '../public/js/features/review-workbench/session.mjs';
import { createBuilderSession, BUILDER_KEY } from '../public/js/features/review-workbench/builder-session.mjs';
import { buildOfflineHtml, safeJson } from '../public/js/features/review-workbench/offline.mjs';
import { viewFor } from '../public/js/features/review-workbench.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, '../..');
const api = (path, method = 'GET') => handleReviewApi({ method, path });
const fetchJson = async (u) => { const r = api(u); if (r.status !== 200) throw Object.assign(new Error(r.body.error.message), { status: r.status }); return r.body; };
const fetchEdition = async (e) => { const r = api(`/api/review/edition/${e}`); if (r.status !== 200) throw Object.assign(new Error(r.body.error.message), { code: r.body.error.code === 'unknown_edition' ? 'unknown-edition' : 'bad-edition' }); return r.body; };
const memStore = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }; };
const example = (id) => api(`/api/review/example/${id}`).body;

// ---- API ------------------------------------------------------------------------------------------------------------

test('the API lists the four examples and every edition fingerprint equals the catalog index', () => {
  assert.deepEqual(api('/api/review/examples').body.examples.map((e) => e.id), EXAMPLE_IDS);
  const index = JSON.parse(readFileSync(join(ROOT, 'catalog/index.json'), 'utf8'));
  const editions = api('/api/review/editions').body.editions;
  for (const p of index.policies) assert.equal(editions.find((e) => e.edition === p.slug).sha256, p.sha256, p.slug);
  assert.ok(editions.find((e) => e.edition === 'shipping'));
});

test('the API is read-only and refuses unknown names', () => {
  assert.equal(api('/api/review/examples', 'POST').status, 405);
  assert.equal(api('/api/review/examples', 'POST').allow, 'GET, HEAD');
  assert.equal(api('/api/review/example/nope').status, 404);
  assert.equal(api('/api/review/edition/..%2Fsecret').status, 400);
  assert.equal(api('/api/review/edition/not-here').status, 404);
  assert.equal(api('/api/review/edition/airline-refunds').body.rulebook.sha256, JSON.parse(readFileSync(join(ROOT, 'catalog/index.json'), 'utf8')).policies[0].sha256);
  assert.equal(api('/api/review/edition/0f5f3605976e').body.edition, 'airline-refunds', 'a rulebook fingerprint prefix names an edition');
  assert.equal(api('/api/other').status, 404);
});

test('handleNodeRequest answers GET and HEAD, returns false for other paths', async () => {
  const server = createServer(async (req, res) => { if (!(await handleNodeRequest(req, res))) { res.writeHead(404); res.end('x'); } });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const get = await fetch(`${base}/api/review/examples`);
    assert.equal(get.status, 200);
    assert.match(get.headers.get('content-type'), /application\/json/);
    assert.equal(get.headers.get('cache-control'), 'no-store');
    const head = await fetch(`${base}/api/review/examples`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal((await head.text()), '');
    assert.equal((await fetch(`${base}/api/review/examples`, { method: 'DELETE' })).status, 405);
    assert.equal((await fetch(`${base}/other`)).status, 404);
  } finally { server.close(); }
});

// ---- books ----------------------------------------------------------------------------------------------------------

test('readBaseline: checked, raw, document and finite shapes; a changed checked file is refused', () => {
  const book = example('airline-narrow').baseline.book;
  assert.equal(readBaseline(JSON.stringify(checkedBook(book))).kind, 'checked');
  assert.equal(readBaseline(JSON.stringify(checkedBook(book))).checked, true);
  assert.equal(readBaseline(JSON.stringify(book)).kind, 'raw');
  assert.equal(readBaseline(JSON.stringify({ book, source: 'x' })).kind, 'document');
  const tampered = checkedBook(book);
  tampered.book.rules[0].source = 'Changed.';
  assert.throws(() => readBaseline(JSON.stringify(tampered)), (e) => e instanceof WorkbenchError && e.code === 'digest-mismatch');
  assert.throws(() => readBaseline('{nope'), (e) => e.code === 'bad-json');
  assert.throws(() => readBaseline('[]'), (e) => e.code === 'not-a-book');
  assert.throws(() => readBaseline('{"a":1}'), (e) => e.code === 'not-a-book');
  const ex = JSON.parse(readFileSync(join(ROOT, 'finite/exhibits/shipping.json'), 'utf8'));
  const fromExhibit = readBaseline(ex);
  assert.equal(fromExhibit.kind, 'finite-exhibit');
  assert.deepEqual(fromExhibit.scenario.repair.facts, ex.scenario.repair.facts);
  assert.equal(readBaseline(ex.table).kind, 'finite-table');
  assert.throws(() => readBaseline(JSON.parse(readFileSync(join(ROOT, 'catalog/amendments/kiro-workspace-demo.json'), 'utf8'))), (e) => e.code === 'wrong-file');
});

test('Markdown helpers keep wording exact', () => {
  const book = example('kiro-narrow').proposal.book;
  const md = renderSource(book);
  assert.deepEqual(sourceErrors(book, md), []);
  assert.equal(sourceErrors(book, md.replace('permits', 'permit')).length, 1);
  assert.equal(sourceErrors(book, md.split('\n\n').slice(0, 2).join('\n\n')).length, 1, 'a missing paragraph is an error');
  assert.equal(nextRuleId(book), 'K3');
  assert.match(appendRuleToSource('# t\n\nK1. a\n', { id: 'K2', source: 'b' }), /K1\. a\n\nK2\. b\n$/);
});

// ---- engine: the portable engine reproduces every recorded catalog assignment ---------------------------------------------

test('every recorded catalog assignment is reproduced by the portable engine and the public checker', () => {
  const all = JSON.parse(readFileSync(join(ROOT, 'catalog/assignments.json'), 'utf8')).assignments;
  let n = 0;
  for (const slug of ['airline-refunds', 'engineering', 'kiro-workspace-demo', 'kiroween-prizes', 'png-1997']) {
    const ed = api(`/api/review/edition/${slug}`).body;
    const p = prepare(ed.rulebook.book);
    assert.ok(p.ok, slug);
    const rows = decideAll(p);
    const recorded = all.filter((a) => a.slug === slug);
    assert.equal(rows.length, recorded.length, slug);
    rows.forEach((r, i) => {
      const rec = recorded[i];
      assert.deepEqual(r.facts, rec.facts, `${slug} ${i + 1} facts`);
      assert.equal(r.kind, rec.kind, `${slug} ${i + 1}`);
      assert.equal(r.outcome ?? undefined, rec.outcome ?? undefined, `${slug} ${i + 1}`);
      assert.deepEqual([...r.deciding].sort(), [...rec.deciding].sort(), `${slug} ${i + 1} deciding`);
      n++;
    });
    // The public checker agrees on a sample of every edition (first, middle, last).
    for (const i of [0, Math.floor(rows.length / 2), rows.length - 1]) {
      const rec = recorded[i];
      const out = audit.preparePolicy({ book: ed.rulebook.book, source: '' }).audit({ candidate: { book: { precedents: [{ id: 'p', facts: rec.facts, expected: '\u0000' }] } } }).cases[0];
      assert.equal(out.actual ?? null, rec.outcome ?? null, `${slug} ${i + 1} public checker`);
    }
  }
  assert.equal(n, 146);
});

test('explain separates winning, matching and overridden rules', () => {
  const p = prepare(example('shipping').baseline.book);
  const ex = explain(p, { service: 'priority', arrival: 'late', zone: 'local' });
  assert.equal(ex.label, 'service_credit');
  assert.deepEqual(ex.winning.map((t) => t.id), ['S2']);
  assert.deepEqual(ex.matching.map((t) => t.id).sort(), ['S1', 'S2']);
  assert.deepEqual(ex.overridden.map((t) => [t.id, t.overriddenBy]), [['S1', ['S2']]]);
});

test('structure lists priorities, overlaps, gaps and unreachable rules exhaustively', () => {
  const book = {
    name: 'x', inputs: { a: ['y', 'n'] }, derived: {},
    rules: [
      { id: 'A', source: 'a', when: { a: 'y' }, then: { decide: 'one' }, overrides: [], status: 'approved' },
      { id: 'B', source: 'b', when: { a: 'y' }, then: { decide: 'two' }, overrides: [], status: 'approved' },
      { id: 'C', source: 'c', when: { a: 'y' }, then: { decide: 'two' }, overrides: ['B'], status: 'approved' },
    ],
  };
  const s = structure(prepare(book));
  assert.deepEqual(s.precedence, [{ winner: 'C', loser: 'B' }]);
  assert.equal(s.gaps.count, 1);
  assert.equal(s.conflicts.count, 1);
  assert.deepEqual(s.overlaps.map((o) => [o.rules.join(), o.kind]), [['A,B', 'resolved-by-priority'], ['A,C', 'conflicting'], ['B,C', 'resolved-by-priority']]);
  assert.deepEqual(s.unreachable.map((u) => u.rule), ['B']);
});

// ---- scopes -----------------------------------------------------------------------------------------------------------

const shipping = () => {
  const ex = example('shipping');
  return { ex, base: prepare(ex.baseline.book), cases: { repair: ex.scenario.repair, protect: [ex.scenario.protect] } };
};

test('shipping starts with four plausible scopes; keep remote changes one decision, apply remote two; Undo restores', () => {
  const { base, cases } = shipping();
  const plan = planRepair(base, cases);
  assert.equal(plan.status, 'ready');
  assert.deepEqual(plan.overrides, ['S1']);
  assert.equal(plan.scopes.filter((s) => s.plausible).length, 4);
  const fresh = newScopeState();
  assert.equal(summarize(plan, fresh).count, 4);
  const keep = choose(fresh, 'zone', 'keep');
  assert.deepEqual([summarize(plan, keep).count, summarize(plan, keep).changedExact], [2, 1]);
  const apply = choose(fresh, 'zone', 'apply');
  assert.deepEqual([summarize(plan, apply).count, summarize(plan, apply).changedExact], [2, 2]);
  assert.deepEqual(summarize(plan, undo(keep)).count, 4);
  assert.equal(undo(newScopeState()).history.length, 0);
  // Narrowing again: keep zone and apply service leaves one scope.
  const one = choose(keep, 'service', 'apply');
  assert.equal(summarize(plan, one).count, 1);
  assert.deepEqual(summarize(plan, one).single.fields, ['arrival', 'zone']);
  assert.equal(pickScope(summarize(plan, keep)).fields.length, 3, 'one behaviour: the narrowest wording is offered');
  assert.equal(pickScope(summarize(plan, newScopeState())), null, 'different behaviours: the owner must choose');
});

test('planRepair needs both expectations, two different cases, and refuses to contradict an earlier promise', () => {
  const { base, ex } = shipping();
  assert.throws(() => planRepair(base, { repair: { facts: ex.scenario.repair.facts, expected: '' }, protect: [ex.scenario.protect] }), (e) => e.code === 'needs-expected');
  assert.throws(() => planRepair(base, { repair: ex.scenario.repair, protect: [{ facts: ex.scenario.protect.facts, expected: '' }] }), (e) => e.code === 'needs-expected');
  assert.throws(() => planRepair(base, { repair: ex.scenario.repair, protect: [] }), (e) => e.code === 'needs-protect');
  assert.throws(() => planRepair(base, { repair: ex.scenario.repair, protect: [{ ...ex.scenario.repair }] }), (e) => e.code === 'same-case');
  assert.throws(() => planRepair(base, { repair: { facts: ex.scenario.protect.facts, expected: 'service_credit' }, protect: [ex.scenario.repair] }), (e) => e.code === 'cases-contradict');
  assert.throws(() => planRepair(base, { repair: { facts: { service: 'x' }, expected: 'a' }, protect: [ex.scenario.protect] }), (e) => e.code === 'case-incomplete');
  const same = planRepair(base, { repair: { facts: ex.scenario.protect.facts, expected: 'no_credit' }, protect: [ex.scenario.repair] });
  assert.equal(same.status, 'already-satisfied');
});

test('a scope that would reverse a promise is listed as not plausible, with the promise named', () => {
  const { base, cases } = shipping();
  const plan = planRepair(base, cases);
  const none = plan.scopes.find((s) => s.key === '(none)');
  assert.equal(none.plausible, false);
  assert.match(none.reason, /reverse the promise on-time-standard-local/);
  assert.deepEqual(none.reversed, ['on-time-standard-local']);
});

test('buildProposal adds the rule with its overrides and saves both cases as promises', () => {
  const { base, cases, ex } = shipping();
  const plan = planRepair(base, cases);
  const book = buildProposal(ex.baseline.book, plan, ['arrival', 'zone']);
  const rule = book.rules.at(-1);
  assert.deepEqual([rule.id, rule.when, rule.then, rule.overrides], ['S3', { arrival: 'late', zone: 'local' }, { decide: 'service_credit' }, ['S1']]);
  assert.equal(book.precedents.length, 3);
  assert.ok(prepare(book).ok);
});

// ---- amendments ---------------------------------------------------------------------------------------------------------

test('assess: exhaustive impacts, expectations before and after, public checker agreement', () => {
  const ex = example('airline-narrow');
  const a = assess({ baseline: { book: ex.baseline.book, source: ex.baseline.source }, proposal: { book: ex.proposal.book, source: ex.proposal.source }, cases: { repair: ex.scenario.repair, protect: [ex.scenario.protect] }, checker: audit });
  assert.equal(a.canSave, true, JSON.stringify(a.blockers));
  assert.equal(a.impacts.total, 96);
  assert.equal(a.impacts.changed.length, 1);
  assert.deepEqual(a.promises.map((p) => [p.id, p.role, p.before.status, p.after.status, p.publicAfter]), [['fix', 'repair', 'reversed', 'upheld', 'upheld'], ['preserve', 'protect', 'upheld', 'upheld', 'upheld']]);
  assert.deepEqual(a.diff.changed.find((c) => c.id === 'R8').parts, ['conditions', 'outcome', 'priority', 'wording']);
  assert.deepEqual(a.diff.added, []);
  const broad = example('airline-broad');
  const b = assess({ baseline: { book: broad.baseline.book, source: broad.baseline.source }, proposal: { book: broad.proposal.book, source: broad.proposal.source }, cases: { repair: broad.scenario.repair, protect: [broad.scenario.protect] }, checker: audit });
  assert.equal(b.impacts.changed.length, 2, 'the historical broad amendment changes the two unused standard fares');
  assert.deepEqual(b.impacts.transitions.map((t) => t.label), ['travel_credit → full_refund']);
  assert.deepEqual([b.impacts.explanationOnly.length, b.impacts.reworded, b.promises.filter((p) => p.reversed).map((p) => p.id), b.canSave], [6, 0, ['preserve'], false], 'six keep the result with another explanation, none with another winner, and the saved case preserve is reversed');
  assert.deepEqual([a.impacts.explanationOnly.length, a.impacts.reworded], [23, 1], 'narrow: 23 keep the result with another explanation, one of them with another winner');
});

test('assess blocks a reversal, source drift, a broken book and a protect case the proposal no longer honors', () => {
  const ex = example('kiro-narrow');
  const args = (book, source) => ({ baseline: { book: ex.baseline.book, source: ex.baseline.source }, proposal: { book, source }, cases: { repair: ex.scenario.repair, protect: [ex.scenario.protect] }, checker: audit });
  const reversing = structuredClone(ex.proposal.book);
  reversing.rules[1].then = { decide: 'allow' };
  const r = assess(args(reversing, renderSource(reversing)));
  assert.equal(r.canSave, false);
  // The reversal is also a change nobody adjudicated: the one case that names those facts expects the opposite.
  assert.deepEqual(r.blockers.map((b) => b.code), ['promise-reversed', 'unadjudicated-assignment']);
  assert.deepEqual(r.promises.filter((p) => p.reversed).map((p) => p.id), ['preserve']);
  const drift = assess(args(ex.proposal.book, ex.proposal.source.replace('permits', 'allows')));
  assert.equal(drift.canSave, false);
  assert.deepEqual(drift.blockers.map((b) => b.code), ['source-drift']);
  const broken = structuredClone(ex.proposal.book); broken.rules[1].overrides = ['K1', 'NOPE'];
  const bad = assess(args(broken, renderSource(broken)));
  assert.equal(bad.canSave, false);
  assert.equal(bad.blockers[0].code, 'proposal-invalid');
  assert.equal(assess({ baseline: { book: ex.baseline.book, source: '' }, proposal: { text: '{nope', source: '' }, cases: {} }).blockers[0].code, 'bad-json');
  const none = assess({ baseline: { book: ex.baseline.book, source: ex.baseline.source }, proposal: { book: ex.proposal.book }, cases: {} });
  assert.ok(none.blockers.some((b) => b.code === 'source-missing-file'));
});

test('a case the owner expects that contradicts a saved promise is reported, never overwritten', () => {
  const ex = example('kiro-narrow');
  const a = assess({
    baseline: { book: ex.baseline.book, source: ex.baseline.source }, proposal: { book: ex.proposal.book, source: ex.proposal.source },
    cases: { repair: ex.scenario.repair, protect: [{ id: 'x', facts: ex.scenario.protect.facts, expected: 'allow' }] },
  });
  assert.ok(a.blockers.some((b) => b.code === 'cases-contradict'));
  assert.equal(ex.baseline.book.precedents[0].expected, 'deny', 'the earlier expectation is untouched');
});

// ---- receipts ------------------------------------------------------------------------------------------------------------

function savedSession() {
  const storage = memStore();
  const s = createReviewSession({ fetchJson, checker: audit, storage, now: () => '2025-01-01T00:00:00.000Z' });
  return { s, storage };
}

test('a receipt records an approval only when a named person approved, and recalculates from its own evidence', async () => {
  const { s } = savedSession();
  await s.loadExample('airline-narrow');
  assert.equal(s.save().ok, true);
  assert.deepEqual(s.state.saved.receipt.approval, { recorded: false, by: null, at: null });
  assert.equal(s.approve('   ').ok, false, 'an empty name is not an approval');
  assert.equal(s.state.approval, null);
  assert.equal(s.approve('Ahmed').ok, true);
  s.save();
  const r = s.state.saved.receipt;
  assert.deepEqual([r.approval.recorded, r.approval.by, r.status], [true, 'Ahmed', 'saved']);
  const v = verifyReceipt(r, { checker: audit });
  assert.equal(v.ok, true, JSON.stringify(v.checks));
  assert.ok(v.checks.every((c) => c.ok));
});

test('a receipt with a wrong verdict fails even when re-sealed with a valid hash', async () => {
  const { s } = savedSession();
  await s.loadExample('airline-narrow');
  s.save();
  const reseal = (mut) => {
    const r = structuredClone(s.state.saved.receipt); mut(r);
    const { sha256, ...rest } = r;
    r.sha256 = createHash('sha256').update(canonical(rest)).digest('hex');
    return r;
  };
  assert.equal(verifyReceipt(reseal((r) => { r.verdict.changed = 0; })).checks.find((c) => c.name === 'assignments').ok, false);
  assert.equal(verifyReceipt(reseal((r) => { r.verdict.promises[1].after = 'reversed'; })).checks.find((c) => c.name === 'promises').ok, false);
  assert.equal(verifyReceipt(reseal((r) => { r.verdict.reversed = ['preserve']; })).ok, false);
  assert.equal(verifyReceipt(reseal((r) => { r.status = 'blocked'; })).ok, false);
  assert.equal(verifyReceipt(reseal((r) => { r.evidence.proposalSource += 'x'; })).checks.find((c) => c.name === 'evidence-digests').ok, false);
  assert.equal(verifyReceipt(reseal((r) => { r.evidence.proposalBook.rules[0].source = 'Changed'; })).ok, false);
  const plain = structuredClone(s.state.saved.receipt); plain.verdict.changed = 7;
  assert.equal(verifyReceipt(plain).checks.find((c) => c.name === 'seal').ok, false);
  assert.equal(verifyReceipt({ format: 'x' }).ok, false);
});

test('compareWithReceipt tells same, changed and missing files apart', async () => {
  const { s } = savedSession();
  await s.loadExample('kiro-narrow');
  s.save();
  const ex = example('kiro-narrow');
  const changed = structuredClone(ex.proposal.book); changed.rules[0].source = 'x';
  const rows = compareWithReceipt(s.state.saved.receipt, { baselineBook: ex.baseline.book, proposalBook: changed, baselineSource: ex.baseline.source });
  assert.deepEqual(rows.map((r) => r.status), ['same', 'changed', 'same', 'not-provided']);
});

test('save is blocked, with the reason, while anything is wrong; downloads exist only after a save', async () => {
  const { s, storage } = savedSession();
  await s.loadExample('kiro-narrow');
  assert.equal(s.files('candidate'), null);
  s.editSource(`${s.state.sourceText}\n\nK9. A paragraph for no rule.`);
  assert.equal(s.state.assessment.canSave, true, 'an orphan paragraph is only a warning');
  s.editSource(s.state.sourceText.replace('K1. The fictional project permits', 'K1. The fictional project allows'));
  const r = s.save();
  assert.equal(r.ok, false);
  assert.match(r.error, /does not match/);
  assert.equal(s.files('candidate'), null);
  assert.equal(storage.m.size, 0, 'nothing was stored');
  assert.ok(s.files('receipt'), 'a finding receipt can still be downloaded');
  assert.equal(s.files('receipt') && JSON.parse(s.files('receipt').text).status, 'blocked');
  s.regenerateSource();
  assert.equal(s.save().ok, true);
  assert.deepEqual(['candidate', 'source', 'receipt'].map((k) => s.files(k).name), ['kiro-workspace-demo.candidate.json', 'kiro-workspace-demo.candidate.md', 'kiro-workspace-demo.receipt.json']);
  assert.equal(JSON.parse(s.files('candidate').text).sha256, bookDigest(JSON.parse(s.files('candidate').text).book));
  assert.equal(s.listSaved().length, 1);
});

test('the review session: shipping end to end with owner choices', async () => {
  const { s } = savedSession();
  await s.loadExample('shipping');
  assert.equal(s.state.plan.scopes.filter((x) => x.plausible).length, 4);
  assert.equal(s.useScope().ok, false, 'four scopes that change different decisions: the owner must choose first');
  s.chooseScope('zone', 'apply'); s.chooseScope('service', 'keep');
  assert.equal(s.scopeSummary().count, 1);
  s.setRuleWording('Late standard shipments earn a credit anywhere.');
  const used = s.useScope();
  assert.deepEqual(used.rule.when, { service: 'standard', arrival: 'late' });
  assert.equal(used.rule.source, 'Late standard shipments earn a credit anywhere.');
  assert.match(s.state.sourceText, /S3\. Late standard shipments earn a credit anywhere\.\n$/);
  assert.equal(s.state.assessment.impacts.changed.length, 2);
  // The repair case names one of the two changed assignments. The other one (late, standard, remote) is the owner's to adjudicate.
  assert.equal(s.state.assessment.canSave, false);
  assert.deepEqual(s.state.assessment.unadjudicated.map((r) => r.facts), [{ service: 'standard', arrival: 'late', zone: 'remote' }]);
  assert.equal(s.approve('Test Owner').ok, false);
  assert.equal(s.adjudicateChange({ service: 'standard', arrival: 'late', zone: 'local' }).ok, false, 'a change that is already named is not open');
  assert.equal(s.adjudicateChange({ service: 'standard', arrival: 'late', zone: 'remote' }).ok, true);
  assert.equal(s.state.assessment.canSave, true, JSON.stringify(s.state.assessment.blockers));
  const both = s.explainFacts({ service: 'standard', arrival: 'late', zone: 'remote' });
  assert.equal(both.before.label, 'no_credit');
  assert.equal(both.after.label, 'service_credit');
  const links = await s.links();
  assert.deepEqual(Object.keys(links), ['verdict'], 'a custom proposal has no public amendment link');
  assert.match(links.verdict, /^\/review#loom\/shipping\/verdict\/\d+\/[0-9a-f]{64}$/);
});

test('import flow: raw baseline, generated then supplied Markdown, and proposal files', async () => {
  const { s } = savedSession();
  const ex = example('kiro-narrow');
  assert.equal(s.importBaseline(JSON.stringify(ex.baseline.book), 'k.json').ok, true);
  assert.equal(s.state.baseline.sourceFrom, 'generated');
  assert.equal(s.importBaselineSource(ex.baseline.source).ok, true);
  assert.equal(s.state.baseline.sourceFrom, 'file');
  assert.equal(s.importProposal(JSON.stringify(checkedBook(ex.proposal.book))).ok, true);
  assert.equal(s.importProposal(JSON.stringify({ sha256: '0'.repeat(64), book: ex.proposal.book })).ok, false);
  assert.equal(s.importProposalSource(ex.proposal.source).ok, true);
  s.setCase('repair', { expected: ex.scenario.repair.expected, facts: ex.scenario.repair.facts });
  assert.equal(s.state.assessment.promises.find((p) => p.role === 'repair').after.status, 'upheld');
  assert.equal(s.importBaseline('{"inputs":{"a":[]},"rules":[]}').ok, false, 'a book with errors is reported');
});

// ---- links ------------------------------------------------------------------------------------------------------------

test('parseLink accepts the public forms and rejects malformed ones', () => {
  const sha = 'a'.repeat(64);
  const want = { edition: 'airline-refunds', kind: 'verdict', index: 17, sha256: sha };
  assert.deepEqual(parseLink(`/review#loom/airline-refunds/verdict/17/${sha}`), want);
  assert.deepEqual(parseLink(`https://example.org/review#loom/airline-refunds/verdict/17/${sha.toUpperCase()}`), want);
  assert.deepEqual(parseLink(`#/review?loom=airline-refunds%2Fverdict%2F17%2F${sha}`), want);
  assert.deepEqual(parseLink(`loom/airline-refunds/verdict/17/${sha}`), want);
  for (const bad of ['', 'loom/a/verdict/17', `loom/a/other/1/${sha}`, `loom/a/verdict/0/${sha}`, `loom/a/verdict/x/${sha}`, 'loom/a/verdict/1/abc', `loom/../verdict/1/${sha}`, `loom/a/verdict/1/${sha}/extra`, 'nothing']) {
    assert.throws(() => parseLink(bad), (e) => e.code === 'bad-link', bad);
  }
  assert.equal(buildLink({ ...want, origin: 'http://x' }), `http://x/review#loom/airline-refunds/verdict/17/${sha}`);
  assert.ok(looksLikeLink('#loom/a/b'));
  assert.ok(looksLikeLink('#/review?loom=x'));
  assert.ok(!looksLikeLink('#/review'));
});

test('every verdict link of every edition replays verified and matches its recorded history', async () => {
  let n = 0;
  for (const e of api('/api/review/editions').body.editions.filter((x) => x.assignments)) {
    for (let i = 1; i <= e.assignments; i++) {
      const r = await replayLink(`/review#loom/${e.edition}/verdict/${i}/${e.sha256}`, { fetchEdition, checker: audit });
      assert.equal(r.ok, true, `${e.edition} ${i}: ${JSON.stringify(r.refusal)}`);
      assert.deepEqual(r.agreement, { outcome: true, deciding: true });
      n++;
    }
  }
  assert.equal(n, 146);
});

test('a changed link is refused, and so is evidence that cannot be reproduced', async () => {
  const ed = api('/api/review/edition/airline-refunds').body;
  const sha = ed.rulebook.sha256;
  const flip = (s) => `${s[0] === 'f' ? 'e' : 'f'}${s.slice(1)}`;
  const refused = async (link, code, fe = fetchEdition) => { const r = await replayLink(link, { fetchEdition: fe }); assert.equal(r.ok, false, link); assert.equal(r.refusal.code, code, link); return r; };
  await refused(`#loom/airline-refunds/verdict/5/${flip(sha)}`, 'link-changed');
  await refused(`#loom/airline-refunds/verdict/97/${sha}`, 'bad-index');
  await refused(`#loom/nope/verdict/1/${sha}`, 'unknown-edition');
  await refused(`#loom/airline-refunds/amendment/1/${flip(sha)}`, 'link-changed');
  await refused(`#loom/engineering/amendment/1/${sha}`, 'no-amendment');
  await refused('#loom/airline-refunds/verdict/x/abc', 'bad-link');
  // The server's book was altered but its recorded fingerprint kept.
  const altered = structuredClone(ed); altered.rulebook.book.rules[0].source = 'Changed.';
  const r1 = await refused(`#loom/airline-refunds/verdict/5/${sha}`, 'link-changed', async () => altered);
  assert.ok(r1.checks.some((c) => c.name === 'fingerprint' && !c.ok));
  // The book matches the link, but the recorded outcome in the history is wrong.
  const wrong = structuredClone(ed); wrong.assignments[4].outcome = 'no_refund'; wrong.assignments[4].deciding = ['R1'];
  const real = ed.assignments[4];
  if (real.outcome !== 'no_refund') await refused(`#loom/airline-refunds/verdict/5/${sha}`, 'evidence-differs', async () => wrong);
  // The book and its link agree with each other but disagree with the sealed value kept next to them.
  const resealed = structuredClone(ed); resealed.rulebook.book.rules[0].source = 'Changed.'; resealed.rulebook.sha256 = sha;
  await refused(`#loom/airline-refunds/verdict/5/${bookDigest(resealed.rulebook.book)}`, 'evidence-altered', async () => resealed);
});

test('amendment links replay both candidates; the broad one changes more decisions than the narrow one', async () => {
  const am = api('/api/review/edition/airline-refunds').body.amendment;
  const narrow = await replayLink(`#loom/airline-refunds/amendment/1/${bookDigest(am.scoped.book)}`, { fetchEdition, checker: audit });
  const broad = await replayLink(`#loom/airline-refunds/amendment/1/${bookDigest(am.broad.book)}`, { fetchEdition, checker: audit });
  assert.deepEqual([narrow.ok, broad.ok], [true, true]);
  assert.deepEqual([narrow.assessment.impacts.changed.length, broad.assessment.impacts.changed.length], [1, 3]);
  assert.equal(narrow.candidate, 'scoped');
  assert.equal(broad.candidate, 'broad');
  assert.equal(narrow.approvals.recorded, false);
  const kiro = api('/api/review/edition/kiro-workspace-demo').body.amendment;
  const k = await replayLink(`#loom/kiro-workspace-demo/amendment/2/${bookDigest(kiro.scoped.book)}`, { fetchEdition, checker: audit });
  assert.equal(k.ok, true);
  assert.deepEqual([k.before.label, k.after.label], ['deny', 'deny'], 'assignment 2 is workspace_settings, which stays denied');
  const tampered = structuredClone(am); tampered.scoped.book.rules[0].source = 'x';
  const r = await replayLink(`#loom/airline-refunds/amendment/1/${bookDigest(am.scoped.book)}`, { fetchEdition: async () => ({ ...api('/api/review/edition/airline-refunds').body, amendment: tampered }) });
  assert.equal(r.refusal.code, 'link-changed');
});

// ---- offline page -----------------------------------------------------------------------------------------------------

test('the offline page carries the engine and the data, escapes script endings, and loads nothing', () => {
  const ex = example('kiro-narrow');
  const engineSource = readFileSync(join(ROOT, 'web/public/js/features/replay-compat-engine.mjs'), 'utf8');
  const hostile = structuredClone(ex.proposal.book); hostile.rules[1].source = '</script><script>alert(1)</script> & <b>';
  const html = buildOfflineHtml({ title: 'T </title>', engineSource, baseline: { book: ex.baseline.book, source: '', sha256: bookDigest(ex.baseline.book) }, proposal: { book: hostile, source: '', sha256: bookDigest(hostile) }, cases: [] });
  assert.match(html, /function rcDecide\(/);
  assert.doesNotMatch(html, /^export /m);
  assert.equal((html.match(/<script/g) ?? []).length, 2, 'the data block and one script; no injected tags');
  assert.doesNotMatch(html, /https?:\/\//);
  assert.doesNotMatch(html, /<script src|<link |@import|fetch\(|XMLHttpRequest/);
  assert.ok(safeJson({ a: '</script>' }).includes('\\u003c/script\\u003e'));
});

test('viewFor picks the builder for /review/new and the desk otherwise', () => {
  assert.equal(viewFor({ query: 'view=review-new' }), 'builder');
  assert.equal(viewFor({ query: 'view=review' }), 'review');
  assert.equal(viewFor({ pathname: '/review/new' }), 'builder');
  assert.equal(viewFor({ hash: '#/review/new?x=1' }), 'builder');
  assert.equal(viewFor({ pathname: '/review', hash: '#loom/a/verdict/1/x' }), 'review');
  assert.equal(viewFor({}), 'review');
});

// ---- builder session (real finite engine) ----------------------------------------------------------------------------------

const builder = (storage = memStore()) => ({ b: createBuilderSession({ eng: finite, storage, now: () => '2025-01-01T00:00:00.000Z' }), storage });
function shippingBuilder() {
  const { b, storage } = builder();
  b.addField({ name: 'service', kind: 'choices', values: 'standard, priority' });
  b.addField({ name: 'arrival', kind: 'choices', values: 'on_time, late' });
  b.addField({ name: 'zone', kind: 'choices', values: 'local, remote' });
  b.addOutcome('no_credit'); b.addOutcome('service_credit');
  b.addRule({ id: 'S1', when: {}, outcome: 'no_credit', source: 'A shipment earns no service credit unless a listed exception applies.' });
  b.addRule({ id: 'S2', when: { service: 'priority', arrival: 'late' }, outcome: 'service_credit', source: 'A late priority shipment earns a service credit.' });
  b.setApprover('Owner');
  b.approveRule('S1'); b.approveRule('S2'); b.setPriority('S2', 'S1');
  b.saveCase({ facts: { service: 'standard', arrival: 'on_time', zone: 'local' }, expected: 'no_credit' });
  b.saveCase({ facts: { service: 'priority', arrival: 'late', zone: 'remote' }, expected: 'service_credit' });
  return { b, storage };
}

test('builder: nothing is approved without a typed name; rules start as drafts; names and yes/no fields are arbitrary', () => {
  const { b } = builder();
  assert.equal(b.addField({ name: 'delivery zone', kind: 'choices', values: 'local\nremote' }).ok, true);
  assert.equal(b.addField({ name: 'was it late?', kind: 'yesno' }).ok, true);
  assert.deepEqual(b.state.table.fields['was it late?'].values, [true, false]);
  assert.equal(b.addField({ name: 'was it late?', kind: 'yesno' }).ok, false);
  assert.equal(b.addField({ name: '  ', kind: 'choices', values: 'a' }).ok, false);
  b.addOutcome('credit');
  assert.equal(b.addRule({ when: {}, outcome: 'credit', source: '' }).ok, false, 'a rule needs its sentence');
  assert.equal(b.addRule({ id: 'has space', when: {}, outcome: 'credit', source: 'x' }).ok, false);
  assert.equal(b.addRule({ when: { 'was it late?': true }, outcome: 'credit', source: 'Late deliveries earn a credit.' }).ok, true);
  assert.equal(b.state.table.rows[0].status, 'draft');
  assert.equal(b.approveRule('R1').ok, false);
  b.setApprover('Owner');
  assert.equal(b.approveRule('R1').ok, true);
  assert.equal(b.state.table.rows[0].approvedBy, 'Owner');
  assert.ok(prepareBook(b));
});
const prepareBook = (b) => prepare(b.book()).ok;

test('builder review: explicit precedence, cycles, overlap, unreachable rules, gaps and conflicts', () => {
  const { b } = shippingBuilder();
  const r = b.review();
  assert.deepEqual(r.precedence, [{ winner: 'S2', loser: 'S1', by: 'Owner' }]);
  assert.deepEqual(r.cycles, []);
  assert.equal(r.analysis.counts.undecided, 0);
  assert.ok(r.analysis.overlaps.some((o) => o.kind === 'resolved-by-priority'));
  // A cycle written by an edit is reported in words, not hidden.
  const t = structuredClone(b.state.table); t.rows[0].overrides = [{ target: 'S2', approvedBy: 'Owner' }];
  const cyc = finite.validateTable(t).filter((d) => d.code === 'override-cycle');
  assert.equal(cyc.length > 0, true);
  // And setPriority refuses to create one.
  assert.equal(b.setPriority('S1', 'S2').ok, false);
  // Unreachable and gaps.
  b.addRule({ id: 'S3', when: { service: 'priority', arrival: 'late' }, outcome: 'no_credit', source: 'Duplicate.' }); b.approveRule('S3'); b.setPriority('S2', 'S3');
  assert.deepEqual(b.review().analysis.unreachable.map((u) => u.row), ['S3']);
});

test('builder: suggestions for incomplete cases never carry an expectation, and saving needs both expectation and name', () => {
  const { b } = builder();
  b.addField({ name: 'zone', kind: 'choices', values: 'local, remote' });
  b.addOutcome('credit'); b.addOutcome('none');
  b.addRule({ when: { zone: 'local' }, outcome: 'credit', source: 'Local earns a credit.' });
  b.setApprover('Owner'); b.approveRule('R1');
  const sug = b.suggestCases();
  assert.deepEqual(sug, [{ facts: { zone: 'remote' }, kind: 'gap', rows: [] }]);
  assert.equal(Object.hasOwn(sug[0], 'expected'), false);
  assert.equal(b.saveCase({ facts: sug[0].facts, expected: '' }).ok, false);
  b.setApprover('');
  assert.equal(b.saveCase({ facts: sug[0].facts, expected: 'none' }).ok, false);
  b.setApprover('Owner');
  assert.equal(b.saveCase({ facts: sug[0].facts, expected: 'none' }).ok, true);
  assert.equal(b.state.table.precedents[0].approvedBy, 'Owner');
  assert.deepEqual(b.suggestCases(), []);
});

test('builder repair: both expectations are required; the owner scope adds an approved rule and protects both cases', () => {
  const { b } = shippingBuilder();
  b.setCase('repair', { facts: { service: 'standard', arrival: 'late', zone: 'local' } });
  assert.match(b.state.planError, /expected result for both cases/);
  b.setCase('repair', { expected: 'service_credit' });
  assert.match(b.state.planError, /expected result for both cases/, 'one expectation is still not enough');
  b.setCase('protect', { facts: { service: 'standard', arrival: 'on_time', zone: 'local' }, expected: 'no_credit' });
  assert.equal(b.state.plan.scopes.filter((s) => s.plausible).length, 4);
  assert.equal(b.applyRepair().ok, false, 'several behaviours remain: choose first');
  b.chooseScope('zone', 'keep');
  b.setApprover('');
  assert.equal(b.applyRepair().ok, false, 'a name is required');
  b.setApprover('Owner');
  const r = b.applyRepair();
  assert.equal(r.ok, true, JSON.stringify(r));
  const row = b.state.table.rows.find((x) => x.id === r.ruleId);
  assert.deepEqual([row.status, row.approvedBy, row.overrides.map((o) => [o.target, o.approvedBy])], ['approved', 'Owner', [['S1', 'Owner']]]);
  const outcome = (facts) => { const c = finite.compile(b.state.table); return finite.evaluate(c, facts).outcome; };
  assert.equal(outcome({ service: 'standard', arrival: 'late', zone: 'local' }), 'service_credit');
  assert.equal(outcome({ service: 'standard', arrival: 'late', zone: 'remote' }), 'no_credit');
  assert.equal(outcome({ service: 'standard', arrival: 'on_time', zone: 'local' }), 'no_credit');
});

test('builder baseline: saved only after approval, restored with its seal, and any original edit that breaks a protected case is rejected', () => {
  const { b, storage } = shippingBuilder();
  assert.equal(storage.m.size, 0, 'nothing is stored before approval');
  b.setApprover('');
  assert.equal(b.approveBaseline().ok, false);
  b.setApprover('Owner');
  assert.equal(b.approveBaseline().ok, true);
  assert.equal(storage.m.size, 1);
  const before = JSON.stringify(b.state.table);
  for (const attempt of [() => b.removeRule('S2'), () => b.updateRule('S2', { when: { arrival: 'late' } }), () => b.clearPriority('S2', 'S1')]) {
    const r = attempt();
    assert.equal(r.ok, false);
    assert.match(r.error, /Rejected|protected/);
    assert.equal(JSON.stringify(b.state.table), before, 'the table is unchanged');
  }
  assert.ok(b.state.rejection.problems.some((p) => ['reversed', 'conflict', 'undecided'].includes(p.kind)));
  // An edit that does not touch a protected case is accepted.
  assert.equal(b.addRule({ when: { zone: 'remote' }, outcome: 'no_credit', source: 'Remote stays as is.' }).ok, true);
  // Restore in a new session with the same storage.
  const again = createBuilderSession({ eng: finite, storage });
  assert.equal(again.state.restored, true);
  assert.equal(again.state.baseline.by, 'Owner');
  assert.equal(again.state.table.precedents.length, 2);
  assert.equal(again.removeRule('S2').ok, false, 'a restored baseline still protects');
  // A baseline that was edited in storage is not restored.
  const saved = JSON.parse(storage.getItem(BUILDER_KEY)); saved.table.rows[0].source = 'Changed outside the tool.';
  storage.setItem(BUILDER_KEY, JSON.stringify(saved));
  const tampered = createBuilderSession({ eng: finite, storage });
  assert.equal(tampered.state.restored, false);
  assert.match(tampered.state.error, /changed outside the tool/);
  assert.equal(tampered.state.table.rows.length, 0);
  // Resealed without updating the policy id: still refused.
  const sealed = JSON.parse(storage.getItem(BUILDER_KEY));
  const { seal, ...rest } = sealed;
  storage.setItem(BUILDER_KEY, JSON.stringify({ ...rest, seal: createHash('sha256').update(canonical(rest)).digest('hex') }));
  assert.equal(createBuilderSession({ eng: finite, storage }).state.restored, false);
});

test('builder: the teaching engine is offered but only the owner answers', () => {
  const { b } = shippingBuilder();
  b.setCase('repair', { facts: { service: 'standard', arrival: 'late', zone: 'local' }, expected: 'service_credit' });
  b.setCase('protect', { facts: { service: 'standard', arrival: 'on_time', zone: 'local' }, expected: 'no_credit' });
  const t = b.teach();
  assert.equal(t.ok, true);
  assert.ok(['ambiguous', 'resolved'].includes(t.teach.status));
  const cand = b.state.teach.session.candidates[0];
  assert.equal(b.useCandidate(cand.id).ok, true);
  if (b.state.teach.session.question) {
    b.setApprover('');
    assert.equal(b.answerTeach('service_credit').ok, false, 'an answer needs a named person');
  }
});

test('startBlank clears the table and forgets nothing it was not asked to', () => {
  const { b, storage } = shippingBuilder();
  b.approveBaseline();
  b.startBlank();
  assert.equal(b.state.table.rows.length, 0);
  assert.equal(b.state.baseline, null);
  assert.equal(storage.m.size, 1, 'the saved baseline stays in storage until the owner forgets it');
  b.forgetBaseline();
  assert.equal(storage.m.size, 0);
});

test('tableToBook keeps priorities and sources, and factsAt walks the assignments row-major', () => {
  const { b } = shippingBuilder();
  const book = b.book();
  assert.deepEqual(book.rules[1].overrides, ['S1']);
  assert.equal(book.rules[0].source, 'A shipment earns no service credit unless a listed exception applies.');
  const p = prepare(book);
  assert.deepEqual(factsAt(p.c, 0), { service: 'standard', arrival: 'on_time', zone: 'local' });
  assert.deepEqual(factsAt(p.c, 1), { service: 'standard', arrival: 'on_time', zone: 'remote' }, 'the last input varies fastest');
  assert.deepEqual(factsAt(p.c, 7), { service: 'priority', arrival: 'late', zone: 'remote' });
  assert.equal(decideAll(p).length, 8);
  assert.equal(checkCases(p, book.precedents).every((c) => c.status === 'upheld'), true);
  assert.deepEqual(tableToBook(b.state.table), book);
});
