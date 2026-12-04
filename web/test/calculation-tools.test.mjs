// Pure-module tests for case links, saved cases, comparison and the offline export
// check, run against the real engine. The browser test covers the screens.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as api from '../../calculations/src/index.js';
import { loadRuntimeSource } from '../../calculations/src/node.js';
import { newRow } from '../public/js/features/calculation-ledger.mjs';
import { makeRowLink, readLink, rowFromLink } from '../public/js/features/calculation-share.mjs';
import { nextCaseId, draftFrom, saveDraft, expectedChoices, loadCases, storeCases } from '../public/js/features/calculation-cases.mjs';
import { compareCandidates, runCompare } from '../public/js/features/calculation-compare.mjs';
import { verifyExport } from '../public/js/features/calculation-export.mjs';

const booking = () => JSON.parse(readFileSync(new URL('../../calculations/examples/booking.json', import.meta.url), 'utf8'));
const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };
const PRIVATE = { price: '31.00 USD', hoursBooked: '3 h', hoursUnused: '2 h', community: false };
const row = (facts, extra = {}) => ({ ...newRow(api.prepare(booking()).describeFacts(), 'r1', 'Private'), facts, ...extra });

test('case link round trip; a link for another policy revision is reported, not silently used', () => {
  const policy = booking();
  const p = api.prepare(policy);
  const facts = p.describeFacts();
  const made = makeRowLink(api, policy, facts, row(PRIVATE));
  assert.ok(made.ok);
  assert.match(made.link, /^calc1\.[0-9a-f]{16}\.[\w-]+\.[0-9a-f]{8}$/);
  const same = readLink(api, policy, made.link);
  assert.equal(same.status, 'matches');
  assert.deepEqual(same.facts, PRIVATE);

  const changed = structuredClone(policy);
  changed.result.else.mode = 'floor';
  const other = readLink(api, changed, made.link);
  assert.equal(other.status, 'mismatch');
  assert.equal(other.usable, true);
  assert.equal(other.linkFingerprint, api.policyFingerprint(policy).slice(0, 16));
  assert.equal(other.currentFingerprint, api.policyFingerprint(changed).slice(0, 16));
  // Recalculating the same facts really gives a different answer on the changed policy.
  assert.equal(p.run(other.facts).display, '20.67 USD');
  assert.equal(api.prepare(changed).run(other.facts).display, '20.66 USD');

  assert.equal(readLink(api, policy, made.link.slice(0, -3)).status, 'corrupt');
  assert.equal(readLink(api, policy, '').status, 'corrupt');
  const lib = JSON.parse(readFileSync(new URL('../../calculations/examples/library.json', import.meta.url), 'utf8'));
  const foreign = readLink(api, lib, made.link);
  assert.equal(foreign.status, 'mismatch');
  assert.equal(foreign.usable, false);
  assert.ok(foreign.problem);
});

test('restoring a link: absent facts come back as unknown, present facts are kept', () => {
  const facts = api.prepare(booking()).describeFacts();
  const r = rowFromLink(facts, { price: '30.00 USD', community: true }, 'r9', 'Restored');
  assert.equal(r.facts.price, '30.00 USD');
  assert.equal(r.facts.community, true);
  assert.deepEqual(r.unknown.sort(), ['hoursBooked', 'hoursUnused']);
});

test('a case needs an author-chosen outcome and kind; the observed result is never a default', () => {
  const policy = booking();
  const p = api.prepare(policy);
  const d = draftFrom(api, p, policy, PRIVATE, nextCaseId(null));
  assert.ok(d.ok);
  assert.equal(d.draft.observed, '20.67 USD');
  assert.equal(d.draft.expected, null);
  assert.equal(saveDraft(api, null, d.draft, { kind: 'preserve' }).code, 'EXPECTED_REQUIRED');
  assert.equal(saveDraft(api, null, d.draft, { expected: '20.67 USD' }).code, 'KIND_REQUIRED');
  const saved = saveDraft(api, null, d.draft, { expected: '20.00 USD', kind: 'fix', chosenBy: 'Ahmed' });
  assert.ok(saved.ok);
  assert.equal(saved.file.cases[0].expected, '20.00 USD');
  assert.equal(saved.file.cases[0].observedWhenSaved, '20.67 USD');
  assert.equal(saved.file.cases[0].policyFingerprint, api.policyFingerprint(policy));
  assert.equal(saveDraft(api, saved.file, d.draft, { expected: '1.00 USD', kind: 'fix' }).code, 'CASE_EXISTS');
  assert.equal(nextCaseId(saved.file), 'case-2');
  assert.equal(draftFrom(api, p, policy, { price: 'abc' }, 'x').ok, false);
  const m = memory();
  storeCases(m, policy.name, saved.file);
  assert.deepEqual(loadCases(m, policy.name), saved.file);
  assert.throws(() => storeCases(null, 'x', saved.file), /local storage/);
});

test('expected choices list the sources and merge duplicates', () => {
  const c = expectedChoices({ observed: '20.00 USD', rowExpectation: '20.00 USD', others: [{ value: '30.00 USD', label: 'x' }] });
  assert.deepEqual(c.map((x) => x.value), ['20.00 USD', '30.00 USD']);
  assert.match(c[0].label, /already written.*today/);
});

test('before and after: a protected row breaks, exact sources and the changed text are reported', () => {
  const policy = booking();
  const facts = api.prepare(policy).describeFacts();
  const rows = [row(PRIVATE, { expect: '20.67 USD' }), row({ ...PRIVATE }, { id: 'r2', label: 'No expectation' }), row(PRIVATE, { id: 'r3', expect: '20.67 USD', unknown: ['community'] })];
  rows[1].id = 'r2'; rows[2].id = 'r3';
  const { candidates, skipped } = compareCandidates({ rows, facts, saved: null });
  assert.equal(candidates.length, 1);
  assert.equal(skipped.length, 2);
  const changed = structuredClone(policy);
  changed.result.else.mode = 'floor';
  changed.clauses['unused-proration'].source = 'Booking Terms A2.5';
  const r = runCompare(api, policy, changed, candidates);
  assert.ok(r.ok);
  assert.equal(r.result.summary.broken, 1);
  assert.equal(r.result.summary.ok, false);
  const c = r.result.cases[0];
  assert.equal(c.old.outcome, '20.67 USD');
  assert.equal(c.new.outcome, '20.66 USD');
  assert.match(c.new.reached[0].source, /A2\.5/);
  assert.equal(c.changedReachedSources[0].id, 'unused-proration');
  assert.equal(candidates[0].expected, '20.67 USD', 'the promise is untouched');
  const bad = runCompare(api, policy, { schema: 'calc-policy/1' }, candidates);
  assert.equal(bad.ok, false);
  assert.match(bad.message, /new revision is not a valid policy/);
});

test('offline export: the check reads the finished file and catches tampering', () => {
  const policy = booking();
  const p = api.prepare(policy);
  const facts = p.describeFacts();
  const runtimeSource = loadRuntimeSource();
  const known = { price: '31.00 USD', hoursBooked: '3 h', hoursUnused: '2 h', community: false };
  const html = api.createArtifact({ policy, runtimeSource, known, title: 'T' });
  const args = { policy, runtimeSource, known, rows: [row(PRIVATE)], facts, prepared: p };
  const ok = verifyExport(api, html, args);
  assert.deepEqual(ok.filter((c) => c.level === 'fail'), []);
  assert.ok(ok.some((c) => c.id === 'reevaluate' && /Re-evaluated 1 settled row/.test(c.message)));
  const other = html.replace('"hoursUnused":"2 h"', '"hoursUnused":"1 h"');
  assert.ok(verifyExport(api, other, args).some((c) => c.id === 'state' && c.level === 'fail'));
  const swapped = html.replace('"half_up"', '"floor"');
  assert.ok(verifyExport(api, swapped, args).some((c) => c.id === 'policy' && c.level === 'fail'));
  assert.ok(verifyExport(api, swapped, args).some((c) => c.id === 'reevaluate' && c.level === 'fail'));
  assert.ok(verifyExport(api, html.replace('</body>', '<script src="https://x.test/a.js"></script></body>'), args).some((c) => c.id === 'offline' && c.level === 'fail'));
  assert.ok(verifyExport(api, '<html></html>', args).some((c) => c.id === 'shape' && c.level === 'fail'));
});
