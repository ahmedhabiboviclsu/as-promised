// Cross-runtime interoperability: fresh synthetic packages that an old recipient can read, the typed case code of the
// library policy, the historical catalog fixtures, expense and interview links, public typed receipts, and archived
// review-1 uploads in /review. Every expectation is semantic (recomputed); there is no hard-coded hash.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as C from '../../web/public/js/features/replay-compat-codec.mjs';
import * as V from '../../web/public/js/features/replay-compat-verify.mjs';
import * as X from '../../web/public/js/features/replay-compat-expense.mjs';
import * as M from '../../web/public/js/features/replay-compat-model.mjs';
import { portableEngine, ReplayError } from '../../web/public/js/features/replay-compat-engine.mjs';
import { finiteEngines } from '../src/engines.mjs';
import { replayDocument, parseReplayInput, RouteLink } from '../src/replay.mjs';
import { evaluateCase } from '../src/evaluate.mjs';
import { verifyPublicTypedReceipt } from '../src/typed.mjs';
import { compilePublicTyped } from '../../typed/public-runtime.mjs';
import { historicalReview, shippingCandidate } from '../../catalog/src/historical.mjs';
import * as ledger from '../../expenses/src/index.mjs';
import { handleConsultApi } from '../../web/features/public-consult-api.mjs';
import { buildLink } from '../../web/public/js/features/public-consult-link.mjs';
import { createReviewSession } from '../../web/public/js/features/review-workbench/session.mjs';
import { shippingPolicy, clone } from './synthetic.mjs';

const ROOT = new URL('../../', import.meta.url);
const path = (rel) => new URL(rel, ROOT).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const readJson = (rel) => JSON.parse(readFileSync(new URL(rel, ROOT), 'utf8'));
const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const b64 = (buf) => Buffer.from(buf).toString('base64url');
const failed = (r) => r.checks.filter((c) => !c.ok).map((c) => c.name);
const BIN = path('replay-compat/bin/');
let dir;
before(() => { dir = mkdtempSync(join(tmpdir(), 'replay-compat-interop-')); });
after(() => { rmSync(dir, { recursive: true, force: true }); });
const run = (bin, args) => { const r = spawnSync(process.execPath, [join(BIN, `${bin}.mjs`), ...args], { encoding: 'utf8' }); return { code: r.status, out: r.stdout, err: r.stderr }; };
const file = (name, text) => { const p = join(dir, name); writeFileSync(p, text); return p; };

/** Literal reference construction from the written format, with node:crypto only. */
function literalReference(etched, payload) {
  const tag = createHash('sha256').update(`loom-case-reference/1 ${sha(JSON.stringify(etched))} ${b64(payload)}`, 'utf8').digest().subarray(0, 16);
  return b64(Buffer.concat([tag, Buffer.from(payload)]));
}

// ---- typed case codes -----------------------------------------------------------------------------------------------

test('library: equipment due 2026-04-01 returned 2026-04-03 writes a 26-character code and reads back to feeCents 300', () => {
  const lib = readJson('calculation-policies/library-lending.json');
  const facts = { kind: 'equipment', due: '2026-04-01', returned: '2026-04-03' };
  const code = C.rcEncodeCase('typed-v1', lib, { facts, goal: 'feeCents' });
  assert.equal(code.length, 26);
  assert.match(code, /^[A-Za-z0-9_-]{26}$/);
  // outputs sorted: daysLate, feeCents -> goal 1. kind: equipment = digit 2 (radix 3). due: one declared day, digit 1
  // (radix 2). returned: 04-01..04-04, 04-03 = digit 3 (radix 5). mask = 2 + 1*3 + 3*3*2 = 23. No value bytes follow.
  assert.equal(code, literalReference(lib, [0x11, 0x01, 23]));
  const back = C.rcDecodeCase('typed-v1', lib, code);
  assert.equal(back.goal, 'feeCents');
  assert.deepEqual(back.facts, facts);
  const r = compilePublicTyped(lib).evaluatePartial(back.facts, back.goal);
  assert.equal(r.outputs.feeCents, 300);
  assert.equal(r.deciding.feeCents, 'L3');
  const viaReplay = evaluateCase('typed-v1', lib, back);
  assert.equal(viaReplay.status, 'evaluated');
  assert.equal(viaReplay.result.outputs.feeCents, 300);
  // read through a package and the CLI as well
  const pkgPath = file('library.package.json', JSON.stringify(C.rcMakePackage('typed-v1', lib, { facts, goal: 'feeCents' })));
  const opened = JSON.parse(run('case-package', ['open', pkgPath, '--evaluate', '--json']).out);
  assert.equal(opened.decision.result.outputs.feeCents, 300);
  const ref = run('case-reference', ['--policy', path('calculation-policies/library-lending.json'), '--set', 'kind=equipment', '--set', 'due=2026-04-01', '--set', 'returned=2026-04-03', '--goal', 'feeCents']);
  assert.equal(ref.out.trim(), code);
});

test('typed categorical inputs: declared values give the digit, in declared order, with no value bytes', () => {
  const policy = {
    format: 'loom-typed-1', name: 'categorical',
    inputs: {
      flag: { type: 'boolean', values: [true, false] },
      plain: { type: 'boolean' },
      when: { type: 'date', values: ['2026-05-02', '2026-01-01'] },
      n: { type: 'integer', values: [30, 10, 20] },
      fee: { type: 'money', currency: 'USD', values: [500, 100] },
      kg: { type: 'quantity', unit: 'kg', scale: 1, values: [7, 3] },
      open: { type: 'date' },
    },
    steps: [{ id: 'o', source: 'O.', expr: { ref: 'n' } }],
    outputs: { o: 'o' },
  };
  const facts = { flag: false, plain: true, when: '2026-01-01', n: 20, fee: 100, kg: 3, open: '0001-01-01' };
  // radices 3,3,3,4,3,3,2 ; digits flag=false->2, plain=true->2 (false,true), when->2, n=20->3, fee->2, kg->2, open present->1
  const radices = [3, 3, 3, 4, 3, 3, 2];
  const digits = [2, 2, 2, 3, 2, 2, 1];
  let mask = 0n, mult = 1n;
  digits.forEach((d, i) => { mask += BigInt(d) * mult; mult *= BigInt(radices[i]); });
  const leb = (n) => { const out = []; do { let b = Number(n & 127n); n >>= 7n; if (n) b |= 128; out.push(b); } while (n); return out; };
  // the open date 0001-01-01 is ordinal zero: one 0x00 byte
  const want = literalReference(policy, [0x10, ...leb(mask), 0x00]);
  assert.equal(C.rcEncodeCase('typed-v1', policy, { facts }), want);
  assert.deepEqual(C.rcDecodeCase('typed-v1', policy, want).facts, facts);
  assert.throws(() => C.rcEncodeCase('typed-v1', policy, { facts: { n: 15 } }), (e) => e.code === 'value-out-of-domain');
});

// ---- fresh synthetic packages that an old recipient reads --------------------------------------------------------

test('fresh synthetic finite packages: blank-line source stays literal, LF/CRLF-tight source packs, both expand byte for byte', () => {
  const doc = shippingPolicy();
  const lines = doc.book.rules.map((r) => `${r.id}. ${r.source}`);
  const sources = [doc.source, doc.source.replace(/\n/g, '\r\n'), `# t\n${lines.join('\n')}\n`, `# t\r\n${lines.join('\r\n')}\r\n`, `Preface only.\n`];
  for (const source of sources) {
    const pkg = C.rcMakePackage('finite-v1', { book: doc.book, source }, { facts: { service: 'standard', arrival: 'late' } });
    const tight = !/\n\n|\r\n\r\n/.test(source.slice(source.indexOf(lines[0]))) && source.includes(lines[0]);
    assert.equal(Array.isArray(pkg.policy[1].source), tight, JSON.stringify(source.slice(0, 20)));
    // an old recipient: plain JSON, then strict open, then the literal etched hash
    const opened = C.rcOpenPackage(JSON.parse(JSON.stringify(pkg)));
    assert.equal(opened.doc.source, source);
    assert.equal(opened.policyHash, sha(JSON.stringify({ book: doc.book, source })));
  }
});

// ---- historical fixtures --------------------------------------------------------------------------------------------

const HISTORICAL = ['shipping', 'airline-broad', 'airline-narrow', 'kiro-narrow'];
const docs = (id) => { const r = historicalReview(id); return { r, base: { book: r.baseline.book, source: r.baseline.source }, candidate: { book: r.proposal.book, source: r.proposal.source } }; };
function seal(kind, base, candidate, selected) {
  const body = { verifier: V.RC_REVIEW_VERIFIER, kind, base, baseId: V.rcVersionId(base) };
  if (candidate) Object.assign(body, { candidate, candidateId: V.rcVersionId(candidate) });
  Object.assign(body, { selected, evidence: V.rcComputeEvidence(portableEngine, base, candidate, selected) });
  return V.rcSealReview(body);
}

test('historical amendments: full-trace explanation-only, winner-change subset and failures agree with the independent catalog comparison', () => {
  const want = { shipping: [1, 1, 1, 0], 'airline-broad': [2, 6, 0, 1], 'airline-narrow': [1, 23, 1, 0], 'kiro-narrow': [1, 0, 0, 0] };
  for (const id of HISTORICAL) {
    const { r, base, candidate } = docs(id);
    const selected = portableEngine.factsAt(portableEngine.compile(candidate.book), 0);
    for (const engine of finiteEngines()) {
      const o = V.rcOwnerTotals(engine, base, candidate, selected);
      assert.deepEqual([o.changed, o.explanationOnly, o.winnerChanged, o.failures], want[id], `${id} ${engine.id}`);
      // catalog/src/historical.mjs is a separate engine (catalog/src/core.mjs) and reaches the same totals
      assert.equal(o.changed, r.comparison.counts.outcomeChanges, id);
      assert.equal(o.explanationOnly, r.comparison.counts.explanationOnly, id);
      assert.equal(o.total, r.comparison.counts.total, id);
    }
  }
  const { base, candidate } = docs('airline-broad');
  const ev = V.rcComputeEvidence(portableEngine, base, candidate, portableEngine.factsAt(portableEngine.compile(candidate.book), 0));
  assert.equal(ev.failures.length, 1);
  assert.deepEqual(Object.keys(ev.failures[0]), ['id', 'expected', 'actual']);
  assert.equal(ev.failures[0].id, 'preserve');
});

test('historical shipping candidate: Exception is serialized id, source, when, then, status, overrides; the others keep theirs', () => {
  const book = shippingCandidate();
  assert.deepEqual(Object.keys(book.rules.find((x) => x.id === 'Exception')), ['id', 'source', 'when', 'then', 'status', 'overrides']);
  for (const r of book.rules.filter((x) => x.id !== 'Exception')) assert.deepEqual(Object.keys(r), ['id', 'source', 'when', 'then', 'overrides', 'status']);
  const { candidate } = docs('shipping');
  assert.equal(V.rcVersionId(candidate), sha(JSON.stringify([candidate.book, candidate.source.replace(/\r\n/g, '\n')])));
});

test('historical receipts of every kind verify with three engines; edited evidence re-sealed is refused', async () => {
  for (const id of HISTORICAL) {
    const { base, candidate } = docs(id);
    const total = portableEngine.combinations(portableEngine.compile(candidate.book));
    for (const index of new Set([0, Math.floor(total / 2), total - 1])) {
      const selected = portableEngine.factsAt(portableEngine.compile(candidate.book), index);
      const verdict = seal('verdict', base, null, Object.fromEntries(Object.keys(base.book.inputs).map((k) => [k, selected[k]])));
      assert.deepEqual(Object.keys(verdict.evidence), ['kind', 'outcome', 'deciding', 'trace'], 'bare decision');
      const amendment = seal('amendment', base, candidate, selected);
      for (const receipt of [verdict, amendment]) {
        const { fingerprint, ...rest } = receipt;
        assert.equal(sha(JSON.stringify(rest)), fingerprint, 'compact JSON in original insertion order');
        const out = await replayDocument(JSON.parse(JSON.stringify(receipt)));
        assert.equal(out.ok, true, `${id} ${receipt.kind} ${index}: ${JSON.stringify(out.checks.filter((c) => !c.ok))}`);
        assert.deepEqual(out.engines, ['workspace/src', 'replay-compat/portable', 'src/audit.mjs']);
      }
      const forged = clone(amendment);
      forged.evidence.explanationOnly += 1;
      const { fingerprint: _f, ...body } = forged;
      const resealed = V.rcSealReview(body);
      assert.deepEqual((await replayDocument(resealed)).refused, ['evidence']);
      const wrapped = clone(verdict);
      wrapped.evidence = { passed: true, total, failures: [], sources: [], before: verdict.evidence };
      const { fingerprint: _g, ...wb } = wrapped;
      assert.ok((await replayDocument(V.rcSealReview(wb))).refused.includes('evidence'), 'a summary wrapping the decision is not v1 verdict evidence');
    }
  }
});

test('replay prints the owner totals: complete explanation-only and the winner-change subset', () => {
  const { base, candidate } = docs('airline-narrow');
  const receipt = seal('amendment', base, candidate, portableEngine.factsAt(portableEngine.compile(candidate.book), 0));
  const p = file('narrow.receipt.json', JSON.stringify(receipt));
  const r = run('replay', [p]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /1 of 96 outcomes change/);
  assert.match(r.out, /23 explanation-only/);
  assert.match(r.out, /of which 1 with different winning rules/);
  const j = JSON.parse(run('replay', [p, '--json']).out);
  assert.deepEqual([j.owner.changed, j.owner.explanationOnly, j.owner.winnerChanged], [1, 23, 1]);
  // the strict source rule is still available on request: both airline amendments reword a retained clause (R8, R2)
  assert.equal(run('replay', [p, '--strict-source']).code, 1);
  const broad = docs('airline-broad');
  const bp = file('broad.receipt.json', JSON.stringify(seal('amendment', broad.base, broad.candidate, portableEngine.factsAt(portableEngine.compile(broad.candidate.book), 0))));
  assert.equal(run('replay', [bp]).code, 0);
  assert.equal(run('replay', [bp, '--strict-source']).code, 1);
});

// ---- /review archived upload ----------------------------------------------------------------------------------------

test('/review upload: a v1 receipt recomputes and restores its books; altered evidence is refused; native receipts keep their path', () => {
  const { base, candidate } = docs('airline-broad');
  const receipt = seal('amendment', base, candidate, portableEngine.factsAt(portableEngine.compile(candidate.book), 5));
  const s = createReviewSession({ fetchJson: async () => { throw new Error('no network in this test'); }, checker: null, storage: null, now: () => '2026-01-01T00:00:00.000Z' });
  const ok = s.openReceipt(JSON.stringify(receipt));
  assert.equal(ok.ok, true, ok.error);
  assert.equal(s.state.baseline.book.name, base.book.name);
  assert.equal(s.state.sourceText, candidate.source);
  assert.deepEqual(s.state.facts, receipt.selected);
  const altered = clone(receipt);
  altered.evidence.changed = 0;
  const { fingerprint: _f, ...body } = altered;
  const bad = s.openReceipt(JSON.stringify(V.rcSealReview(body)));
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'receipt-invalid');
  assert.ok(bad.verification.refused.includes('evidence'));
  // the verifier used by the page is the same strict one
  assert.equal(M.rcVerifyV1Receipt(receipt).ok, true);
  assert.equal(M.rcReadV1Receipt('{"format":"loom-review-receipt/1"}'), null, 'native receipts are not taken over');
});

// ---- expense links --------------------------------------------------------------------------------------------------

test('expense links: baseline digest in original key order, digest over [v1, expense, payload, compare], recomputed', () => {
  const baselineFile = JSON.parse(readFileSync(new URL('expenses/examples/base.schedule.json', ROOT), 'utf8'));
  assert.deepEqual(Object.keys(baselineFile), ['version', 'terms']);
  assert.deepEqual(Object.keys(baselineFile.terms), ['meals', 'lodging']);
  assert.deepEqual(Object.keys(baselineFile.terms.meals), ['rateBps', 'capCents']);
  assert.equal(X.rcScheduleDigest(ledger.BASE_SCHEDULE), sha(JSON.stringify(baselineFile)), 'the released baseline and its file hash the same');
  const schedule = { version: 'WL-2026.9', terms: { meals: { rateBps: 9000, capCents: 6000 }, lodging: { rateBps: 8000, capCents: 18000 } } };
  const expense = { disruption: 'delay', expenseType: 'meals', claimedCents: 10000, voucherCents: 500 };
  const link = X.rcExpenseLink({ schedule, expense }, { ledger, origin: 'https://loom.example' });
  assert.match(link, /^https:\/\/loom\.example\/expenses#loom-case\/v1\/expense\/%7B[^/]+\/[0-9a-f]{64}$/);
  // an independent construction of the same link
  const payloadText = JSON.stringify({ baseline: sha(JSON.stringify(baselineFile)), schedule, expense });
  const compare = JSON.parse(JSON.stringify(ledger.publicCompare({ before: ledger.BASE_SCHEDULE, after: schedule, expense })));
  assert.equal(link, `https://loom.example/expenses#loom-case/v1/expense/${encodeURIComponent(payloadText)}/${sha(JSON.stringify(['v1', 'expense', payloadText, compare]))}`);
  const v = X.rcVerifyExpenseLink(link, { ledger });
  assert.equal(v.ok, true, JSON.stringify(v.checks));
  assert.equal(v.compare.after.payableCents, 5500);
  assert.equal(v.route, 'expenses');
  // legacy percent-encoding that leaves safe characters alone still decodes to the same compact text
  const legacy = link.replace(/%3A/g, ':').replace(/%2C/g, ',');
  assert.equal(X.rcVerifyExpenseLink(legacy, { ledger }).ok, true);
  // edits are refused
  const [head, digest] = [link.slice(0, link.lastIndexOf('/')), link.slice(link.lastIndexOf('/') + 1)];
  assert.deepEqual(X.rcVerifyExpenseLink(`${head}/${'0'.repeat(64)}`, { ledger }).refused, ['digest']);
  assert.deepEqual(X.rcVerifyExpenseLink(head.replace('10000', '20000') + `/${digest}`, { ledger }).refused, ['digest']);
  const wrongCompare = sha(JSON.stringify(['v1', 'expense', payloadText, { ...compare, deltaCents: 0 }]));
  assert.deepEqual(X.rcVerifyExpenseLink(`${head}/${wrongCompare}`, { ledger }).refused, ['digest']);
  const otherBase = JSON.stringify({ baseline: sha('{}'), schedule, expense });
  assert.deepEqual(X.rcVerifyExpenseLink(`#loom-case/v1/expense/${encodeURIComponent(otherBase)}/${digest}`, { ledger }).refused, ['baseline']);
  const spaced = JSON.stringify({ baseline: sha(JSON.stringify(baselineFile)), schedule, expense }, null, 1);
  assert.deepEqual(X.rcVerifyExpenseLink(`#loom-case/v1/expense/${encodeURIComponent(spaced)}/${digest}`, { ledger }).refused, ['link']);
  // never handed to the base64url package decoder, and a package link on /expenses is still a package
  assert.throws(() => C.rcParseShareLink(link), (e) => e instanceof ReplayError && e.code === 'wrong-route');
  assert.ok(parseReplayInput(link) instanceof RouteLink);
  const pkgLink = C.rcShareLink(C.rcMakePackage('finite-v1', shippingPolicy(), {}), { route: 'expenses' });
  assert.equal(parseReplayInput(pkgLink).format, 'loom-case-package-1');
  // the page model
  assert.equal(M.rcAnalyze(link, { ledger }).status, 'verified');
  assert.equal(M.rcAnalyze(link).status, 'needs-ledger');
  assert.equal(M.rcAnalyze(`${head}/${'0'.repeat(64)}`, { ledger }).status, 'refused');
});

test('expense links in the CLI: as an argument and as a local file handoff', () => {
  const link = X.rcExpenseLink({ schedule: ledger.REVISED_SCHEDULE, expense: ledger.SAMPLE_RECEIPT }, { ledger, origin: 'https://loom.example' });
  const r = run('replay', [link, '--json']);
  assert.equal(r.code, 0, r.out);
  assert.equal(JSON.parse(r.out).format, X.RC_EXPENSE_FORMAT);
  assert.equal(run('replay', [file('handoff.txt', `${link}\n`)]).code, 0);
  const bad = link.slice(0, -1) + (link.endsWith('0') ? '1' : '0');
  assert.equal(run('replay', [bad]).code, 1);
});

// ---- interview links ------------------------------------------------------------------------------------------------

test('/consult interview links are verified by the public consult API, never decoded as packages', async () => {
  const books = handleConsultApi({ method: 'GET', path: '/api/consult/books' }).body.books;
  const book = books[0];
  const facts = { [Object.keys(book.inputs)[0]]: book.inputs[Object.keys(book.inputs)[0]][0] };
  const payload = { book: book.slug, revision: book.revision, detail: 'winners', facts };
  const q = handleConsultApi({ method: 'POST', path: '/api/consult/query', body: payload });
  assert.equal(q.status, 200);
  const link = buildLink('https://loom.example', payload, q.body.result);
  assert.throws(() => C.rcParseShareLink(link), (e) => e.code === 'wrong-route');
  assert.equal(M.rcAnalyze(link).status, 'wrong-route');
  const ok = await replayDocument(parseReplayInput(link));
  assert.equal(ok.ok, true, JSON.stringify(ok.checks));
  const forged = await replayDocument(parseReplayInput(`${link.slice(0, -64)}${'a'.repeat(64)}`));
  assert.equal(forged.ok, false);
  assert.match(forged.checks.find((c) => c.name === 'interview').detail, /digest_mismatch/);
});

// ---- public typed receipts ------------------------------------------------------------------------------------------

test('public typed review receipts replay through typed/public-review; an edited report is refused', async () => {
  const receipt = readJson('typed/test/fixtures/public-review/library.receipt.json');
  const r = await replayDocument(receipt);
  assert.equal(r.ok, true, JSON.stringify(r.checks));
  assert.deepEqual(r.engines, ['typed/public-review']);
  const edited = clone(receipt);
  edited.report.passed = !edited.report.passed;
  const out = verifyPublicTypedReceipt(edited);
  assert.equal(out.ok, false);
  assert.ok(out.refused.includes('evidence'));
});
