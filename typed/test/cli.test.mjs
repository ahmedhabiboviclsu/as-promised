import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { main } from '../cli.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = join(HERE, '..', 'fixtures');
const CLI = join(HERE, '..', 'cli.mjs');
let dir;
before(() => { dir = mkdtempSync(join(tmpdir(), 'typed-cli-')); });
after(() => { rmSync(dir, { recursive: true, force: true }); });

async function run(args, stdin) {
  let out = '', err = '';
  const code = await main(args, { stdout: (s) => { out += s; }, stderr: (s) => { err += s; }, stdin: stdin === undefined ? undefined : Readable.from([stdin]), cwd: dir });
  return { code, out, err };
}
const write = (name, text) => { const p = join(dir, name); writeFileSync(p, text); return p; };
const returnsCase = JSON.parse(readFileSync(join(FIX, 'returns.cases.json'), 'utf8'))[0];
const policyPath = join(FIX, 'returns.policy.json');

test('typed-eval prints outputs, deciding and trace', async () => {
  const inputs = write('in.json', JSON.stringify(returnsCase.inputs));
  const r = await run([policyPath, inputs]);
  assert.equal(r.code, 0);
  const j = JSON.parse(r.out);
  assert.deepEqual(j.outputs, returnsCase.expect.outputs);
  assert.deepEqual(j.deciding, returnsCase.expect.deciding);
  assert.ok(Array.isArray(j.trace) && j.trace[0].id);
});

test('--evidence result and --outputs narrow the report', async () => {
  const inputs = write('in.json', JSON.stringify(returnsCase.inputs));
  const r = await run([policyPath, inputs, '--evidence', 'result', '--outputs', 'deadline', '--compact']);
  assert.equal(r.code, 0);
  const j = JSON.parse(r.out);
  assert.deepEqual(Object.keys(j.outputs), ['deadline']);
  assert.equal('trace' in j, false);
  assert.equal(r.out.trim().split('\n').length, 1);
});

test('inputs can come from stdin', async () => {
  const r = await run([policyPath, '-', '--evidence', 'deciding'], JSON.stringify(returnsCase.inputs));
  assert.equal(r.code, 0);
  assert.equal(JSON.parse(r.out).outputs.eligible, true);
});

test('errors are JSON on stderr with exit code 2', async () => {
  const cases = [
    [[], 'USAGE'],
    [[policyPath], 'USAGE'],
    [[policyPath, 'missing.json'], 'USAGE'],
    [[policyPath, write('a.json', '{}'), '--bogus'], 'USAGE'],
    [[policyPath, write('b.json', '{}'), '--evidence', 'x'], 'USAGE'],
    [[policyPath, write('c.json', '{not json')], 'BAD_JSON'],
    [[policyPath, write('d.json', '{}')], 'BAD_INPUT'],
    [[write('e.json', '{"format":"other"}'), write('f.json', '{}')], 'BAD_POLICY'],
    [[policyPath, write('g.json', JSON.stringify(returnsCase.inputs)), '--outputs', 'nope'], 'UNKNOWN_OUTPUT'],
  ];
  for (const [args, code] of cases) {
    const r = await run(args);
    assert.equal(r.code, 2, args.join(' '));
    assert.equal(r.out, '');
    assert.equal(JSON.parse(r.err).error.code, code, args.join(' '));
  }
});

test('dollar amounts in a money input fail the command', async () => {
  const bad = structuredClone(returnsCase.inputs);
  bad.price = { minor: 99.5, currency: 'USD' };
  const r = await run([policyPath, write('h.json', JSON.stringify(bad))]);
  assert.equal(r.code, 2);
  assert.match(JSON.parse(r.err).error.message, /dollars|minor/);
});

test('runs as a real process with --help and a policy', () => {
  const help = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /typed-eval/);
  const inputs = write('p.json', JSON.stringify(returnsCase.inputs));
  const r = spawnSync(process.execPath, [CLI, policyPath, inputs, '--evidence', 'result'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout).outputs.deadline, '2024-08-08');
});

test('a public loom-typed-1 policy that the native reader refuses runs on the public runtime, with the root typed-eval report', async () => {
  const policy = join(HERE, '..', '..', 'calculation-policies', 'invoice-payment.json');
  const facts = write('empty-invoice.json', JSON.stringify({ lines: [] }));
  const r = await run([policy, facts, '--evidence', 'deciding', '--compact']);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(JSON.parse(r.out), {
    outputs: { hasHardware: false, payableCents: 0, serviceCount: 0 },
    deciding: { hasHardware: 'I3', payableCents: 'I4', serviceCount: 'I2' },
  });
  const bad = write('bad-facts.json', JSON.stringify({ lines: 'nope' }));
  const refused = await run([policy, bad]);
  assert.equal(refused.code, 2);
  assert.ok(JSON.parse(refused.err).error.code, refused.err);
});