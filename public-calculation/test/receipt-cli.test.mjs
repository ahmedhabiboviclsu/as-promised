// The review commands for a genuine denial and an altered record: status 1 with the authenticated portable report for a
// denial, status 1 with no report for an altered record, status 0 for an approval. The public entry points are run as processes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runReviewCli } from '../../typed/public-review-commands.mjs';
import { portableFailures } from '../../typed/public-review-portable.mjs';
import { receiptFingerprint } from '../../typed/public-review.mjs';
import { sealWorkspace } from '../../typed/public-author.mjs';
import { blankOwnerForm, buildOwnerWorkspace } from '../owner-form.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const omr = (visitorExpected) => ({
  ...blankOwnerForm(),
  policyName: 'OMR payment', outputName: 'Payment', moneyName: 'Fee', currency: 'OMR', rounding: 'half_up', increment: 'minor',
  categoryName: 'Client', options: ['Member', 'Visitor'], partName: 'Used', wholeName: 'Booked', unit: 'units',
  currentSource: 'Terms 1: the payment is capped at 7.355 OMR.', proposedSource: 'Terms 2: members are paid pro rata.',
  scopeAll: false, scope: 'Member', currentTerm: 'cap', currentAmount: '7.355', proposedTerm: 'proportion',
  cases: [
    { kind: 'changed', name: '', category: 'Member', money: '19.237', part: '1', whole: '2', expected: '9.619' },
    { kind: 'protected', name: '', category: 'Visitor', money: '19.237', part: '1', whole: '2', expected: visitorExpected },
  ],
});
const run = async (argv) => {
  const out = [], err = [];
  const exit = await runReviewCli(argv, { cwd: ROOT, stdout: (s) => out.push(s), stderr: (s) => err.push(s) });
  return { exit, out: out.join(''), err: err.join('') };
};

test('the portable reason texts: a promise removed or weakened has the one historical text, with its id and facts', () => {
  const facts = { member: true };
  const out = portableFailures([
    { code: 'PROMISE_REMOVED', id: 'member-charge', facts },
    { code: 'PROMISE_WEAKENED', id: 'member-charge', facts },
    { code: 'UNADJUDICATED_CHANGE', id: null, changedOutputs: ['result'], facts: { member: true } },
  ]);
  assert.deepEqual(out, [
    { id: 'member-charge', facts, reason: 'Protected precedent was removed or weakened' },
    { id: 'member-charge', facts, reason: 'Protected precedent was removed or weakened' },
    { id: null, facts: { member: true }, reason: 'Changed output result needs an explicit expected value' },
  ]);
});

test('a genuine denial: seal writes the receipt and exits 1; replay prints the stored report and exits 1; review prints portable rows and exits 1', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'receipt-cli-'));
  try {
    const { workspace } = buildOwnerWorkspace(omr('11.337'));
    const files = { before: 'before.json', after: 'after.json', profile: 'profile.json' };
    writeFileSync(path.join(dir, files.before), JSON.stringify(workspace.before));
    writeFileSync(path.join(dir, files.after), JSON.stringify(workspace.after));
    writeFileSync(path.join(dir, files.profile), JSON.stringify(workspace.profile));
    const sealed = await run(['seal', path.join(dir, files.before), path.join(dir, files.after), path.join(dir, files.profile)]);
    assert.equal(sealed.exit, 1, 'a sealed denial exits 1');
    const receipt = JSON.parse(sealed.out);
    assert.equal(receipt.report.passed, false);
    assert.deepEqual(receipt.report.failures.map((f) => f.reason), ['Amended output Payment differs from its expected value']);
    writeFileSync(path.join(dir, 'receipt.json'), JSON.stringify(receipt));
    const replayed = await run(['replay', path.join(dir, 'receipt.json')]);
    assert.equal(replayed.exit, 1, 'a verified denial exits 1');
    assert.deepEqual(JSON.parse(replayed.out).report, receipt.report, 'the authenticated report is the stored one');
    const review = await run(['review', path.join(dir, files.before), path.join(dir, files.after), path.join(dir, files.profile)]);
    assert.equal(review.exit, 1);
    assert.deepEqual(JSON.parse(review.out).failures, receipt.report.failures, 'review prints the portable rows');
    const altered = structuredClone(receipt);
    altered.report.failures[0].reason = 'Amended output Payment is correct';
    altered.fingerprint = receiptFingerprint(altered);
    writeFileSync(path.join(dir, 'altered.json'), JSON.stringify(altered));
    const refused = await run(['replay', path.join(dir, 'altered.json')]);
    assert.equal(refused.exit, 1, 'an altered record exits 1');
    assert.equal(refused.out.includes('"report"'), false, 'an altered record prints no authenticated report');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an approved review seals and replays with exit 0', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'receipt-cli-ok-'));
  try {
    const { workspace } = buildOwnerWorkspace(omr('7.355'));
    writeFileSync(path.join(dir, 'b.json'), JSON.stringify(workspace.before));
    writeFileSync(path.join(dir, 'a.json'), JSON.stringify(workspace.after));
    writeFileSync(path.join(dir, 'p.json'), JSON.stringify(workspace.profile));
    const sealed = await run(['seal', path.join(dir, 'b.json'), path.join(dir, 'a.json'), path.join(dir, 'p.json')]);
    assert.equal(sealed.exit, 0);
    writeFileSync(path.join(dir, 'r.json'), sealed.out);
    assert.equal((await run(['replay', path.join(dir, 'r.json')])).exit, 0);
    assert.deepEqual(sealWorkspace(workspace).report, JSON.parse(sealed.out).report);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the public entry points: typed-review prints the portable rows and exits 1; typed-replay prints the stored report and exits 1', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'receipt-entry-'));
  try {
    const { workspace } = buildOwnerWorkspace(omr('11.337'));
    const sealed = sealWorkspace(workspace);
    writeFileSync(path.join(dir, 'b.json'), JSON.stringify(workspace.before));
    writeFileSync(path.join(dir, 'a.json'), JSON.stringify(workspace.after));
    writeFileSync(path.join(dir, 'p.json'), JSON.stringify(workspace.profile));
    writeFileSync(path.join(dir, 'r.json'), JSON.stringify(sealed));
    const entry = path.join(ROOT, 'bin', 'public-entry.mjs');
    const review = spawnSync(process.execPath, [entry, 'typed-review', path.join(dir, 'b.json'), path.join(dir, 'a.json'), path.join(dir, 'p.json')], { encoding: 'utf8' });
    assert.equal(review.status, 1);
    assert.deepEqual(JSON.parse(review.stdout).failures, sealed.report.failures);
    const replay = spawnSync(process.execPath, [entry, 'typed-replay', path.join(dir, 'r.json')], { encoding: 'utf8' });
    assert.equal(replay.status, 1, 'a verified denial exits 1');
    assert.deepEqual(JSON.parse(replay.stdout).report, sealed.report);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
