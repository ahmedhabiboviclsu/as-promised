import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitRevisionSource, fixtureRevisionSource, GIT_READ_COMMANDS } from '../src/sources.mjs';
import { directoryRevisionSource, openRevision } from '../src/open.mjs';
import { PROFILES, subjectsOf } from '../src/profiles.mjs';
import { MODULE, tmp, writeTree } from './helpers.mjs';

const SHA = 'a'.repeat(40);
const BLOB = 'b'.repeat(40);

test('git source only runs read commands, and accepts a tree id when the repository has no commits', async () => {
  const calls = [];
  const exec = (args) => {
    calls.push(args[0]);
    if (args[0] === 'rev-parse') { if (args.at(-1).endsWith('^{commit}')) throw new Error('not a commit'); return `${SHA}\n`; }
    if (args[0] === 'ls-tree') return `100644 blob ${BLOB}\trulebooks/a.json\u0000120000 blob ${BLOB}\tlink\u0000160000 commit ${BLOB}\tsub\u0000`;
    if (args[0] === 'cat-file' && args[1] === '-s') return '2\n';
    if (args[0] === 'cat-file') return '{}';
    throw new Error(`unexpected ${args[0]}`);
  };
  const src = gitRevisionSource({ commit: SHA, exec });
  assert.deepEqual(await src.resolve(), { status: 'ok', commit: SHA });
  assert.deepEqual((await src.list()).entries, [{ path: 'rulebooks/a.json', id: BLOB }]);
  assert.deepEqual(await src.read('rulebooks/a.json'), { status: 'ok', text: '{}', id: BLOB });
  assert.equal((await src.read('link')).status, 'missing');
  assert.ok(calls.every((c) => GIT_READ_COMMANDS.includes(c)), calls.join());
  assert.equal((await gitRevisionSource({ commit: 'main', exec }).resolve()).status, 'unavailable');
  assert.equal((await gitRevisionSource({ commit: SHA, exec: () => { throw new Error('nope'); } }).resolve()).status, 'unavailable');
});

test('a folder source lists regular files only, never enters .git, and cannot be written through', async () => {
  const t = tmp();
  try {
    writeTree(t.dir, { 'a/b.json': '{}', '.git/config': 'x', 'node_modules/x/y.json': '{}', 'top.md': '# t\n' });
    try { symlinkSync(join(t.dir, 'top.md'), join(t.dir, 'link.md')); } catch { /* symlinks may need privileges on Windows */ }
    writeFileSync(join(t.dir, 'bad.bin'), Buffer.from([0xff, 0xfe, 0xfd]));
    const src = directoryRevisionSource({ dir: t.dir, label: 'tree' });
    assert.equal((await src.resolve()).status, 'ok');
    const paths = (await src.list()).entries.map((e) => e.path);
    assert.deepEqual(paths.filter((p) => p !== 'link.md'), ['a/b.json', 'bad.bin', 'top.md']);
    assert.equal((await src.read('a/b.json')).text, '{}');
    assert.equal((await src.read('bad.bin')).status, 'unavailable');
    assert.equal((await src.read('.git/config')).status, 'missing');
    assert.equal((await src.read('../x')).status, 'unavailable');
    assert.equal(Object.hasOwn(src, 'write'), false);
    assert.equal((await openRevision(join(t.dir, 'nope')).resolve()).status, 'unavailable');
    assert.equal((await openRevision('main').resolve()).status, 'unavailable');
  } finally { t.done(); }
});

test('a fixture source is immutable data', async () => {
  const files = { 'a.json': '{}' };
  const src = fixtureRevisionSource({ commit: 'c', files });
  files['a.json'] = 'changed';
  assert.equal((await src.read('a.json')).text, '{}');
  assert.equal((await src.read('b.json')).status, 'missing');
});

test('profile footprint: paths under any prefix are grouped into subjects, review files are not policies', () => {
  const r = subjectsOf(PROFILES.legacy, ['rulebooks/a.json', 'policies/a.md', 'x/calculation-policies/p.json', 'x/calculation-policies/p.review.json', 'docs/readme.md'], ['x/calculation-policies/q.review.json', 'policies/orphan.md']);
  assert.deepEqual(r.subjects.map((s) => [s.kind, s.key]), [['rulebook', 'rulebooks/a.json'], ['calculation', 'x/calculation-policies/p.json'], ['calculation', 'x/calculation-policies/q.json']]);
  assert.deepEqual(r.subjects[0].paths, { json: 'rulebooks/a.json', source: 'policies/a.md' });
  assert.deepEqual(r.subjects[2].paths, { policy: 'x/calculation-policies/q.json', review: 'x/calculation-policies/q.review.json' });
  assert.deepEqual(r.orphans, ['policies/orphan.md']);
  assert.deepEqual(subjectsOf(PROFILES.legacy, ['../x/rulebooks/a.json', '/rulebooks/b.json'], []).subjects, []);
});

test('the integration templates match the module: profile data and a read-only workflow', () => {
  const profile = JSON.parse(readFileSync(join(MODULE, '..', 'integration', 'templates', 'project-adopt-profile.json'), 'utf8'));
  const { schema, note, ...data } = profile;
  assert.equal(schema, 'project-adopt.profile/1');
  assert.deepEqual(data, PROFILES.legacy);
  const wf = readFileSync(join(MODULE, '..', 'integration', 'templates', 'project-adopt-pr-report.yml'), 'utf8');
  assert.match(wf, /^\s*pull_request:/m);
  assert.doesNotMatch(wf, /^\s*pull_request_target:/m);
  assert.match(wf, /contents: read/);
  assert.doesNotMatch(wf, /git (commit|add|push|checkout [^-])/);
  assert.match(wf, /pr-report\.mjs" "\$PROFILE" "\$BASE_SHA" "\$HEAD_SHA"/);
});
