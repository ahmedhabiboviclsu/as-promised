// Pull-request reviewer hardening: an open draft rule, a removed typed precedent assertion, a deleted or altered
// rates CSV, case provenance, and the legitimate changes that must keep passing. Every pair is two immutable in-memory
// revisions (fixtureRevisionSource), so no repository and no commit is needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readRates, buildWorkspace } from '../../typed/public-author-rates.mjs';
import { finiteFiles, shippingBook, review, errorsOf, typedPolicy, typedFiles } from './helpers.mjs';

const pretty = (v) => `${JSON.stringify(v, null, 2)}\n`;
const mutate = (fn) => { const b = shippingBook(); fn(b); return b; };
const codes = (r) => (r.result ? r.result.findings.map((f) => `${f.level}:${f.code}`) : []);
const refused = (r, code) => {
  assert.equal(r.code, 1, `expected FAIL\n${r.markdown}`);
  assert.ok(errorsOf(r).includes(code), `expected error ${code}, got ${JSON.stringify(codes(r))}\n${r.markdown}`);
};
const passes = (r) => assert.equal(r.code, 0, `expected PASS\n${r.markdown}`);

// ---- the four refusals the earlier reviewer let through ----------------------------------------------------

test('suite 1: a finite rule saved with status draft is refused, with how to review it', async () => {
  const extra = { id: 'S3', source: 'A parcel held at customs earns no credit.', when: { service: 'priority' }, then: { decide: 'no_credit' }, overrides: [], status: 'draft' };
  const head = mutate((b) => { b.rules.push(extra); });
  const r = await review(finiteFiles(), finiteFiles(head));
  refused(r, 'draft-rule-open');
  assert.match(r.markdown, /S3 is a new draft/);
  assert.match(r.markdown, /as-promised preview/);
  assert.match(r.markdown, /owner approves/);
});

test('suite 1b: approving a rule back to a draft, or editing a draft, is refused; a draft the base already holds is a warning', async () => {
  const draft = { id: 'S3', source: 'A parcel held at customs earns no credit.', when: { service: 'priority' }, then: { decide: 'no_credit' }, overrides: [], status: 'draft' };
  const withDraft = mutate((b) => { b.rules.push(draft); });
  const edited = mutate((b) => { b.rules.push({ ...draft, then: { decide: 'service_credit' } }); });
  refused(await review(finiteFiles(withDraft), finiteFiles(edited)), 'draft-rule-open');
  // Unchanged pre-existing draft with an unrelated change elsewhere: reported, not blocking.
  const reworded = mutate((b) => { b.rules.push(draft); b.rules[0].source = 'A standard shipment that is on time or late earns no credit.'; });
  const r = await review(finiteFiles(withDraft), finiteFiles(reworded));
  assert.ok(codes(r).includes('warning:draft-rule-pending'), JSON.stringify(codes(r)));
  assert.ok(!errorsOf(r).includes('draft-rule-open'));
  // A draft turned approved is not blocked, but the owner is told nobody approved it here.
  const approved = mutate((b) => { b.rules.push({ ...draft, status: 'approved' }); });
  const a = await review(finiteFiles(withDraft), finiteFiles(approved));
  assert.ok(codes(a).includes('warning:draft-rule-activated'), JSON.stringify(codes(a)));
});

const profile = (cases) => ({ mode: 'examples', cases });
const precedent = { id: 'two-days', facts: { band: 'a', days: 2 }, expected: { fee: 80 }, deciding: { fee: 'Fee' } };

test('suite 2: a typed precedent that loses its deciding assertion, in the policy or in the review file, is refused', async () => {
  const baseP = typedPolicy(40, { precedents: [precedent] });
  const exhaustive = { mode: 'exhaustive', cases: [] };
  const noDeciding = typedPolicy(40, { precedents: [{ id: precedent.id, facts: precedent.facts, expected: precedent.expected }] });
  refused(await review(typedFiles(baseP, exhaustive), typedFiles(noDeciding, exhaustive)), 'typed-PROMISE_WEAKENED');
  refused(await review(typedFiles(baseP, exhaustive), typedFiles(typedPolicy(40, { precedents: [] }), exhaustive)), 'typed-PROMISE_REMOVED');
  // In the review file: the case keeps its expected value and drops only what decides it.
  const p = typedPolicy(40);
  const r = await review(typedFiles(p, profile([precedent])), typedFiles(p, profile([{ id: 'two-days', facts: precedent.facts, expected: precedent.expected }])));
  refused(r, 'base-promise-edited');
  assert.match(r.markdown, /deciding fee was dropped/);
});

// A rates CSV, its typed policy, and its review file, built together the way the author tools build them.
const CSV = (o = {}) => [
  'type,name,category,from,through,current,proposed,date,expected,currency,categoryField,dateField,source',
  'policy,Late fees,,,,,,,,USD,band,filedOn,Late fee schedule 2026',
  `rate,old,a,2026-01-01,2026-06-30,${o.old ?? '4.00'},${o.old ?? '4.00'},,,,,,Schedule table A`,
  `rate,new,a,2026-07-01,,${o.newCurrent ?? '4.00'},${o.newProposed ?? '4.00'},,,,,,Schedule table A as amended`,
  `protected,March fee,a,,,,,${o.protectedDate ?? '2026-03-15'},${o.protectedAmount ?? '4.00'},,,,Schedule table A`,
  ...(o.expected ? [`expected,August fee,a,,,,,2026-08-15,${o.expected},,,,Schedule table A as amended`] : []),
  '',
].join('\n');

function csvFiles(csvText, { side = 'after', withCsv = true, review: rv } = {}) {
  const { model, issues } = readRates(csvText);
  assert.ok(model, JSON.stringify(issues));
  const built = buildWorkspace(model);
  return {
    'calculation-policies/late-fees.json': pretty(built[side === 'after' ? 'after' : 'before']),
    'calculation-policies/late-fees.review.json': pretty(rv ?? built.profile),
    ...(withCsv ? { 'calculation-policies/late-fees.rates.csv': csvText } : {}),
  };
}
const BASE_CSV = CSV();
const baseFiles = () => csvFiles(BASE_CSV);

test('suite 3: deleting the paired rates CSV is refused', async () => {
  const head = csvFiles(BASE_CSV, { withCsv: false });
  refused(await review(baseFiles(), head), 'rates-csv-removed');
});

test('suite 4: altering a protected rate in the CSV is refused, even when the policy is rebuilt to match', async () => {
  const altered = CSV({ old: '4.40' });
  const r = await review(baseFiles(), csvFiles(altered));
  refused(r, 'rates-protected-rate-altered');
  assert.match(r.markdown, /March fee/);
  assert.match(r.markdown, /NOT HONORED/);
});

test('suite 5: a CSV that no longer parses is refused', async () => {
  const head = { ...baseFiles(), 'calculation-policies/late-fees.rates.csv': 'type,name\n"policy,broken\n' };
  refused(await review(baseFiles(), head), 'head-rates-csv-malformed');
});

test('suite 6: deleting or rewriting a protected CSV case is refused', async () => {
  const noCase = BASE_CSV.split('\n').filter((l) => !l.startsWith('protected')).join('\n').replace('Schedule table A as amended\n', 'Schedule table A as amended\nexpected,August fee,a,,,,,2026-08-15,4.00,,,,x\n');
  refused(await review(baseFiles(), { ...baseFiles(), 'calculation-policies/late-fees.rates.csv': noCase }), 'rates-protected-removed');
  refused(await review(baseFiles(), csvFiles(CSV({ protectedAmount: '4.10' }))), 'rates-protected-edited');
});

test('suite 7: a policy that no longer matches its CSV, and a stale review file, are refused', async () => {
  // The CSV raises the July rate to 4.20 on both sides; the policy file was not rebuilt.
  const raised = CSV({ newCurrent: '4.20', newProposed: '4.20' });
  const stalePolicy = { ...csvFiles(raised), 'calculation-policies/late-fees.json': baseFiles()['calculation-policies/late-fees.json'] };
  refused(await review(baseFiles(), stalePolicy), 'rates-csv-policy-stale');
    const proposed = CSV({ newProposed: '4.50', expected: '4.50' });
  // The review file still says August is 4.00 while the CSV says 4.50.
  const built = buildWorkspace(readRates(proposed).model);
  const staleProfile = { ...built.profile, cases: built.profile.cases.map((c) => (c.id === 'August fee' ? { ...c, expected: { rate: 400 } } : c)) };
  refused(await review(baseFiles(), csvFiles(proposed, { review: staleProfile })), 'rates-csv-profile-stale');
});

test('suite 8: an unmet expected case in the CSV is refused', async () => {
  const unmet = CSV({ newProposed: '4.50', expected: '4.99' });
  refused(await review(baseFiles(), csvFiles(unmet)), 'rates-expected-unmet');
});

test('suite 9: a reviewed CSV change (4.00 to 4.50 from July, adjudicated by an expected case) passes with a note for the owner', async () => {
  const proposed = CSV({ newProposed: '4.50', expected: '4.50' });
  const r = await review(baseFiles(), csvFiles(proposed));
  passes(r);
  const s = r.result.subjects[0];
  assert.equal(s.ratesCsv.change, 'modified');
  assert.ok(s.ratesCsv.cases.every((c) => c.holds));
  assert.match(r.markdown, /Rates CSV/);
});

test('suite 10: an unchanged CSV project passes, and formatting the CSV differently (CRLF) still passes', async () => {
  passes(await review(baseFiles(), baseFiles()));
  const crlf = { ...baseFiles(), 'calculation-policies/late-fees.rates.csv': BASE_CSV.replace(/\n/g, '\r\n') };
  const r = await review(baseFiles(), crlf);
  passes(r);
  assert.equal(r.result.subjects[0].ratesCsv.change, 'modified');
});

test('suite 11: adding a CSV beside a policy that had none is allowed when it agrees with the policy', async () => {
  const base = baseFiles();
  delete base['calculation-policies/late-fees.rates.csv'];
  const r = await review(base, baseFiles());
  passes(r);
  assert.equal(r.result.subjects[0].ratesCsv.change, 'added');
});

test('suite 12: a CSV with no policy at either revision is still reviewed: deleting it is refused', async () => {
  const only = { 'calculation-policies/orphan.rates.csv': BASE_CSV };
  refused(await review(only, {}), 'rates-csv-removed');
});

// ---- legitimate changes keep passing -------------------------------------------------------------------------

const feePolicy = (rate) => typedPolicy(rate);

test('suite 13: the adjudicated typed change from 40 to 60 passes; without an expected value it is refused', async () => {
  const adjudicated = profile([{ id: 'two-days', facts: { band: 'a', days: 2 }, expected: { fee: 120 } }]);
  const r = await review(typedFiles(feePolicy(40), profile([{ id: 'one-day', facts: { band: 'a', days: 1 }, expected: { fee: 40 } }])), typedFiles(feePolicy(60), { ...adjudicated, cases: [...adjudicated.cases, { id: 'one-day', facts: { band: 'a', days: 1 }, expected: { fee: 60 } }] }));
  // The base case one-day expected 40: the head restates it as 60, which is the reviewed change and only a warning.
  passes(r);
  assert.ok(codes(r).includes('warning:base-case-expectation-changed'), JSON.stringify(codes(r)));
  refused(await review(typedFiles(feePolicy(40), { mode: 'exhaustive', cases: [] }), typedFiles(feePolicy(60), { mode: 'exhaustive', cases: [] })), 'typed-UNADJUDICATED_CHANGE');
});

test('suite 14: unchanged typed and finite files pass untouched', async () => {
  const files = { ...finiteFiles(), ...typedFiles(feePolicy(40), { mode: 'exhaustive', cases: [] }) };
  const r = await review(files, { ...files });
  passes(r);
  assert.equal(r.result.subjects.length, 0);
});

test('suite 15: a malformed review file and a stale one (a case naming a removed input) are findings, not crashes', async () => {
  const good = profile([{ id: 'c', facts: { band: 'a', days: 2 }, expected: { fee: 80 } }]);
  const base = typedFiles(feePolicy(40), good);
  const malformed = { ...base, 'calculation-policies/late-fee.review.json': '{ not json' };
  refused(await review(base, malformed), 'head-review-not-json');
  // The head policy drops the `days` input; the review file still gives facts for it.
  const dropped = typedPolicy(40);
  delete dropped.inputs.days;
  dropped.steps[0].expr = { op: 'mul', args: [2, 40] };
  const r = await review(base, typedFiles(dropped, good));
  assert.equal(r.code, 1, r.markdown);
  assert.ok(errorsOf(r).some((c) => c.startsWith('typed-')), JSON.stringify(codes(r)));
});

test('suite 16: a mixed project reviews every finite and typed policy that changed, and fails if any one fails', async () => {
  const baseAll = { ...finiteFiles(), ...baseFiles() };
  const okFinite = finiteFiles(mutate((b) => { b.rules[0].source = 'A standard shipment earns no credit, on time or late.'; }));
  const goodHead = { ...okFinite, ...csvFiles(CSV({ newProposed: '4.50', expected: '4.50' })) };
  const good = await review(baseAll, goodHead);
  passes(good);
  assert.equal(good.result.subjects.length, 2);
  assert.deepEqual(good.result.subjects.map((s) => s.kind).sort(), ['calculation', 'rulebook']);
  const badHead = { ...goodHead, 'calculation-policies/late-fees.rates.csv': undefined };
  delete badHead['calculation-policies/late-fees.rates.csv'];
  const bad = await review(baseAll, badHead);
  refused(bad, 'rates-csv-removed');
  assert.equal(bad.result.subjects.length, 2);
});

// ---- provenance -----------------------------------------------------------------------------------------------

test('reviewed case provenance that changes or disappears is reported, not blocking, and the row says evidence-changed', async () => {
  const p = feePolicy(40);
  const withSource = (s) => profile([{ id: 'c', facts: { band: 'a', days: 2 }, expected: { fee: 80 }, source: s, approvedBy: 'owner' }]);
  const changed = await review(typedFiles(p, withSource('ticket 12')), typedFiles(p, withSource('ticket 99')));
  passes(changed);
  assert.ok(codes(changed).includes('warning:base-case-provenance-changed'), JSON.stringify(codes(changed)));
  assert.equal(changed.result.subjects[0].promises[0].state, 'evidence-changed');
  assert.equal(changed.result.subjects[0].promises[0].holds, true);
  const deleted = await review(typedFiles(p, withSource('ticket 12')), typedFiles(p, profile([{ id: 'c', facts: { band: 'a', days: 2 }, expected: { fee: 80 } }])));
  passes(deleted);
  assert.ok(codes(deleted).includes('warning:base-case-provenance-removed'), JSON.stringify(codes(deleted)));
  // Deleting the whole reviewed case is still an error.
  refused(await review(typedFiles(p, withSource('ticket 12')), typedFiles(p, profile([{ id: 'other', facts: { band: 'b', days: 1 }, expected: { fee: 40 } }]))), 'base-promise-removed');
});
