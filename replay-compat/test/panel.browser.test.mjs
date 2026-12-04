// The replay-compat panel in a real browser, from the live root (server.mjs, the real shell and the real core
// mounts): a historic expense link opens on /expenses and is recomputed with the ledger served at /core/expenses/, a
// tampered one is refused, and a base64url case package on /expenses is still a package. Skipped when no
// Chromium-family browser is available (set LOOM_BROWSER to an isolated automation Chromium).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { findBrowser, launch } from '../../web/test/cdp.mjs';
import { listen } from '../../web/server.mjs';
import * as ledger from '../../expenses/src/index.mjs';
import { rcExpenseLink } from '../../web/public/js/features/replay-compat-expense.mjs';
import { rcMakePackage, rcShareLink } from '../../web/public/js/features/replay-compat-codec.mjs';
import * as V from '../../web/public/js/features/replay-compat-verify.mjs';
import { portableEngine } from '../../web/public/js/features/replay-compat-engine.mjs';
import { historicalReview } from '../../catalog/src/historical.mjs';
import { shippingPolicy, clone } from './synthetic.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
let server; let base; let browser;

before(async () => {
  if (skip) return;
  server = await listen({ host: '127.0.0.1', port: 0 });
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await launch(exe);
});
after(async () => {
  if (skip) return;
  await release(
    () => browser?.close(),
    () => closeServer(server),
  );
});

const status = (p) => p.waitFor(`document.querySelector('#rc-out .rc-status')`, 'the replay-compat status').then(() => p.eval(`document.querySelector('#rc-out .rc-status').textContent`));

test('an expense link opens the expense desk, is verified against its original digest, and a tampered one is refused', { skip }, async () => {
  const link = rcExpenseLink({ schedule: ledger.REVISED_SCHEDULE, expense: ledger.SAMPLE_RECEIPT }, { ledger });
  const frag = link.slice(link.indexOf('#'));
  const p = await browser.page(`${base}/expenses${frag}`);
  await p.waitFor("document.querySelector('[data-testid=share-ok]')", 'origin link verified');
  const text = await p.eval("document.querySelector('[data-testid=share-ok]').textContent");
  assert.match(text, /^Verified public link\..*released WL-2026\.1: \$75\.00 → \$50\.00\./);
  assert.equal(await p.eval("document.querySelectorAll('h1').length"), 1);
  assert.equal(await p.eval("document.querySelector('h1').textContent"), 'Disruption reimbursement desk');
  await p.close();

  const bad = `${frag.slice(0, -64)}${'0'.repeat(64)}`;
  const q = await browser.page(`${base}/expenses${bad}`);
  await q.waitFor("document.querySelector('[data-testid=share-bad]')", 'altered link refused');
  assert.match(await q.eval("document.querySelector('[data-testid=share-bad]').textContent"), /^This public link was refused \(digest\)/);
  assert.equal(await q.eval("document.querySelector('[data-testid=results]').childElementCount"), 0);
  assert.deepEqual(q.errors, []);
  await q.close();
});

test('a base64url case package on /expenses is still a package, not an expense link', { skip }, async () => {
  const link = rcShareLink(rcMakePackage('finite-v1', shippingPolicy(), { facts: { service: 'standard', arrival: 'late', zone: 'local' } }), { route: 'expenses' });
  const p = await browser.page(`${base}${link}`);
  assert.match(await status(p), /^Verified: the case reference belongs to this policy/);
  assert.match(await p.eval(`document.getElementById('rc-out').textContent`), /Decision: service credit/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

// ---- review-1 receipts in the page: an authentic failing review and the baseline comparison ------------------------------

function shippingReceipt(edit = () => {}) {
  const r = historicalReview('shipping');
  const base = { book: r.baseline.book, source: r.baseline.source };
  const candidate = clone({ book: r.proposal.book, source: r.proposal.source });
  edit(candidate);
  const selected = portableEngine.factsAt(portableEngine.compile(candidate.book), 0);
  return { base, candidate, receipt: V.rcSealReview({ verifier: V.RC_REVIEW_VERIFIER, kind: 'amendment', base, baseId: V.rcVersionId(base), candidate, candidateId: V.rcVersionId(candidate), selected, evidence: V.rcComputeEvidence(portableEngine, base, candidate, selected) }) };
}
const removeProtected = (c) => { c.book.precedents = c.book.precedents.filter((p) => p.id !== 'late-priority-remote'); };

test('a pasted authentic failing review shows as a verified denial; the same receipt made to look green is refused', { skip }, async () => {
  const { receipt } = shippingReceipt(removeProtected);
  const p = await browser.page(`${base}/consult/check`);
  await p.waitFor(`document.getElementById('rc-input')`, 'the replay-compat input');
  const paste = async (doc) => {
    await p.eval(`document.getElementById('rc-out').replaceChildren(); document.getElementById('rc-input').value = ${JSON.stringify(JSON.stringify(doc))}; document.getElementById('rc-verify').click(); true`);
    return status(p);
  };
  assert.match(await paste(receipt), /^Verified denial: the receipt is authentic .* not eligible for adoption\./);
  const evidence = await p.eval(`document.querySelector('#rc-out details pre').textContent`);
  assert.deepEqual(JSON.parse(evidence).lost, ['late-priority-remote']);
  assert.equal(JSON.parse(evidence).passed, false);
  const lie = clone(receipt);
  lie.evidence.passed = true;
  lie.evidence.lost = [];
  const { fingerprint, ...rest } = lie;
  assert.match(await paste(V.rcSealReview(rest)), /^Refused: .*evidence/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('the served verifier, run in the browser, binds the current policy to the baseline and keeps the denial blocked', { skip }, async () => {
  const ok = shippingReceipt();
  const denied = shippingReceipt(removeProtected);
  const p = await browser.page(`${base}/consult/check`);
  await p.waitFor(`document.getElementById('rc-input')`, 'the replay-compat input');
  const out = await p.eval(`(async () => {
    const M = await import('/js/features/replay-compat-model.mjs');
    const S = await import('/js/features/review-workbench/session.mjs');
    const r = ${JSON.stringify(ok.receipt)};
    const base = ${JSON.stringify(ok.base)};
    const cand = ${JSON.stringify(ok.candidate)};
    const crlf = { book: base.book, source: base.source.replace(/\\n/g, '\\r\\n') };
    const edited = { book: base.book, source: base.source + '\\nExtra.\\n' };
    const v = (current, currentAgainst) => M.rcVerifyV1Receipt(r, { current, currentAgainst }).ok;
    const s = S.createReviewSession({ fetchJson: async () => { throw new Error('no network'); }, checker: null, storage: null, now: () => '2026-01-01T00:00:00.000Z' });
    const opened = s.openReceipt(JSON.stringify(${JSON.stringify(denied.receipt)}));
    const cmp = s.compareFiles({ baselineText: JSON.stringify(cand.book), baselineSource: cand.source });
    return {
      baseline: v(base), crlf: v(crlf), proposal: v(cand), edited: v(edited), explicit: v(cand, 'candidate'),
      denial: opened.ok && opened.verification.denial, eligible: opened.verification.adoption.eligible, approved: opened.verification.approved,
      saved: s.save().code, proposalInBaselineSlot: cmp.comparison.find((c) => c.key === 'baseline').status,
    };
  })()`);
  assert.deepEqual(out, { baseline: true, crlf: true, proposal: false, edited: false, explicit: true, denial: true, eligible: false, approved: false, saved: 'denied-receipt', proposalInBaselineSlot: 'changed' });
  assert.deepEqual(p.errors, []);
  await p.close();
});