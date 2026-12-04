// Public rule-book commands against the real workspace engine and the real shared catalog.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dispatchPublic } from '../bin/public-entry.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const made = [];
const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), 'pe-ws-')); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const json = (r) => JSON.parse(r.stdout);
const CANCELLED = JSON.stringify({ fare: 'basic', disruption: 'cancelled', cancelled_within_24h: false, ticket_state: 'unused' });

test('list: array of {name, inputs: {field: [values]}} from the package catalog', async () => {
  const r = await dispatchPublic(['list'], { env: {}, cwd: tmp() });
  assert.equal(r.exit, 0);
  const out = json(r);
  assert.deepEqual(out.map((b) => b.name), ['airline-refunds', 'engineering', 'kiro-workspace-demo', 'kiroween-prizes', 'png-1997']);
  assert.deepEqual(Object.keys(out[0]), ['name', 'inputs']);
  assert.deepEqual(Object.keys(out[0].inputs), ['fare', 'disruption', 'cancelled_within_24h', 'ticket_state']);
  assert.deepEqual(out[0].inputs.fare, ['basic', 'standard', 'flex', 'award']);
});

test('query: {kind, outcome, deciding, trace} with exact trace rows in English locale order of the rule id', async () => {
  const r = await dispatchPublic(['query', 'airline-refunds', CANCELLED]);
  assert.equal(r.exit, 0);
  const out = json(r);
  assert.deepEqual(Object.keys(out), ['kind', 'outcome', 'deciding', 'trace']);
  assert.equal(out.kind, 'decision');
  assert.equal(out.outcome, 'full_refund');
  assert.deepEqual(out.deciding, ['R6']);
  assert.deepEqual(out.trace.map((t) => t.id), ['R1', 'R11', 'R6']);
  for (const t of out.trace) assert.deepEqual(Object.keys(t), ['id', 'source', 'matched', 'effect', 'overriddenBy']);
  assert.deepEqual(out.trace[0], { id: 'R1', source: 'Basic fares are non-refundable.', matched: { fare: 'basic' }, effect: { decide: 'no_refund' }, overriddenBy: ['R6'] });
});

test('query: incomplete facts are refused as usage errors (exit 2)', async () => {
  const r = await dispatchPublic(['query', 'airline-refunds', '{"fare":"basic"}']);
  assert.equal(r.exit, 2);
  assert.equal(r.stdout, '');
});

test('caller books win: ./rulebooks and PRECEDENT_LOOM_RULEBOOKS come before the package catalog', async () => {
  const cwd = tmp();
  try {
    mkdirSync(path.join(cwd, 'rulebooks'));
    mkdirSync(path.join(cwd, 'policies'));
    cpSync(path.join(ROOT, 'catalog', 'rulebooks', 'engineering.json'), path.join(cwd, 'rulebooks', 'engineering.json'));
    cpSync(path.join(ROOT, 'catalog', 'policies', 'engineering.md'), path.join(cwd, 'policies', 'engineering.md'));
    assert.deepEqual(json(await dispatchPublic(['list'], { cwd, env: {} })).map((b) => b.name), ['engineering']);
    const other = tmp();
    try {
      mkdirSync(path.join(other, 'rulebooks'));
      cpSync(path.join(ROOT, 'catalog', 'rulebooks', 'png-1997.json'), path.join(other, 'rulebooks', 'png-1997.json'));
      const r = await dispatchPublic(['list'], { cwd, env: { PRECEDENT_LOOM_RULEBOOKS: path.join(other, 'rulebooks') } });
      assert.deepEqual(json(r).map((b) => b.name), ['png-1997']);
    } finally { rmSync(other, { recursive: true, force: true }); }
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('check: zero args gives one full report per book', async () => {
  const r = await dispatchPublic(['check'], { env: {} });
  assert.equal(r.exit, 0);
  const out = json(r);
  assert.equal(out.length, 5);
  assert.deepEqual(out[0], { name: 'airline-refunds', passed: true, total: 96, covered: 96, dead: [], problems: [], precedentFailures: [] });
  assert.ok(out.every((x) => x.passed));
});

test('check: a single checked book file, and a promise-breaking book exits 1', async () => {
  const cwd = tmp();
  try {
    const checked = JSON.parse(readFileSync(path.join(ROOT, 'catalog', 'rulebooks', 'airline-refunds.json'), 'utf8'));
    writeFileSync(path.join(cwd, 'good.json'), JSON.stringify(checked));
    const good = json(await dispatchPublic(['check', 'good.json'], { cwd, env: {} }));
    assert.deepEqual(good, [{ name: 'airline-refunds', passed: true, total: 96, covered: 96, dead: [], problems: [], precedentFailures: [] }]);
    const broken = structuredClone(checked.book);
    broken.precedents[0].expected = 'no_refund';
    writeFileSync(path.join(cwd, 'bad.json'), JSON.stringify(broken));
    const r = await dispatchPublic(['check', 'bad.json'], { cwd, env: {} });
    assert.equal(r.exit, 1);
    const [rep] = json(r);
    assert.equal(rep.passed, false);
    assert.equal(rep.precedentFailures.length, 1);
    assert.equal(rep.precedentFailures[0].expected, 'no_refund');
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('drift: array of {name, issues}, for all books or one', async () => {
  const all = json(await dispatchPublic(['drift'], { env: {} }));
  assert.equal(all.length, 5);
  assert.ok(all.every((d) => Array.isArray(d.issues) && d.issues.length === 0));
  const one = json(await dispatchPublic(['drift', 'engineering'], { env: {} }));
  assert.deepEqual(one, [{ name: 'engineering', issues: [] }]);
});

test('consult: uses workspace public-consult for outcome, winners and trace details', async () => {
  const partial = '{"fare":"standard","ticket_state":"unused"}';
  const o = json(await dispatchPublic(['consult', 'airline-refunds', partial]));
  assert.equal(o.detail, 'outcome');
  assert.equal(o.complete, false);
  assert.ok(o.next && typeof o.next.key === 'string');
  const w = json(await dispatchPublic(['consult', 'airline-refunds', partial, 'winners']));
  assert.equal(w.detail, 'winners');
  const t = json(await dispatchPublic(['consult', 'airline-refunds', CANCELLED, 'trace']));
  assert.equal(t.complete, true);
  assert.deepEqual(Object.keys(t.trace[0]), ['id', 'source', 'matched', 'effect', 'overriddenBy']);
  assert.equal((await dispatchPublic(['consult', 'airline-refunds', partial, 'bogus'])).exit, 2);
});

test('decide LA-...: all five registered bookings with the shared catalog decision', async () => {
  const expected = { 'LA-204': ['full_refund', ['R6']], 'LA-317': ['no_refund', ['R1']], 'LA-482': ['full_refund', ['R8']], 'LA-516': ['points_returned', ['R4']], 'LA-629': ['partial_refund', ['R9']] };
  for (const [id, [outcome, deciding]] of Object.entries(expected)) {
    const r = await dispatchPublic(['decide', id]);
    assert.equal(r.exit, 0, id);
    const out = json(r);
    assert.equal(out.booking, id);
    assert.equal(out.outcome, outcome);
    assert.deepEqual(out.deciding, deciding);
    assert.deepEqual(out.winners.map((w) => w.id), deciding);
    assert.equal(Object.keys(out.facts).length, 4);
    assert.ok(out.trace.length > 0);
  }
});

/** A package root with real workspace/ (linked) and a catalog copy whose policy text can be altered. */
function driftedRoot() {
  const root = tmp();
  symlinkSync(path.join(ROOT, 'workspace'), path.join(root, 'workspace'), 'junction');
  cpSync(path.join(ROOT, 'catalog', 'rulebooks'), path.join(root, 'catalog', 'rulebooks'), { recursive: true });
  cpSync(path.join(ROOT, 'catalog', 'policies'), path.join(root, 'catalog', 'policies'), { recursive: true });
  mkdirSync(path.join(root, 'catalog', 'src'));
  cpSync(path.join(ROOT, 'catalog', 'src', 'released-data.mjs'), path.join(root, 'catalog', 'src', 'released-data.mjs'));
  const md = path.join(root, 'catalog', 'policies', 'airline-refunds.md');
  writeFileSync(md, readFileSync(md, 'utf8').replace('Basic fares are non-refundable.', 'Basic fares are refundable.'));
  return root;
}

test('companion source drift: catalog books are refused by query, consult and decide; check and drift report it', async () => {
  const root = driftedRoot();
  try {
    for (const argv of [['query', 'airline-refunds', CANCELLED], ['consult', 'airline-refunds', CANCELLED], ['decide', 'LA-204']]) {
      const r = await dispatchPublic(argv, { root, env: {} });
      assert.equal(r.exit, 1, argv[0]);
      assert.equal(r.stdout, '');
      assert.equal(JSON.parse(r.stderr).error.code, 'source-drift');
    }
    const d = await dispatchPublic(['drift', 'airline-refunds'], { root, env: {} });
    assert.equal(d.exit, 1);
    assert.ok(json(d)[0].issues.length > 0);
    const c = await dispatchPublic(['check', 'airline-refunds'], { root, env: {} });
    assert.equal(c.exit, 1);
    assert.equal(json(c)[0].passed, false);
    // Untouched books still answer.
    assert.equal((await dispatchPublic(['drift', 'engineering'], { root, env: {} })).exit, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

function reviewSetup() {
  const cwd = tmp();
  mkdirSync(path.join(cwd, 'rulebooks'));
  mkdirSync(path.join(cwd, 'policies'));
  cpSync(path.join(ROOT, 'catalog', 'rulebooks', 'engineering.json'), path.join(cwd, 'rulebooks', 'engineering.json'));
  cpSync(path.join(ROOT, 'catalog', 'policies', 'engineering.md'), path.join(cwd, 'policies', 'engineering.md'));
  cpSync(path.join(cwd, 'rulebooks', 'engineering.json'), path.join(cwd, 'cand.json'));
  return cwd;
}

test('impact and preview: positional and native-flag forms agree; nothing is written', async () => {
  const cwd = reviewSetup();
  try {
    const a = json(await dispatchPublic(['impact', 'cand.json', '--native'], { cwd, env: {} }));
    const b = json(await dispatchPublic(['impact', 'engineering', 'cand.json', '--native'], { cwd, env: {} }));
    const c = json(await dispatchPublic(['impact', '--book', 'engineering', '--candidate', 'cand.json', '--native'], { cwd, env: {} }));
    assert.equal(a.schema, 'loom.workspace-review/1');
    assert.deepEqual(a, b);
    assert.deepEqual(a, c);
    const p = await dispatchPublic(['preview', 'cand.json', '--native'], { cwd, env: {} });
    assert.match(json(p).digest, /^[0-9a-f]{64}$/);
    // The public forms agree with each other: an unchanged candidate changes nothing.
    assert.deepEqual(json(await dispatchPublic(['impact', 'cand.json'], { cwd, env: {} })), []);
    assert.deepEqual(json(await dispatchPublic(['impact', 'engineering', 'cand.json'], { cwd, env: {} })), []);
    assert.deepEqual(json(await dispatchPublic(['impact', '--book', 'engineering', '--candidate', 'cand.json'], { cwd, env: {} })), []);
    assert.equal(json(await dispatchPublic(['preview', 'cand.json'], { cwd, env: {} })).passed, true);
    assert.equal((await dispatchPublic(['impact', 'missing.json'], { cwd, env: {} })).exit, 2);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('approve: --reviewed NAME is --reviewed-by; a wrong digest is refused and the book is untouched; catalog books are read-only', async () => {
  const cwd = reviewSetup();
  try {
    const before = readFileSync(path.join(cwd, 'rulebooks', 'engineering.json'), 'utf8');
    const wrong = '0'.repeat(64);
    const edited = JSON.parse(before).book;
    edited.rules[0].source += ' (edited)';
    writeFileSync(path.join(cwd, 'cand.json'), JSON.stringify(edited));
    const r = await dispatchPublic(['approve', 'engineering', 'cand.json', wrong, '--reviewed', 'Ahmed'], { cwd, env: {} });
    assert.equal(r.exit, 2);
    assert.equal(JSON.parse(r.stderr).error.code, 'digest-mismatch');
    assert.equal(readFileSync(path.join(cwd, 'rulebooks', 'engineering.json'), 'utf8'), before);
    const none = await dispatchPublic(['approve', 'engineering', 'cand.json', wrong], { cwd, env: {} });
    assert.equal(none.exit, 2);
    assert.equal(JSON.parse(none.stderr).error.code, 'needs-approval');
    const empty = tmp();
    try {
      writeFileSync(path.join(empty, 'cand.json'), before);
      const ro = await dispatchPublic(['approve', 'engineering', 'cand.json', wrong, '--reviewed', 'Ahmed'], { cwd: empty, env: {} });
      assert.equal(ro.exit, 2);
      assert.equal(JSON.parse(ro.stderr).error.code, 'read-only-origin');
    } finally { rmSync(empty, { recursive: true, force: true }); }
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('decide leaves the caller cwd without new files', async () => {
  const cwd = tmp();
  try {
    await dispatchPublic(['decide', 'LA-204'], { cwd, env: {} });
    assert.equal(existsSync(path.join(cwd, 'rulebooks')), false);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});
