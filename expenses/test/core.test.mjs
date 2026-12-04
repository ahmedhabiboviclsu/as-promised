import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import * as X from '../src/index.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const receipt = (disruption, expenseType, claimedCents, voucherCents = 0) => ({ disruption, expenseType, claimedCents, voucherCents });
const pay = (r, s = X.BASE_SCHEDULE) => X.quote(r, s).payableCents;
const withRate = (bps) => ({ version: 'T-1', terms: { meals: { rateBps: bps, capCents: 1_000_000 }, lodging: { rateBps: bps, capCents: 1_000_000 } } });

test('bundled schedules: base meals 100%/7500, lodging 80%/18000; revised lowers the meal cap to 5000', () => {
  assert.deepEqual(X.BASE_SCHEDULE, { version: 'WL-2026.1', terms: { meals: { rateBps: 10000, capCents: 7500 }, lodging: { rateBps: 8000, capCents: 18000 } } });
  assert.deepEqual(X.diffSchedules(X.BASE_SCHEDULE, X.REVISED_SCHEDULE), [{ path: 'terms.meals.capCents', from: 7500, to: 5000, clauses: ['W6'] }]);
  assert.equal(X.REVISED_SCHEDULE.version, 'WL-2026.2');
});

test('eligible on delay and cancellation only', () => {
  assert.equal(pay(receipt('delay', 'meals', 3000)), 3000);
  assert.equal(pay(receipt('cancelled', 'meals', 3000)), 3000);
  const q = X.quote(receipt('on_time', 'meals', 3000), X.BASE_SCHEDULE);
  assert.equal(q.eligible, false);
  assert.equal(q.payableCents, 0);
});

test('order: rate, half-cent up, cap, then vouchers floored at zero', () => {
  assert.equal(pay(receipt('delay', 'lodging', 1)), 1); // 0.8 -> 1
  assert.equal(pay(receipt('delay', 'lodging', 5)), 4); // 4.0
  assert.equal(pay(receipt('delay', 'lodging', 6)), 5); // 4.8 -> 5
  assert.equal(pay(receipt('delay', 'meals', 3), withRate(5000)), 2); // 1.5 -> 2
  assert.equal(pay(receipt('delay', 'meals', 1), withRate(5000)), 1); // 0.5 -> 1
  assert.equal(pay(receipt('delay', 'meals', 1), withRate(4999)), 0); // 0.4999 -> 0
  assert.equal(pay(receipt('delay', 'meals', 1_000_000), withRate(9999)), 999_900);
  assert.equal(pay(receipt('delay', 'lodging', 22501)), 18000); // 18000.8 -> 18001 -> cap
  assert.equal(pay(receipt('delay', 'meals', 10000, 2500)), 5000); // cap 7500, then vouchers
  assert.equal(pay(receipt('delay', 'meals', 10000, 7500)), 0);
  assert.equal(pay(receipt('delay', 'meals', 10000, 999_999)), 0); // floored, never negative
});

test('ledger is W1-W8, source-labelled, and balances for every portfolio receipt under both schedules', () => {
  for (const s of X.BUNDLED_SCHEDULES) {
    for (const r of X.portfolio()) {
      const q = X.quote(r, s);
      assert.deepEqual(q.ledger.map((l) => l.id), ['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'W8']);
      assert.equal(q.ledger.reduce((a, l) => a + l.deltaCents, 0), q.payableCents);
      assert.equal(q.ledger.at(-1).runningCents, q.payableCents);
      assert.ok(q.balance.balanced);
      assert.ok(q.payableCents >= 0);
      for (const l of q.ledger) {
        assert.ok(l.sourceLabel.startsWith(`${s.version} ${l.id} `));
        assert.equal(l.source.schedule, s.version);
      }
    }
  }
});

test('$100 delayed meal: $75.00 under WL-2026.1, $50.00 under WL-2026.2, diverging at W6', () => {
  const c = X.compareReceipt(receipt('delay', 'meals', 10000), X.BASE_SCHEDULE, X.REVISED_SCHEDULE);
  assert.equal(c.base.payableCents, 7500);
  assert.equal(c.proposed.payableCents, 5000);
  assert.equal(c.divergesAt, 'W6');
  assert.equal(c.kind, 'amount');
  assert.deepEqual(c.changedClauses, ['W6', 'W8']);
  assert.equal(X.formatCents(7500), '$75.00');
});

test('portfolio has 180 distinct receipts from the specified axes', () => {
  const p = X.portfolio();
  assert.equal(p.length, 180);
  assert.equal(new Set(p.map((r) => JSON.stringify(r))).size, 180);
  assert.deepEqual(X.PORTFOLIO.claimedCents, [0, 1, 4999, 5000, 5001, 7500, 7501, 10000, 18000, 22501]);
  assert.deepEqual(X.PORTFOLIO.voucherCents, [0, 2500, 7500]);
  assert.deepEqual([...X.PORTFOLIO.disruptions].sort(), ['cancelled', 'delay', 'on_time']);
});

test('portfolio comparison: 24 amount changes, zero eligibility changes, versioned and read-only', () => {
  const frozen = JSON.stringify([X.BASE_SCHEDULE, X.REVISED_SCHEDULE]);
  const c = X.comparePortfolio(X.BASE_SCHEDULE, X.REVISED_SCHEDULE);
  assert.equal(c.summary.receipts, 180);
  assert.equal(c.summary.amountChanged, 24);
  assert.equal(c.summary.eligibilityChanged, 0);
  assert.equal(c.summary.increases, 0);
  assert.equal(c.summary.explanationOnly, 12);
  assert.equal(c.summary.unchanged, 180 - 24 - 12);
  assert.equal(c.base.version, 'WL-2026.1');
  assert.equal(c.proposed.version, 'WL-2026.2');
  assert.deepEqual(c.termChanges.map((t) => t.path), ['terms.meals.capCents']);
  assert.equal(c.summary.clauseCounts.W6, 36);
  assert.equal(c.summary.clauseCounts.W8, 24);
  assert.ok(c.changes.filter((x) => x.amountChanged).every((x) => x.divergesAt === 'W6' && x.receipt.expenseType === 'meals' && x.receipt.disruption !== 'on_time'));
  assert.equal(JSON.stringify([X.BASE_SCHEDULE, X.REVISED_SCHEDULE]), frozen);
});

test('classification: eligibility beats amount beats explanation', () => {
  // Same schedule shape, but a version label alone changes nothing in the ledger text.
  const relabel = { ...X.BASE_SCHEDULE, terms: X.BASE_SCHEDULE.terms, version: 'WL-2026.1b' };
  assert.equal(X.compareReceipt(receipt('delay', 'meals', 10000), X.BASE_SCHEDULE, relabel).kind, 'none');
  // Explanation only: payable 0 under both, but the cap clause text differs.
  const e = X.compareReceipt(receipt('delay', 'meals', 5001, 7500), X.BASE_SCHEDULE, X.REVISED_SCHEDULE);
  assert.equal(e.kind, 'explanation');
  assert.equal(e.amountChanged, false);
  assert.deepEqual(e.changedClauses, ['W6', 'W7']);
  // Ineligible receipts never change when terms change.
  assert.equal(X.compareReceipt(receipt('on_time', 'meals', 10000), X.BASE_SCHEDULE, X.REVISED_SCHEDULE).kind, 'none');
});

test('changing a schedule under the same version is rejected; identical content is allowed', () => {
  const changed = structuredClone(X.REVISED_SCHEDULE);
  changed.version = X.BASE_SCHEDULE.version;
  assert.throws(() => X.comparePortfolio(X.BASE_SCHEDULE, changed), (e) => e.code === 'SAME_VERSION_CHANGED' && e.detail.changes.length === 1);
  assert.throws(() => X.compareOne(receipt('delay', 'meals', 1), X.BASE_SCHEDULE, changed), { code: 'SAME_VERSION_CHANGED' });
  assert.throws(() => X.buildReview({ base: X.BASE_SCHEDULE, proposed: changed, receipt: X.SAMPLE_RECEIPT }), { code: 'SAME_VERSION_CHANGED' });
  assert.equal(X.comparePortfolio(X.BASE_SCHEDULE, structuredClone(X.BASE_SCHEDULE)).identical, true);
});

test('receipt validation: exact keys, enums, integers 0..1000000', () => {
  const ok = receipt('delay', 'meals', 0, 1_000_000);
  assert.deepEqual(X.validateReceipt(ok), ok);
  const bad = [
    { ...ok, claimedCents: -1 }, { ...ok, claimedCents: 1_000_001 }, { ...ok, voucherCents: 1.5 }, { ...ok, claimedCents: '5' },
    { ...ok, claimedCents: NaN }, { ...ok, disruption: 'late' }, { ...ok, expenseType: 'taxi' }, { ...ok, extra: 1 },
    { disruption: 'delay' }, null, [], 'x', JSON.parse('{"__proto__":1,"disruption":"delay","expenseType":"meals","claimedCents":1,"voucherCents":1}'),
  ];
  for (const b of bad) assert.throws(() => X.validateReceipt(b), { code: 'INVALID_RECEIPT' }, JSON.stringify(b));
});

test('schedule validation: version, bps 0..10000, caps 0..1000000, exact keys', () => {
  const s = structuredClone(X.BASE_SCHEDULE);
  assert.deepEqual(X.validateSchedule(s), s);
  const mut = (f) => { const c = structuredClone(s); f(c); return c; };
  const bad = [
    mut((c) => { c.terms.meals.rateBps = 10001; }), mut((c) => { c.terms.meals.rateBps = -1; }), mut((c) => { c.terms.meals.rateBps = 99.5; }),
    mut((c) => { c.terms.lodging.capCents = 1_000_001; }), mut((c) => { c.terms.lodging.capCents = '100'; }),
    mut((c) => { c.version = ''; }), mut((c) => { c.version = 'a b'; }), mut((c) => { c.version = 'x'.repeat(33); }), mut((c) => { c.version = 5; }),
    mut((c) => { delete c.terms.meals; }), mut((c) => { c.terms.taxi = { rateBps: 1, capCents: 1 }; }), mut((c) => { c.extra = 1; }),
    mut((c) => { c.terms.meals.extra = 1; }), mut((c) => { delete c.terms.meals.capCents; }), mut((c) => { c.terms = []; }), null,
  ];
  for (const b of bad) assert.throws(() => X.validateSchedule(b), { code: 'INVALID_SCHEDULE' }, JSON.stringify(b));
  const edge = mut((c) => { c.terms.meals.rateBps = 0; c.terms.lodging.rateBps = 10000; c.terms.lodging.capCents = 0; });
  assert.equal(pay(receipt('delay', 'meals', 500), edge), 0);
  assert.equal(pay(receipt('delay', 'lodging', 500), edge), 0);
});

test('schedule fingerprint ignores key order and changes with any term', () => {
  const reordered = { terms: { lodging: { capCents: 18000, rateBps: 8000 }, meals: { capCents: 7500, rateBps: 10000 } }, version: 'WL-2026.1' };
  assert.equal(X.scheduleFingerprint(reordered), X.scheduleFingerprint(X.BASE_SCHEDULE));
  assert.notEqual(X.scheduleFingerprint(X.REVISED_SCHEDULE), X.scheduleFingerprint(X.BASE_SCHEDULE));
  assert.match(X.scheduleFingerprint(X.BASE_SCHEDULE), /^[0-9a-f]{64}$/);
});

test('sha256 and base64url match Node on awkward input', () => {
  for (const t of ['', 'abc', 'é€😀', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'x'.repeat(1000)]) {
    assert.equal(X.sha256Hex(t), createHash('sha256').update(t).digest('hex'));
    assert.equal(X.fromBase64Url(X.toBase64Url(t)), t);
    assert.equal(X.toBase64Url(t), Buffer.from(t).toString('base64url'));
  }
  assert.equal(X.fromBase64Url('a+b'), null);
  assert.equal(X.fromBase64Url('abcde'), null);
});

const input = () => ({ base: X.BASE_SCHEDULE, proposed: X.REVISED_SCHEDULE, receipt: X.SAMPLE_RECEIPT });

test('review link round-trips: verified replay restores the review and the result', () => {
  const { link, fingerprint } = X.reviewLink(input());
  assert.match(link, /^exp1\.[A-Za-z0-9_-]+\.[0-9a-f]{64}$/);
  assert.ok(link.length < 2000);
  const fragment = X.reviewFragment(link);
  for (const form of [link, fragment, `review=${link}`, `http://localhost:4170/${fragment}`, `  ${link}\n`]) {
    const r = X.openReview(form);
    assert.equal(r.verified, true);
    assert.equal(r.fingerprint, fingerprint);
    assert.equal(r.replay.base.payableCents, 7500);
    assert.equal(r.replay.proposed.payableCents, 5000);
    assert.deepEqual(r.review.receipt, X.SAMPLE_RECEIPT);
  }
});

test('tampered link is rejected: payload edit, fingerprint edit, truncation, junk', () => {
  const { link } = X.reviewLink(input());
  const [pre, payload, fp] = link.split('.');
  const edited = X.toBase64Url(X.fromBase64Url(payload).replace('"claimedCents":10000', '"claimedCents":10001'));
  assert.throws(() => X.openReview(`${pre}.${edited}.${fp}`), { code: 'TAMPERED' });
  const flipped = `${fp.slice(0, -1)}${fp.at(-1) === '0' ? '1' : '0'}`;
  assert.throws(() => X.openReview(`${pre}.${payload}.${flipped}`), { code: 'TAMPERED' });
  assert.throws(() => X.openReview(`${pre}.${payload.slice(0, -4)}.${fp}`), (e) => ['TAMPERED', 'BAD_REVIEW'].includes(e.code));
  assert.throws(() => X.openReview(`${pre}.${payload}`), { code: 'BAD_REVIEW' });
  assert.throws(() => X.openReview('hello'), { code: 'BAD_REVIEW' });
  assert.throws(() => X.openReview(''), { code: 'BAD_REVIEW' });
  assert.throws(() => X.openReview(`${pre}.!!!.${fp}`), { code: 'BAD_REVIEW' });
  assert.throws(() => X.openReview(`exp1.${'A'.repeat(20_000)}.${fp}`), { code: 'INPUT_TOO_LARGE' });
});

test('a recomputed fingerprint over a wrong recorded outcome fails replay; over a changed term it is a new review', () => {
  const doc = X.buildReview(input());
  const lie = structuredClone(doc);
  lie.outcome.proposed.payableCents = 7500;
  const mk = (d) => { const t = X.canonicalJson(d); return `exp1.${X.toBase64Url(t)}.${X.sha256Hex(t)}`; };
  assert.throws(() => X.openReview(mk(lie)), { code: 'REPLAY_MISMATCH' });
  const extra = structuredClone(doc);
  extra.note = 'x';
  assert.throws(() => X.openReview(mk(extra)), { code: 'BAD_REVIEW' });
  const wrongFormat = { ...doc, format: 'expense-review/2' };
  assert.throws(() => X.openReview(mk(wrongFormat)), { code: 'BAD_REVIEW' });
  const sameVer = structuredClone(doc);
  sameVer.proposed.version = sameVer.base.version;
  assert.throws(() => X.openReview(mk(sameVer)), { code: 'SAME_VERSION_CHANGED' });
});

test('file fallback: review file opens, and a changed file is rejected', () => {
  const f = X.reviewFile(input());
  assert.equal(X.openReview(f.text).fingerprint, f.fingerprint);
  assert.equal(X.reviewLink(input()).fingerprint, f.fingerprint);
  assert.throws(() => X.openReview(f.text.replace('10000', '10001')), { code: 'TAMPERED' });
  assert.throws(() => X.openReview('{"format":"nope"}'), { code: 'BAD_REVIEW' });
  assert.throws(() => X.openReview('{ not json'), { code: 'BAD_REVIEW' });
});

test('core and data are browser-compatible: no node: imports, process or fs', () => {
  const files = [...readdirSync(join(root, 'src')).map((f) => join(root, 'src', f)), join(root, 'data', 'schedules.mjs')];
  for (const f of files) {
    const t = readFileSync(f, 'utf8');
    assert.doesNotMatch(t, /from\s+['"]node:|require\(|\bprocess\.|\bBuffer\b/, f);
  }
});

test('example files mirror the bundled data', () => {
  const j = (n) => JSON.parse(readFileSync(join(root, 'examples', n), 'utf8'));
  assert.deepEqual(j('base.schedule.json'), X.BASE_SCHEDULE);
  assert.deepEqual(j('revised.schedule.json'), X.REVISED_SCHEDULE);
  assert.deepEqual(j('receipt.json'), X.SAMPLE_RECEIPT);
});
