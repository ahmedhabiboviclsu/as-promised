import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { sha256Hex } from '../public/js/lib/sha256.mjs';
import { loomKit } from '../public/js/lib/kit.mjs';
import { formatMoney, formatUtc, humanize } from '../public/js/lib/format.mjs';
import { runReview, changeNotes, compareClauses, ReviewInputError } from '../public/js/lib/review.mjs';
import { buildData, buildState, renderHtml, extractData, safeJson } from '../public/js/lib/artifact.mjs';
import * as engine from '../../src/audit.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (p) => readFileSync(root + p, 'utf8');
const previousText = read('samples/previous.review.json');
const laterText = read('samples/later.policy.json');
const engineSource = read('src/audit.mjs');

test('sha256Hex matches node:crypto', () => {
  for (const s of ['', 'abc', 'é𝄞 unicode', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'x'.repeat(1000), previousText]) {
    assert.equal(sha256Hex(s), createHash('sha256').update(s).digest('hex'));
  }
});

test('dates name their zone, money names its currency', () => {
  assert.equal(formatUtc('2026-02-12T17:27:00Z'), '12 Feb 2026, 17:27 UTC');
  assert.equal(formatUtc('nope'), 'unknown date');
  assert.equal(formatMoney(3000, 'USD'), 'USD 30.00');
  assert.equal(formatMoney('-123456789', 'USD'), 'USD -1,234,567.89');
  assert.equal(formatMoney(5n, 'USD'), 'USD 0.05');
  assert.equal(formatMoney(1500, 'JPY'), 'JPY 1,500');
  assert.equal(formatMoney(1, 'KWD'), 'KWD 0.001');
  assert.throws(() => formatMoney(1.5, 'USD'));
  assert.throws(() => formatMoney(100, 'usd'));
  assert.equal(humanize('service_credit'), 'service credit');
});

test('sample review: three promises kept, scope-1 broken, with both sources', () => {
  const r = runReview({ previousText, laterText }, engine);
  assert.equal(r.rows.length, 4);
  assert.deepEqual(r.fix.map((x) => x.id), ['scope-1']);
  assert.equal(r.protect.length, 3);
  const row = r.fix[0];
  assert.equal(row.expected, 'service_credit');
  assert.equal(row.actual, 'no_credit');
  assert.ok(row.deciding.every((d) => d.source.length > 10));
  assert.ok(row.earlier.length > 0, 'earlier promise clause is reported');
  assert.ok(Array.isArray(changeNotes(row, r)));
});

test('invalid documents give readable errors, not stack traces', () => {
  assert.throws(() => runReview({ previousText: '{', laterText }, engine), ReviewInputError);
  assert.throws(() => runReview({ previousText, laterText: '{"book":{}}' }, engine), /Later policy/);
});

test('a renamed clause is a rename, an edited one is a change', () => {
  const rule = (id, source) => ({ id, source, status: 'approved', when: { a: 'x' }, then: { decide: 'y' } });
  const c = compareClauses([rule('R1', 'One.'), rule('R2', 'Two.')], [rule('R9', 'One.'), rule('R2', 'Two!')]);
  const kinds = Object.fromEntries(c.map((x) => [x.id, x.kind]));
  assert.deepEqual(kinds, { R2: 'changed', R9: 'renamed' });
});

function sampleData(extra = {}) {
  const r = runReview({ previousText, laterText }, engine);
  return buildData({
    previousText, laterText, report: r.report, earlier: r.earlier, decisions: { 'scope-1': { intent: 'keep-promise', note: 'yes' } },
    reviewer: 'Tester', engineSource, now: Date.UTC(2026, 1, 12, 17, 27), ...extra,
  });
}

test('saved review verifies, and each kind of tampering is caught', () => {
  const kit = loomKit(sha256Hex);
  const good = sampleData();
  assert.equal(kit.verify(good, engine).ok, true);

  const altered = structuredClone(good);
  altered.decisions['scope-1'].intent = 'ask-owner';
  const a = kit.verify(altered, engine);
  assert.equal(a.ok, false);
  assert.equal(a.checks.find((c) => c.id === 'digest').level, 'fail');

  // Wrong verdict with the fingerprint recomputed: only recalculation can catch it.
  const lie = structuredClone(good);
  lie.report.cases.find((c) => c.id === 'scope-1').status = 'upheld';
  lie.digest = kit.digest(lie);
  const l = kit.verify(lie, engine);
  assert.equal(l.checks.find((c) => c.id === 'digest').level, 'ok');
  assert.equal(l.checks.find((c) => c.id === 'verdict').level, 'fail');
  assert.match(l.checks.find((c) => c.id === 'verdict').message, /scope-1/);

  // Stale policy: text changed, hashes recomputed, recorded report no longer follows.
  const stale = structuredClone(good);
  stale.laterText = laterText.replace('"decide": "no_credit"', '"decide": "service_credit"');
  assert.notEqual(stale.laterText, laterText);
  stale.laterSha = sha256Hex(stale.laterText);
  stale.digest = kit.digest(stale);
  assert.equal(kit.verify(stale, engine).checks.find((c) => c.id === 'verdict').level, 'fail');

  // Changed policy text without fixing hashes
  const raw = structuredClone(good);
  raw.laterText += ' ';
  assert.equal(kit.verify(raw, engine).checks.find((c) => c.id === 'sources').level, 'fail');

  // Tampered embedded checker
  const eng = structuredClone(good);
  eng.engine.source += '\n// x';
  assert.equal(kit.verify(eng, engine).checks.find((c) => c.id === 'engine').level, 'fail');
  assert.equal(kit.verify({}, engine).ok, false);
});

test('progress file keeps answers, drops the engine, and warns on a different checker', () => {
  const kit = loomKit(sha256Hex);
  const good = sampleData();
  const state = buildState(good, { 'scope-1': { intent: 'keep-promise', confirmedAt: '2026-02-12T18:00:00.000Z' } }, Date.UTC(2026, 1, 13));
  assert.equal(state.engine.source, undefined);
  assert.equal(state.parentDigest, good.digest);
  assert.equal(kit.verify(state, engine, { engineSha: state.engine.sha256 }).ok, true);
  const warn = kit.verify(state, engine, { engineSha: 'f'.repeat(64) });
  assert.equal(warn.ok, true);
  assert.equal(warn.checks.find((c) => c.id === 'engine').level, 'warn');
});

test('hostile data is escaped in the offline file and round-trips', () => {
  const nasty = '</script><img src=x onerror=alert(1)>\u2028<!-- & "quotes"';
  const data = sampleData({ reviewer: nasty });
  const html = renderHtml(data);
  assert.equal((html.match(/<\/script>/gi) || []).length, 2, 'only our own two script elements close');
  assert.ok(!html.includes('<img src=x'));
  assert.ok(!html.includes('\u2028'));
  assert.equal(extractData(html).reviewer, nasty);
  assert.equal(extractData(html).digest, data.digest);
  assert.ok(!safeJson({ a: '</script>' }).includes('<'));
  assert.match(html, /Content-Security-Policy[^>]+default-src 'none'/);
});

test('extractData rejects things that are not reviews', () => {
  assert.throws(() => extractData('<html></html>'), /not a As Promised review/);
  assert.throws(() => extractData('{'), /not a readable review/);
  assert.throws(() => extractData('{"format":"other"}'), /unknown format/);
});
