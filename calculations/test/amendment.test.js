import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, readFileSync as rf } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { prepare, CalcError } from '../src/engine.js';
import { sha256, canonical, fingerprint } from '../src/fingerprint.js';
import { consult, answer, whatIf, draftCase, saveCase } from '../src/consult.js';
import { compareRevisions } from '../src/amend.js';
import { caseLink, openCaseLink, makeReceipt, verifyReceipt, receiptHash, makeState, openState, policyFingerprint } from '../src/share.js';
import { createArtifact, bundleModules } from '../src/artifact.js';
import { loadRuntimeSource } from '../src/node.js';
import { setQuestion } from '../src/authoring.js';

const ex = (n) => JSON.parse(readFileSync(new URL(`../examples/${n}.json`, import.meta.url), 'utf8'));
const clone = (x) => JSON.parse(JSON.stringify(x));
const throwsCode = (fn, code) => assert.throws(fn, (e) => e instanceof CalcError && e.code === code, `expected ${code}`);
const ids = (l) => l.map((e) => e.id);
const BK = { price: '30.00 USD', hoursBooked: '3 h', hoursUnused: '2 h' };

test('sha256 matches known vectors; canonical JSON ignores key order', () => {
  assert.equal(sha256(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(sha256('a'.repeat(1000)), '41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3');
  assert.equal(canonical({ b: 1, a: [2, { d: 1, c: 2 }] }), '{"a":[2,{"c":2,"d":1}],"b":1}');
  assert.equal(fingerprint({ x: 1, y: 2 }), fingerprint({ y: 2, x: 1 }));
});

// ---------- compare revisions ----------
const bookingOld = () => { const p = ex('booking'); p.result = p.result.else; return p; }; // no community exception yet
const bookingCases = [
  { id: 'community-full', kind: 'fix', facts: { ...BK, community: true }, expected: '30.00 USD' },
  { id: 'private-prorata', kind: 'preserve', facts: { ...BK, community: false }, expected: '20.00 USD' },
];

test('compare: fix and preserve cases, deciding clauses and reference-only text', () => {
  const old = bookingOld();
  delete old.facts.community; // old revision does not know the fact; supplying it is an explicit failure
  const r = compareRevisions(old, ex('booking'), bookingCases);
  assert.equal(r.summary.ok, true); // the new revision decides; the old one rejects the unknown fact explicitly
  const oldErr = r.cases[0].old;
  assert.equal(oldErr.outcome, 'error:UNKNOWN_FACT');

  const old2 = bookingOld(); // keeps the fact but ignores it
  const r2 = compareRevisions(old2, ex('booking'), bookingCases);
  assert.deepEqual(r2.cases.map((c) => c.status), ['fixed', 'preserved']);
  assert.equal(r2.summary.ok, true);
  assert.equal(r2.cases[0].old.outcome, '20.00 USD');
  assert.deepEqual(ids(r2.cases[0].new.reached), ['community-exception']);
  assert.deepEqual(ids(r2.cases[0].new.referenceOnly), ['unused-proration']);
  assert.deepEqual(ids(r2.cases[1].new.reached), ['unused-proration']);
  assert.deepEqual(ids(r2.cases[1].new.referenceOnly), ['community-exception']);
  assert.equal(r2.otherChanges.defsOrResult, true);
  assert.match(r2.revisions.new.fingerprint, /^[0-9a-f]{64}$/);
});

test('compare: changed source text is split into reached versus reference-only', () => {
  const next = ex('booking');
  next.clauses['community-exception'].source = 'Booking Terms §3.2';
  next.clauses['unused-proration'].source = 'Booking Terms §2.5';
  const r = compareRevisions(ex('booking'), next, [bookingCases[1]]); // private case only
  const byId = Object.fromEntries(r.clauses.changed.map((c) => [c.id, c]));
  assert.deepEqual(byId['unused-proration'].reachedBy, ['private-prorata']);
  assert.deepEqual(byId['community-exception'].reachedBy, []);
  assert.deepEqual(byId['community-exception'].referenceOnlyIn, ['private-prorata']);
  assert.match(byId['community-exception'].effect, /not reached/);
  assert.deepEqual(r.cases[0].changedReachedSources, [{ kind: 'clause', id: 'unused-proration', before: 'Booking Terms §2.4', after: 'Booking Terms §2.5' }]);
  assert.equal(r.summary.ok, true);
});

const libCases = (asOf) => [
  { id: 'grace-book', kind: 'fix', facts: { asOf, graceDays: 2, lines: [{ category: 'book', daysLate: 3 }] }, expected: '0.50 USD' },
  { id: 'equipment', kind: 'preserve', facts: { asOf, graceDays: 2, lines: [{ category: 'equipment', daysLate: 1 }] }, expected: '5.00 USD' },
];

test('compare: dated rate changes, coverage gaps and a broken protected case', () => {
  const next = ex('library');
  next.schedules['equipment-fine'].entries = [
    { from: '2024-01-01', to: '2024-06-30', value: '5.00 USD/day', source: 'Fee Schedule 2024 equipment rate' },
    { from: '2024-08-01', value: '6.00 USD/day', source: 'Fee Schedule 2024-H2 equipment rate' },
  ];
  const r = compareRevisions(ex('library'), next, [...libCases('2024-03-01'), { ...libCases('2024-07-15')[1], id: 'equipment-july' }]);
  const eq = r.rates.find((x) => x.schedule === 'equipment-fine');
  assert.equal(eq.status, 'changed');
  assert.deepEqual(eq.coverageGapsNew, [{ from: '2024-07-01', to: '2024-07-31' }]);
  assert.deepEqual(eq.changes.map((c) => c.change).sort(), ['added', 'changed']);
  assert.ok(eq.reachedBy.includes('equipment'));
  const july = r.cases.find((c) => c.id === 'equipment-july');
  assert.equal(july.status, 'broken');
  assert.equal(july.new.outcome, 'error:NO_RATE_IN_EFFECT');
  assert.equal(july.old.outcome, '5.00 USD');
  assert.equal(r.summary.broken, 1);
  assert.equal(r.summary.ok, false);
  assert.equal(r.rates.find((x) => x.schedule === 'book-fine').status, 'same');
});

test('compare: rate change reaches cases through the cited rate source', () => {
  const next = ex('library');
  next.schedules['book-fine'].entries[0].value = '0.75 USD/day';
  next.schedules['book-fine'].entries[0].source = 'Fee Schedule 2024 book rate (revised)';
  const r = compareRevisions(ex('library'), next, [libCases('2024-03-01')[0]]);
  assert.equal(r.cases[0].status, 'still-failing'); // 0.75 != 0.50
  assert.equal(r.cases[0].new.outcome, '0.75 USD');
  assert.deepEqual(r.cases[0].changedReachedSources, [{ kind: 'rate', id: 'book-fine', before: 'Fee Schedule 2024 book rate', after: 'Fee Schedule 2024 book rate (revised)' }]);
});

test('compare: invalid revisions and malformed case lists fail explicitly', () => {
  const bad = ex('booking'); bad.result = { op: 'nope' };
  assert.throws(() => compareRevisions(ex('booking'), bad, bookingCases), (e) => e.code === 'INVALID_REVISION' && e.detail.which === 'new');
  assert.throws(() => compareRevisions(bad, ex('booking'), bookingCases), (e) => e.code === 'INVALID_REVISION' && e.detail.which === 'old');
  throwsCode(() => compareRevisions(ex('booking'), ex('booking'), []), 'BAD_CASES');
  throwsCode(() => compareRevisions(ex('booking'), ex('booking'), [{ ...bookingCases[0], expected: undefined }]), 'BAD_CASES');
  throwsCode(() => compareRevisions(ex('booking'), ex('booking'), [{ ...bookingCases[0], kind: 'maybe' }]), 'BAD_CASES');
  throwsCode(() => compareRevisions(ex('booking'), ex('booking'), [bookingCases[0], bookingCases[0]]), 'BAD_CASES');
});

test('compare on an unrelated custom policy (water utility)', () => {
  const next = ex('water-utility');
  next.schedules['service-charge'].entries.push({ from: '2025-01-01', value: '13.00 EUR', source: 'Tariff 2025 Table A' });
  next.clauses['hardship-waiver'].text = 'Service charge waived for hardship accounts (reworded).';
  const cases = [
    { id: 'wet-2025', kind: 'fix', facts: { usage: '20000 l', season: 'wet', hardship: false, billDate: '2025-02-01' }, expected: '41.50 EUR' },
    { id: 'wet-2024', kind: 'preserve', facts: { usage: '20000 l', season: 'wet', hardship: false, billDate: '2024-06-01' }, expected: '40.50 EUR' },
    { id: 'dry-hardship', kind: 'preserve', facts: { usage: '20000 l', season: 'dry', hardship: true, billDate: '2024-06-01' }, expected: '31.35 EUR' },
  ];
  const r = compareRevisions(ex('water-utility'), next, cases);
  assert.deepEqual(r.cases.map((c) => c.status), ['fixed', 'preserved', 'preserved']);
  assert.equal(r.rates[0].status, 'changed');
  assert.deepEqual(r.rates[0].reachedBy, ['wet-2025', 'wet-2024']); // the hardship case never reaches the schedule
  const hw = r.clauses.changed.find((c) => c.id === 'hardship-waiver');
  assert.deepEqual(hw.reachedBy, ['dry-hardship']);
  assert.equal(hw.sourceChanged, false);
  assert.equal(hw.textChanged, true);
  assert.deepEqual(ids(r.cases[2].new.referenceOnly), ['service-charge']); // the waived branch's rate schedule was never consulted
});

// ---------- consultation ----------
test('consultation asks one needed question at a time, with configured wording', () => {
  const p = prepare(ex('water-utility'));
  let k = { usage: '20000 l' };
  let c = consult(p, k);
  assert.equal(c.status, 'question');
  assert.equal(c.question.fact, 'season');
  assert.equal(c.question.prompt, 'Which season does the billing period fall in?');
  assert.equal(c.question.reason, 'Dry season adds a 10% surcharge to volume charges.');
  assert.equal(c.question.source, 'Tariff §6 seasonal surcharge');
  assert.deepEqual(c.question.choices, ['wet', 'dry']);
  ({ known: k, next: c } = answer(p, k, 'season', 'wet'));
  assert.equal(c.question.fact, 'hardship');
  ({ known: k, next: c } = answer(p, k, 'hardship', true));
  assert.equal(c.status, 'answered'); // hardship waives the service charge, so billDate is never needed
  assert.equal(c.outcome, '28.50 EUR');
});

test('consultation never asks for a fact the outcome does not depend on', () => {
  const p = prepare(ex('water-utility'));
  let r = answer(p, { usage: '20000 l' }, 'season', 'wet');
  r = answer(p, r.known, 'hardship', true);
  assert.equal(r.next.status, 'answered'); // billDate is never asked: service charge is waived
  assert.equal(r.next.basis, 'follows from the known facts');
  assert.equal(r.next.outcome, '28.50 EUR');
  assert.ok(!r.next.known.includes('billDate'));
  const r2 = answer(p, { usage: '20000 l', season: 'wet' }, 'hardship', false);
  assert.equal(r2.next.question.fact, 'billDate');
  assert.equal(r2.next.question.prompt, 'What is billDate?'); // default wording when none configured
  assert.equal(r2.next.question.configured, false);
  throwsCode(() => answer(p, {}, 'season', 'monsoon'), 'BAD_FACT');
  throwsCode(() => answer(p, {}, 'nonsense', 1), 'UNKNOWN_FACT');
});

test('consultation basis: known facts versus every bounded completion', () => {
  const p = prepare(ex('booking'));
  const a = consult(p, { ...BK, community: true });
  assert.equal(a.basis, 'follows from the known facts');
  const lib = prepare(ex('library'));
  const b = consult(lib, { asOf: '2024-03-01', lines: [{ category: 'equipment', daysLate: 2 }] });
  assert.equal(b.status, 'answered');
  assert.equal(b.basis, 'follows from the known facts'); // graceDays never touched
  const same = prepare({ name: 'flat', facts: { x: { type: 'int', domain: [1, 2, 3] } }, result: { op: 'if', cond: { op: 'gt', args: [{ fact: 'x' }, 0] }, then: 7, else: 8 } });
  const c = consult(same, {});
  assert.equal(c.status, 'answered');
  assert.match(c.basis, /every one of 3 completions within the declared domains/);
  const t = consult(prepare(ex('booking')), BK, { target: '20.00 USD' });
  assert.equal(t.status, 'question');
  assert.equal(t.question.fact, 'community');
  assert.equal(consult(prepare(ex('booking')), { ...BK, community: true }, { target: '20.00 USD' }).status, 'target-excluded');
  assert.equal(consult(prepare(ex('booking')), BK, { target: '99.00 USD' }).status, 'target-excluded');
});

test('authoring a question validates it', () => {
  const p = setQuestion(ex('booking'), 'community', { prompt: 'Is this a community group?', reason: 'Community groups are refunded in full.', source: 'Booking Terms §3.1' });
  const c = consult(prepare(p), BK);
  assert.equal(c.question.prompt, 'Is this a community group?');
  throwsCode(() => setQuestion(ex('booking'), 'ghost', { prompt: 'x' }), 'BAD_POLICY');
  throwsCode(() => setQuestion(ex('booking'), 'community', { prompt: '' }), 'BAD_POLICY');
});

// ---------- what-if ----------
test('what-if: one-input and minimal two-input changes with honest limits', () => {
  const p = prepare(ex('booking'));
  const w = whatIf(p, { ...BK, community: false });
  assert.deepEqual(w.oneInput, [{ changes: { community: true }, outcome: '30.00 USD' }]);
  assert.equal(w.complete, true);
  assert.ok(w.limits.skipped.some((s) => s.fact === 'price')); // no domain: not varied unless supplied
  const w2 = whatIf(p, { ...BK, community: false }, { candidates: { hoursUnused: ['0 h', '3 h'], price: ['60.00 USD'] }, target: '60.00 USD' });
  assert.deepEqual(w2.oneInput, []);
  assert.deepEqual(w2.twoInputs, [{ changes: { price: '60.00 USD', hoursUnused: '3 h' }, outcome: '60.00 USD' }, { changes: { price: '60.00 USD', community: true }, outcome: '60.00 USD' }]);
  const tr = whatIf(p, { ...BK, community: false }, { candidates: { hoursUnused: ['0 h', '1 h', '3 h'], price: ['10.00 USD', '60.00 USD'] }, limit: 4 });
  assert.equal(tr.complete, false);
  assert.equal(tr.limits.evaluations, 4);
  throwsCode(() => whatIf(p, BK, { maxInputs: 3 }), 'BAD_ARGUMENT');
  throwsCode(() => whatIf(p, BK, { limit: 0 }), 'BAD_ARGUMENT');
});

test('what-if on the unrelated water policy uses declared enum/bool domains', () => {
  const p = prepare(ex('water-utility'));
  const facts = { usage: '20000 l', season: 'wet', hardship: false, billDate: '2024-06-01' };
  const w = whatIf(p, facts);
  assert.deepEqual(w.oneInput.map((x) => [x.changes, x.outcome]), [[{ season: 'dry' }, '43.35 EUR'], [{ hardship: true }, '28.50 EUR']]);
  assert.deepEqual(w.twoInputs.map((x) => x.outcome), ['31.35 EUR']); // dry + hardship: neither alone gives it
  const only = whatIf(p, facts, { target: '31.35 EUR', maxInputs: 1 });
  assert.deepEqual(only.oneInput, []);
});

// ---------- saving discovered cases ----------
test('a discovered case is saved only with an explicit expected outcome and kind', () => {
  const p = prepare(ex('booking'));
  const w = whatIf(p, { ...BK, community: false });
  const draft = draftCase(p, { ...BK, ...w.oneInput[0].changes }, { id: 'found-1' });
  assert.equal(draft.expected, null);
  assert.equal(draft.observed, '30.00 USD');
  throwsCode(() => saveCase(null, draft, {}), 'EXPECTED_REQUIRED');
  throwsCode(() => saveCase(null, draft, { expected: '  ', kind: 'fix' }), 'EXPECTED_REQUIRED');
  throwsCode(() => saveCase(null, draft, { expected: '20.00 USD' }), 'KIND_REQUIRED');
  const file = saveCase(null, draft, { expected: '20.00 USD', kind: 'fix', chosenBy: 'owner' }); // owner decides, may differ from observed
  assert.equal(file.cases[0].expected, '20.00 USD');
  assert.equal(file.cases[0].observedWhenSaved, '30.00 USD');
  throwsCode(() => saveCase(file, draft, { expected: '30.00 USD', kind: 'preserve' }), 'CASE_EXISTS');
  assert.equal(file.cases.length, 1);
  throwsCode(() => draftCase(p, BK, {}), 'BAD_ARGUMENT');
});

// ---------- links, receipts, state ----------
test('case link: fingerprinted, corruption-checked, stale-policy aware', () => {
  const policy = ex('water-utility');
  const facts = { usage: '20000 l', season: 'wet', hardship: false, billDate: '2024-06-01' };
  const link = caseLink(policy, facts);
  assert.ok(link.length < 200, `link length ${link.length}`);
  const opened = openCaseLink(link, policy);
  assert.deepEqual(opened.facts, facts);
  assert.equal(opened.checks.policy, 'matches');
  assert.equal(opened.authenticated, false);
  const chars = link.split('.');
  const flipped = [chars[0], chars[1], chars[2].slice(0, -1) + (chars[2].endsWith('A') ? 'B' : 'A'), chars[3]].join('.');
  throwsCode(() => openCaseLink(flipped, policy), 'LINK_CORRUPT');
  throwsCode(() => openCaseLink('hello', policy), 'LINK_CORRUPT');
  const edited = clone(policy); edited.clauses.rounding.text = 'changed';
  assert.throws(() => openCaseLink(link, edited), (e) => e.code === 'STALE_POLICY' && e.detail.linkPolicyFingerprint === chars[1]);
  assert.equal(openCaseLink(link).checks.policy, 'not checked (no policy supplied)');
  throwsCode(() => caseLink(policy, { usage: 'lots' }), 'BAD_VALUE');
  // unicode facts survive
  const up = { name: 'u', facts: { s: { type: 'str' } }, result: { fact: 's' } };
  assert.deepEqual(openCaseLink(caseLink(up, { s: 'café ☕' }), up).facts, { s: 'café ☕' });
});

test('receipts: corruption, rehash and stale policy are told apart', () => {
  const policy = ex('water-utility');
  const facts = { usage: '20000 l', season: 'dry', hardship: false, billDate: '2024-06-01' };
  const r = makeReceipt(policy, facts);
  assert.equal(r.verdict.display, '43.35 EUR');
  const good = verifyReceipt(r, policy);
  assert.equal(good.ok, true);
  assert.equal(good.authenticated, false);
  // 1. edited verdict, stale hash: corruption check catches it
  const tampered = clone(r); tampered.verdict.display = '1.00 EUR'; tampered.verdict.value.amount = '1.00';
  const t1 = verifyReceipt(tampered, policy);
  assert.equal(t1.checks.hash.ok, false);
  // 2. edited verdict AND rehashed: hash passes, independent recomputation fails
  const rehashed = { ...tampered, hash: receiptHash(tampered) };
  const t2 = verifyReceipt(rehashed, policy);
  assert.equal(t2.checks.hash.ok, true);
  assert.equal(t2.checks.recompute.ok, false);
  assert.equal(t2.checks.recompute.recomputed, '43.35 EUR');
  assert.equal(t2.ok, false);
  // 3. edited facts, rehashed, verdict untouched
  const f3 = clone(r); f3.facts.usage = '50000 l'; f3.hash = receiptHash(f3);
  assert.equal(verifyReceipt(f3, policy).checks.recompute.ok, false);
  // 4. wrong deciding source, rehashed
  const f4 = clone(r); f4.verdict.deciding[0].source = 'Made up §1'; f4.hash = receiptHash(f4);
  assert.equal(verifyReceipt(f4, policy).checks.recompute.ok, false);
  // 5. policy changed after the receipt
  const next = clone(policy); next.clauses.rounding.source = 'Tariff §2 (2026)';
  const t5 = verifyReceipt(r, next);
  assert.equal(t5.checks.policy.ok, false);
  assert.equal(t5.checks.recompute.ok, false);
  assert.equal(verifyReceipt({ nope: 1 }, policy).ok, false);
  assert.equal(verifyReceipt(null, policy).ok, false);
  const badFacts = clone(r); badFacts.facts.season = 'monsoon'; badFacts.hash = receiptHash(badFacts);
  assert.match(verifyReceipt(badFacts, policy).checks.recompute.detail, /BAD_FACT/);
  throwsCode(() => makeReceipt(policy, { usage: '1 l' }), 'MISSING_FACT');
});

test('saved consultation state reopens only for the same policy', () => {
  const policy = ex('water-utility');
  const s = makeState(policy, { usage: '20000 l' }, [{ fact: 'usage', value: '20000 l' }]);
  assert.deepEqual(openState(clone(s), policy).known, { usage: '20000 l' });
  const edited = clone(policy); edited.questions.season.prompt = 'Season?';
  throwsCode(() => openState(s, edited), 'STALE_POLICY');
  throwsCode(() => openState({}, policy), 'BAD_STATE');
  assert.notEqual(policyFingerprint(policy), policyFingerprint(edited));
});

// ---------- offline artifact ----------
const runtimeOf = (html) => /<script id="calc-runtime">([\s\S]*?)<\/script>/.exec(html)[1];

test('offline artifact is one self-contained file whose embedded runtime reproduces the engine', () => {
  const policy = ex('water-utility');
  const html = createArtifact({ policy, runtimeSource: loadRuntimeSource(), known: { usage: '20000 l' } });
  assert.ok(!/<script[^>]*\ssrc=/i.test(html), 'no external script');
  assert.ok(!/<link\s/i.test(html), 'no external stylesheet');
  assert.ok(!/\bimport\s*\(|\bfetch\s*\(|XMLHttpRequest/.test(runtimeOf(html)), 'runtime makes no requests');
  const ctx = vm.createContext({ TextEncoder, TextDecoder });
  vm.runInContext(runtimeOf(html), ctx);
  const C = ctx.Calc;
  const embedded = JSON.parse(/<script type="application\/json" id="calc-policy">([\s\S]*?)<\/script>/.exec(html)[1]);
  assert.deepEqual(embedded, policy);
  const facts = { usage: '20000 l', season: 'dry', hardship: false, billDate: '2024-06-01' };
  const here = prepare(policy).run(facts), there = C.prepare(embedded).run(facts);
  assert.equal(there.display, here.display);
  assert.equal(C.policyFingerprint(embedded), policyFingerprint(policy));
  // a receipt made by the module verifies inside the artifact runtime, and a rehashed false verdict is caught there
  const r = makeReceipt(policy, facts);
  assert.equal(C.verifyReceipt(JSON.parse(JSON.stringify(r)), embedded).ok, true);
  const bad = clone(r); bad.verdict.display = '2.00 EUR'; bad.hash = receiptHash(bad);
  assert.equal(C.verifyReceipt(JSON.parse(JSON.stringify(bad)), embedded).checks.recompute.ok, false);
  assert.equal(C.consult(C.prepare(embedded), { usage: '20000 l' }).question.fact, 'season');
  // link made by the module opens in the artifact runtime
  assert.deepEqual(JSON.parse(JSON.stringify(C.openCaseLink(caseLink(policy, facts), embedded).facts)), facts);
});

test('artifact guards: invalid policy, bad known facts, closing-tag injection', () => {
  const rt = loadRuntimeSource();
  const bad = ex('booking'); bad.result = { op: 'zzz' };
  throwsCode(() => createArtifact({ policy: bad, runtimeSource: rt }), 'UNKNOWN_OP');
  throwsCode(() => createArtifact({ policy: ex('booking'), runtimeSource: rt, known: { nope: 1 } }), 'UNKNOWN_FACT');
  throwsCode(() => createArtifact({ policy: ex('booking') }), 'BAD_ARGUMENT');
  const evil = ex('booking'); evil.name = '</script><script>alert(1)</script>';
  const html = createArtifact({ policy: evil, runtimeSource: rt });
  assert.equal((html.match(/<\/script>/g) || []).length, 4); // only our own four script tags close
  assert.ok(html.includes('&lt;/script&gt;'));
  throwsCode(() => bundleModules({ exact: 'import {x} from "./nope.js";' }, ['exact']), 'BAD_ARGUMENT');
});

// ---------- CLI ----------
test('CLI: consult, whatif, compare, link, receipt, verify, artifact, save-case', () => {
  const dir = mkdtempSync(join(tmpdir(), 'calc-am-'));
  const cli = fileURLToPath(new URL('../cli.js', import.meta.url));
  const exf = (n) => fileURLToPath(new URL(`../examples/${n}.json`, import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  const w = (n, o) => { const f = join(dir, n); writeFileSync(f, JSON.stringify(o)); return f; };
  try {
    const facts = w('facts.json', { ...BK, community: false });
    const c = run('consult', exf('booking'), w('partial.json', BK));
    assert.equal(JSON.parse(c.stdout).question.fact, 'community');
    assert.equal(JSON.parse(run('consult', exf('booking'), w('partial.json', BK), '--set', 'community=true').stdout).status, 'answered');
    assert.equal(JSON.parse(run('whatif', exf('booking'), facts).stdout).oneInput[0].outcome, '30.00 USD');
    const cmp = JSON.parse(run('compare', exf('booking'), exf('booking'), w('cases.json', { cases: [bookingCases[1]] })).stdout);
    assert.equal(cmp.summary.ok, true);
    const l = JSON.parse(run('link', exf('booking'), facts).stdout).link;
    assert.deepEqual(JSON.parse(run('open-link', exf('booking'), l).stdout).facts, { ...BK, community: false });
    const rc = run('receipt', exf('booking'), facts).stdout;
    const rf_ = join(dir, 'receipt.json'); writeFileSync(rf_, rc);
    assert.equal(run('verify', exf('booking'), rf_).status, 0);
    const forged = JSON.parse(rc); forged.verdict.display = '99.00 USD'; forged.hash = receiptHash(forged);
    const fr = run('verify', exf('booking'), w('forged.json', forged));
    assert.equal(fr.status, 3);
    assert.equal(JSON.parse(fr.stdout).checks.recompute.ok, false);
    const out = join(dir, 'a.html');
    assert.equal(run('artifact', exf('booking'), '--out', out).status, 0);
    assert.ok(rf(out, 'utf8').includes('calc-runtime'));
    const sc = join(dir, 'saved.json');
    const noExp = run('save-case', exf('booking'), facts, '--id', 'n1', '--kind', 'fix', '--out', sc);
    assert.equal(noExp.status, 2);
    assert.equal(JSON.parse(noExp.stderr).error.code, 'EXPECTED_REQUIRED');
    assert.equal(run('save-case', exf('booking'), facts, '--id', 'n1', '--kind', 'fix', '--expected', '20.00 USD', '--out', sc).status, 0);
    assert.equal(JSON.parse(rf(sc, 'utf8')).cases[0].expected, '20.00 USD');
    assert.equal(run('save-case', exf('booking'), facts, '--id', 'n1', '--kind', 'fix', '--expected', '20.00 USD', '--cases', sc, '--out', sc).status, 2);
    assert.equal(run('whatif', exf('booking'), facts, '--max-inputs').status, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
