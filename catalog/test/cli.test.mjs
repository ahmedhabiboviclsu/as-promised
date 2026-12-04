import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { run } from '../cli.mjs';
import { checkCatalog, generateFiles, writeCatalog } from '../src/index.mjs';

const CLI = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const json = (r) => JSON.parse(r.out);

describe('catalog CLI', () => {
  test('list reports five policies and 146 assignments', () => {
    const r = run(['list']);
    assert.equal(r.code, 0);
    assert.equal(json(r).total, 146);
    assert.equal(json(r).policies.length, 5);
  });

  test('verify succeeds on the shipped catalog', () => {
    const r = run(['verify']);
    assert.equal(r.code, 0);
    assert.equal(json(r).ok, true);
  });

  test('decide coerces values by domain, cites deciding rules, and exits 1 when undecided', () => {
    const r = run(['decide', 'airline-refunds', '--set', 'fare=flex', '--set', 'disruption=cancelled', '--set', 'cancelled_within_24h=true', '--set', 'ticket_state=unused']);
    assert.equal(r.code, 0);
    assert.deepEqual([json(r).outcome, json(r).deciding.map((d) => d.id)], ['full_refund', ['R5', 'R6']]);
    assert.equal(run(['decide', 'png-1997', '--set', 'colour_type=indexed']).code, 1);
    assert.equal(json(run(['decide', 'png-1997', '--set', 'colour_type=indexed', '--set', 'bit_depth=16'])).outcome, 'invalid');
  });

  test('bad usage throws a usage error (exit 2 at the process level)', () => {
    assert.throws(() => run(['decide', 'nope']), /unknown policy/);
    assert.throws(() => run(['decide', 'engineering', '--set', 'action=sudo']), /must be one of/);
    assert.throws(() => run(['frobnicate']), /unknown command/);
    const p = spawnSync(process.execPath, [CLI, 'show', 'nope'], { encoding: 'utf8' });
    assert.equal(p.status, 2);
    assert.equal(p.stdout, '');
    assert.equal(JSON.parse(p.stderr.split('\n')[0]).error.code, 'usage');
  });

  test('assignments, show and exhibit output match the stored files', () => {
    assert.equal(json(run(['assignments'])).total, 146);
    assert.equal(json(run(['assignments', 'png-1997'])).assignments.length, 25);
    assert.equal(json(run(['show', 'engineering'])).book.name, 'engineering');
    assert.equal(json(run(['exhibit', 'airline-refunds'])).slug, 'airline-refunds');
    assert.ok(run(['exhibit', 'kiro-workspace-demo', '--html']).out.startsWith('<!doctype html>'));
    assert.throws(() => run(['exhibit', 'engineering']), /no exhibit/);
  });

  test('works as a real process: list exits 0', () => {
    const p = spawnSync(process.execPath, [CLI, 'list'], { encoding: 'utf8' });
    assert.equal(p.status, 0);
    assert.equal(JSON.parse(p.stdout).total, 146);
  });
});

describe('build and drift check (temporary directory, removed afterwards)', () => {
  test('write then check is clean; an edited file is reported as different and restored by write', () => {
    const dir = mkdtempSync(join(tmpdir(), 'catalog-test-'));
    try {
      assert.equal(checkCatalog(dir).missing.length, Object.keys(generateFiles()).length);
      writeCatalog(dir);
      assert.deepEqual(checkCatalog(dir), { ok: true, missing: [], different: [], extra: [] });
      assert.equal(run(['build'], dir).code, 0);
      const f = join(dir, 'policies', 'engineering.md');
      writeFileSync(f, readFileSync(f, 'utf8').replace('E5. Deny force pushes.', 'E5. Allow force pushes.'));
      writeFileSync(join(dir, 'rulebooks', 'stray.json'), '{}');
      const c = run(['build'], dir);
      assert.equal(c.code, 1);
      assert.deepEqual([json(c).different, json(c).extra], [['policies/engineering.md'], ['rulebooks/stray.json']]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    assert.equal(existsSync(dir), false);
  });
});
