import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enumerateDomains, domainSize } from '../public-review-domain.mjs';
import { ReviewError, reviewPublicTyped } from '../public-review.mjs';
import { libraryPublic, onePolicy } from './public-review-helpers.mjs';

const rejects = (fn, code) => assert.throws(fn, (e) => e instanceof ReviewError && e.code === code, `expected ${code}`);
const dates = (inputs) => enumerateDomains(onePolicy(inputs)).map((row) => row.d);

test('explicit date values are the whole domain, in declared order; a repeated date is refused', () => {
  assert.deepEqual(dates({ d: { type: 'date', values: ['2026-04-03', '2026-04-01'] } }), ['2026-04-03', '2026-04-01']);
  rejects(() => enumerateDomains(onePolicy({ d: { type: 'date', values: ['2026-04-03', '2026-04-01', '2026-04-03'] } })), 'NOT_FINITE');
  assert.equal(domainSize(onePolicy({ d: { type: 'date', values: ['2026-04-03', '2026-04-01'] } })), 2);
});

test('explicit date values inside min and max are the domain; a value outside them is refused', () => {
  rejects(() => enumerateDomains(onePolicy({ d: { type: 'date', min: '2026-04-02', max: '2026-04-04', values: ['2026-04-01'] } })), 'NOT_FINITE');
  assert.deepEqual(dates({ d: { type: 'date', min: '2026-04-01', max: '2026-04-04', values: ['2026-04-01'] } }), ['2026-04-01']);
  assert.deepEqual(dates({ d: { type: 'date', values: ['2026-02-28', '2024-02-29'] } }), ['2026-02-28', '2024-02-29']);
});

test('min and max without values still enumerate every day inclusively', () => {
  assert.deepEqual(dates({ d: { type: 'date', min: '2026-04-02', max: '2026-04-04' } }), ['2026-04-02', '2026-04-03', '2026-04-04']);
});

test('invalid explicit date values are NOT_FINITE, not silently repaired', () => {
  const notFinite = (values) => rejects(() => enumerateDomains(onePolicy({ d: { type: 'date', values } })), 'NOT_FINITE');
  notFinite([]);
  notFinite('2026-04-01');
  notFinite(['2026-02-30']);
  notFinite(['2026-4-1']);
  notFinite([20260401]);
  notFinite([null]);
});

test('an enumeration above the limit is TOO_MANY_COMBINATIONS, not an oversized list', () => {
  const tooMany = (fn) => assert.throws(fn, (e) => e instanceof ReviewError && e.code === 'TOO_MANY_COMBINATIONS');
  // A list longer than 4096 entries is malformed; a valid 4096-day list times a boolean exceeds the combination limit.
  const days = (n) => Array.from({ length: n }, (_, i) => new Date(Date.UTC(2000, 0, 1) + i * 86400000).toISOString().slice(0, 10));
  rejects(() => enumerateDomains(onePolicy({ d: { type: 'date', values: days(5000) } })), 'NOT_FINITE');
  assert.equal(domainSize(onePolicy({ d: { type: 'date', values: days(4096) } })), 4096);
  tooMany(() => enumerateDomains(onePolicy({ d: { type: 'date', values: days(4096) }, b: { type: 'boolean' } })));
  // Repeats are not merged: a list that names a day twice is malformed, whatever its length.
  const repeats = Array.from({ length: 56 }, (_, i) => `2000-01-${String((i % 28) + 1).padStart(2, '0')}`);
  rejects(() => enumerateDomains(onePolicy({ d: { type: 'date', values: repeats } })), 'NOT_FINITE');
});

test('the library with explicit returned values enumerates the same eight cases as the min/max profile', () => {
  const { before } = libraryPublic();
  const byRange = structuredClone(before);
  byRange.inputs.due = { type: 'date', min: '2026-04-01', max: '2026-04-01' };
  byRange.inputs.returned = { type: 'date', min: '2026-04-01', max: '2026-04-04' };
  const explicit = structuredClone(before);
  explicit.inputs.due = { type: 'date', values: ['2026-04-01'] };
  explicit.inputs.returned = { type: 'date', values: ['2026-04-01', '2026-04-02', '2026-04-03', '2026-04-04'] };
  assert.deepEqual(enumerateDomains(explicit), enumerateDomains(byRange));
  assert.equal(domainSize(explicit), 8);
  const r = reviewPublicTyped(explicit, explicit, { mode: 'exhaustive', cases: [] });
  assert.deepEqual([r.mode, r.total, r.passed], ['exhaustive', 8, true]);
});
