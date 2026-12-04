// The public `preview` report {passed, structural, cases, lost, sources, changes, explanationOnly}, run through the normal
// root CLI on fixtures written here as literal JSON (owner products that are not in the shipped catalog).
//
//   structural   the candidate's complete normal check {passed, total, covered, dead, problems}
//   cases        the candidate's own named cases that disagree with it: {id, expected, actual}
//   lost         baseline case ids that the candidate removed, renamed or changed (facts or expectation)
//   sources      {id, why, affected} for a clause that is missing, changed, duplicated or an orphan in the Markdown
//   changes      {facts, before, after, expected}; a value added to an existing input is "outside previous domain"
//   passed       structural.passed, no cases, lost or sources, and every change expected (named by a candidate case)
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = path.join(ROOT, 'bin', 'as-promised.mjs');
const made = [];
const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), 'pe-preview-')); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const lib = (...p) => import(pathToFileURL(path.join(ROOT, ...p)).href);

function run(argv, cwd = tmp()) {
  const r = spawnSync(process.execPath, [ENTRY, ...argv], { cwd, encoding: 'utf8' });
  return { cwd, status: r.status, stdout: r.stdout, stderr: r.stderr, out: () => JSON.parse(r.stdout), error: () => JSON.parse(r.stderr).error };
}
const rule = (id, when, then, overrides = [], source = `${id} clause.`) => ({ id, source, when, then, overrides, status: 'approved' });
const markdown = (book) => `# ${book.name}\n\n${book.rules.map((r) => `${r.id}. ${r.source}`).join('\n\n')}\n`;
const reversed = (book) => ({ ...book, rules: [...book.rules].reverse() });

/** Baseline, candidate and Markdown in one directory; the command words are `preview new.json new.md old.json`. */
function files(base, candidate, { source = markdown(candidate) } = {}) {
  const dir = tmp();
  const write = (name, v) => writeFileSync(path.join(dir, name), typeof v === 'string' ? v : `${JSON.stringify(v, null, 2)}\n`);
  write('old.json', base);
  write('new.json', candidate);
  write('new.md', source);
  return { dir, argv: ['preview', path.join(dir, 'new.json'), path.join(dir, 'new.md'), path.join(dir, 'old.json')], old: path.join(dir, 'old.json'), cand: path.join(dir, 'new.json'), md: path.join(dir, 'new.md') };
}
const preview = (base, candidate, opts) => run(files(base, candidate, opts).argv);

// ---- domain expansion: warehouse intake ------------------------------------------------------------------------------

const intake = (channels, { named = [] } = {}) => ({
  name: 'warehouse-intake',
  inputs: { channel: channels },
  derived: {},
  rules: channels.includes('online')
    ? [rule('Normal', {}, { decide: 'manual' }), rule('Online', { channel: 'online' }, { decide: 'express' }, ['Normal'])]
    : [rule('Normal', {}, { decide: 'manual' })],
  precedents: [{ id: 'retain-walk-in', facts: { channel: 'walk-in' }, expected: 'manual' }, ...named],
});
const ONLINE_CASE = { id: 'online-express', facts: { channel: 'online' }, expected: 'express' };
const ORIGINAL = intake(['walk-in', 'phone']);
const OUTSIDE = 'outside previous domain';

test('domain extension with its named case: one change from "outside previous domain", expected, exit 0', () => {
  const r = preview(ORIGINAL, intake(['walk-in', 'phone', 'online'], { named: [ONLINE_CASE] }));
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.out(), {
    passed: true,
    structural: { passed: true, total: 3, covered: 3, dead: [], problems: [] },
    cases: [],
    lost: [],
    sources: [],
    changes: [{ facts: { channel: 'online' }, before: OUTSIDE, after: 'express', expected: true }],
    explanationOnly: 0,
  });
});

test('domain extension without a case for the new value: the change is not expected, exit 1', () => {
  const r = preview(ORIGINAL, intake(['walk-in', 'phone', 'online']));
  assert.equal(r.status, 1, r.stderr);
  const out = r.out();
  assert.equal(out.passed, false);
  assert.deepEqual(out.changes, [{ facts: { channel: 'online' }, before: OUTSIDE, after: 'express', expected: false }]);
  assert.deepEqual([out.cases, out.lost, out.sources], [[], [], []]);
  assert.equal(out.structural.passed, true);
  // A case that names the value with another outcome does not adjudicate this one either.
  const wrong = preview(ORIGINAL, intake(['walk-in', 'phone', 'online'], { named: [{ ...ONLINE_CASE, expected: 'manual' }] }));
  assert.equal(wrong.status, 1);
  assert.equal(wrong.out().changes[0].expected, false);
  assert.deepEqual(wrong.out().cases, [{ id: 'online-express', expected: 'manual', actual: 'express' }]);
});

test('domain extension: the unchanged named original walk-in case stays valid', () => {
  const out = preview(ORIGINAL, intake(['walk-in', 'phone', 'online'], { named: [ONLINE_CASE] })).out();
  assert.deepEqual(out.lost, []);
  assert.ok(!out.cases.some((c) => c.id === 'retain-walk-in'));
  assert.ok(!out.changes.some((c) => c.facts.channel === 'walk-in'));
});

test('impact shows the same newly reachable assignment', () => {
  const f = files(ORIGINAL, intake(['walk-in', 'phone', 'online'], { named: [ONLINE_CASE] }));
  const r = run(['impact', f.cand, f.md, f.old]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.out(), [{ facts: { channel: 'online' }, before: OUTSIDE, after: 'express' }]);
});

test('domain migrations are refused with the standard code and explanation: removed value, renamed or added input', () => {
  const message = 'The two books declare different inputs or values, so their decisions cannot be compared fact set by fact set.';
  const renamed = { ...intake(['walk-in', 'phone']), inputs: { route: ['walk-in', 'phone'] }, rules: [rule('Normal', {}, { decide: 'manual' })], precedents: [{ id: 'retain-walk-in', facts: { route: 'walk-in' }, expected: 'manual' }] };
  const added = { ...intake(['walk-in', 'phone']), inputs: { channel: ['walk-in', 'phone'], vip: [false, true] }, precedents: [] };
  const swapped = intake(['walk-in', 'online']); // phone removed, online added
  const dropped = intake(['walk-in']);
  for (const [what, candidate] of [['a value is removed', dropped], ['a value is removed while another is added', swapped], ['an input is renamed', renamed], ['an input is added', added]]) {
    const r = preview(ORIGINAL, candidate);
    assert.equal(r.status, 1, what);
    assert.equal(r.stdout, '', what);
    assert.equal(r.error().code, 'inputs-differ', what);
    assert.equal(r.error().message, message, what);
    const f = files(ORIGINAL, candidate);
    const imp = run(['impact', f.cand, f.md, f.old]);
    assert.equal(imp.status, 1, `${what} (impact)`);
    assert.equal(imp.error().code, 'inputs-differ', `${what} (impact)`);
  }
  // A usage error on the same command is still exit 2: a missing candidate is not a refusal of the books.
  assert.equal(run(['preview']).status, 2);
});

test('domain extension on one of two inputs: every new assignment needs its own case', () => {
  const dock = (docks, named) => ({
    name: 'dock-grid',
    inputs: { dock: docks, cargo: ['pallet', 'parcel'] },
    derived: {},
    rules: [rule('Standard', {}, { decide: 'inspect' }), ...(docks.includes('east') ? [rule('East', { dock: 'east' }, { decide: 'bypass' }, ['Standard'])] : [])],
    precedents: named,
  });
  const base = dock(['north', 'south'], [{ id: 'north-pallet', facts: { dock: 'north', cargo: 'pallet' }, expected: 'inspect' }]);
  const one = dock(['north', 'south', 'east'], [...base.precedents, { id: 'east-pallet', facts: { dock: 'east', cargo: 'pallet' }, expected: 'bypass' }]);
  const r = preview(base, one);
  assert.equal(r.status, 1);
  assert.deepEqual(r.out().changes.map((c) => [c.facts.cargo, c.before, c.after, c.expected]), [['pallet', OUTSIDE, 'bypass', true], ['parcel', OUTSIDE, 'bypass', false]]);
  const both = preview(base, dock(['north', 'south', 'east'], [...one.precedents, { id: 'east-parcel', facts: { dock: 'east', cargo: 'parcel' }, expected: 'bypass' }]));
  assert.equal(both.status, 0, both.stderr);
  assert.equal(both.out().structural.total, 6);
});

// ---- cases, lost, sources --------------------------------------------------------------------------------------------

const gate = (rules, precedents, extra = {}) => ({ name: 'gate', inputs: { zone: ['a', 'b', 'c', 'd'] }, derived: {}, rules, precedents, ...extra });
const G1 = rule('G1', {}, { decide: 'open' });
const G2 = rule('G2', { zone: 'd' }, { decide: 'closed' }, ['G1']);

test('lost lists baseline case ids removed, renamed or changed; a kept case whose decision changed is a case failure, not lost', () => {
  const base = gate([G1], [
    { id: 'removed', facts: { zone: 'a' }, expected: 'open' },
    { id: 'renamed', facts: { zone: 'b' }, expected: 'open' },
    { id: 'refacted', facts: { zone: 'c' }, expected: 'open' },
    { id: 'reexpected', facts: { zone: 'a' }, expected: 'open' },
    { id: 'stays', facts: { zone: 'd' }, expected: 'open' },
  ]);
  const candidate = gate([G1, G2], [
    { id: 'stays', facts: { zone: 'd' }, expected: 'open' },
    { id: 'reexpected', facts: { zone: 'a' }, expected: 'closed' },
    { id: 'refacted', facts: { zone: 'a' }, expected: 'open' },
    { id: 'renamed-now', facts: { zone: 'b' }, expected: 'open' },
  ]);
  const r = preview(base, candidate);
  assert.equal(r.status, 1);
  const out = r.out();
  assert.deepEqual(out.lost, ['removed', 'renamed', 'refacted', 'reexpected']);
  assert.deepEqual(out.cases, [
    { id: 'stays', expected: 'open', actual: 'closed' },
    { id: 'reexpected', expected: 'closed', actual: 'open' },
  ]);
  assert.equal(out.passed, false);
  assert.deepEqual(out.changes, [{ facts: { zone: 'd' }, before: 'open', after: 'closed', expected: false }]);
});

test('a candidate case that cannot be decided reports its actual as gap or conflict', () => {
  const base = gate([G1], []);
  const noDecision = gate([rule('G1', { zone: 'a' }, { decide: 'open' }), rule('G3', { zone: 'b' }, { decide: 'open' }), rule('G4', { zone: 'c' }, { decide: 'open' }), rule('G5', { zone: 'c' }, { decide: 'shut' })], [
    { id: 'hole', facts: { zone: 'd' }, expected: 'open' },
    { id: 'clash', facts: { zone: 'c' }, expected: 'open' },
  ]);
  const out = preview(base, noDecision).out();
  assert.deepEqual(out.cases, [{ id: 'hole', expected: 'open', actual: 'gap' }, { id: 'clash', expected: 'open', actual: 'conflict' }]);
  assert.equal(out.structural.passed, false);
  assert.deepEqual(out.structural.problems.map((p) => [p.kind, p.rules]), [['conflict', ['G4 \u00b7 G4 clause.', 'G5 \u00b7 G5 clause.']], ['gap', []]]);
  assert.equal(out.structural.covered, 2);
});

test('sources lists missing, changed, duplicated and orphan clauses with their affected assignments, ignoring draft clauses', () => {
  const draft = { ...rule('D1', { zone: 'a' }, { decide: 'shut' }), status: 'draft' };
  const book = gate([
    G1,
    rule('C2', { zone: 'b' }, { decide: 'open' }, [], 'Zone b is open.'),
    rule('C3', { zone: 'c' }, { decide: 'open' }, [], 'Zone c is open.'),
    rule('C4', { zone: 'd' }, { decide: 'open' }, [], 'Zone d is open.'),
    draft,
  ], []);
  const source = ['# gate', 'C2. Zone b is closed.', 'C3. Zone c is open.', 'C3. Zone c is open.', 'C4. Zone d is open.', 'Z9. A clause nobody declared.', 'D1. A draft sentence that differs.'].join('\n\n');
  const out = preview(book, book, { source }).out();
  assert.deepEqual(out.sources, [
    { id: 'C2', why: 'changed or duplicated', affected: 1 },
    { id: 'C3', why: 'changed or duplicated', affected: 1 },
    { id: 'G1', why: 'missing', affected: 4 },
    { id: 'Z9', why: 'orphan', affected: 0 },
  ]);
  assert.equal(out.passed, false);
  assert.deepEqual(out.structural, { passed: true, total: 4, covered: 4, dead: [], problems: [] });
  assert.deepEqual([out.cases, out.lost, out.changes], [[], [], []]);
});

test('structural is the complete normal check even when saved cases fail: dead rules and gaps make it fail', () => {
  const base = gate([G1], []);
  const candidate = gate([G1, rule('G6', { zone: 'a' }, { decide: 'open' }, ['G1']), rule('G7', { zone: 'a' }, { decide: 'open' }, ['G6', 'G1'])], []);
  const out = preview(base, candidate).out();
  // G6 is always overridden by G7: dead. Nothing else is wrong with the rules.
  assert.deepEqual(out.structural, { passed: false, total: 4, covered: 4, dead: ['G6'], problems: [] });
  assert.equal(out.passed, false);
});

test('an unusable candidate reports the check problems as an object, exit 1', () => {
  const base = gate([G1], []);
  const broken = gate([rule('G1', { nowhere: 'x' }, { decide: 'open' })], []);
  const r = preview(base, broken);
  assert.equal(r.status, 1);
  const out = r.out();
  assert.equal(out.passed, false);
  assert.equal(out.structural.passed, false);
  assert.equal(out.structural.problems[0].kind, 'invalid');
  assert.deepEqual([out.cases, out.lost, out.sources, out.changes], [[], [], [], []]);
});

// ---- reordered copies and mixed-case ids -----------------------------------------------------------------------------

test('a reordered copy of the same policy is no change at all, in either direction', () => {
  const trace = {
    name: 'trace-book',
    inputs: { certified: [false, true], urgent: [false, true] },
    derived: { qualified: [true] },
    rules: [
      rule('zuluQualifies', { certified: true }, { set: { qualified: true } }),
      rule('MiddleBase', {}, { decide: 'ordinary' }),
      rule('alphaQuick', { qualified: true }, { decide: 'fast' }, ['MiddleBase']),
      rule('BetaQuick', { urgent: true }, { decide: 'fast' }, ['MiddleBase']),
    ],
    precedents: [{ id: 'both', facts: { certified: true, urgent: true }, expected: 'fast' }],
  };
  for (const [a, b] of [[trace, reversed(trace)], [reversed(trace), trace]]) {
    const r = preview(a, b);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.out(), {
      passed: true,
      structural: { passed: true, total: 4, covered: 4, dead: [], problems: [] },
      cases: [], lost: [], sources: [], changes: [], explanationOnly: 0,
    });
  }
  // A genuinely different explanation still counts: a second clause now decides the same outcome for one assignment.
  const extra = { ...trace, rules: [...trace.rules, rule('omega', { certified: false, urgent: false }, { decide: 'ordinary' })] };
  assert.equal(preview(trace, extra).out().explanationOnly, 1);
});

// ---- owner metadata and free fields ----------------------------------------------------------------------------------

const FIELDS = ['remote', 'fragile', 'oversize', 'overnight', 'gift', 'assembled'];
const allOf = (v) => Object.fromEntries(FIELDS.map((f) => [f, v]));
const parcel = (extraRules = [], extra = {}) => ({
  // fieldLabels and free-form keys first: the checker must not force one key layout.
  fieldLabels: { fragile: 'Fragile parcel' },
  name: 'parcel',
  description: 'The owner\u2019s six-field parcel book.',
  inputs: Object.fromEntries(FIELDS.map((f) => [f, [false, true]])),
  derived: {},
  rules: [{ ...rule('N1', {}, { decide: 'Standard' }), rationale: 'free-form owner note' }, ...extraRules],
  precedents: [{ id: 'all-false', facts: allOf(false), expected: 'Standard' }],
  ...extra,
});

test('fieldLabels and free fields are accepted: the unchanged six-field book is 64 of 64 with nothing changed', () => {
  const r = preview(parcel(), parcel());
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.out(), {
    passed: true,
    structural: { passed: true, total: 64, covered: 64, dead: [], problems: [] },
    cases: [], lost: [], sources: [], changes: [], explanationOnly: 0,
  });
});

test('a ratification over the six-field book changes exactly 48 assignments, none of them named', () => {
  const special = [
    rule('Sp1', { remote: true }, { decide: 'Special' }, ['N1']),
    rule('Sp2', { remote: false, fragile: true }, { decide: 'Special' }, ['N1']),
  ];
  const r = preview(parcel(), parcel(special));
  assert.equal(r.status, 1);
  const out = r.out();
  assert.equal(out.changes.length, 48);
  assert.ok(out.changes.every((c) => c.before === 'Standard' && c.after === 'Special' && c.expected === false));
  assert.equal(out.structural.total, 64);
  assert.equal(out.explanationOnly, 0);
  assert.deepEqual([out.cases, out.lost, out.sources], [[], [], []]);
});

// ---- unit: the pure report ---------------------------------------------------------------------------------------------

test('previewResult without a shared check computes the same structural object as the check report', async () => {
  const R = await lib('bin', 'public-workspace-review.mjs');
  const X = await R.loadCheckers(ROOT);
  const books = [
    gate([G1, G2], []),
    gate([G1, rule('G6', { zone: 'a' }, { decide: 'open' }, ['G1']), rule('G7', { zone: 'a' }, { decide: 'open' }, ['G6', 'G1'])], []),
    gate([rule('G1', { zone: 'a' }, { decide: 'open' }), rule('G4', { zone: 'c' }, { decide: 'open' }), rule('G5', { zone: 'c' }, { decide: 'shut' })], []),
    parcel(),
  ];
  for (const book of books) {
    const dir = tmp();
    writeFileSync(path.join(dir, 'book.json'), JSON.stringify(book));
    const [checked] = run(['check', path.join(dir, 'book.json')]).out();
    const mine = R.previewResult(X, book, book, null).structural;
    assert.deepEqual(mine, { passed: mine.passed, total: checked.total, covered: checked.covered, dead: checked.dead, problems: checked.problems }, book.name);
    assert.equal(mine.passed, checked.dead.length === 0 && checked.problems.length === 0);
  }
});

test('previewResult leaves nothing in the working directory', () => {
  const f = files(ORIGINAL, intake(['walk-in', 'phone', 'online'], { named: [ONLINE_CASE] }));
  const caller = tmp();
  assert.equal(run(f.argv, caller).status, 0);
  assert.deepEqual(readdirSync(caller), []);
});
