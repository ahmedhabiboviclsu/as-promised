// typed-replay presents a stored denial with its nested fact records in canonical key order, and keeps the top-level case facts
// in their declared order. The stored file is never rewritten, a re-keyed record still authenticates (the fingerprint is over
// canonical JSON), and an altered denial is still refused without a report.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { receiptFingerprint, sealTypedReview } from '../typed/public-review.mjs';
import { buildOwnerWorkspace, blankOwnerForm } from '../public-calculation/owner-form.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = path.join(ROOT, 'bin', 'public-entry.mjs');
const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const dir = () => { const d = mkdtempSync(path.join(tmpdir(), 'replay-order-')); made.push(d); return d; };
const replay = (file) => spawnSync(process.execPath, [ENTRY, 'typed-replay', file], { cwd: ROOT, encoding: 'utf8' });

// A nested-record denial: the shipped invoice policies with the first expectation moved by one unit.
const invoiceDenial = () => {
  const ex = JSON.parse(readFileSync(path.join(ROOT, 'calculation-policies', 'invoice-payment.review.json'), 'utf8'));
  const before = JSON.parse(readFileSync(path.join(ROOT, ex.before.file), 'utf8'));
  const profile = structuredClone(ex.profile);
  const c = profile.cases.find((x) => x.expected && Object.keys(x.expected).length);
  const k = Object.keys(c.expected)[0];
  c.expected[k] = c.expected[k] + 1;
  return sealTypedReview(before, ex.after, profile);
};

// Folio: several top-level inputs (Client, Fee_paid, Used, Booked) in one case; the facts keep their declared order.
const folioDenial = () => {
  const form = {
    ...blankOwnerForm(),
    policyName: 'Folio payment', outputName: 'Payment', moneyName: 'Fee', currency: 'OMR', rounding: 'half_up', increment: 'minor',
    categoryName: 'Client', options: ['Member', 'Visitor'], partName: 'Used', wholeName: 'Booked', unit: 'units',
    currentSource: 'Terms 1: the payment is capped at 7.355 OMR.', proposedSource: 'Terms 2: members are paid pro rata.',
    scopeAll: false, scope: 'Member', currentTerm: 'cap', currentAmount: '7.355', proposedTerm: 'proportion',
    cases: [
      { kind: 'changed', name: '', category: 'Member', money: '19.237', part: '1', whole: '2', expected: '9.619' },
      { kind: 'protected', name: '', category: 'Visitor', money: '19.237', part: '1', whole: '2', expected: '11.337' },
    ],
  };
  const { workspace } = buildOwnerWorkspace(form);
  return sealTypedReview(workspace.before, workspace.after, workspace.profile);
};

test('a nested-record invoice denial prints each record with its keys in canonical order; the stored file is untouched', () => {
  const d = dir();
  const receipt = invoiceDenial();
  assert.equal(receipt.report.passed, false);
  // re-key every nested record (category first), then re-stamp: the same authentic denial in another key order
  const rekeyed = structuredClone(receipt);
  for (const f of rekeyed.report.failures) for (const line of f.facts.lines ?? []) {
    const entries = Object.entries(line).reverse();
    for (const k of Object.keys(line)) delete line[k];
    for (const [k, v] of entries) line[k] = v;
  }
  rekeyed.fingerprint = receiptFingerprint(rekeyed);
  const file = path.join(d, 'invoice.receipt.json');
  writeFileSync(file, JSON.stringify(rekeyed, null, 2));
  const before = readFileSync(file);
  const r = replay(file);
  assert.equal(r.status, 1);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(out).sort(), ['fingerprint', 'report', 'verified']);
  assert.equal(out.fingerprint, rekeyed.fingerprint);
  for (const f of out.report.failures) for (const line of f.facts.lines) assert.deepEqual(Object.keys(line), ['amount', 'category']);
  assert.deepEqual(readFileSync(file), before, 'the stored file is not rewritten');
});

test('folio keeps its declared top-level input order; the nested records (none here) are unchanged', () => {
  const d = dir();
  const receipt = folioDenial();
  const file = path.join(d, 'folio.receipt.json');
  writeFileSync(file, JSON.stringify(receipt));
  const r = replay(file);
  assert.equal(r.status, 1);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(out.report.failures[0].facts), Object.keys(receipt.report.failures[0].facts));
  assert.equal(JSON.stringify(out.report), JSON.stringify(receipt.report));
});

test('an altered nested-record denial is refused: no authenticated report on stdout', () => {
  const d = dir();
  const altered = invoiceDenial();
  altered.report.failures[0].reason = 'Amended output payableCents is correct';
  altered.fingerprint = receiptFingerprint(altered);
  const file = path.join(d, 'altered.receipt.json');
  writeFileSync(file, JSON.stringify(altered));
  const r = replay(file);
  assert.equal(r.status, 1);
  assert.equal(r.stdout.includes('"report"'), false);
});

