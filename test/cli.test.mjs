import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/promise-audit.mjs', import.meta.url));
const sample = (n) => fileURLToPath(new URL(`../samples/${n}`, import.meta.url));
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

test('CLI prints a report for the sample files, exits 0, leaves inputs unchanged', () => {
  const before = [readFileSync(sample('previous.review.json')), readFileSync(sample('later.policy.json'))];
  const r = run(sample('previous.review.json'), sample('later.policy.json'));
  assert.equal(r.status, 0, r.stderr);
  const report = JSON.parse(r.stdout);
  assert.equal(report.cases.length, 4);
  assert.equal(report.cases.find((c) => c.id === 'scope-1').status, 'reversed');
  assert.deepEqual(before, [readFileSync(sample('previous.review.json')), readFileSync(sample('later.policy.json'))]);
});

test('CLI exits 2 with a diagnostic and empty stdout on invalid input', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pa-'));
  try {
    const broken = join(dir, 'broken.json');
    writeFileSync(broken, '{nope');
    for (const args of [
      [broken, sample('later.policy.json')],
      [sample('previous.review.json'), broken],
      [sample('previous.review.json'), join(dir, 'absent.json')],
      [sample('later.policy.json'), sample('later.policy.json')],
      [sample('previous.review.json')],
    ]) {
      const r = run(...args);
      assert.equal(r.status, 2, args.join(' '));
      assert.equal(r.stdout, '');
      assert.match(r.stderr, /\S/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
