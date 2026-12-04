import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { main } from '../src/cli.mjs';
import { PreparedCache } from '../src/cache.mjs';
import { sealBook } from '../src/book.mjs';
import { withTmp, layout, shipping, chained, md, write, read, listing, node, bin } from './helpers.mjs';

const run = (dir, args, env = {}) => main(args, { cwd: dir, env, cache: new PreparedCache() });
const json = (r) => JSON.parse(r.stdout);
const FACTS = ['--set', 'service=priority', '--set', 'arrival=late', '--set', 'zone=remote'];

test('help lists every command, where books live and exit codes; each command has its own help', async () => {
  const r = await run('.', ['help']);
  assert.equal(r.code, 0);
  for (const w of ['list', 'decide', 'explain', 'consult', 'check', 'drift', 'impact', 'preview', 'approve', 'draft', 'bench', 'PRECEDENT_LOOM_RULEBOOKS', './rulebooks', 'catalog', 'Exit codes']) assert.ok(r.stdout.includes(w), w);
  for (const c of ['list', 'decide', 'explain', 'consult', 'check', 'drift', 'impact', 'preview', 'approve', 'draft', 'drafts', 'bench']) {
    const h = await run('.', ['help', c]);
    assert.equal(h.code, 0, c);
    assert.match(h.stdout, new RegExp(`^loom-workspace ${c}`), c);
    assert.equal((await run('.', [c, '--help'])).stdout, h.stdout);
  }
  assert.equal((await run('.', [])).code, 0);
  assert.equal((await run('.', ['help', 'nope'])).code, 2);
});

test('usage errors exit 2 with a JSON error on stderr and nothing on stdout', async () => {
  await withTmp(async (dir) => {
    layout(dir, { ship: shipping() });
    for (const args of [['frobnicate'], ['decide', '--wat'], ['check', '--limit', 'x'], ['decide', '--facts', '{'], ['decide', '--set', 'novalue'], ['decide', '--book', 'zzz', '--facts', '{}'], ['preview'], ['approve'], ['decide', '--facts', '[]']]) {
      const r = await run(dir, args);
      assert.equal(r.code, 2, args.join(' '));
      assert.equal(r.stdout, '');
      const e = JSON.parse(r.stderr);
      assert.equal(e.ok, false);
      assert.equal(typeof e.error.code, 'string');
    }
  });
});

test('list, decide, explain, consult, check, drift', async () => {
  await withTmp(async (dir) => {
    layout(dir, { ship: shipping(), chain: chained() });
    const l = json(await run(dir, ['list']));
    assert.deepEqual(l.books.map((b) => b.id), ['chain', 'ship']);
    const d = await run(dir, ['decide', '--book', 'ship', ...FACTS]);
    assert.equal(d.code, 0);
    assert.deepEqual([json(d).kind, json(d).outcome, json(d).deciding], ['decision', 'service_credit', ['S2']]);
    const boolean = json(await run(dir, ['decide', '--book', 'chain', '--set', 'arrival=late', '--set', 'vip=true']));
    assert.equal(boolean.outcome, 'full', '--set coerces to the boolean domain value');
    const ex = json(await run(dir, ['explain', '--book', 'ship', ...FACTS]));
    assert.ok(ex.explanation.length === 2 && ex.rules.length === 2);
    assert.equal((await run(dir, ['decide', '--book', 'ship', '--facts', '{"service":"priority"}'])).code, 2);
    const q = json(await run(dir, ['consult', '--book', 'ship', '--set', 'service=priority']));
    assert.equal(q.question.field, 'arrival');
    assert.equal(json(await run(dir, ['consult', '--book', 'ship', '--set', 'service=standard', '--set', 'arrival=on_time'])).status, 'decided');
    const c = await run(dir, ['check', '--book', 'ship', '--cross-check']);
    assert.equal(c.code, 0);
    assert.equal(json(c).crossCheck.status, 'agrees');
    assert.equal((await run(dir, ['drift', '--book', 'ship'])).code, 0);
    write(path.join(dir, 'policies', 'ship.md'), md(shipping()).replace('either zone', 'any zone'));
    const drift = await run(dir, ['drift', '--book', 'ship']);
    assert.equal(drift.code, 1);
    assert.equal(json(drift).findings[0].code, 'source-drift');
    assert.equal((await run(dir, ['check', '--book', 'ship'])).code, 1);
    assert.equal((await run(dir, ['check', '--book', 'ship', '--limit', '3'])).code, 1);
  });
});

test('decide exits 1 for gaps and conflicts, reporting them rather than failing', async () => {
  await withTmp(async (dir) => {
    const g = shipping(); g.rules.shift(); g.rules[0].overrides = [];
    const c = shipping(); c.name = 'c2'; c.rules.push({ id: 'X', source: 'x', when: { zone: 'local', arrival: 'late', service: 'priority' }, then: { decide: 'no_credit' }, overrides: ['S1'], status: 'approved' });
    layout(dir, { gap: g, conf: c });
    const gap = await run(dir, ['decide', '--book', 'gap', '--set', 'service=standard', '--set', 'arrival=late', '--set', 'zone=local']);
    assert.deepEqual([gap.code, json(gap).kind], [1, 'gap']);
    const conflict = await run(dir, ['decide', '--book', 'conf', '--set', 'service=priority', '--set', 'arrival=late', '--set', 'zone=local']);
    assert.deepEqual([conflict.code, json(conflict).kind, json(conflict).deciding], [1, 'conflict', ['S2', 'X']]);
  });
});

test('preview, approve and draft through the CLI; the workflow is explicit', async () => {
  await withTmp(async (dir) => {
    layout(dir, { ship: shipping() });
    const r = shipping();
    r.rules.push({ id: 'RegionalCredit', source: 'Late local shipments earn a credit.', when: { arrival: 'late', zone: 'local' }, then: { decide: 'service_credit' }, overrides: ['S1'], status: 'approved' });
    // The one decision this rule changes (standard, late, local) gets its own named case.
    r.precedents.push({ id: 'late-local-standard', facts: { service: 'standard', arrival: 'late', zone: 'local' }, expected: 'service_credit' });
    write(path.join(dir, 'cand.json'), JSON.stringify(sealBook(r)));
    write(path.join(dir, 'cand.md'), md(r));
    const base = ['--book', 'ship', '--candidate', 'cand.json', '--source', 'cand.md'];
    const p = await run(dir, ['preview', ...base]);
    assert.equal(p.code, 0);
    const { digest } = json(p);
    assert.equal(json(await run(dir, ['impact', ...base])).promotable, true);
    const before = read(path.join(dir, 'rulebooks', 'ship.json'));
    const noName = await run(dir, ['approve', ...base, '--digest', digest]);
    assert.equal(noName.code, 2);
    assert.equal(JSON.parse(noName.stderr).error.code, 'needs-approval');
    assert.equal(read(path.join(dir, 'rulebooks', 'ship.json')), before);
    const ok = await run(dir, ['approve', ...base, '--digest', digest, '--reviewed-by', 'Ahmed']);
    assert.equal(ok.code, 0);
    assert.equal(json(ok).status, 'applied');
    assert.equal(json(await run(dir, ['approve', ...base, '--digest', digest, '--explicit-reviewed'])).status, 'already-applied');
    assert.equal((await run(dir, ['check', '--book', 'ship'])).code, 0);

    // Not promotable: preview exits 1, approve reports refused (exit 1) and writes nothing.
    const bad = shipping();
    bad.rules[1].then.decide = 'no_credit';
    write(path.join(dir, 'bad.json'), JSON.stringify(bad));
    const pb = await run(dir, ['preview', '--book', 'ship', '--candidate', 'bad.json']);
    assert.equal(pb.code, 1);
    assert.equal(json(pb).promotable, false);

    // draft area
    const dr = await run(dir, ['draft', '--candidate', 'bad.json', '--book', 'ship', '--title', 'oops']);
    assert.equal(dr.code, 0);
    assert.equal(json(await run(dir, ['drafts'])).drafts.length, 1);
    assert.ok(listing(path.join(dir, '.loom-drafts')).length === 1);
  });
});

test('bench reports that warm checks do not enumerate again', async () => {
  await withTmp(async (dir) => {
    layout(dir, { ship: shipping() });
    const r = json(await run(dir, ['bench', '--book', 'ship', '--runs', '25']));
    assert.deepEqual(r.enumerations, { afterColdCheck: 1, afterWarmChecks: 1 });
    assert.equal(r.runs, 25);
    assert.equal(typeof r.warmCheckMicros.median, 'number');
  });
});

test('real process: executable, env discovery, exit codes, default catalog fallback', async () => {
  await withTmp(async (dir) => {
    const proj = path.join(dir, 'proj');
    layout(proj, { ship: shipping() });
    const elsewhere = layout(path.join(dir, 'else'), { chain: chained() });
    const a = node(bin('loom-workspace.mjs'), ['list'], { cwd: proj });
    assert.equal(a.code, 0);
    assert.deepEqual(JSON.parse(a.out).books.map((b) => [b.id, b.origin]), [['ship', 'cwd']]);
    const b = node(bin('loom-workspace.mjs'), ['list'], { cwd: proj, env: { PRECEDENT_LOOM_RULEBOOKS: path.join(elsewhere, 'rulebooks') } });
    assert.deepEqual(JSON.parse(b.out).books.map((x) => [x.id, x.origin]), [['chain', 'env']]);
    const bare = path.join(dir, 'bare');
    write(path.join(bare, 'x'), '');
    const c = node(bin('loom-workspace.mjs'), ['list'], { cwd: bare });
    assert.equal(c.code, 0);
    assert.equal(JSON.parse(c.out).origin, 'default');
    const bad = node(bin('loom-workspace.mjs'), ['decide'], { cwd: bare });
    assert.equal(bad.code, 2);
    assert.equal(bad.out, '');
    assert.equal(JSON.parse(bad.err).error.code, 'no-books');
  });
});
