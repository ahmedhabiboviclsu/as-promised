// Root-process contracts of the public finite commands `list`, `check`, `impact` and `preview`. Each example runs
// `node bin/as-promised.mjs ...` in a child process from a synthetic directory, with the inherited environment.
// The richer native reports stay available as `--native` and under the workspace group. Git is never touched
// (impact --git uses a controlled in-memory reader).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dispatchPublic } from '../bin/public-entry.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = path.join(ROOT, 'bin', 'as-promised.mjs');
const made = [];
const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), 'pe-contract-')); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const lib = (...p) => import(pathToFileURL(path.join(ROOT, ...p)).href);

function run(argv, { cwd = tmp() } = {}) {
  const r = spawnSync(process.execPath, [ENTRY, ...argv], { cwd, encoding: 'utf8' });
  return { cwd, status: r.status, stdout: r.stdout, stderr: r.stderr, out: () => JSON.parse(r.stdout), error: () => JSON.parse(r.stderr).error };
}
const put = (cwd, name, value) => { writeFileSync(path.join(cwd, name), typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`); return name; };
const checked = (C, book) => C.sealBook(book);

// ---- list -----------------------------------------------------------------------------------------------------

test('list: every registered name with its input domains and every allowed value', () => {
  const r = run(['list']);
  assert.equal(r.status, 0, r.stderr);
  const books = r.out();
  assert.deepEqual(books.map((b) => b.name), ['airline-refunds', 'engineering', 'kiro-workspace-demo', 'kiroween-prizes', 'png-1997']);
  const airline = books.find((b) => b.name === 'airline-refunds');
  assert.deepEqual(airline.inputs, {
    fare: ['basic', 'standard', 'flex', 'award'],
    disruption: ['none', 'delay_under_3h', 'delay_3h_plus', 'cancelled'],
    cancelled_within_24h: [false, true],
    ticket_state: ['unused', 'partly_used', 'no_show'],
  });
  for (const b of books) {
    const file = JSON.parse(readFileSync(path.join(ROOT, 'catalog', 'rulebooks', `${b.name}.json`), 'utf8')).book;
    assert.deepEqual(b.inputs, file.inputs, b.name);
  }
  assert.deepEqual(run(['list', '--native']).out().find((b) => b.name === 'airline-refunds').inputs, Object.keys(airline.inputs));
  assert.equal(run(['list', 'x']).status, 2);
});

// ---- check ----------------------------------------------------------------------------------------------------

test('check: all five approved books pass with the full report shape', () => {
  const r = run(['check']);
  assert.equal(r.status, 0, r.stderr);
  const reports = r.out();
  assert.equal(reports.length, 5);
  for (const x of reports) {
    assert.deepEqual(Object.keys(x), ['name', 'passed', 'total', 'covered', 'dead', 'problems', 'precedentFailures']);
    assert.equal(x.passed, true);
    assert.equal(x.covered, x.total);
    assert.deepEqual([x.dead, x.problems, x.precedentFailures], [[], [], []]);
  }
  assert.equal(reports.find((x) => x.name === 'airline-refunds').total, 96);
  assert.equal(run(['check', 'airline-refunds']).out()[0].total, 96);
  assert.deepEqual(Object.keys(run(['check', '--native']).out()[0]), ['name', 'passed', 'total', 'precedentFailures']);
});

test('check original: the ten-clause airline draft has 36 covered, 54 conflicting and 6 uncovered fact sets', () => {
  const r = run(['check', 'original']);
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stderr, '');
  const [x] = r.out();
  assert.equal(x.name, 'airline-refunds');
  assert.equal(x.passed, false);
  assert.equal(x.total, 96);
  assert.equal(x.covered, 36);
  assert.deepEqual(x.dead, []);
  assert.deepEqual(x.precedentFailures, []);
  assert.equal(x.problems.filter((p) => p.kind === 'conflict').length, 54);
  assert.equal(x.problems.filter((p) => p.kind === 'gap').length, 6);
  assert.equal(x.problems.length, 60);
  const first = x.problems[0];
  assert.deepEqual(Object.keys(first), ['facts', 'kind', 'rules']);
  assert.deepEqual(first, {
    facts: { fare: 'basic', disruption: 'none', cancelled_within_24h: true, ticket_state: 'unused' },
    kind: 'conflict',
    rules: ['R1 \u00b7 Basic fares are non-refundable.', 'R5 \u00b7 Any booking cancelled within 24 hours of purchase is refunded in full.'],
  });
  for (const p of x.problems) {
    if (p.kind === 'gap') assert.deepEqual(p.rules, []);
    else assert.ok(p.rules.length >= 2 && p.rules.every((s) => /^R\d+ \u00b7 \S/.test(s)));
  }
  // The same book, written as a raw file and as a checked file, gives the same report.
  const cwd = tmp();
  return lib('catalog', 'src', 'historical.mjs').then(async (H) => {
    const C = await lib('catalog', 'src', 'core.mjs');
    const b = H.airlineBaseline();
    const original = { ...b, rules: b.rules.filter((q) => q.id !== 'R11').map((q) => ({ ...q, overrides: [] })), precedents: [] };
    put(cwd, 'raw.json', original);
    put(cwd, 'sealed.json', checked(C, original));
    assert.deepEqual(run(['check', 'raw.json'], { cwd }).out(), [x]);
    const sealed = run(['check', 'sealed.json'], { cwd });
    assert.equal(sealed.status, 1);
    assert.deepEqual(sealed.out(), [x]);
  });
});

test('check <file>: dead rules and failing saved cases are reported as records, not counts', async () => {
  const cwd = tmp();
  const book = JSON.parse(readFileSync(path.join(ROOT, 'catalog', 'rulebooks', 'airline-refunds.json'), 'utf8')).book;
  const edited = structuredClone(book);
  // Z is always overridden by Y (same outcome, so no conflict): a dead rule. The saved case wrong breaks a promise.
  const same = { when: { fare: 'basic' }, then: { decide: 'no_refund' }, status: 'approved' };
  edited.rules.push({ id: 'Z', source: 'Basic fares are refunded nothing, once.', ...same, overrides: ['R11'] }, { id: 'Y', source: 'Basic fares are refunded nothing, twice.', ...same, overrides: ['R11', 'Z'] });
  for (const r of edited.rules) if (['R5', 'R6', 'R7', 'R9', 'R10'].includes(r.id)) r.overrides.push('Y');
  edited.precedents = [...book.precedents, { id: 'wrong', facts: book.precedents[0].facts, expected: 'no_refund' }];
  put(cwd, 'edited.json', edited);
  const r = run(['check', 'edited.json'], { cwd });
  assert.equal(r.status, 1);
  const [x] = r.out();
  assert.equal(x.passed, false);
  assert.deepEqual(x.precedentFailures, [{ id: 'wrong', expected: 'no_refund', actual: 'full_refund' }]);
  assert.deepEqual(x.dead, ['Z']);
  assert.deepEqual(x.problems, []);
  // An unusable book is reported, not silently empty.
  const unusable = structuredClone(book);
  unusable.rules[0].overrides = ['R11'];
  unusable.rules.find((r) => r.id === 'R11').overrides = ['R1'];
  put(cwd, 'cycle.json', unusable);
  const cyc = run(['check', 'cycle.json'], { cwd });
  assert.equal(cyc.status, 1);
  assert.equal(cyc.out()[0].problems[0].kind, 'invalid');
  assert.equal(run(['check', 'missing-book']).status, 2);
  put(cwd, 'bad.json', '{ nope');
  assert.equal(run(['check', 'bad.json'], { cwd }).status, 2);
});

// ---- preview --------------------------------------------------------------------------------------------------

async function material() {
  const C = await lib('catalog', 'src', 'core.mjs');
  const H = await lib('catalog', 'src', 'historical.mjs');
  return { C, H };
}

/** Baseline, candidate and source in one directory, the caller in another. */
function layout(C, baseline, candidate, { sealed = false } = {}) {
  const files = tmp();
  put(files, 'old.json', sealed ? checked(C, baseline) : baseline);
  put(files, 'new.json', sealed ? checked(C, candidate) : candidate);
  put(files, 'new.md', C.renderPolicyMarkdown(candidate));
  const abs = (n) => path.join(files, n);
  return { files, old: abs('old.json'), cand: abs('new.json'), md: abs('new.md') };
}

test('preview: broad airline candidate changes 2, explains 6, reverses the protected case, exit 1', async () => {
  const { C, H } = await material();
  const { old, cand, md } = layout(C, H.airlineBaseline(), H.airlineBroad());
  const r = run(['preview', cand, md, old]);
  assert.equal(r.status, 1, r.stderr);
  const out = r.out();
  assert.deepEqual(Object.keys(out), ['passed', 'structural', 'cases', 'lost', 'sources', 'changes', 'explanationOnly']);
  assert.equal(out.passed, false);
  // The complete normal structural check of the candidate, whatever else fails.
  assert.deepEqual(out.structural, { passed: true, total: 96, covered: 96, dead: [], problems: [] });
  assert.equal(out.changes.length, 2);
  assert.equal(out.explanationOnly, 6);
  // Only the candidate's own named case that no longer holds. Both named cases are still present, so nothing is lost.
  assert.deepEqual(out.cases, [{ id: 'preserve', expected: 'travel_credit', actual: 'full_refund' }]);
  assert.deepEqual(out.lost, []);
  // The Markdown matches the rules verbatim.
  assert.deepEqual(out.sources, []);
  assert.deepEqual(out.changes.map((c) => c.expected), [false, true]);
  assert.deepEqual(out.changes[0].facts, { fare: 'standard', disruption: 'none', cancelled_within_24h: false, ticket_state: 'unused' });
});

test('preview: narrow airline candidate changes 1, explains 23, reverses nothing, exit 0, from another directory', async () => {
  const { C, H } = await material();
  const { old, cand, md } = layout(C, H.airlineBaseline(), H.airlineNarrow(), { sealed: true });
  const caller = tmp();
  const relative = (f) => path.relative(caller, f);
  const r = run(['preview', relative(cand), relative(md), relative(old)], { cwd: caller });
  assert.equal(r.status, 0, r.stderr);
  const out = r.out();
  assert.equal(out.passed, true);
  assert.deepEqual(out.structural, { passed: true, total: 96, covered: 96, dead: [], problems: [] });
  assert.deepEqual([out.cases, out.lost, out.sources], [[], [], []]);
  assert.equal(out.changes.length, 1);
  assert.equal(out.explanationOnly, 23);
  assert.deepEqual(out.changes[0], {
    facts: { fare: 'standard', disruption: 'delay_under_3h', cancelled_within_24h: false, ticket_state: 'unused' },
    before: 'travel_credit',
    after: 'full_refund',
    expected: true,
  });
  assert.deepEqual(readdirSync(caller), []);
  // Without a baseline file the registered, installed airline-refunds book is the baseline.
  const installed = run(['preview', cand, md]);
  assert.equal(installed.status, 0, installed.stderr);
  assert.equal(installed.out().changes.length, 0);
  assert.equal(installed.out().passed, true);
});

test('preview: shipping and workspace editions', async () => {
  const { C, H } = await material();
  const ship = layout(C, H.shippingBaseline(), H.shippingCandidate());
  const s = run(['preview', ship.cand, ship.md, ship.old]);
  assert.equal(s.status, 0, s.stderr);
  assert.equal(s.out().changes.length, 1);
  assert.deepEqual(s.out().changes[0], { facts: { service: 'standard', arrival: 'late', zone: 'local' }, before: 'no_credit', after: 'service_credit', expected: true });
  assert.deepEqual(s.out().structural, { passed: true, total: 8, covered: 8, dead: [], problems: [] });
  assert.deepEqual([s.out().cases, s.out().lost, s.out().sources], [[], [], []]);
  assert.equal(s.out().explanationOnly, 1);
  const kiro = layout(C, H.kiroBaseline(), H.kiroNarrow());
  const k = run(['preview', kiro.cand, kiro.md, kiro.old]);
  assert.equal(k.status, 0, k.stderr);
  assert.equal(k.out().changes.length, 1);
  assert.deepEqual(k.out().structural, { passed: true, total: 2, covered: 2, dead: [], problems: [] });
  assert.deepEqual([k.out().cases, k.out().lost, k.out().sources], [[], [], []]);
  // The registered kiro-workspace-demo edition is the baseline when no file is named.
  const k2 = run(['preview', kiro.cand, kiro.md]);
  assert.equal(k2.status, 0, k2.stderr);
  assert.deepEqual(k2.out().changes.map((c) => [c.before, c.after]), [['deny', 'allow']]);
  // A broad workspace candidate reverses the protected setting.
  const broad = layout(C, H.kiroBaseline(), H.kiroBroad());
  const b = run(['preview', broad.cand, broad.md, broad.old]);
  assert.equal(b.status, 1);
  assert.deepEqual(b.out().cases, [{ id: 'preserve', expected: 'deny', actual: 'allow' }]);
  assert.deepEqual(b.out().lost, []);
});

test('preview: a source that does not match its rules fails the structural gate; malformed input is refused', async () => {
  const { C, H } = await material();
  const { old, cand, md } = layout(C, H.airlineBaseline(), H.airlineNarrow());
  const stale = path.join(path.dirname(md), 'stale.md');
  writeFileSync(stale, readFileSync(md, 'utf8').replace('R8. For delays', 'R8. Under'));
  const r = run(['preview', cand, stale, old]);
  assert.equal(r.status, 1);
  assert.equal(r.out().passed, false);
  // The rules are fine; the clause's paragraph is not. `affected` counts the assignments in which R8 matches.
  assert.equal(r.out().structural.passed, true);
  assert.equal(r.out().sources.length, 1);
  assert.deepEqual(Object.keys(r.out().sources[0]), ['id', 'why', 'affected']);
  assert.deepEqual([r.out().sources[0].id, r.out().sources[0].why], ['R8', 'changed or duplicated']);
  assert.ok(r.out().sources[0].affected > 0);
  const tampered = path.join(path.dirname(md), 'tampered.json');
  const sealed = checked(C, H.airlineNarrow());
  sealed.book.rules[0].source = 'Changed after sealing.';
  writeFileSync(tampered, JSON.stringify(sealed));
  const t = run(['preview', tampered, md, old]);
  assert.equal(t.status, 2);
  assert.equal(t.error().code, 'checksum-mismatch');
  assert.equal(run(['preview', cand, md, path.join(path.dirname(md), 'nope.json')]).status, 2);
  assert.equal(run(['preview', cand, md, 'engineering']).error().code, 'inputs-differ');
});

test('preview --native keeps the review envelope', () => {
  const cwd = tmp();
  mkdirSync(path.join(cwd, 'rulebooks'));
  mkdirSync(path.join(cwd, 'policies'));
  cpSync(path.join(ROOT, 'catalog', 'rulebooks', 'engineering.json'), path.join(cwd, 'rulebooks', 'engineering.json'));
  cpSync(path.join(ROOT, 'catalog', 'policies', 'engineering.md'), path.join(cwd, 'policies', 'engineering.md'));
  cpSync(path.join(cwd, 'rulebooks', 'engineering.json'), path.join(cwd, 'cand.json'));
  const r = run(['preview', 'cand.json', 'cand.md', 'engineering', '--native'], { cwd });
  assert.equal(r.status, 2);
  const ok = run(['preview', 'cand.json', 'engineering', '--native'], { cwd });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.out().schema, 'loom.workspace-review/1');
  assert.equal(ok.out().promotable, true);
  const publicOne = run(['preview', 'cand.json', 'engineering'], { cwd });
  assert.equal(publicOne.status, 0, publicOne.stderr);
  assert.equal(publicOne.out().passed, true);
  assert.deepEqual(publicOne.out().changes, []);
});

// ---- impact ---------------------------------------------------------------------------------------------------

test('impact: no argument is active R8 against the early R2 change, exactly one changed outcome', () => {
  const r = run(['impact']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.out(), [{
    facts: { fare: 'standard', disruption: 'none', cancelled_within_24h: false, ticket_state: 'unused' },
    before: 'travel_credit',
    after: 'full_refund',
  }]);
  const native = run(['impact', '--native']);
  assert.equal(native.out().candidate.kind, 'bundled-amendment');
});

test('impact: file forms give the ordered array; nothing changed is an empty array; malformed input is rejected', async () => {
  const { C, H } = await material();
  const { old, cand, md } = layout(C, H.airlineBaseline(), H.airlineBroad());
  const caller = tmp();
  const r = run(['impact', cand, md, old], { cwd: caller });
  assert.equal(r.status, 0, r.stderr);
  const out = r.out();
  assert.equal(out.length, 2);
  assert.deepEqual(Object.keys(out[0]), ['facts', 'before', 'after']);
  assert.deepEqual(out.map((c) => c.facts.disruption), ['none', 'delay_under_3h']);
  // Candidate against the registered book of its name.
  const active = path.join(ROOT, 'catalog', 'rulebooks', 'airline-refunds.json');
  const same = run(['impact', active, active], { cwd: caller });
  assert.equal(same.status, 0, same.stderr);
  assert.deepEqual(same.out(), []);
  assert.equal(run(['impact', cand], { cwd: caller }).out().length, 1);
  // Malformed.
  const bad = path.join(caller, 'bad.json');
  writeFileSync(bad, '{ not json');
  assert.equal(run(['impact', bad], { cwd: caller }).status, 2);
  writeFileSync(bad, JSON.stringify({ name: 'x', inputs: { a: [] }, rules: [] }));
  const invalid = run(['impact', bad, 'airline-refunds'], { cwd: caller });
  assert.equal(invalid.status, 2);
  assert.equal(invalid.error().code, 'invalid-candidate');
  assert.equal(run(['impact', path.join(caller, 'missing.json')], { cwd: caller }).status, 2);
});

test('impact --git: the committed checked revision against the working file gives the same public array', async () => {
  const { C, H } = await material();
  const cwd = tmp();
  mkdirSync(path.join(cwd, 'rulebooks'));
  mkdirSync(path.join(cwd, 'policies'));
  const baseline = H.airlineBaseline();
  const broad = H.airlineBroad();
  const committed = `${JSON.stringify(checked(C, baseline), null, 2)}\n`;
  writeFileSync(path.join(cwd, 'rulebooks', 'airline-refunds.json'), `${JSON.stringify(checked(C, broad), null, 2)}\n`);
  const git = { toplevel: () => cwd, head: () => 'b'.repeat(40), read: (_top, _commit, rel) => (rel === 'rulebooks/airline-refunds.json' ? committed : null) };
  const r = await dispatchPublic(['impact', '--git', 'airline-refunds'], { cwd, env: {}, git });
  assert.equal(r.exit, 0, r.stderr);
  const viaGit = JSON.parse(r.stdout);
  assert.ok(Array.isArray(viaGit));
  assert.equal(viaGit.length, 2);
  const files = layout(C, baseline, broad);
  assert.deepEqual(run(['impact', files.cand, files.old]).out(), viaGit);
  // A tampered committed copy is refused; the output is never a partial array.
  const tampered = JSON.parse(committed);
  tampered.book.rules[0].source = 'Changed.';
  const bad = await dispatchPublic(['impact', '--git', 'airline-refunds'], { cwd, env: {}, git: { ...git, read: () => JSON.stringify(tampered) } });
  assert.equal(bad.exit, 2);
  assert.equal(bad.stdout, '');
  assert.equal(JSON.parse(bad.stderr).error.code, 'checksum-mismatch');
  assert.deepEqual(readdirSync(cwd).sort(), ['policies', 'rulebooks']);
});
