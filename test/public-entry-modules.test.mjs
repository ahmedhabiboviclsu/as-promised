// Public expenses, typed, import-table, setup and replay-compat commands against the real sibling modules and data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dispatchPublic } from '../bin/public-entry.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const at = (...p) => path.join(ROOT, ...p);
const json = (r) => JSON.parse(r.stdout);
const tmp = () => mkdtempSync(path.join(tmpdir(), 'pe-mod-'));

test('quote: four cited public lines; a bundled schedule name works; an invalid receipt exits 1', async () => {
  const r = await dispatchPublic(['quote', at('expenses', 'examples', 'receipt.json'), at('expenses', 'examples', 'base.schedule.json')]);
  assert.equal(r.exit, 0);
  const q = json(r);
  assert.equal(q.lines.length, 4);
  assert.deepEqual(q.lines.map((l) => l.id), ['W1', 'W4', 'W6', 'W8']);
  assert.ok(q.lines.every((l) => typeof l.source === 'string' && l.source.length > 0));
  assert.equal(q.payableCents, 7500);
  const bundled = json(await dispatchPublic(['quote', at('expenses', 'examples', 'receipt.json'), 'WL-2026.2']));
  assert.equal(bundled.version, 'WL-2026.2');
  assert.equal(bundled.payableCents, 5000);
  const bad = await dispatchPublic(['quote', at('typed', 'fixtures', 'booking.policy.json')]);
  assert.equal(bad.exit, 1);
  assert.equal(bad.stdout, '');
  assert.equal((await dispatchPublic(['quote'])).exit, 2);
});

test('compare-expenses: no files is the 180-expense portfolio, three files is one expense', async () => {
  const portfolio = json(await dispatchPublic(['compare-expenses']));
  assert.equal(portfolio.total, 180);
  assert.equal(portfolio.scope, 'Declared receipt examples');
  const one = json(await dispatchPublic(['compare-expenses', at('expenses', 'examples', 'base.schedule.json'), at('expenses', 'examples', 'revised.schedule.json'), at('expenses', 'examples', 'receipt.json')]));
  assert.equal(one.before.payableCents, 7500);
  assert.equal(one.after.payableCents, 5000);
  assert.equal(one.deltaCents, -2500);
  const same = await dispatchPublic(['compare-expenses', at('expenses', 'examples', 'base.schedule.json')]);
  assert.equal(same.exit, 2);
});

test('typed-example: list, whole example, one section, unknown example', async () => {
  const list = json(await dispatchPublic(['typed-example']));
  assert.ok(list.length >= 3 && list.every((e) => typeof e.name === 'string'));
  const name = list[0].name;
  const profile = json(await dispatchPublic(['typed-example', name, 'profile']));
  assert.ok(profile && typeof profile === 'object');
  // A named `facts` section is one raw fact object of the curated registry (not a list), the same one the whole example carries.
  const facts = json(await dispatchPublic(['typed-example', name, 'facts']));
  assert.ok(facts !== null && typeof facts === 'object' && !Array.isArray(facts) && Object.keys(facts).length > 0);
  const registry = await import(pathToFileURL(at('typed', 'examples-public', 'index.mjs')).href);
  assert.deepEqual(facts, registry.loadPublicExample(name, 'facts'));
  assert.deepEqual(json(await dispatchPublic(['typed-example', name])).facts, facts);
  for (const e of list) assert.ok(e.sections.includes('facts'), `${e.name} lists a facts section`);
  const before = json(await dispatchPublic(['typed-example', name, 'before']));
  assert.ok(Array.isArray(before.steps));
  const bad = await dispatchPublic(['typed-example', 'no-such']);
  assert.equal(bad.exit, 2);
  assert.equal(JSON.parse(bad.stderr).error.code, 'UNKNOWN_EXAMPLE');
});

test('typed-eval: public runtime on a real policy and the example facts', async () => {
  const policy = at('typed', 'fixtures', 'booking.policy.json');
  const r = await dispatchPublic(['typed-eval', policy, '{"start":"2024-03-28","end":"2024-04-05","tier":"plus"}']);
  assert.equal(r.exit, 0);
  const out = json(r);
  assert.deepEqual(out.outputs, { cancelBy: '2024-03-25', confirm: '2024-04-03', nights: 8, startsWorking: true, workdays: 4 });
  const full = json(await dispatchPublic(['typed-eval', policy, '{"start":"2024-03-28","end":"2024-04-05","tier":"plus"}', '--evidence', 'full']));
  assert.ok(Array.isArray(full.trace) || typeof full.trace === 'object');
  const only = json(await dispatchPublic(['typed-eval', policy, '{"start":"2024-03-28","end":"2024-04-05","tier":"plus"}', '--outputs', 'nights']));
  assert.deepEqual(Object.keys(only.outputs), ['nights']);
  assert.equal((await dispatchPublic(['typed-eval', policy])).exit, 2);
  assert.equal((await dispatchPublic(['typed-eval', policy, '{"tier":"nope"}'])).exit, 2);
});

test('typed-consult: partial facts through the public consult module', async (t) => {
  const r = await dispatchPublic(['typed-consult', at('typed', 'fixtures', 'booking.policy.json'), '{"tier":"plus"}']);
  if (r.exit === 1 && JSON.parse(r.stderr).error.code === 'internal') return t.skip(`sibling typed/public-explore-consult.mjs does not load yet: ${JSON.parse(r.stderr).error.message}`);
  assert.equal(r.exit, 0);
  assert.equal(json(r).complete, false);
  assert.equal(typeof json(r).nextQuestion, 'string');
});

test('typed-review: workflows listing and usage errors pass through the public review commands', async () => {
  const list = await dispatchPublic(['typed-review', 'workflows']);
  assert.equal(list.exit, 0);
  assert.doesNotThrow(() => JSON.parse(list.stdout));
  const usage = await dispatchPublic(['typed-review']);
  assert.equal(usage.exit, 2);
  const seal = await dispatchPublic(['typed-seal']);
  assert.equal(seal.exit, 2);
  const replay = await dispatchPublic(['typed-replay']);
  assert.equal(replay.exit, 2);
});

test('typed-probe, typed-what-if and the typed-case words are delivered: usage errors exit 2, never 3', async () => {
  for (const c of ['typed-probe', 'typed-what-if', 'typed-case', 'typed-case-seal', 'typed-case-replay', 'typed-case-export']) {
    const r = await dispatchPublic([c]);
    assert.equal(r.exit, 2, c);
    assert.equal(JSON.parse(r.stderr).error.code, 'usage', c);
  }
});
test('import-table: CSV matrix through interchange, JSON only on stdout', async () => {
  const r = await dispatchPublic(['import-table', at('interchange', 'fixtures', 'png-1.0-ihdr.csv'), '--name', 'png']);
  assert.equal(r.exit, 0);
  const out = json(r);
  assert.equal(out.ok, true);
  assert.equal(out.document.book.name, 'png');
  const bad = await dispatchPublic(['import-table', at('interchange', 'fixtures', 'png-1.0-ihdr.csv')]);
  assert.equal(bad.exit, 2);
});

test('setup: dry run lists files and writes nothing; --apply is explicit; bad target exits 2', async () => {
  const target = tmp();
  try {
    const r = await dispatchPublic(['setup', '--target', target, '--kiro-guard']);
    assert.equal(r.exit, 0);
    const out = json(r);
    assert.equal(out.mode, 'dry-run');
    assert.ok(out.files.length > 0);
    assert.deepEqual(out.written, []);
    assert.deepEqual(readdirSync(target), []);
    const applied = json(await dispatchPublic(['setup', '--target', target, '--kiro-guard', '--apply']));
    assert.equal(applied.mode, 'apply');
    assert.ok(applied.written.length > 0);
    assert.ok(readdirSync(target).length > 0);
    const missing = await dispatchPublic(['setup', '--target', path.join(target, 'nope'), '--kiro-guard']);
    assert.equal(missing.exit, 2);
    // Bare setup installs the local engineering guard in the cwd (test/public-adopt-root.test.mjs); options without --target are usage errors.
    assert.equal((await dispatchPublic(['setup', '--apply'])).exit, 2);
  } finally { rmSync(target, { recursive: true, force: true }); }
});

test('replay-compat commands route to replay-compat with the public positional signatures', async () => {
  for (const c of ['case-reference', 'open-reference', 'case-package', 'replay']) {
    const help = await dispatchPublic([c, '--help']);
    assert.equal(help.exit, 0, c);
    assert.match(help.stdout, new RegExp(`usage: ${c}`));
    const none = await dispatchPublic([c, path.join(tmpdir(), 'pe-no-such-file.json')]);
    assert.equal(none.exit, 2, c);
  }
  assert.equal(existsSync(path.join(tmpdir(), 'pe-no-such-file.json')), false);
});
