import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { main } from '../src/cli.js';
import { fixture, memorySource } from './doubles.js';

async function cli(args, io = {}) {
  let out = '', err = '';
  const code = await main(args, { out: (s) => (out += s), err: (s) => (err += s), ...io });
  return { code, out, err };
}
const scratch = () => mkdtempSync(join(tmpdir(), 'interchange-cli-'));
const csvPath = new URL('../fixtures/png-1.0-ihdr.csv', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const A = 'a'.repeat(40), B = 'b'.repeat(40);

test('png command lists 25 decisions and the standard URL', async () => {
  const r = await cli(['png']);
  assert.equal(r.code, 0);
  assert.match(r.out, /https:\/\/www\.rfc-editor\.org\/rfc\/rfc2083/);
  assert.match(r.out, /15 allowed, 10 rejected, 25 total/);
  const j = JSON.parse((await cli(['png', '--json'])).out);
  assert.equal(j.decisions.length, 25);
});

test('matrix command imports the PNG fixture, writes the document and honors --strict', async () => {
  const d = scratch();
  try {
    const out = join(d, 'png.json');
    const r = await cli(['matrix', csvPath, '--name', 'png', '--out', out]);
    assert.equal(r.code, 0);
    assert.equal(JSON.parse(readFileSync(out, 'utf8')).book.rules.length, 25);
    assert.equal(JSON.parse(r.out).coverage.covered, 25);
    const gap = join(d, 'gap.csv');
    writeFileSync(gap, 'a\\b,x,y,source\n1,ok,,S\n');
    assert.equal((await cli(['matrix', gap, '--name', 'g'])).code, 0);
    assert.equal((await cli(['matrix', gap, '--name', 'g', '--strict'])).code, 1);
    writeFileSync(gap, 'bad\n');
    assert.equal((await cli(['matrix', gap, '--name', 'g'])).code, 1);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('scaffold command writes a starter', async () => {
  const d = scratch();
  try {
    const r = await cli(['scaffold', join(d, 'p'), '--name', 'p', '--axis', 'a=x,y', '--axis', 'b=1,2']);
    assert.equal(r.code, 0);
    assert.ok(existsSync(join(d, 'p', 'policy.test.js')));
    assert.equal((await cli(['scaffold', join(d, 'p'), '--name', 'p', '--axis', 'a=x'])).code, 1); // not empty
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('preflight and review commands map verdicts to exit codes; verify checks the digest', async () => {
  const d = scratch();
  try {
    const good = memorySource({ commit: A, files: { 'policy.json': fixture('shipping-base.json') } });
    const out = join(d, 'receipt.json');
    const pass = await cli(['preflight', '--candidate', 'c', '--attest', 'tests=ran', '--out', out], { sources: { candidate: good } });
    assert.equal(pass.code, 0);
    assert.equal((await cli(['verify', out])).code, 0);
    const doc = JSON.parse(readFileSync(out, 'utf8')); doc.verdict = 'fail';
    writeFileSync(out, JSON.stringify(doc));
    assert.equal((await cli(['verify', out])).code, 1);

    const sources = { base: good, candidate: memorySource({ commit: B, files: { 'policy.json': fixture('shipping-candidate.json') } }) };
    const rv = await cli(['review', '--base', 'b', '--candidate', 'c'], { sources });
    assert.equal(rv.code, 1);
    assert.equal(JSON.parse(rv.out).review.baselineExpectations.length, 2);
    const gone = await cli(['review', '--base', 'b', '--candidate', 'c'], { sources: { base: good, candidate: memorySource({ commit: B, unavailable: 'down' }) } });
    assert.equal(gone.code, 3);
    const inc = await cli(['preflight', '--candidate', 'c'], { sources: { candidate: memorySource({ commit: A, unavailable: 'down' }) } });
    assert.equal(inc.code, 3);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('matrix --starter writes a starter for the imported CSV; --max caps review expansion', async () => {
  const d = scratch();
  try {
    const r = await cli(['matrix', csvPath, '--name', 'png-ihdr', '--starter', join(d, 'png')]);
    assert.equal(r.code, 0);
    assert.ok(existsSync(join(d, 'png', 'audit.mjs')));
    const sources = { base: memorySource({ commit: A, files: { 'policy.json': fixture('derived-base.json') } }), candidate: memorySource({ commit: B, files: { 'policy.json': fixture('derived-broken.json') } }) };
    const rv = await cli(['review', '--base', 'b', '--candidate', 'c', '--max', '2'], { sources });
    assert.equal(rv.code, 1);
    const j = JSON.parse(rv.out);
    assert.equal(j.review.expansion.expanded, false);
    assert.deepEqual(j.review.baselineExpectations[0].candidate.citations[0].id, 'B1');
    assert.equal((await cli(['review', '--base', 'b', '--candidate', 'c', '--max', '0'], { sources })).code, 2);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('usage errors exit 2', async () => {
  for (const args of [[], ['nope'], ['matrix'], ['preflight'], ['review', '--base', 'x'], ['png', '--bogus']]) {
    assert.equal((await cli(args)).code, 2, args.join(' '));
  }
});

test('bin script runs as a real process', () => {
  const bin = new URL('../bin/interchange.js', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [bin, 'png'], { encoding: 'utf8', env });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /25 total/);
});
