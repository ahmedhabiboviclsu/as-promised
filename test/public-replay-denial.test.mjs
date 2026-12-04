// typed-replay on saved public reviews, through the real root process. A genuine denial answers with exactly its verified
// fingerprint and its stored report, exit 1, and the saved file is left byte for byte as it was. An approval exits 0 with its public envelope. An explicit diagnostics request also returns the native report. Altered and malformed files are refused on their own channels.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildOwnerWorkspace, blankOwnerForm } from '../public-calculation/owner-form.mjs';
import { sealWorkspace } from '../typed/public-author.mjs';
import { receiptFingerprint, sealTypedReview } from '../typed/public-review.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = path.join(ROOT, 'bin', 'public-entry.mjs');
const made = [];
const dir = () => { const d = mkdtempSync(path.join(tmpdir(), 'replay-denial-')); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const replay = (file, ...options) => {
  const r = spawnSync(process.execPath, [ENTRY, 'typed-replay', file, ...options], { cwd: ROOT, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};

// folio: an owner-built OMR payment whose protected Visitor expects a wrong amount (a genuine denial)
const folio = (visitorExpected) => {
  const form = {
    ...blankOwnerForm(),
    policyName: 'Folio payment', outputName: 'Payment', moneyName: 'Fee', currency: 'OMR', rounding: 'half_up', increment: 'minor',
    categoryName: 'Client', options: ['Member', 'Visitor'], partName: 'Used', wholeName: 'Booked', unit: 'units',
    currentSource: 'Terms 1: the payment is capped at 7.355 OMR.', proposedSource: 'Terms 2: members are paid pro rata.',
    scopeAll: false, scope: 'Member', currentTerm: 'cap', currentAmount: '7.355', proposedTerm: 'proportion',
    cases: [
      { kind: 'changed', name: '', category: 'Member', money: '19.237', part: '1', whole: '2', expected: '9.619' },
      { kind: 'protected', name: '', category: 'Visitor', money: '19.237', part: '1', whole: '2', expected: visitorExpected },
    ],
  };
  return sealWorkspace(buildOwnerWorkspace(form).workspace);
};

// invoice: the shipped invoice-payment policies, with the first expectation moved by one unit (a genuine denial)
const invoice = (bump) => {
  const ex = JSON.parse(readFileSync(path.join(ROOT, 'calculation-policies', 'invoice-payment.review.json'), 'utf8'));
  const profile = structuredClone(ex.profile);
  if (bump) {
    const c = profile.cases.find((x) => x.expected && Object.keys(x.expected).length);
    const k = Object.keys(c.expected)[0];
    c.expected[k] = c.expected[k] + 1;
  }
  // the review file names its baseline policy by file; both policies are the shipped ones
  const before = JSON.parse(readFileSync(path.join(ROOT, ex.before.file), 'utf8'));
  return sealTypedReview(before, ex.after, profile);
};

describe('a genuine denial replays verbatim', () => {
  for (const [name, make] of [['folio', () => folio('11.337')], ['invoice', () => invoice(true)]]) {
    test(`${name}: the envelope is exactly verified, fingerprint and the stored report; exit 1; the saved file is unchanged`, () => {
      const d = dir();
      const file = path.join(d, `${name}.receipt.json`);
      const receipt = make();
      assert.equal(receipt.report.passed, false, `${name} is a denial`);
      writeFileSync(file, JSON.stringify(receipt, null, 2));
      const before = readFileSync(file);
      const r = replay(file);
      assert.equal(r.status, 1);
      const out = JSON.parse(r.stdout);
      assert.deepEqual(Object.keys(out).sort(), ['fingerprint', 'report', 'verified']);
      assert.equal(out.verified, true);
      assert.equal(out.fingerprint, receipt.fingerprint);
      assert.deepEqual(out.report, receipt.report, 'the stored report, as it was sealed');
      assert.deepEqual(readFileSync(file), before, 'the saved file is not rewritten');
    });
  }
});

test('an approval exits 0 and supplies native diagnostics on request', () => {
  const d = dir();
  const file = path.join(d, 'approved.receipt.json');
  writeFileSync(file, JSON.stringify(folio('7.355')));
  const r = replay(file);
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.verified, true);
  assert.deepEqual(Object.keys(out).sort(), ['fingerprint', 'report', 'verified']);
  assert.equal(out.report.passed, true);
  const details = replay(file, '--diagnostics');
  assert.equal(details.status, 0, details.stderr);
  const { native, ...same } = JSON.parse(details.stdout);
  assert.ok(native, 'diagnostics includes the native review');
  assert.deepEqual(same, out);
});

test('an altered denial is refused with no authenticated report; malformed input is a usage error', () => {
  const d = dir();
  const receipt = folio('11.337');
  const altered = structuredClone(receipt);
  altered.report.failures[0].reason = 'Amended output Payment is correct';
  altered.fingerprint = receiptFingerprint(altered);
  const file = path.join(d, 'altered.receipt.json');
  writeFileSync(file, JSON.stringify(altered));
  const refused = replay(file);
  assert.equal(refused.status, 1);
  assert.equal(refused.stdout.includes('"report"'), false, 'no authenticated report');
  assert.notEqual(refused.stderr, '');
  const broken = path.join(d, 'broken.json');
  writeFileSync(broken, '{not json');
  const malformed = replay(broken);
  assert.equal(malformed.stdout, '', 'malformed input prints nothing to stdout');
  assert.notEqual(malformed.status, 0);
});



