// Checked decision path vs. companion policy source: a drifted clause must stop decide, explain
// and consult, valid edits must show up on the next call, and an unmodified file keeps the cache warm.
import test from 'node:test';
import assert from 'node:assert/strict';
import { statSync, utimesSync, writeFileSync, unlinkSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { sealBook } from '../src/book.mjs';
import { decideBook, explainBook, consultBook, checkBook, driftBook, listBooks, selectBook, prepareCandidate } from '../src/workspace.mjs';
import { readBookText } from '../src/book.mjs';
import { withTmp, layout, newWs, write, read, md, clone, bin, init, callMsg } from './helpers.mjs';

const door = () => ({
  name: 'door',
  inputs: { badge: ['yes', 'no'] },
  derived: {},
  rules: [
    { id: 'D1', source: 'A visitor without a badge denies entry.', when: {}, then: { decide: 'deny' }, overrides: [], status: 'approved' },
    { id: 'D2', source: 'A visitor with a badge allows entry.', when: { badge: 'yes' }, then: { decide: 'allow' }, overrides: ['D1'], status: 'approved' },
    { id: 'D3', source: 'Draft: nobody is let in.', when: {}, then: { decide: 'deny' }, overrides: [], status: 'draft' },
  ],
  precedents: [{ id: 'no-badge', facts: { badge: 'no' }, expected: 'deny' }],
});

/** Overwrite a file and put its modification time back, so only the bytes differ. */
function editKeepingStat(file, text) {
  const st = statSync(file);
  writeFileSync(file, text);
  utimesSync(file, st.atime, st.mtime);
  assert.equal(statSync(file).size, st.size, 'the edit must keep the size');
  // utimes takes a JS number, which can round the stored time by one millisecond.
  assert.ok(Math.abs(statSync(file).mtimeMs - st.mtimeMs) <= 1, 'the edit must keep the mtime');
}

const refused = (fn) => assert.throws(fn, (e) => e.code === 'source-drift' && Array.isArray(e.details.findings) && typeof e.details.findings[0].rule === 'string');

test('same-size, same-mtime source edit: decide, explain and consult refuse; restoring recovers', () => withTmp((dir) => {
  layout(dir, { door: door() });
  const ws = newWs(dir);
  const src = path.join(dir, 'policies', 'door.md');
  const original = read(src);
  assert.equal(decideBook(ws, 'door', { badge: 'no' }).outcome, 'deny');
  editKeepingStat(src, original.replace('denies', 'allows'));
  assert.equal(driftBook(ws, 'door').status, 'drifted');
  refused(() => decideBook(ws, 'door', { badge: 'no' }));
  refused(() => explainBook(ws, 'door', { badge: 'no' }));
  refused(() => consultBook(ws, 'door', {}));
  const err = (() => { try { decideBook(ws, 'door', { badge: 'no' }); } catch (e) { return e; } })();
  assert.equal(err.details.findings[0].code, 'source-drift');
  assert.equal(err.details.findings[0].documentSource, 'A visitor without a badge allows entry.');
  // Audit tools still work on the drifted book.
  assert.equal(checkBook(ws, 'door').ok, false);
  editKeepingStat(src, original);
  assert.equal(decideBook(ws, 'door', { badge: 'no' }).outcome, 'deny');
  assert.equal(explainBook(ws, 'door', { badge: 'no' }).kind, 'decision');
}));

test('a valid owner edit to both files is used on the very next call', () => withTmp((dir) => {
  layout(dir, { door: door() });
  const ws = newWs(dir);
  assert.equal(decideBook(ws, 'door', { badge: 'no' }).outcome, 'deny');
  const next = clone(door());
  next.rules[0].source = 'A visitor without a badge is turned away.';
  next.rules[0].then = { decide: 'turn_away' };
  next.precedents[0].expected = 'turn_away';
  write(path.join(dir, 'policies', 'door.md'), md(next));
  refused(() => decideBook(ws, 'door', { badge: 'no' })); // source edited first: book is behind
  write(path.join(dir, 'rulebooks', 'door.json'), `${JSON.stringify(sealBook(next), null, 2)}\n`);
  const r = decideBook(ws, 'door', { badge: 'no' });
  assert.equal(r.outcome, 'turn_away');
  assert.equal(r.trace[0].source, 'A visitor without a badge is turned away.');
}));

test('owner edits only the approved clause text in the book and the source stays: refused; orphan and draft edits are not', () => withTmp((dir) => {
  layout(dir, { door: door() });
  const ws = newWs(dir);
  const src = path.join(dir, 'policies', 'door.md');
  // Drift in a draft rule does not affect any answer.
  write(src, read(src).replace('nobody is let in', 'everybody is let in'));
  assert.equal(decideBook(ws, 'door', { badge: 'yes' }).outcome, 'allow');
  // An unlabeled extra paragraph is only a warning.
  write(src, `${md(door())}\nZ9. Something extra.\n`);
  assert.equal(decideBook(ws, 'door', { badge: 'yes' }).outcome, 'allow');
  // A missing approved clause refuses.
  write(src, '# door\n\nD2. A visitor with a badge allows entry.\n');
  assert.throws(() => decideBook(ws, 'door', { badge: 'yes' }), (e) => e.code === 'source-drift' && e.details.findings[0].code === 'source-missing');
}));

test('no companion source: checked-only policy decides; a companion removed from a policies directory that exists, or lost with it, refuses in this session', () => withTmp((dir) => {
  layout(dir, { door: door() }, { sources: false });
  rmSync(path.join(dir, 'policies'), { recursive: true, force: true }); // checked-only: no policies directory at all
  const ws = newWs(dir);
  assert.equal(driftBook(ws, 'door').status, 'absent');
  assert.equal(decideBook(ws, 'door', { badge: 'no' }).outcome, 'deny');
  assert.equal(explainBook(ws, 'door', { badge: 'yes' }).outcome, 'allow');
  assert.equal(consultBook(ws, 'door', { badge: 'yes' }).status, 'decided');
  const src = path.join(dir, 'policies', 'door.md');
  write(src, md(door()).replace('denies', 'allows'));
  refused(() => decideBook(ws, 'door', { badge: 'no' })); // a companion appearing is seen at once
  unlinkSync(src); // the policies directory still exists, so the missing companion refuses
  assert.throws(() => decideBook(ws, 'door', { badge: 'no' }), (e) => e.code === 'source-drift' && e.details.findings[0].code === 'source-missing');
  rmSync(path.join(dir, 'policies'), { recursive: true, force: true }); // and so does losing the directory this session read
  assert.throws(() => decideBook(ws, 'door', { badge: 'no' }), (e) => e.code === 'source-drift' && e.details.findings[0].code === 'source-missing');
  assert.equal(decideBook(newWs(dir), 'door', { badge: 'no' }).outcome, 'deny', 'a new session never read the directory: checked-only');
  write(src, md(door())); // the directory and its companion are restored: this session answers again
  assert.equal(decideBook(ws, 'door', { badge: 'no' }).outcome, 'deny');
}));

test('native forms keep their optional source: another book\'s Markdown in policies does not refuse them, a checked document still is', () => withTmp((dir) => {
  const ws = () => newWs(dir);
  const other = '# other\n\nO1. Something unrelated.\n';
  for (const [form, body] of [
    ['book', { book: door() }], // { book } with its documented optional source
    ['raw', door()],
    ['book-source', { book: door(), source: md(door()) }], // its own correct Markdown travels with it
  ]) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(path.join(dir, 'rulebooks'), { recursive: true });
    mkdirSync(path.join(dir, 'policies'), { recursive: true });
    write(path.join(dir, 'rulebooks', 'door.json'), `${JSON.stringify(body, null, 2)}\n`);
    write(path.join(dir, 'policies', 'other.md'), other); // the only file in policies belongs to another book
    assert.equal(decideBook(ws(), 'door', { badge: 'no' }).outcome, 'deny', `${form} with unrelated policies`);
    assert.equal(explainBook(ws(), 'door', { badge: 'yes' }).outcome, 'allow', form);
    assert.equal(consultBook(ws(), 'door', { badge: 'yes' }).status, 'decided', form);
    rmSync(path.join(dir, 'policies'), { recursive: true });
    assert.equal(decideBook(ws(), 'door', { badge: 'no' }).outcome, 'deny', `${form} with no policies directory`);
  }
  // The historical checked document keeps its required companion.
  rmSync(dir, { recursive: true, force: true });
  layout(dir, { door: door() });
  rmSync(path.join(dir, 'policies', 'door.md'));
  write(path.join(dir, 'policies', 'other.md'), other);
  assert.throws(() => decideBook(ws(), 'door', { badge: 'no' }), (e) => e.code === 'source-drift' && e.details.findings[0].code === 'source-missing');
}));

test('a native book whose own companion this session read and then lost is refused; restoring it answers again', () => withTmp((dir) => {
  mkdirSync(path.join(dir, 'rulebooks'), { recursive: true });
  mkdirSync(path.join(dir, 'policies'), { recursive: true });
  write(path.join(dir, 'rulebooks', 'door.json'), `${JSON.stringify({ book: door() }, null, 2)}\n`);
  const src = path.join(dir, 'policies', 'door.md');
  write(src, md(door()));
  const ws = newWs(dir);
  assert.equal(decideBook(ws, 'door', { badge: 'no' }).outcome, 'deny');
  unlinkSync(src);
  assert.throws(() => decideBook(ws, 'door', { badge: 'no' }), (e) => e.code === 'source-drift' && e.details.findings[0].code === 'source-missing');
  assert.equal(decideBook(newWs(dir), 'door', { badge: 'no' }).outcome, 'deny', 'a fresh session never read it');
  write(src, md(door()));
  assert.equal(decideBook(ws, 'door', { badge: 'no' }).outcome, 'deny');
}));

test('a companion that exists but cannot be read refuses instead of looking absent', () => withTmp((dir) => {
  layout(dir, { door: door() }, { sources: false });
  mkdirSync(path.join(dir, 'policies', 'door.md'), { recursive: true }); // a directory where the file should be
  const ws = newWs(dir);
  assert.throws(() => decideBook(ws, 'door', { badge: 'no' }), (e) => e.code === 'source-drift' && e.details.findings[0].code === 'source-unreadable');
  assert.equal(checkBook(ws, 'door').ok, false);
  assert.equal(listBooks(ws).books[0].status, 'ok'); // listing and checking still work
}));

test('a companion found through the book name is gated too', () => withTmp((dir) => {
  const b = door();
  b.name = 'gate';
  layout(dir, { door: b }, { sources: false });
  write(path.join(dir, 'policies', 'gate.md'), md(b).replace('allows entry', 'bars entry'));
  const ws = newWs(dir);
  refused(() => decideBook(ws, 'door', { badge: 'yes' }));
}));

test('cache stays warm on unmodified bytes and misses on a changed source with the same size and mtime', () => withTmp((dir) => {
  layout(dir, { door: door() });
  const ws = newWs(dir);
  const src = path.join(dir, 'policies', 'door.md');
  const original = read(src);
  decideBook(ws, 'door', { badge: 'no' });
  const built = ws.cache.stats().builds;
  for (let i = 0; i < 5; i++) decideBook(ws, 'door', { badge: 'yes' });
  assert.equal(ws.cache.stats().builds, built, 'unchanged files are not rebuilt');
  assert.ok(ws.cache.stats().hits >= 5);
  const first = selectBook(ws, 'door');
  editKeepingStat(src, original.replace('denies', 'allows'));
  const second = selectBook(ws, 'door');
  assert.notEqual(second, first);
  assert.equal(ws.cache.stats().builds, built + 1);
  assert.notEqual(second.source.sha256, first.source.sha256);
  editKeepingStat(src, original);
  selectBook(ws, 'door');
  assert.equal(ws.cache.stats().builds, built + 2, 'only the group entry is kept, so the restored bytes rebuild once');
}));

test('supplied candidate source is keyed by its exact bytes', () => {
  const ws = newWs(process.cwd());
  const parsed = readBookText(JSON.stringify(sealBook(door())));
  const a = prepareCandidate(ws, { parsed, sourceText: md(door()) });
  const again = prepareCandidate(ws, { parsed, sourceText: md(door()) });
  const edited = prepareCandidate(ws, { parsed, sourceText: md(door()).replace('denies', 'allows') });
  assert.equal(again, a);
  assert.notEqual(edited, a);
  assert.equal(a.source.sha256 === edited.source.sha256, false);
});

test('long-lived stdio MCP session: stale decisions are impossible across source edits, restores and book edits', async () => {
  await withTmp(async (dir) => {
    layout(dir, { door: door() });
    const src = path.join(dir, 'policies', 'door.md');
    const original = read(src);
    const child = spawn(process.execPath, [bin('loom-workspace-mcp.mjs')], { cwd: dir, env: { ...process.env, PRECEDENT_LOOM_RULEBOOKS: '', PRECEDENT_LOOM_DRAFTS: '' }, stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = '';
    const waiting = new Map();
    child.stdout.on('data', (d) => {
      buf += d;
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
        const m = JSON.parse(buf.slice(0, i));
        buf = buf.slice(i + 1);
        waiting.get(m.id)?.(m);
      }
    });
    const exited = new Promise((r) => child.on('close', r));
    let seq = 100;
    const ask = (name, args) => new Promise((resolve) => { const id = ++seq; waiting.set(id, resolve); child.stdin.write(`${JSON.stringify(callMsg(id, name, args))}\n`); });
    try {
      for (const m of init) child.stdin.write(`${JSON.stringify(m)}\n`);
      const facts = { badge: 'no' };
      const first = (await ask('decide', { facts })).result;
      assert.equal(first.isError, false);
      assert.equal(first.structuredContent.outcome, 'deny');

      editKeepingStat(src, original.replace('denies', 'allows'));
      for (const tool of ['decide', 'explain', 'consult']) {
        const r = (await ask(tool, { facts: tool === 'consult' ? {} : facts })).result;
        assert.equal(r.isError, true, `${tool} must refuse`);
        assert.equal(JSON.parse(r.content[0].text).error.code, 'source-drift');
        assert.equal(r.structuredContent, undefined);
      }

      editKeepingStat(src, original);
      const restored = (await ask('decide', { facts })).result;
      assert.equal(restored.isError, false);
      assert.equal(restored.structuredContent.outcome, 'deny');

      const next = clone(door());
      next.rules[0].source = 'A visitor without a badge waits outside.';
      next.rules[0].then = { decide: 'wait' };
      next.precedents[0].expected = 'wait';
      writeFileSync(src, md(next));
      writeFileSync(path.join(dir, 'rulebooks', 'door.json'), `${JSON.stringify(sealBook(next), null, 2)}\n`);
      const edited = (await ask('explain', { facts })).result;
      assert.equal(edited.structuredContent.outcome, 'wait');
      assert.match(edited.structuredContent.explanation[0], /waits outside/);
    } finally {
      child.stdin.end();
      await exited;
    }
    assert.equal(readFileSync(path.join(dir, 'rulebooks', 'door.json'), 'utf8').includes('wait'), true);
  });
});
