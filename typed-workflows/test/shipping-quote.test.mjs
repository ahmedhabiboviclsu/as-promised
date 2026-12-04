// Normal shipping quote (built-in library:shipping-quote), exercised through the command router and the CLI.
// Rates and clause wording come from the policy itself, so the expected values below are the policy's own
// values: domestic base rate 8.00 USD (2025 card), 50% express surcharge, free domestic orders of 100.00 USD or more.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runCommand } from '../src/router.js';

const io = { now: () => '2025-03-01T00:00:00.000Z' };
const CLI = fileURLToPath(new URL('../bin/typed-workflows.mjs', import.meta.url));
const POLICY = 'library:shipping-quote';

const settled = { zone: 'domestic', subtotal: '50.00 USD', express: false, asOf: '2025-03-01' };

test('domestic alone leaves the fee open and asks for the subtotal', async () => {
  const out = await runCommand({ command: 'consult', policy: POLICY, facts: { zone: 'domestic' } }, io);
  assert.equal(out.ok, true);
  assert.equal(out.exitCode, 0);
  const r = out.result;
  assert.equal(r.status, 'question');
  assert.equal(r.outputs.shippingFee.status, 'open');
  assert.equal(r.outputs.shippingFee.display, null);
  assert.ok(r.outputs.shippingFee.needed.includes('subtotal'));
  assert.equal(r.question.fact, 'subtotal');
  assert.equal(r.question.forOutput, 'shippingFee');
  assert.ok(r.question.alsoNeededBy.includes('shipsFree'));
});

test('the CLI asks the same question for domestic alone', () => {
  const run = spawnSync(process.execPath, [CLI, 'consult', '--policy', POLICY, '--set', 'zone=domestic'], { encoding: 'utf8', windowsHide: true });
  assert.equal(run.status, 0, run.stderr);
  const body = JSON.parse(run.stdout);
  assert.equal(body.status, 'question');
  assert.equal(body.question.fact, 'subtotal');
});

test('fully specified domestic order settles every output with its source', async () => {
  const out = await runCommand({ command: 'consult', policy: POLICY, facts: settled }, io);
  assert.equal(out.exitCode, 0);
  const r = out.result;
  assert.equal(r.status, 'answered');
  assert.deepEqual(r.unknownFacts, []);
  assert.equal(r.outputs.shippingFee.status, 'determined');
  assert.equal(r.outputs.shippingFee.display, '8.00 USD');
  assert.equal(r.outputs.shipsFree.display, 'false');
  assert.equal(r.outputs.deliveryDays.display, '3');
  for (const id of ['shippingFee', 'shipsFree', 'deliveryDays']) {
    assert.ok(r.outputs[id].sources.length > 0, `${id} has a source`);
    assert.ok(r.outputs[id].sources.every((s) => s.source), `${id} cites a source document`);
  }
});

test('a domestic order over the threshold ships free and cites the free-shipping clause', async () => {
  const out = await runCommand({ command: 'consult', policy: POLICY, facts: { ...settled, subtotal: '120.00 USD' } }, io);
  assert.equal(out.result.outputs.shippingFee.display, '0.00 USD');
  assert.equal(out.result.outputs.shipsFree.display, 'true');
  assert.equal(out.result.outputs.shippingFee.sources[0].id, 'free-shipping');
  assert.equal(out.result.outputs.shippingFee.sources[0].source, 'Shipping Terms 2.5');
});

test('a sealed non-free domestic case verifies, and edited evidence is refused', async () => {
  const sealed = await runCommand({ command: 'case-seal', policy: POLICY, facts: settled, id: 'std-domestic', expected: { shippingFee: '8.00 USD' }, approvedBy: 'Owner' }, io);
  assert.equal(sealed.ok, true, JSON.stringify(sealed.error));
  assert.equal(sealed.result.outputs.shippingFee.display, '8.00 USD');

  const replay = await runCommand({ command: 'case-replay', case: sealed.result }, io);
  assert.equal(replay.exitCode, 0);
  assert.equal(replay.result.verification.ok, true);
  assert.equal(replay.result.replay.verdict, 'unchanged');

  const tampered = JSON.parse(JSON.stringify(sealed.result).replace('8.00 USD', '9.00 USD'));
  const refused = await runCommand({ command: 'case-replay', case: tampered }, io);
  assert.equal(refused.exitCode, 3);
  assert.equal(refused.result.verification.ok, false);
  assert.equal(refused.result.verification.checks.hash.ok, false);
  assert.equal(refused.result.verification.checks.recompute.ok, false);
});
