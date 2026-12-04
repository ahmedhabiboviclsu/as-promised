import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reviewPublicTypedDetailed } from '../../typed/public-review.mjs';
import { loadPublicExample, PUBLIC_EXAMPLE_NAMES } from '../../typed/examples-public/index.mjs';
import { prepareExploreTyped, sealTypedCase, consultPreparedTyped, typedCaseHash } from '../../typed/public-explore.mjs';
import { summarizeReview, reviewAmendment, sampleProfile, addPrecedent } from '../amend.mjs';
import { authorPolicy, amendPolicy, FORM_TEMPLATES } from '../forms.mjs';
import { portableCase, readPortableCase, requestOf, buildReturn, verifyReturn, RETURN_FORMAT } from '../share.mjs';
import { encodeCase } from '../case-code.mjs';
import { parseFragment, formatFragment, parseHash, hashFor } from '../routes.mjs';

const review = (name, which) => {
  const before = loadPublicExample(name, 'before'), after = loadPublicExample(name, which), profile = loadPublicExample(name, 'profile');
  return summarizeReview(reviewPublicTypedDetailed(before, after, profile));
};

test('library after: loss is empty, three outputs changed, one explanation only, source reach is named', () => {
  const s = review('library', 'after');
  assert.equal(s.verdict, 'passed');
  assert.deepEqual(s.counts, { total: 8, changed: 3, evidenceOnly: 1, unchanged: 4 });
  assert.equal(s.loss.length, 0);
  assert.deepEqual(s.changed.map((c) => c.id).sort(), ['book-day-1', 'book-day-2', 'book-day-3']);
  assert.equal(s.evidenceOnly.length, 1);
  assert.equal(s.evidenceOnly[0].id, null);
  assert.deepEqual(s.reach.sources.map((x) => [x.id, x.cases]), [['L2', 4]]);
  assert.match(s.reach.sources[0].after, /first two days/);
  assert.deepEqual(s.reach.uncovered, []);
});

test('library broad: the protected equipment promise is lost and named', () => {
  const s = review('library', 'broad');
  assert.equal(s.verdict, 'failed');
  const broken = s.loss.filter((f) => f.code === 'PROMISE_BROKEN');
  assert.deepEqual(broken.map((f) => [f.id, f.expected, f.actual]), [['equipment-two-days', 300, 0]]);
  assert.ok(s.reach.sources.some((x) => x.id === 'L3' && x.coveredBy.includes('equipment-two-days')));
});

test('calendar after: rate-row and resource reach come from the review coverage', () => {
  const s = review('calendar', 'after');
  assert.equal(s.verdict, 'passed');
  assert.deepEqual(s.reach.resources.map((r) => [r.kind, r.id]), [['calendar', 'north']]);
  assert.deepEqual(s.reach.resources[0].coveredBy, ['north-dec-23', 'north-dec-24']);
});

test('every bundled example reviews against its own profile with the counts its README states', () => {
  const expected = { library: [8, 3, 1], reimbursement: [180, 24, 66], invoice: [3, 1, 2], rounding: [181, 1, 90], calendar: [8, 2, 2], energy: [5, 0, 0], freight: [4, 0, 0] };
  for (const name of PUBLIC_EXAMPLE_NAMES) {
    const s = review(name, 'after');
    assert.deepEqual([s.counts.total, s.counts.changed, s.counts.evidenceOnly], expected[name], name);
  }
});

test('an authored rate amendment: row reach shows which cases hit the new and the shortened row', () => {
  const a = authorPolicy(FORM_TEMPLATES.schedule).policy;
  const { policy: b } = amendPolicy(a, { rates: [{ table: 'levy-rates', from: '2026-01-01', value: 60000, source: 'Levy Notice 2026' }] });
  const s = reviewAmendment(a, b);
  const rows = Object.fromEntries(s.reach.rateRows.map((r) => [r.row, r]));
  assert.equal(rows['levy-rates@2026-01-01'].changed, true);
  assert.ok(rows['levy-rates@2026-01-01'].cases > 0, 'the new row is reached by sample dates');
  assert.equal(rows['levy-rates@2025-01-01'].changed, true);
  assert.deepEqual(s.reach.uncovered, []);
  assert.ok(s.counts.changed > 0 && s.unadjudicated.length > 0, 'a changed amount no expectation authorizes is reported, not accepted');
  assert.equal(s.verdict, 'failed');
});

test('an owned precedent with a goal case protects the old answer and fails the amendment that breaks it', () => {
  const a = authorPolicy(FORM_TEMPLATES.schedule).policy;
  const facts = { asOf: '2025-06-01', amount: 20000 };
  const { policy: owned, precedent, holds } = addPrecedent(a, { id: 'levy-2025', facts, expected: { levy: 1100 } });
  assert.equal(holds, true);
  assert.deepEqual(owned.precedents, [precedent]);
  assert.deepEqual(a.precedents, [], 'the original policy is untouched');
  const changed = amendPolicy(owned, { rates: [{ table: 'levy-rates', from: '2025-01-01', value: 70000, source: 'Levy Notice 2025 (corrected)' }] }).policy;
  const s = reviewAmendment(owned, changed);
  assert.equal(s.verdict, 'failed');
  assert.ok(s.loss.some((f) => f.code === 'PROMISE_BROKEN' && f.id === 'levy-2025' && f.expected === 1100 && f.actual === 1400), JSON.stringify(s.loss));
  // an expectation that disagrees with the policy today is accepted but reported as not holding
  const disagree = addPrecedent(a, { id: 'owner-says', facts: { asOf: '2024-06-01', amount: 20000 }, expected: { levy: 999 } });
  assert.equal(disagree.holds, false);
  assert.equal(disagree.current.levy, 1000);
  assert.throws(() => addPrecedent(owned, { id: 'levy-2025', facts: { asOf: '2024-06-01', amount: 1 }, expected: { levy: 0 } }), { code: 'DUPLICATE_PRECEDENT' });
  assert.throws(() => addPrecedent(owned, { id: 'again', facts, expected: { levy: 1100 } }), { code: 'DUPLICATE_PRECEDENT' });
  assert.throws(() => addPrecedent(a, { id: 'x', facts: { asOf: '2025-06-01' }, expected: { levy: 1 } }), { code: 'BAD_PRECEDENT' });
  assert.throws(() => addPrecedent(a, { id: 'x', facts, expected: { nope: 1 } }), { code: 'BAD_PRECEDENT' });
});

test('sampleProfile is deterministic, bounded and covers every rate-row boundary of both policies', () => {
  const a = authorPolicy(FORM_TEMPLATES.schedule).policy;
  const { policy: b } = amendPolicy(a, { rates: [{ table: 'levy-rates', from: '2026-01-01', value: 60000, source: 's' }] });
  const p1 = sampleProfile(a, { also: [b] }), p2 = sampleProfile(a, { also: [b] });
  assert.deepEqual(p1, p2);
  assert.ok(p1.cases.length <= 2000);
  const dates = new Set(p1.cases.map((c) => c.facts.asOf));
  for (const d of ['2023-12-31', '2024-01-01', '2024-12-31', '2025-01-01', '2025-12-31', '2026-01-01']) assert.ok(dates.has(d), d);
  assert.ok(sampleProfile(loadPublicExample('reimbursement', 'before'), { limit: 100 }).cases.length === 100);
});

// ---- sharing ---------------------------------------------------------------------------------------------------------

const lib = loadPublicExample('library', 'after');

test('a portable case replays, carries its policy and refuses edits even with a recomputed digest', () => {
  const sealed = portableCase(lib, { kind: 'book' }, { goal: 'feeCents' });
  const ok = readPortableCase(JSON.stringify(sealed));
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.facts, { kind: 'book' });
  assert.equal(ok.goal, 'feeCents');
  assert.equal(ok.answer.nextQuestion, 'returned');
  // flip the recorded answer, leave the digest alone
  const forged = structuredClone(sealed);
  forged.answer.nextQuestion = 'kind';
  assert.equal(readPortableCase(forged).ok, false);
  assert.ok(readPortableCase(forged).problems.some((p) => p.startsWith('fingerprint')));
  // flip it and recompute the digest: the recomputation check still refuses
  forged.fingerprint = typedCaseHash(forged);
  const r = readPortableCase(forged);
  assert.equal(r.ok, false);
  assert.deepEqual(r.checks.filter((c) => !c.ok).map((c) => c.name), ['answer']);
  assert.equal(readPortableCase('not json').ok, false);
  assert.equal(readPortableCase('{"format":"x"}').ok, false);
  assert.equal(readPortableCase(JSON.stringify({ ...sealed, extra: 1 })).ok, false);
});

test('a recipient finishes the case and the owner verifies the returned proof', () => {
  const program = prepareExploreTyped(lib);
  const sent = portableCase(lib, { kind: 'equipment' }, { goal: 'feeCents' });
  const request = requestOf({ sealed: sent });
  const finishedFacts = { ...sent.facts, due: '2026-04-01', returned: '2026-04-03' };
  const finished = sealTypedCase(program, finishedFacts, { goal: 'feeCents' });
  const proof = buildReturn(request, finished);
  assert.equal(proof.format, RETURN_FORMAT);
  const v = verifyReturn(JSON.stringify(proof), { policy: lib, sent });
  assert.equal(v.ok, true, JSON.stringify(v.checks.filter((c) => !c.ok)));
  assert.equal(v.outputs.feeCents, 300);
  assert.deepEqual(v.checks.map((c) => c.name), ['shape', 'proof', 'response', 'policy', 'owner-policy', 'goal', 'facts-kept', 'finished', 'origin']);

  // each way a proof can be wrong
  const bad = (mutate, name) => {
    const p = structuredClone(proof);
    mutate(p);
    const r = verifyReturn(p, { policy: lib, sent });
    assert.equal(r.ok, false, name);
    return r.checks.filter((c) => !c.ok).map((c) => c.name);
  };
  assert.ok(bad((p) => { p.request.facts.kind = 'book'; }, 'sent fact changed').includes('proof'));
  assert.ok(bad((p) => { p.proof = '0'.repeat(64); }, 'proof digest').includes('proof'));
  assert.ok(bad((p) => { p.response.answer.outputs.feeCents = 1; }, 'answer edited').includes('response'));
  const drop = buildReturn(request, sealTypedCase(program, { due: '2026-04-01', returned: '2026-04-03', kind: 'book' }, { goal: 'feeCents' }));
  assert.ok(verifyReturn(drop, { policy: lib }).checks.filter((c) => !c.ok).map((c) => c.name).includes('facts-kept'), 'a changed fact is caught');
  const open = buildReturn(request, sealTypedCase(program, { kind: 'equipment', due: '2026-04-01' }, { goal: 'feeCents' }));
  assert.ok(verifyReturn(open, { policy: lib }).checks.filter((c) => !c.ok).map((c) => c.name).includes('finished'));
  // another policy revision, and another origin
  const other = loadPublicExample('library', 'before');
  assert.ok(verifyReturn(proof, { policy: other }).checks.filter((c) => !c.ok).map((c) => c.name).includes('owner-policy'));
  const elsewhere = portableCase(lib, { kind: 'book' }, { goal: 'feeCents' });
  assert.ok(verifyReturn(proof, { policy: lib, sent: elsewhere }).checks.filter((c) => !c.ok).map((c) => c.name).includes('origin'));
  assert.equal(verifyReturn('{', { policy: lib }).ok, false);
});

test('a code is a valid origin: the proof names it and the owner checks it', () => {
  const program = prepareExploreTyped(lib);
  const code = encodeCase(lib, { facts: { kind: 'book', due: '2026-04-01' }, goal: 'feeCents' }, 'library/after');
  const request = requestOf({ code, example: 'library', section: 'after', policy: lib });
  assert.deepEqual(request.facts, { kind: 'book', due: '2026-04-01' });
  const finished = sealTypedCase(program, { kind: 'book', due: '2026-04-01', returned: '2026-04-04' }, { goal: 'feeCents' });
  const proof = buildReturn(request, finished);
  assert.equal(verifyReturn(proof, { policy: lib, sent: { code, example: 'library', section: 'after' } }).ok, true);
  assert.equal(verifyReturn(proof, { policy: lib, sent: { code: 'x'.repeat(24), example: 'library', section: 'after' } }).ok, false);
  assert.equal(consultPreparedTyped(program, finished.facts, { goal: 'feeCents' }).outputs.feeCents, 150);
});

test('routes: the fragment grammar round-trips and refuses foreign fragments', () => {
  const valid = ['consultation/', 'consultation/library/after', 'consultation/library/broad/JbBc8KGUVQEjvT6hFFWCWFwA', 'consultation/draft/current', 'consultation/tools/review', 'consultation/tools/author/library/before', 'consultation/tools/desk'];
  for (const f of valid) {
    const r = parseFragment(f);
    assert.ok(r, f);
    assert.equal(formatFragment(r), f === 'consultation/' ? 'consultation/library/after' : f);
  }
  const invalid = ['', 'consultation', 'abc', 'consultation/abc', 'consultation/library', 'consultation/library/sideways', 'consultation/draft/after', 'consultation/tools/nope', 'consultation/tools/review/library', 'consultation/library/after/a/b', 'consultation/library/after/%%%', 'consultation/../x/after', 'loom-case/v1/interview/x'];
  for (const f of invalid) assert.equal(parseFragment(f), null, f);
  const r = parseHash('#/calculations#consultation/library/after/JbBc8KGUVQEjvT6hFFWCWFwA');
  assert.deepEqual(r, { kind: 'consult', example: 'library', section: 'after', edition: 'archived', code: 'JbBc8KGUVQEjvT6hFFWCWFwA', home: false });
  // the native exhibit is a separate, explicit route
  const nat = parseFragment('consultation/native/library/after/JbBc8KGUVQEjvT6hFFWCWFwA');
  assert.deepEqual(nat, { kind: 'consult', example: 'library', section: 'after', edition: 'native', code: 'JbBc8KGUVQEjvT6hFFWCWFwA', home: false });
  assert.equal(formatFragment(nat), 'consultation/native/library/after/JbBc8KGUVQEjvT6hFFWCWFwA');
  assert.equal(formatFragment(parseFragment('consultation/tools/share/native/invoice/before')), 'consultation/tools/share/native/invoice/before');
  for (const bad of ['consultation/native', 'consultation/native/library', 'consultation/native/draft/current', 'consultation/native/library/nope']) assert.equal(parseFragment(bad), null, bad);
  assert.equal(hashFor(r), '#/calculations#consultation/library/after/JbBc8KGUVQEjvT6hFFWCWFwA');
  assert.equal(parseHash('#/consult#consultation/library/after'), null);
  assert.equal(parseHash('#/calculations'), null);
  assert.equal(JSON.parse(readFileSync(new URL('../../calculation-policies/library-lending.json', import.meta.url), 'utf8')).name, 'library-lending');
});
