import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compilePublicTyped } from '../public-runtime.mjs';
import {
  LIMITS, RECEIPT_KEYS, REMOVED_OR_WEAKENED, ReviewError, VERIFIER_ID, clearReviewCache, getPublicWorkflow, listPublicWorkflows,
  preparePublicReview, receiptFingerprint, registerPublicWorkflow, replayTypedReceipt, reviewCacheStats, reviewPublicTyped,
  reviewPublicTypedDetailed, reviewWorkflow, sealTypedReview, unregisterPublicWorkflow,
} from '../public-review.mjs';
import { canonicalJson, sha256Hex } from '../public-review-hash.mjs';
import { enumerateDomains } from '../public-review-domain.mjs';
import { executeReviewCommand, runReviewCli } from '../public-review-commands.mjs';
import { loadPublicExample } from '../examples-public/index.mjs';
import { constantPublic, libraryPublic, onePolicy, ratePublic, ref, seasonPublic } from './public-review-helpers.mjs';

const REFERENCE = new URL('./fixtures/public-review/library.receipt.json', import.meta.url);
const rejects = (fn, code) => assert.throws(fn, (e) => e instanceof ReviewError && e.code === code, `expected ${code}`);
const codes = (report) => report.failures.map((f) => `${f.code}:${f.id}`);
const counts = (r) => [r.total, r.changed, r.explanationOnly];
const clone = (v) => JSON.parse(JSON.stringify(v));

// ---- independent recomputation (node:crypto, separate canonicalizer) ----------------------------
function canon(v) {
  if (v === null || v === undefined) return 'null';
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (typeof v === 'object') return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
const sha = (s) => createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex');
function independentDigest(before, after, factsList) {
  const cb = compilePublicTyped(before), ca = compilePublicTyped(after);
  const detail = (c, facts) => {
    let r;
    try { r = c.evaluate(structuredClone(facts)); } catch { return null; }
    const steps = r.trace.map((t) => {
      const row = [t.id, t.value ?? null, t.items ?? null];
      if (t.arithmetic !== undefined) row.push(t.resources ?? null, t.arithmetic);
      else if (t.resources !== undefined) row.push(t.resources);
      return row;
    });
    return [r.outputs, r.deciding, steps];
  };
  const chunks = [];
  let buf = '';
  for (const f of factsList) {
    buf += `${canon([f, detail(cb, f), detail(ca, f)])}\n`;
    if (Buffer.byteLength(buf, 'utf8') >= 32768) { chunks.push(sha(buf)); buf = ''; }
  }
  if (buf) chunks.push(sha(buf));
  return { digest: sha(canon(chunks)), chunks: chunks.length };
}
// Independent enumeration of scalar domains (input names sorted lexicographically, first name varies slowest), used
// only to check the library's own.
function independentDomainFacts(inputs) {
  const names = Object.keys(inputs).sort();
  const values = names.map((n) => {
    const s = inputs[n];
    if (Array.isArray(s.values)) return s.values.slice();
    if (s.type === 'boolean') return [false, true];
    if (s.type === 'date') {
      const out = [];
      for (let t = Date.parse(`${s.min}T00:00:00Z`); t <= Date.parse(`${s.max}T00:00:00Z`); t += 86400000) out.push(new Date(t).toISOString().slice(0, 10));
      return out;
    }
    throw new Error(`test enumerator does not cover ${s.type}`);
  });
  let rows = [{}];
  names.forEach((n, i) => { rows = rows.flatMap((r) => values[i].map((v) => ({ ...r, [n]: v }))); });
  return rows;
}
// Cases of a review in evaluation order: domain (exhaustive), profile cases, then promise facts not yet present.
function reviewedFacts(before, profile) {
  const out = [];
  const seen = new Set();
  const add = (f) => { if (!seen.has(canon(f))) { seen.add(canon(f)); out.push(f); } };
  if (profile.mode === 'exhaustive') independentDomainFacts(before.inputs).forEach(add);
  profile.cases.forEach((c) => add(c.facts));
  for (const p of before.precedents ?? []) add(p.facts);
  return out;
}
// ---- hashing -------------------------------------------------------------------------------------
test('sha256 and canonical JSON agree with node:crypto and sort keys', () => {
  for (const s of ['', 'abc', 'x'.repeat(55), 'y'.repeat(64), 'z'.repeat(1000), 'café ✓ 𝄞']) assert.equal(sha256Hex(s), sha(s));
  assert.equal(canonicalJson({ b: 1, a: [true, null, { d: 'x', c: 2 }], u: undefined }), '{"a":[true,null,{"c":2,"d":"x"}],"b":1}');
  assert.throws(() => canonicalJson({ n: Infinity }));
});

// ---- the seven bundled examples, real fixtures through compilePublicTyped ------------------------
const TARGETS = {
  library: [8, 3, 1], reimbursement: [180, 24, 66], invoice: [3, 1, 2], rounding: [181, 1, 90], calendar: [8, 2, 2], energy: [5, 0, 0], freight: [4, 0, 0],
};

test('QA targets for the seven bundled examples, with independent digests and adjudicated witnesses', () => {
  for (const [name, target] of Object.entries(TARGETS)) {
    const ex = loadPublicExample(name);
    const d = reviewPublicTypedDetailed(ex.before, ex.after, ex.profile);
    const r = d.report;
    assert.deepEqual(counts(r), target, name);
    assert.deepEqual([r.passed, r.mode, r.profileCases, r.addedPrecedentCases], [true, ex.profile.mode, ex.profile.cases.length, 0], name);
    assert.equal(r.total, r.changed + r.explanationOnly + r.unchanged, name);
    assert.ok(r.changes.every((c) => c.adjudicated === true), `${name}: every witness is adjudicated`);
    assert.equal(d.evidenceDigest, independentDigest(ex.before, ex.after, reviewedFacts(ex.before, ex.profile)).digest, `${name} digest`);
  }
  const big = loadPublicExample('reimbursement');
  assert.ok(independentDigest(big.before, big.after, reviewedFacts(big.before, big.profile)).chunks > 1, 'reimbursement spans several digest chunks');
});

test('quantity demos report unchanged totals 5 and 4 and omit resourceChanges', () => {
  for (const [name, total] of [['energy', 5], ['freight', 4]]) {
    const ex = loadPublicExample(name);
    const r = reviewPublicTyped(ex.before, ex.after, ex.profile);
    assert.deepEqual([r.total, r.unchanged, r.changed, r.explanationOnly], [total, total, 0, 0]);
    assert.equal('resourceChanges' in r, false);
    assert.deepEqual(r.sourceChanges, []);
  }
});

test('rounding: 90 explanation-only witnesses are adjudicated because nothing needs authorization', () => {
  const ex = loadPublicExample('rounding');
  const r = reviewPublicTyped(ex.before, ex.after, ex.profile);
  const expl = r.changes.filter((c) => c.changedOutputs.length === 0);
  assert.equal(expl.length, 90);
  assert.ok(expl.every((c) => c.explanationChanged && c.adjudicated));
  const moved = r.changes.filter((c) => c.changedOutputs.length);
  assert.deepEqual(moved.map((c) => [c.id, c.before.payableCents, c.after.payableCents, c.adjudicated]), [['delay-meals-50-v0', 25, 26, true]]);
});

test('calendar: resourceChanges aggregates north 2026-A to 2026-B; library and others omit it', () => {
  const ex = loadPublicExample('calendar');
  const d = reviewPublicTypedDetailed(ex.before, ex.after, ex.profile);
  assert.deepEqual(d.report.resourceChanges, [{ kind: 'calendar', id: 'north', before: '2026-A', after: '2026-B', changedRows: [] }]);
  assert.deepEqual(d.report.sourceChanges, []);
  const cov = d.coverage.resourceChanges[0];
  assert.deepEqual([cov.kind, cov.id, cov.cases > 0, cov.coveredBy.length > 0], ['calendar', 'north', true, true]);
  for (const name of ['library', 'reimbursement', 'invoice', 'rounding']) {
    const e = loadPublicExample(name);
    assert.equal('resourceChanges' in reviewPublicTyped(e.before, e.after, e.profile), false, name);
  }
});

test('library: textual source change and coverage live outside the report', () => {
  const ex = loadPublicExample('library');
  const d = reviewPublicTypedDetailed(ex.before, ex.after, ex.profile);
  assert.deepEqual(Object.keys(d.report), ['passed', 'mode', 'total', 'profileCases', 'addedPrecedentCases', 'changed', 'explanationOnly', 'unchanged', 'changes', 'failures', 'sourceChanges']);
  assert.equal(d.report.sourceChanges.length, 1);
  const [s] = d.report.sourceChanges;
  assert.deepEqual(Object.keys(s), ['id', 'before', 'after']);
  assert.equal(s.id, 'L2');
  assert.equal(typeof s.before, 'string');
  assert.equal(typeof s.after, 'string');
  assert.deepEqual(d.coverage.sourceChanges.map((x) => [x.id, x.coveredBy]), [['L2', ['book-day-1', 'book-day-2', 'book-day-3']]]);
  assert.deepEqual(d.coverage.uncovered, []);
});

test('library broad variant breaks the protected promise with id, facts and reason', () => {
  const ex = loadPublicExample('library');
  const r = reviewPublicTyped(ex.before, ex.broad, ex.profile);
  assert.equal(r.passed, false);
  const broken = r.failures.find((f) => f.code === 'PROMISE_BROKEN' && f.id === 'equipment-two-days');
  assert.ok(broken);
  assert.deepEqual(broken.facts, { kind: 'equipment', due: '2026-04-01', returned: '2026-04-03' });
  assert.ok(r.failures.every((f) => f.facts && typeof f.facts === 'object'), 'every failure names its facts');
});

// ---- witnesses -----------------------------------------------------------------------------------
test('constant 40 over a boolean domain with reworded source: two explanation-only witnesses, zero changed, passes', () => {
  const { before, after, profile } = constantPublic();
  const r = reviewPublicTyped(before, after, profile);
  assert.deepEqual([r.passed, r.mode, r.total, r.profileCases, r.changed, r.explanationOnly, r.unchanged], [true, 'exhaustive', 2, 0, 0, 2, 0]);
  assert.deepEqual(r.changes.map((c) => [c.id, c.facts, c.before, c.after, c.explanationChanged, c.adjudicated]), [[null, { member: false }, { fee: 40 }, { fee: 40 }, true, true], [null, { member: true }, { fee: 40 }, { fee: 40 }, true, true]]);
  assert.deepEqual(r.sourceChanges, [{ id: 'Flat', before: 'Every visit costs 40.', after: 'Each visit is charged a flat 40.' }]);
});

test('an expression change with identical source is not a source change, and gives no change when the trace is equal', () => {
  const { before } = constantPublic();
  const after = clone(before);
  after.steps[0].expr = { op: 'add', args: [20, 20] };
  const r = reviewPublicTyped(before, after, { mode: 'exhaustive' });
  assert.deepEqual(r.sourceChanges, []);
  assert.deepEqual([r.changed, r.explanationOnly, r.unchanged, r.passed], [0, 0, 2, true]);
  after.steps[0].expr = { op: 'add', args: [20, 21] };
  const r2 = reviewPublicTyped(before, after, { mode: 'exhaustive' });
  assert.deepEqual(r2.sourceChanges, []);
  assert.deepEqual([r2.changed, r2.passed], [2, false]);
  assert.deepEqual(r2.failures.map((f) => [f.code, f.facts]), [['UNADJUDICATED_CHANGE', { member: false }], ['UNADJUDICATED_CHANGE', { member: true }]]);
});

test('a witness is adjudicated only when its assertions pass and every changed output is authorized', () => {
  const { before, after, profile } = ratePublic();
  let r = reviewPublicTyped(before, after, profile);
  assert.equal(r.changes.find((c) => c.id === 'std-august').adjudicated, true);
  assert.equal(r.changes.find((c) => c.id === 'std-march').adjudicated, true);            // explanation only: vacuously true
  // explanation-only witness whose own assertion fails is not adjudicated
  const bad = clone(profile); bad.cases[0].expected = { rate: 99 };
  r = reviewPublicTyped(before, after, bad);
  assert.equal(r.changes.find((c) => c.id === 'std-march').adjudicated, false);
  assert.deepEqual(codes(r), ['EXPECTATION_FAILED:std-march']);
  assert.deepEqual(r.failures[0].facts, { band: 'std', on: '2026-03-01' });
  // changed output without authorization
  const open = clone(profile); delete open.cases[1].expected;
  r = reviewPublicTyped(before, after, open);
  assert.deepEqual(codes(r), ['UNADJUDICATED_CHANGE:std-august']);
  assert.deepEqual(r.failures[0].facts, { band: 'std', on: '2026-08-01' });
  assert.equal(r.changes.find((c) => c.id === 'std-august').adjudicated, false);
  // authorized value but a wrong deciding step: the assertions fail
  const wrong = clone(profile); wrong.cases[1].deciding = { rate: 'Nope' };
  rejects(() => reviewPublicTyped(before, after, wrong), 'BAD_PROFILE');
  const ok = clone(profile); ok.cases[1].deciding = { rate: 'Rate' };
  assert.equal(reviewPublicTyped(before, after, ok).passed, true);
});

// ---- protected precedents ------------------------------------------------------------------------
test('protected precedents: removed or weakened fails with id, facts and the stated reason', () => {
  const { before, after, profile } = libraryPublic();
  const facts = { kind: 'equipment', due: '2026-04-01', returned: '2026-04-03' };
  const failureOf = (a, p = profile) => reviewPublicTyped(before, a, p).failures.filter((f) => f.reason === REMOVED_OR_WEAKENED);
  assert.equal(REMOVED_OR_WEAKENED, 'Protected precedent was removed or weakened');

  const removed = clone(after); removed.precedents = [];
  let [f] = failureOf(removed);
  assert.deepEqual([f.code, f.id, f.facts, f.protected], ['PROMISE_REMOVED', 'equipment-two-days', facts, true]);
  assert.equal(reviewPublicTyped(before, removed, profile).passed, false);

  const noDeciding = clone(after); delete noDeciding.precedents[0].deciding;
  [f] = failureOf(noDeciding);
  assert.deepEqual([f.code, f.id, f.facts, f.reasons], ['PROMISE_WEAKENED', 'equipment-two-days', facts, ['deciding feeCents was dropped']]);

  const noExpected = clone(after); delete noExpected.precedents[0].expected.feeCents;
  assert.deepEqual(failureOf(noExpected)[0].reasons, ['expected feeCents was dropped']);

  const changedExpected = clone(after); changedExpected.precedents[0].expected.feeCents = 0;
  assert.deepEqual(failureOf(changedExpected)[0].reasons, ['expected feeCents changed']);

  const changedDeciding = clone(after); changedDeciding.precedents[0].deciding.feeCents = 'L2';
  assert.deepEqual(failureOf(changedDeciding)[0].reasons, ['deciding feeCents changed']);

  const otherFacts = clone(after); otherFacts.precedents[0].facts.returned = '2026-04-04';
  assert.deepEqual(failureOf(otherFacts)[0].reasons, ['facts differ']);
  assert.deepEqual(failureOf(otherFacts)[0].facts, facts);          // the baseline facts are still named and checked

  const unprotected = clone(after); unprotected.precedents[0].protected = false;
  assert.deepEqual(failureOf(unprotected)[0].reasons, ['no longer protected']);
});

test('a precedent without a protected flag is protected; protected:false is not', () => {
  const { before, after, profile } = libraryPublic();
  const b = clone(before); delete b.precedents[0].protected;
  const a = clone(after); a.precedents = [];
  assert.deepEqual(codes(reviewPublicTyped(b, a, profile)), ['PROMISE_REMOVED:equipment-two-days']);
  const b2 = clone(before); b2.precedents[0].protected = false;
  const a2 = clone(after); a2.precedents = [];
  assert.equal(reviewPublicTyped(b2, a2, profile).passed, true);
});

test('a missing precedent case is still checked: the baseline version is evaluated on both revisions', () => {
  const { before, after } = libraryPublic();
  const removed = clone(after); removed.precedents = [];
  const only = { mode: 'examples', cases: [{ id: 'book-day-0', facts: { kind: 'book', due: '2026-04-01', returned: '2026-04-01' } }] };
  const r = reviewPublicTyped(before, removed, only);
  assert.deepEqual([r.total, r.profileCases, r.addedPrecedentCases], [2, 1, 1]);
  assert.deepEqual(codes(r), ['PROMISE_REMOVED:equipment-two-days']);
  // a baseline whose own policy does not meet its promise is unsatisfied on the before revision
  const lying = clone(before); lying.precedents[0].expected.feeCents = 301;
  const lyingAfter = clone(after); lyingAfter.precedents[0].expected.feeCents = 301;
  const lr = reviewPublicTyped(lying, lyingAfter, only);
  assert.deepEqual(lr.failures.map((f) => [f.code, f.side]).sort(), [['BASELINE_UNSATISFIED', 'before'], ['PROMISE_BROKEN', 'after']]);
});

test('additive stricter promises are allowed and checked on the after revision', () => {
  const { before, after, profile } = libraryPublic();
  const stricter = clone(after);
  stricter.precedents[0].expected.daysLate = 2;
  stricter.precedents.push({ id: 'extra', protected: true, facts: { kind: 'book', due: '2026-04-01', returned: '2026-04-04' }, expected: { feeCents: 150 }, deciding: { feeCents: 'L2' } });
  let r = reviewPublicTyped(before, stricter, profile);
  assert.equal(r.passed, true);
  assert.deepEqual([r.total, r.addedPrecedentCases], [8, 0]);                       // extra shares facts with book-day-3
  // a stricter assertion on an existing precedent that the after policy does not meet fails
  const wrong = clone(after);
  delete wrong.precedents[0].expected.daysLate;                                      // dropped: weakened
  wrong.precedents[0].expected = { ...before.precedents[0].expected };
  wrong.precedents[0].deciding = { feeCents: 'L3' };
  assert.equal(reviewPublicTyped(before, wrong, profile).passed, true);
  const withExtraKey = clone(before); delete withExtraKey.precedents[0].deciding;
  const strict = clone(after);                                                       // adds a deciding assertion the baseline lacked
  r = reviewPublicTyped(withExtraKey, strict, profile);
  assert.equal(r.passed, true);
  strict.precedents[0].deciding = { feeCents: 'L2' };                                // stricter but wrong on the after revision
  r = reviewPublicTyped(withExtraKey, strict, profile);
  assert.deepEqual(r.failures.map((f) => [f.code, f.output, f.expected, f.actual]), [['PROMISE_BROKEN', 'feeCents', 'L2', 'L3']]);
});

test('a protected promise whose deciding is an array is invalid, and a profile cannot contradict a promise', () => {
  const { before, after, profile } = libraryPublic();
  const bad = clone(before); bad.precedents[0].deciding = { feeCents: ['L1', 'L3'] };
  const badAfter = clone(after); badAfter.precedents[0].deciding = { feeCents: ['L1', 'L3'] };
  assert.deepEqual(codes(reviewPublicTyped(bad, badAfter, profile)), ['PROMISE_INVALID:equipment-two-days']);
  const conflict = clone(profile);
  conflict.cases.find((c) => c.id === 'equipment-two-days').expected = { feeCents: 0 };
  assert.ok(codes(reviewPublicTyped(before, after, conflict)).includes('PROMISE_CONFLICT:equipment-two-days'));
  const only = { mode: 'examples', cases: profile.cases.filter((c) => c.id.startsWith('book')) };
  const r = reviewPublicTyped(before, after, only);
  assert.deepEqual([r.passed, r.total, r.profileCases, r.addedPrecedentCases], [true, 5, 4, 1]);
});

// ---- profile and schema validation ---------------------------------------------------------------
test('invalid profiles are rejected', () => {
  const { before, after, profile } = libraryPublic();
  const mut = (fn) => { const p = clone(profile); fn(p); return () => reviewPublicTyped(before, after, p); };
  rejects(mut((p) => { p.cases = []; }), 'BAD_PROFILE');
  rejects(mut((p) => { p.mode = 'all'; }), 'BAD_PROFILE');
  rejects(mut((p) => { p.extra = 1; }), 'BAD_PROFILE');
  rejects(mut((p) => { p.cases[0].note = 'x'; }), 'BAD_PROFILE');
  rejects(mut((p) => { delete p.cases[0].id; }), 'BAD_PROFILE');
  rejects(mut((p) => { p.cases[1].id = p.cases[0].id; }), 'BAD_PROFILE');
  rejects(mut((p) => { p.cases[1].facts = { ...p.cases[0].facts }; }), 'BAD_PROFILE');
  rejects(mut((p) => { p.cases[0].facts = { due: p.cases[0].facts.due, returned: p.cases[0].facts.returned, kind: p.cases[0].facts.kind }; p.cases[1].facts = { ...p.cases[0].facts }; }), 'BAD_PROFILE'); // same facts, different key order
  rejects(mut((p) => { p.cases[0].expected = { fee: 1 }; }), 'BAD_PROFILE');
  rejects(mut((p) => { p.cases[0].deciding = { fee: 'L2' }; }), 'BAD_PROFILE');
  rejects(mut((p) => { p.cases[0].deciding = { feeCents: ['L2'] }; }), 'BAD_PROFILE');
  rejects(mut((p) => { p.cases[0].deciding = { feeCents: 'L9' }; }), 'BAD_PROFILE');
  rejects(mut((p) => { p.cases[0].facts.colour = 'red'; }), 'BAD_PROFILE');
  rejects(mut((p) => { delete p.cases[0].facts.due; }), 'BAD_PROFILE');
  rejects(() => reviewPublicTyped(before, after, { mode: 'examples', cases: [{ id: 'x', facts: { kind: 'book', due: 'x', returned: NaN } }] }), 'BAD_JSON');
  rejects(() => reviewPublicTyped(before, after, null), 'BAD_PROFILE');
});

test('unreviewed schema changes are rejected', () => {
  const { before, after, profile } = libraryPublic();
  const mut = (fn) => { const a = clone(after); fn(a); return () => reviewPublicTyped(before, a, profile); };
  rejects(mut((a) => { delete a.inputs.due; }), 'SCHEMA_CHANGED');
  rejects(mut((a) => { a.inputs.kind.values = ['book']; }), 'SCHEMA_CHANGED');
  rejects(mut((a) => { a.inputs.extra = { type: 'boolean' }; }), 'SCHEMA_CHANGED');
  rejects(mut((a) => { delete a.outputs.daysLate; }), 'SCHEMA_CHANGED');
  rejects(mut((a) => { a.outputs.late2 = 'L1'; }), 'SCHEMA_CHANGED');
});

// ---- exhaustive domains --------------------------------------------------------------------------
const libraryDomain = () => {
  const { before } = libraryPublic();
  before.inputs.due = { type: 'date', min: '2026-04-01', max: '2026-04-01' };
  before.inputs.returned = { type: 'date', min: '2026-04-01', max: '2026-04-04' };
  return before;
};

test('exhaustive: library is 2 item kinds x 1 due date x 4 return dates = 8, in declaration order', () => {
  const before = libraryDomain();
  const rows = enumerateDomains(before);
  assert.deepEqual(rows.map((f) => `${f.kind} ${f.due} ${f.returned}`), [
    'book 2026-04-01 2026-04-01', 'book 2026-04-01 2026-04-02', 'book 2026-04-01 2026-04-03', 'book 2026-04-01 2026-04-04',
    'equipment 2026-04-01 2026-04-01', 'equipment 2026-04-01 2026-04-02', 'equipment 2026-04-01 2026-04-03', 'equipment 2026-04-01 2026-04-04']);
  const after = clone(before);
  after.steps[1].source = 'A book is charged $1.50 per day late.';
  const r = reviewPublicTyped(before, after, { mode: 'exhaustive', cases: [] });
  assert.deepEqual([r.total, r.profileCases, r.addedPrecedentCases, r.explanationOnly, r.changed], [8, 0, 0, 4, 0]);
  assert.deepEqual(r.changes.map((c) => c.facts.returned), ['2026-04-01', '2026-04-02', '2026-04-03', '2026-04-04']);
  assert.equal(r.passed, true);
});

test('exhaustive: calendar is 2 offices x 4 dates = 8 and profile cases merge by facts', () => {
  const ex = loadPublicExample('calendar');
  const before = clone(ex.before), after = clone(ex.after);
  for (const p of [before, after]) p.inputs.filed = { type: 'date', min: '2026-12-22', max: '2026-12-25' };
  const r = reviewPublicTyped(before, after, { mode: 'exhaustive', cases: [{ id: 'north-23', facts: { office: 'north', filed: '2026-12-23' } }] });
  assert.deepEqual([r.total, r.profileCases, counts(r)[0]], [8, 1, 8]);
  assert.equal(r.changes.find((c) => c.id === 'north-23').id, 'north-23');
  assert.equal(r.changes.filter((c) => c.id === null).length, r.changes.length - 1);
});

test('exhaustive: lists enumerate every bounded record list; two dates x Boolean-item list of at most 2 = 14', () => {
  const policy = onePolicy({ day: { type: 'date', min: '2026-01-01', max: '2026-01-02' }, xs: { type: 'list', maxItems: 2, items: { ok: { type: 'boolean' } } } }, { op: 'count', list: 'xs' });
  const rows = enumerateDomains(policy);
  assert.equal(rows.length, 14);
  assert.deepEqual(rows.slice(0, 7).map((f) => f.xs), [[], [{ ok: false }], [{ ok: true }], [{ ok: false }, { ok: false }], [{ ok: false }, { ok: true }], [{ ok: true }, { ok: false }], [{ ok: true }, { ok: true }]]);
  assert.ok(rows.slice(0, 7).every((f) => f.day === '2026-01-01') && rows.slice(7).every((f) => f.day === '2026-01-02'));
  const r = reviewPublicTyped(policy, policy, { mode: 'exhaustive' });
  assert.deepEqual([r.total, r.unchanged, r.passed], [14, 14, true]);
  rows[1].xs[0].ok = true;                                                           // enumeration hands out fresh values
  assert.deepEqual(enumerateDomains(policy)[1].xs, [{ ok: false }]);
});

test('exhaustive: maxItems 0 is the single empty list even when item fields are open', () => {
  const policy = onePolicy({ xs: { type: 'list', maxItems: 0, items: { n: { type: 'integer' }, d: { type: 'date' } } } }, { op: 'count', list: 'xs' });
  assert.deepEqual(enumerateDomains(policy), [{ xs: [] }]);
  const r = reviewPublicTyped(policy, policy, { mode: 'exhaustive' });
  assert.deepEqual([r.total, r.unchanged], [1, 1]);
});

test('exhaustive: scalars are explicit values; open or too large domains are rejected before enumeration', () => {
  const money = onePolicy({ m: { type: 'money', currency: 'USD', min: -1, max: 1 }, q: { type: 'quantity', unit: 'g', scale: 1, min: 5, max: 6 }, e: { type: 'enum', values: ['b', 'a'] } });
  // Names are enumerated lexicographically (e, m, q; first varies slowest); each domain keeps its authored order.
  assert.deepEqual(enumerateDomains(money).slice(0, 3), [{ e: 'b', m: -1, q: 5 }, { e: 'b', m: -1, q: 6 }, { e: 'b', m: 0, q: 5 }]);
  assert.equal(enumerateDomains(money).length, 12);
  const notFinite = (inputs) => rejects(() => enumerateDomains(onePolicy(inputs)), 'NOT_FINITE');
  notFinite({ e: { type: 'enum', values: ['b', 'a', 'b'] } }); // a repeated enum value is refused, not merged
  notFinite({ n: { type: 'integer' } });
  notFinite({ n: { type: 'integer', min: 0 } });
  notFinite({ d: { type: 'date' } });
  notFinite({ d: { type: 'date', min: '2026-01-02', max: '2026-01-01' } });
  notFinite({ d: { type: 'date', min: '2026-02-30', max: '2026-03-01' } });
  notFinite({ xs: { type: 'list', maxItems: 1, items: { n: { type: 'integer' } } } });
  const many = (inputs) => rejects(() => enumerateDomains(onePolicy(inputs)), 'TOO_MANY_COMBINATIONS');
  many({ n: { type: 'integer', min: 0, max: 4096 } });
  many({ a: { type: 'integer', min: 0, max: 63 }, b: { type: 'integer', min: 0, max: 64 } });
  many({ d: { type: 'date', min: '2026-01-01', max: '2040-01-01' } });
  many({ xs: { type: 'list', maxItems: 12, items: { ok: { type: 'boolean' } } } });
  assert.equal(enumerateDomains(onePolicy({ a: { type: 'integer', min: 0, max: 63 }, b: { type: 'integer', min: 0, max: 63 } })).length, 4096);
  rejects(() => reviewPublicTyped(libraryPublic().before, libraryPublic().after, { mode: 'exhaustive' }), 'NOT_FINITE');
});

// ---- resources -----------------------------------------------------------------------------------
test('resourceChanges is one entry per table: version change and the altered row by name', () => {
  const { before, after, profile } = seasonPublic();
  const d = reviewPublicTypedDetailed(before, after, profile);
  assert.deepEqual(d.report.resourceChanges, [{ kind: 'table', id: 'price', before: 'p1', after: 'p2', changedRows: ['Summer'] }]);
  assert.deepEqual([d.report.passed, counts(d.report)], [true, [2, 1, 1]]);   // the table version shows in every trace that reads it
  assert.deepEqual(d.coverage.resourceChanges, [{
    kind: 'table', id: 'price', coveredBy: ['winter', 'summer'], cases: 2,
    rows: [{ id: 'Summer', coveredBy: ['summer'], cases: 1 }],
  }]);
  const same = clone(before);
  assert.equal('resourceChanges' in reviewPublicTyped(before, same, profile), false);
});

test('a row with the same value but different bounds or wording is a changed row', () => {
  const { before, after, profile } = ratePublic();
  const d = reviewPublicTypedDetailed(before, after, profile);
  assert.deepEqual(d.report.resourceChanges, [{ kind: 'table', id: 'rate', before: 'r1', after: 'r1', changedRows: ['std-all', 'std-h1', 'std-h2'] }]);
  const march = d.report.changes.find((c) => c.id === 'std-march');
  assert.deepEqual([march.before, march.after, march.changedOutputs, march.explanationChanged], [{ rate: 10 }, { rate: 10 }, [], true]);
  assert.deepEqual(d.coverage.resourceChanges[0].rows.map((r) => [r.id, r.coveredBy]), [['std-all', ['std-march', 'std-august']], ['std-h1', ['std-march']], ['std-h2', ['std-august']]]);
  const wording = clone(before);
  wording.tables.rate.rows[0].source = 'Standard rate, reworded';
  const r = reviewPublicTyped(before, wording, profile);
  assert.deepEqual(r.resourceChanges, [{ kind: 'table', id: 'rate', before: 'r1', after: 'r1', changedRows: ['std-all'] }]);
  assert.deepEqual([r.changed, r.explanationOnly], [0, 2]);
});

// ---- receipts ------------------------------------------------------------------------------------
test('seal has exactly the historical receipt members, is deterministic, and replays faithfully', () => {
  const ex = loadPublicExample('reimbursement');
  const receipt = sealTypedReview(ex.before, ex.after, ex.profile);
  assert.deepEqual(Object.keys(receipt), [...RECEIPT_KEYS]);
  assert.deepEqual(Object.keys(receipt), ['format', 'verifier', 'before', 'after', 'profile', 'report', 'evidenceDigest', 'fingerprint']);
  assert.equal(receipt.verifier, VERIFIER_ID);
  const { fingerprint, ...rest } = receipt;
  assert.equal(fingerprint, sha(canon(rest)));
  assert.equal(JSON.stringify(sealTypedReview(ex.before, ex.after, ex.profile)), JSON.stringify(receipt));
  assert.equal(JSON.stringify(receipt.report), JSON.stringify(reviewPublicTyped(ex.before, ex.after, ex.profile)));
  const r = replayTypedReceipt(JSON.parse(JSON.stringify(receipt)));
  assert.deepEqual([r.ok, r.fingerprintValid, r.passed, r.mismatches], [true, true, true, []]);
  assert.equal(r.evidenceDigest, independentDigest(ex.before, ex.after, ex.profile.cases.map((c) => c.facts)).digest);
});

test('frozen library receipt replays to the same report and evidence digest', () => {
  const receipt = JSON.parse(readFileSync(REFERENCE, 'utf8'));
  assert.deepEqual(Object.keys(receipt), [...RECEIPT_KEYS]);
  const r = replayTypedReceipt(receipt);
  assert.deepEqual(r.mismatches, []);
  assert.equal(canon(r.report), canon(receipt.report));
  assert.equal(r.evidenceDigest, receipt.evidenceDigest);
  assert.equal(receipt.evidenceDigest, independentDigest(receipt.before, receipt.after, reviewedFacts(receipt.before, receipt.profile)).digest);
  assert.deepEqual(counts(receipt.report), [8, 3, 1]);
  assert.ok(receipt.report.changes.every((c) => c.adjudicated));
});

test('tampered receipts are refused, with stale and with recomputed fingerprints', () => {
  const base = JSON.parse(readFileSync(REFERENCE, 'utf8'));
  const reseal = (x) => ({ ...x, fingerprint: receiptFingerprint(x) });
  const fields = (r) => r.mismatches.map((m) => m.field);

  let t = clone(base); t.report.changed = 2;
  let r = replayTypedReceipt(t);
  assert.deepEqual([r.ok, r.fingerprintValid, fields(r)], [false, false, ['fingerprint', 'report.changed']]);
  r = replayTypedReceipt(reseal(t));
  assert.deepEqual([r.ok, r.fingerprintValid, fields(r)], [false, true, ['report.changed']]);

  t = clone(base); t.report.changes[0].adjudicated = !t.report.changes[0].adjudicated;
  assert.deepEqual(fields(replayTypedReceipt(reseal(t))), ['report.changes']);

  t = clone(base); t.evidenceDigest = '0'.repeat(64);
  assert.deepEqual(fields(replayTypedReceipt(reseal(t))), ['evidenceDigest']);

  // A tampered policy with a recomputed fingerprint is caught by re-evaluating every case.
  t = clone(base); t.after.steps[1].expr.args[0].money = 100;
  r = replayTypedReceipt(reseal(t));
  assert.equal(r.fingerprintValid, true);
  assert.equal(r.ok, false);
  assert.ok(fields(r).includes('report.changes') && fields(r).includes('evidenceDigest'));

  t = clone(base); t.summary = { passed: true }; t.reportDigest = 'x'; t.policyFingerprints = {};
  assert.deepEqual(fields(replayTypedReceipt(reseal(t))), ['summary', 'reportDigest', 'policyFingerprints']);

  t = clone(base); delete t.report; t.verifier = 'other';
  assert.deepEqual(fields(replayTypedReceipt(reseal(t))), ['report', 'verifier', 'report']);

  t = clone(base); t.profile.cases[0].note = 'x';
  r = replayTypedReceipt(reseal(t));
  assert.deepEqual([r.ok, r.mismatches[0].code], [false, 'BAD_PROFILE']);

  t = clone(base); t.after.padding = 'x'.repeat(LIMITS.maxReceiptBytes);
  r = replayTypedReceipt(t);
  assert.deepEqual([r.ok, r.mismatches[0].code], [false, 'TOO_LARGE']);
  assert.deepEqual(replayTypedReceipt('nope').ok, false);
});

// ---- prepared review, modes, caches and isolation ------------------------------------------------
test('ordinary, evidence and prepared modes give the same report; evidence is computed only on request', () => {
  const ex = loadPublicExample('reimbursement');
  const ordinary = reviewPublicTyped(ex.before, ex.after, ex.profile);
  const detailed = reviewPublicTypedDetailed(ex.before, ex.after, ex.profile);
  assert.equal(canon(ordinary), canon(detailed.report));
  assert.match(detailed.evidenceDigest, /^[0-9a-f]{64}$/);
  assert.deepEqual(Object.keys(detailed.fingerprints), ['before', 'after']);
  const light = reviewPublicTypedDetailed(ex.before, ex.after, ex.profile, { evidence: false, coverage: false, fingerprints: false });
  assert.deepEqual([light.evidenceDigest, light.coverage, light.fingerprints], [null, null, null]);
  assert.equal(canon(light.report), canon(ordinary));

  const p = preparePublicReview(ex.before, ex.after);
  assert.equal(canon(p.report(ex.profile)), canon(ordinary));
  const full = p.review(ex.profile);
  assert.equal(full.evidenceDigest, detailed.evidenceDigest);
  assert.equal(canon(full.coverage), canon(detailed.coverage));
  assert.equal(p.review(ex.profile, { evidence: false, coverage: false }).evidenceDigest, null);
  assert.equal(JSON.stringify(p.seal(ex.profile)), JSON.stringify(sealTypedReview(ex.before, ex.after, ex.profile)));
  assert.equal(p.replay(p.seal(ex.profile)).ok, true);
  assert.ok(Object.isFrozen(p));
  assert.equal(p.stats().reviews, 5);
});

test('the same evaluator runs every review: nothing is reused between reviews', () => {
  const ex = loadPublicExample('invoice');
  let calls = 0;
  const compile = (policy) => { const t = compilePublicTyped(policy); return { evaluate: (f) => { calls++; return t.evaluate(f); } }; };
  const p = preparePublicReview(ex.before, ex.after, { compile });
  p.report(ex.profile);
  const first = calls;
  assert.equal(first, 2 * 3);                                                       // 3 cases, both revisions
  p.report(ex.profile); p.review(ex.profile);
  assert.equal(calls, first * 3);
  const before = calls;
  reviewPublicTyped(ex.before, ex.after, ex.profile, { compile });
  assert.equal(calls - before, first);
});

test('mutating inputs between invocations is safe: policies, profiles, reports and prepared state are isolated', () => {
  const { before, after, profile } = libraryPublic();
  clearReviewCache();
  const first = reviewPublicTyped(before, after, profile);
  assert.equal(first.passed, true);
  // mutated policy object: a different key, a fresh compile, a different outcome
  after.steps[1].expr.args[1].args[1].args[1] = 1;                                   // one free day instead of two
  const second = reviewPublicTyped(before, after, profile);
  assert.notEqual(canon(first), canon(second));
  assert.equal(second.passed, false);
  after.steps[1].expr.args[1].args[1].args[1] = 2;
  assert.equal(canon(reviewPublicTyped(before, after, profile)), canon(first));
  // mutated profile object
  profile.cases[1].expected.feeCents = 99;
  assert.equal(reviewPublicTyped(before, after, profile).passed, false);
  profile.cases[1].expected.feeCents = 0;
  assert.equal(reviewPublicTyped(before, after, profile).passed, true);
  // mutated report does not leak into the next review
  const a = reviewPublicTyped(before, after, profile);
  a.changes[0].facts.kind = 'tampered'; a.changes[0].before.feeCents = -1; a.sourceChanges[0].id = 'X'; a.failures.push({});
  const b = reviewPublicTyped(before, after, profile);
  assert.equal(canon(b), canon(first));
  // prepared review is independent of later mutation of the objects it was built from
  const p = preparePublicReview(before, after);
  after.steps[1].expr.args[1].args[1].args[1] = 1;
  profile.cases[1].expected.feeCents = 0;
  assert.equal(p.report(profile).passed, true);
  assert.equal(canon(p.policies().after), canon(JSON.parse(JSON.stringify(libraryPublic().after))));
  const policies = p.policies(); policies.after.steps = [];
  assert.equal(p.report(profile).passed, true);
  // exhaustive enumeration shared across reviews is never handed out
  const c = constantPublic();
  const e1 = reviewPublicTyped(c.before, c.after, c.profile);
  e1.changes[0].facts.member = 'x';
  assert.deepEqual(reviewPublicTyped(c.before, c.after, c.profile).changes[0].facts, { member: false });
});

test('the shared cache is bounded and keyed by the exact policy text', () => {
  clearReviewCache();
  const { before, after, profile } = libraryPublic();
  reviewPublicTyped(before, after, profile);
  reviewPublicTyped(before, after, profile);
  let s = reviewCacheStats();
  assert.deepEqual([s.pairs, s.hits, s.misses], [1, 1, 1]);
  for (let i = 0; i < LIMITS.cachePairs + 8; i++) {
    const a = clone(after); a.name = `variant-${i}`;
    reviewPublicTyped(before, a, profile);
  }
  s = reviewCacheStats();
  assert.equal(s.pairs, LIMITS.cachePairs);
  assert.ok(s.evictions >= 9);
  assert.ok(s.bytes <= LIMITS.cacheBytes);
  // Two near-limit policies make each key about 1.8 MB, so the byte bound trips before the pair-count bound does.
  const bigBefore = clone(before); bigBefore.name = 'b'.repeat(LIMITS.maxPolicyBytes - 10_000);
  for (let i = 0; i < 16; i++) {
    const a = clone(after); a.name = String.fromCharCode(97 + i).repeat(LIMITS.maxPolicyBytes - 10_000);
    reviewPublicTyped(bigBefore, a, profile);
    assert.ok(reviewCacheStats().bytes <= LIMITS.cacheBytes);
  }
  s = reviewCacheStats();
  assert.ok(s.pairs < LIMITS.cachePairs, `bytes bound evicted early: ${s.pairs} pairs`);
  assert.ok(s.bytes <= LIMITS.cacheBytes);  const mark = reviewCacheStats().misses;
  reviewPublicTyped(before, after, profile, { compile: compilePublicTyped });        // a custom compiler bypasses the cache
  assert.equal(reviewCacheStats().misses, mark);
  clearReviewCache();
  assert.deepEqual([reviewCacheStats().pairs, reviewCacheStats().bytes], [0, 0]);
});

test('input limits: oversized policies and non-JSON values are refused', () => {
  const { before, after, profile } = libraryPublic();
  const big = clone(after); big.padding = 'x'.repeat(LIMITS.maxPolicyBytes);
  rejects(() => reviewPublicTyped(before, big, profile), 'TOO_LARGE');
  rejects(() => reviewPublicTyped(before, { ...after, n: Infinity }, profile), 'BAD_JSON');
  rejects(() => reviewPublicTyped(before, { ...after, f() {} }, profile), 'BAD_JSON');
  rejects(() => reviewPublicTyped(before, [], profile), 'BAD_POLICY');
  rejects(() => reviewPublicTyped(before, { ...after, steps: 'x' }, profile), 'BAD_POLICY');
  const wide = clone(profile); wide.padding = 1;
  rejects(() => reviewPublicTyped(before, after, wide), 'BAD_PROFILE');
});

test('a smoke guard on cost: the 180-case ordinary review stays far below the pre-optimization 27 ms', () => {
  const ex = loadPublicExample('reimbursement');
  const p = preparePublicReview(ex.before, ex.after);
  for (let i = 0; i < 10; i++) p.report(ex.profile);
  const times = [];
  for (let i = 0; i < 25; i++) { const s = performance.now(); p.report(ex.profile); times.push(performance.now() - s); }
  times.sort((x, y) => x - y);
  assert.ok(times[12] < 20, `median ${times[12].toFixed(2)} ms`);
});

// ---- workflows and commands ----------------------------------------------------------------------
test('workflow registry: register, review by name, copies are isolated', () => {
  registerPublicWorkflow('test-library', () => libraryPublic());
  try {
    assert.ok(listPublicWorkflows().includes('test-library'));
    const w = getPublicWorkflow('test-library');
    w.after.steps = [];
    assert.deepEqual(counts(reviewWorkflow('test-library')), [8, 3, 1]);
    rejects(() => registerPublicWorkflow('test-library', {}), 'DUPLICATE_WORKFLOW');
    registerPublicWorkflow('test-library', () => libraryPublic(), { replace: true });
    rejects(() => getPublicWorkflow('nope'), 'UNKNOWN_WORKFLOW');
  } finally { unregisterPublicWorkflow('test-library'); }
});

test('command adapter: review, several profiles, seal, replay and workflows through files, with exit codes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'public-review-'));
  try {
    const { before, after, profile } = libraryPublic();
    const second = { mode: 'examples', cases: [profile.cases[3]] };
    for (const [n, v] of Object.entries({ before, after, profile, second })) writeFileSync(join(dir, `${n}.json`), JSON.stringify(v));
    writeFileSync(join(dir, 'bad.json'), '{oops');
    let out = '', err = '';
    const io = { cwd: dir, stdout: (s) => { out += s; }, stderr: (s) => { err += s; } };
    assert.equal(await runReviewCli(['review', 'before.json', 'after.json', 'profile.json'], io), 0);
    assert.deepEqual(counts(JSON.parse(out)), [8, 3, 1]);
    out = '';
    assert.equal(await runReviewCli(['review', 'before.json', 'after.json', 'profile.json', '--detailed'], io), 0);
    assert.deepEqual(Object.keys(JSON.parse(out)).sort(), ['coverage', 'evidenceDigest', 'fingerprints', 'report']);
    out = '';
    assert.equal(await runReviewCli(['review', 'before.json', 'after.json', 'profile.json', 'second.json'], io), 0);
    assert.deepEqual(JSON.parse(out).reports.map((r) => [r.profile, r.report.total]), [['profile.json', 8], ['second.json', 2]]);
    out = '';
    assert.equal(await runReviewCli(['seal', 'before.json', 'after.json', 'profile.json'], io), 0);
    writeFileSync(join(dir, 'receipt.json'), out);
    out = '';
    assert.equal(await runReviewCli(['replay', 'receipt.json'], io), 0);
    assert.equal(JSON.parse(out).ok, true);
    const tampered = JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8')); tampered.report.total = 9;
    writeFileSync(join(dir, 'tampered.json'), JSON.stringify(tampered));
    assert.equal(await runReviewCli(['replay', 'tampered.json'], io), 1);
    assert.equal(await runReviewCli(['review', 'bad.json', 'after.json', 'profile.json'], io), 2);
    assert.match(err, /BAD_JSON/);
    assert.equal(await runReviewCli(['review', 'before.json'], io), 2);
    assert.equal(await runReviewCli(['seal', 'before.json', 'after.json', 'profile.json', 'second.json'], io), 2);
    assert.equal(await runReviewCli(['frobnicate'], io), 2);
    out = '';
    assert.equal(await runReviewCli(['workflows'], io), 0);
    assert.ok(Array.isArray(JSON.parse(out).workflows));
    const unadjudicated = clone(profile); delete unadjudicated.cases[1].expected;
    assert.equal((await executeReviewCommand({ command: 'review', before, after, profile: unadjudicated })).exitCode, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('command adapter keeps working with an older api that has no preparePublicReview', async () => {
  const { before, after, profile } = libraryPublic();
  const real = await import('../public-review.mjs');
  const old = { reviewPublicTyped: real.reviewPublicTyped, reviewPublicTypedDetailed: real.reviewPublicTypedDetailed, sealTypedReview: real.sealTypedReview, replayTypedReceipt: real.replayTypedReceipt, getPublicWorkflow: real.getPublicWorkflow, listPublicWorkflows: real.listPublicWorkflows };
  const a = await executeReviewCommand({ command: 'review', before, after, profile }, old);
  const b = await executeReviewCommand({ command: 'review', before, after, profile });
  assert.equal(canon(a), canon(b));
  const d = await executeReviewCommand({ command: 'review', before, after, profile, detailed: true }, old);
  assert.deepEqual(Object.keys(d.result).sort(), ['coverage', 'evidenceDigest', 'fingerprints', 'report']);
  const many = await executeReviewCommand({ command: 'review', before, after, profiles: [profile, profile] }, old);
  assert.equal(many.result.reports.length, 2);
});

test('review modules are browser-safe: no static node imports', () => {
  for (const f of ['public-review.mjs', 'public-review-engine.mjs', 'public-review-model.mjs', 'public-review-domain.mjs', 'public-review-diff.mjs', 'public-review-promises.mjs', 'public-review-receipt.mjs', 'public-review-hash.mjs', 'public-review-workflows.mjs', 'public-review-commands.mjs']) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /^\s*import[^;]*from\s+['"]node:/m, f);
  }
});
