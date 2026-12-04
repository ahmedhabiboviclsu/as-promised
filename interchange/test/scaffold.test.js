import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { scaffoldPolicy, starterBundle } from '../src/scaffold.js';
import { importMatrix } from '../src/matrix.js';
import { fixture } from './doubles.js';

const cleanEnv = () => { const e = { ...process.env }; delete e.NODE_TEST_CONTEXT; return e; };
// Scratch dirs live in the OS temp dir, outside this build, so a passing run proves the
// starter does not reach back into the project for its audit.
const scratch = () => mkdtempSync(join(tmpdir(), 'interchange-scaffold-'));
const runStarter = (dir) => spawnSync(process.execPath, ['--test', 'policy.test.js'], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
const withScratch = (fn) => () => { const root = scratch(); try { return fn(root); } finally { rmSync(root, { recursive: true, force: true }); } };

test('generated starter bundles the canonical audit and passes its own tests', withScratch((root) => {
  const dir = join(root, 'starter');
  const { files } = scaffoldPolicy({ dir, name: 'late-fees', inputs: { plan: ['basic', 'pro'], days: ['under_30', 'over_30'] } });
  assert.deepEqual(files.sort(), ['README.md', 'audit.mjs', 'engine.js', 'kernel.js', 'package.json', 'policy.json', 'policy.test.js']);
  assert.equal(readFileSync(join(dir, 'audit.mjs'), 'utf8'), readFileSync(new URL('../../src/audit.mjs', import.meta.url), 'utf8'));
  for (const f of readdirSync(dir).filter((f) => /\.(m?js)$/.test(f))) {
    assert.doesNotMatch(readFileSync(join(dir, f), 'utf8'), /from '\.\.\//, `${f} imports outside the starter`);
  }
  const r = runStarter(dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /pass 3/);
}));

test('starter bundle repoints only the audit import', () => {
  const b = starterBundle();
  assert.match(b['engine.js'], /from '\.\/audit\.mjs';/);
  assert.doesNotMatch(b['engine.js'], /from '\.\.\/\.\.\/src\/audit\.mjs'/);
});

test('generated tests fail when a rule drifts from its source', withScratch((root) => {
  const dir = join(root, 's');
  scaffoldPolicy({ dir, name: 'p', inputs: { a: ['x'] } });
  const doc = JSON.parse(readFileSync(join(dir, 'policy.json'), 'utf8'));
  doc.book.rules[0].source = 'edited without updating the source document';
  writeFileSync(join(dir, 'policy.json'), JSON.stringify(doc));
  assert.notEqual(runStarter(dir).status, 0);
}));

test('starter from an imported CSV with a gap fails loudly instead of passing a silent no-match', withScratch((root) => {
  const imp = importMatrix('a\\b,x,y,source\n1,ok,ok,Row one.\n2,ok,,Row two.\n', { name: 'gappy' });
  assert.equal(imp.ok, true);
  const dir = join(root, 'g');
  scaffoldPolicy({ dir, document: imp.document });
  const r = runStarter(dir);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /no decision for \{"a":"2","b":"y"\}/);
}));

test('starter from the PNG CSV passes, and a then.set derived book passes with the canonical audit', withScratch((root) => {
  const png = importMatrix(readFileSync(new URL('../fixtures/png-1.0-ihdr.csv', import.meta.url), 'utf8'), { name: 'png-ihdr' });
  scaffoldPolicy({ dir: join(root, 'png'), document: png.document });
  const r1 = runStarter(join(root, 'png'));
  assert.equal(r1.status, 0, r1.stdout);
  scaffoldPolicy({ dir: join(root, 'derived'), document: JSON.parse(fixture('derived-base.json')) });
  const r2 = runStarter(join(root, 'derived'));
  assert.equal(r2.status, 0, r2.stdout);
}));

test('starter above the expansion limit reports the coverage test as skipped and still checks promises', withScratch((root) => {
  const inputs = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`f${i}`, ['no', 'yes']]));
  const dir = join(root, 'wide');
  scaffoldPolicy({ dir, name: 'wide', inputs });
  const r = runStarter(dir);
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /skipped 1/);
  assert.match(r.stdout, /1048576 combinations, above the limit of 20000/);
  assert.match(r.stdout, /pass 2/);
  const doc = JSON.parse(readFileSync(join(dir, 'policy.json'), 'utf8'));
  doc.book.precedents[0].facts.f0 = 'maybe'; // a promise the audit cannot decide must still fail
  writeFileSync(join(dir, 'policy.json'), JSON.stringify(doc));
  assert.notEqual(runStarter(dir).status, 0);
}));

test('refuses bad names, bad axes, invalid documents and non-empty directories', withScratch((root) => {
  assert.throws(() => scaffoldPolicy({ dir: join(root, 'a'), name: 'Bad Name', inputs: { a: ['x'] } }), /name/);
  assert.throws(() => scaffoldPolicy({ dir: join(root, 'a'), name: 'ok', inputs: {} }), /axis/);
  assert.throws(() => scaffoldPolicy({ dir: join(root, 'a'), name: 'ok', inputs: { a: ['x', 'x'] } }), /unique/);
  const bad = JSON.parse(fixture('derived-base.json'));
  bad.book.rules[0].then = { set: { tier: 'gold' }, decide: 'x' };
  assert.throws(() => scaffoldPolicy({ dir: join(root, 'a'), document: bad }), /invalid/);
  writeFileSync(join(root, 'file.txt'), 'x');
  assert.throws(() => scaffoldPolicy({ dir: root, name: 'ok', inputs: { a: ['x'] } }), /non-empty/);
}));
