// Root-process regressions: every public API is run as `node bin/as-promised.mjs <command> ...` in a child process,
// from a synthetic directory (paths relative to the caller), with the inherited environment (TEMP/TMP and nothing else
// added). Git fixtures are confined to the temporary directory. The working repository is only read.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = path.join(ROOT, 'bin', 'as-promised.mjs');
const made = [];
const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), 'pe-root-')); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const lib = (...p) => import(pathToFileURL(path.join(ROOT, ...p)).href);

/** One root process. out(): the parsed stdout; error(): the parsed stderr error. */
function run(argv, { cwd = tmp(), input } = {}) {
  const r = spawnSync(process.execPath, [ENTRY, ...argv], { cwd, encoding: 'utf8', input });
  return { cwd, status: r.status, stdout: r.stdout, stderr: r.stderr, out: () => JSON.parse(r.stdout), error: () => JSON.parse(r.stderr).error };
}
const put = (cwd, name, value) => { writeFileSync(path.join(cwd, name), typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`); return name; };
const read = (cwd, name) => JSON.parse(readFileSync(path.join(cwd, name), 'utf8'));
const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const LIBRARY = path.join(ROOT, 'calculation-policies', 'library-lending.json');
const policy = (cwd, name = 'library.json') => { cpSync(LIBRARY, path.join(cwd, name)); return name; };

// ---- primary routes ---------------------------------------------------------------------------------------------

test('decide: no argument is LA-204; the five registered bookings keep their ids, routes and facts, traces in English lexicographic order', async () => {
  const none = run(['decide']);
  assert.equal(none.status, 0, none.stderr);
  assert.equal(none.out().booking, 'LA-204');
  const { BOOKINGS } = await lib('catalog', 'src', 'released-data.mjs');
  const english = new Intl.Collator('en');
  for (const b of BOOKINGS) {
    const r = run(['decide', b.id]);
    assert.equal(r.status, 0, `${b.id}: ${r.stderr}`);
    const out = r.out();
    assert.equal(out.booking, b.id);
    assert.equal(out.route, b.route);
    assert.deepEqual(out.facts, b.facts);
    const ids = out.trace.map((t) => t.id);
    assert.deepEqual(ids, [...ids].sort((a, c) => english.compare(a, c)), `${b.id} trace order`);
    assert.deepEqual(out.deciding, [...out.deciding].sort((a, c) => english.compare(a, c)));
    for (const row of out.trace) assert.deepEqual(row.overriddenBy, [...row.overriddenBy].sort((a, c) => english.compare(a, c)));
    assert.deepEqual(out.winners.map((w) => w.id), out.deciding);
  }
  const la204 = run(['decide', 'LA-204']).out();
  assert.deepEqual(la204.trace.map((t) => t.id), ['R1', 'R11', 'R6']);
  assert.deepEqual(la204.deciding, ['R6']);
  assert.equal(la204.outcome, 'full_refund');
  assert.deepEqual(Object.keys(la204.trace[0]), ['id', 'source', 'matched', 'effect', 'overriddenBy']);
  assert.equal(run(['decide', 'LA-999']).status, 2);
});

test('list, query, consult, check, drift: each public word answers from the root process', () => {
  const facts = '{"fare":"basic","disruption":"cancelled","cancelled_within_24h":false,"ticket_state":"unused"}';
  assert.ok(run(['list']).out().some((b) => b.name === 'airline-refunds'));
  assert.deepEqual(run(['list']).out()[0].inputs.cancelled_within_24h, [false, true]);
  const q = run(['query', 'airline-refunds', facts]);
  assert.equal(q.status, 0);
  assert.deepEqual(q.out().trace.map((t) => t.id), ['R1', 'R11', 'R6']);
  assert.equal(run(['consult', 'airline-refunds', facts, 'winners']).status, 0);
  assert.equal(run(['check']).out().length, 5);
  assert.equal(run(['drift']).status, 0);
});

test('impact: no argument is the bundled amendment; a candidate names its book; --git distinguishes a folder without Git from a repository without commits', () => {
  const bundled = run(['impact', '--native']);
  assert.equal(bundled.status, 0, bundled.stderr);
  assert.equal(bundled.out().candidate.kind, 'bundled-amendment');
  assert.equal(bundled.out().decisionChanges.changed, 1);

  const cwd = tmp();
  mkdirSync(path.join(cwd, 'rulebooks'));
  mkdirSync(path.join(cwd, 'policies'));
  for (const name of ['engineering', 'png-1997']) {
    cpSync(path.join(ROOT, 'catalog', 'rulebooks', `${name}.json`), path.join(cwd, 'rulebooks', `${name}.json`));
    cpSync(path.join(ROOT, 'catalog', 'policies', `${name}.md`), path.join(cwd, 'policies', `${name}.md`));
  }
  cpSync(path.join(cwd, 'rulebooks', 'engineering.json'), path.join(cwd, 'candidate.json'));
  const inferred = run(['impact', 'candidate.json', '--native'], { cwd });
  assert.equal(inferred.status, 0, inferred.stderr);
  assert.equal(inferred.out().base.name, 'engineering');
  assert.equal(inferred.out().promises.counts.upheld, 2);

  const unavailable = run(['impact', '--git', 'engineering'], { cwd });
  assert.equal(unavailable.status, 2);
  assert.equal(unavailable.error().code, 'git-not-a-repository');

  const init = spawnSync('git', ['init', '--quiet'], { cwd, encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  const gitDir = path.join(cwd, '.git');
  const before = readdirSync(gitDir).sort();
  const unborn = run(['impact', '--git', 'engineering'], { cwd });
  assert.equal(unborn.status, 2);
  assert.equal(unborn.error().code, 'git-no-revision');
  assert.match(unborn.error().message, /no commits yet/);
  assert.equal(unborn.stdout, '');
  assert.deepEqual(readdirSync(gitDir).sort(), before, '.git is untouched');
});

test('preview and approve: legacy forms run from the root; approval needs --reviewed and no separate digest', () => {
  const cwd = tmp();
  mkdirSync(path.join(cwd, 'rulebooks'));
  mkdirSync(path.join(cwd, 'policies'));
  cpSync(path.join(ROOT, 'catalog', 'rulebooks', 'engineering.json'), path.join(cwd, 'rulebooks', 'engineering.json'));
  cpSync(path.join(ROOT, 'catalog', 'policies', 'engineering.md'), path.join(cwd, 'policies', 'engineering.md'));
  const book = read(cwd, 'rulebooks/engineering.json').book;
  const edited = structuredClone(book);
  edited.rules[1].source = 'Allow ordinary edits inside the project, including rule drafts and notes.';
  put(cwd, 'cand.json', edited);
  put(cwd, 'cand.md', readFileSync(path.join(cwd, 'policies', 'engineering.md'), 'utf8').replace(book.rules[1].source, edited.rules[1].source));
  const preview = run(['preview', 'cand.json', 'cand.md', 'engineering', '--native'], { cwd });
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(preview.out().promotable, true);
  const bookText = readFileSync(path.join(cwd, 'rulebooks', 'engineering.json'), 'utf8');
  const without = run(['approve', 'cand.json', 'cand.md'], { cwd });
  assert.equal(without.status, 1);
  assert.equal(without.error().code, 'needs-approval');
  assert.equal(readFileSync(path.join(cwd, 'rulebooks', 'engineering.json'), 'utf8'), bookText);
  const approved = run(['approve', 'cand.json', 'cand.md', '--reviewed'], { cwd });
  assert.equal(approved.status, 0, approved.stderr);
  assert.equal(approved.out().status, 'applied');
  assert.equal(read(cwd, 'rulebooks/engineering.json').book.rules[1].source, edited.rules[1].source);
  assert.ok(existsSync(path.join(cwd, 'rulebooks', '.approvals')));
});

// ---- typed ------------------------------------------------------------------------------------------------------

test('typed-example: the list, and a named facts section that is one raw object', () => {
  const list = run(['typed-example']).out();
  assert.ok(Array.isArray(list) && list.length >= 3);
  for (const e of list) {
    const facts = run(['typed-example', e.name, 'facts']).out();
    assert.ok(facts && typeof facts === 'object' && !Array.isArray(facts), e.name);
  }
  assert.equal(run(['typed-example', 'no-such']).error().code, 'UNKNOWN_EXAMPLE');
});

test('typed-eval: the library two-day equipment loan defaults to the full trace; lower evidence levels drop it', () => {
  const cwd = tmp();
  const file = policy(cwd);
  const facts = put(cwd, 'facts.json', { kind: 'equipment', due: '2026-04-01', returned: '2026-04-03' });
  const full = run(['typed-eval', file, facts], { cwd });
  assert.equal(full.status, 0, full.stderr);
  const out = full.out();
  assert.deepEqual(out.outputs, { daysLate: 2, feeCents: 300 });
  assert.deepEqual(out.deciding, { daysLate: 'L1', feeCents: 'L3' });
  assert.deepEqual(out.trace.map((t) => t.id), ['L1', 'L3', 'L4']);
  const deciding = run(['typed-eval', file, facts, '--evidence', 'deciding'], { cwd }).out();
  assert.deepEqual(Object.keys(deciding), ['outputs', 'deciding']);
  assert.deepEqual(Object.keys(run(['typed-eval', file, facts, '--evidence', 'result'], { cwd }).out()), ['outputs']);
  assert.deepEqual(run(['typed-eval', file, facts, '--evidence', 'full', '--outputs', 'daysLate'], { cwd }).out().outputs, { daysLate: 2 });
  assert.equal(run(['typed-eval', file], { cwd }).status, 2);
});

test('typed-consult: <book> <facts> [goal] [--evidence] with a Boolean final flag is a real public-explore consultation', () => {
  const cwd = tmp();
  const file = policy(cwd);
  const facts = put(cwd, 'facts.json', { returned: '2026-04-03' });
  const plain = run(['typed-consult', file, facts, 'feeCents'], { cwd });
  assert.equal(plain.status, 0, plain.stderr);
  assert.equal(plain.out().complete, true, 'books and equipment both pay 300: the value is known, no one clause decides it');
  assert.deepEqual(plain.out().outputs, { feeCents: 300 });
  assert.equal(plain.out().nextQuestion, null);
  assert.equal(plain.out().evidence, undefined);
  const flagged = run(['typed-consult', file, facts, 'feeCents', '--evidence'], { cwd });
  assert.equal(flagged.status, 0, flagged.stderr);
  assert.ok(flagged.out().evidence, 'a bare --evidence adds the trace evidence');
  const full = run(['typed-consult', file, facts, '--goal', 'feeCents', '--evidence', 'full'], { cwd }).out();
  assert.ok(full.evidence);
  const done = put(cwd, 'done.json', { kind: 'equipment', due: '2026-04-01', returned: '2026-04-03' });
  const answered = run(['typed-consult', file, done, 'feeCents', '--evidence'], { cwd }).out();
  assert.equal(answered.complete, true);
  assert.deepEqual(answered.outputs, { feeCents: 300 });
  assert.equal(run(['typed-consult', file, facts, 'nope'], { cwd }).status, 2);
});

const pricing = (both) => ({
  inputs: { premium: { type: 'boolean' }, night: { type: 'boolean' } },
  steps: [{ id: 'Charge', source: `premium and night pays ${both}`, expr: { op: 'choose', cases: [{ when: { op: 'and', args: [{ ref: 'premium' }, { ref: 'night' }] }, clause: 'P', then: both }], fallback: { clause: 'F', then: 12 } } }],
  outputs: { charge: 'Charge' },
});

test('typed-probe: both revisions on the same one-field and two-field variants of the seed, through the root', () => {
  const cwd = tmp();
  put(cwd, 'before.json', pricing(45));
  put(cwd, 'after.json', pricing(70));
  put(cwd, 'seed.json', { premium: false, night: false });
  const single = run(['typed-probe', 'before.json', 'after.json', 'seed.json'], { cwd });
  assert.equal(single.status, 0, single.stderr);
  const s = single.out();
  assert.deepEqual([s.tested, s.unchanged, s.changed, s.invalid], [2, 2, 0, 0]);
  assert.deepEqual([s.witnesses, s.errors, s.truncated], [[], [], false]);
  const pairs = run(['typed-probe', 'before.json', 'after.json', 'seed.json', '--pairs'], { cwd });
  assert.equal(pairs.status, 0, pairs.stderr);
  const p = pairs.out();
  assert.deepEqual([p.tested, p.unchanged, p.changed, p.invalid], [3, 2, 1, 0]);
  assert.deepEqual([p.witnesses[0].facts, p.witnesses[0].before, p.witnesses[0].after, p.witnesses[0].changedOutputs], [{ premium: true, night: true }, { charge: 45 }, { charge: 70 }, ['charge']]);
  const inline = run(['typed-probe', 'before.json', 'after.json', '{"premium":true,"night":false}', '--limit', '1'], { cwd }).out();
  assert.deepEqual([inline.tested, inline.truncated], [1, true]);
  const first = run(['typed-probe', 'before.json', 'after.json', 'seed.json', '--pairs', '--limit', '1'], { cwd }).out();
  assert.deepEqual([first.tested, first.changed, first.witnesses[0].field, first.witnesses[0].fields, first.witnesses[0].facts, first.witnesses[0].before, first.witnesses[0].after], [1, 1, 'premium', ['premium', 'night'], { premium: true, night: true }, { charge: 45 }, { charge: 70 }]);
  for (const bad of ['0', '257', '1.5', 'x', '-3']) assert.equal(run(['typed-probe', 'before.json', 'after.json', 'seed.json', '--limit', bad], { cwd }).status, 2, bad);
  assert.equal(run(['typed-probe', 'before.json', 'after.json'], { cwd }).status, 2);
  assert.equal(run(['typed-probe', 'before.json', 'after.json', '{"nope":1}'], { cwd }).error().code, 'BAD_INPUT');
});

test('typed-what-if: one supplied input at a time; goal, --all and a fourth positional limit through the root', () => {
  const cwd = tmp();
  put(cwd, 'book.json', pricing(45));
  put(cwd, 'supplied.json', { premium: false });
  const r = run(['typed-what-if', 'book.json', 'supplied.json'], { cwd });
  assert.equal(r.status, 0, r.stderr);
  const out = r.out();
  assert.deepEqual(out.before.outputs, { charge: 12 });
  assert.deepEqual([out.alternatives[0].after.outputs, out.alternatives[0].after.needed, out.alternatives[0].after.nextQuestion], [{}, { charge: 'night' }, 'night']);
  assert.deepEqual([out.tested, out.candidateCount, out.exhaustive, out.errors], [1, 1, true, []]);
  assert.equal(run(['typed-what-if', 'book.json', 'supplied.json', 'charge'], { cwd }).out().goal, 'charge');
  assert.equal(run(['typed-what-if', 'book.json', 'supplied.json', '--all'], { cwd }).out().goal, null);

  put(cwd, 'wide.json', { inputs: { a: { type: 'integer', min: 0 }, b: { type: 'integer', min: 0 } }, steps: [{ id: 'S', source: 'a+b over 1000', expr: { op: 'ge', args: [{ op: 'add', args: [{ ref: 'a' }, { ref: 'b' }] }, 1000] } }], outputs: { big: 'S' } });
  put(cwd, 'wide-facts.json', { a: 10, b: 10 });
  const limited = run(['typed-what-if', 'wide.json', 'wide-facts.json', 'big', '4'], { cwd });
  assert.equal(limited.status, 0, limited.stderr);
  assert.deepEqual([limited.out().tested, limited.out().limit, limited.out().exhaustive, limited.out().candidateCount > 4], [4, 4, false, true]);
  const allLimited = run(['typed-what-if', 'wide.json', 'wide-facts.json', '--all', '3'], { cwd }).out();
  assert.deepEqual([allLimited.limit, allLimited.tested], [3, 3]);
  assert.equal(run(['typed-what-if', 'wide.json', 'wide-facts.json', '5'], { cwd }).out().limit, 5);
  assert.equal(run(['typed-what-if', 'wide.json', 'wide-facts.json', 'big', '256'], { cwd }).out().limit, 256);
  for (const bad of ['0', '257', '-1', '2.5', 'many', '1e2']) assert.equal(run(['typed-what-if', 'wide.json', 'wide-facts.json', 'big', bad], { cwd }).status, 2, bad);
  assert.equal(run(['typed-what-if', 'wide.json', 'wide-facts.json', '--all', 'big'], { cwd }).status, 2, 'goal and --all together');
  assert.equal(run(['typed-what-if', 'wide.json', 'wide-facts.json', 'big', '4', '5'], { cwd }).status, 2);
});

test('typed-what-if: the native multi-edit goal search stays reachable with --target and --editable', () => {
  const cwd = tmp();
  const book = 'booking.json';
  cpSync(path.join(ROOT, 'typed', 'fixtures', 'booking.policy.json'), path.join(cwd, book));
  const facts = put(cwd, 'facts.json', { start: '2024-03-28', end: '2024-04-05', tier: 'plus' });
  const native = run(['typed-what-if', book, facts, 'nights', '--target', '7'], { cwd });
  assert.equal(native.status, 0, native.stderr);
  assert.equal(native.out().format, 'loom-typed-what-if-1');
  assert.ok(native.out().edits.length > 0);
  assert.equal(run(['typed-what-if', book, facts, 'nights', '5', '--target', '7'], { cwd }).status, 2);
  const all = run(['typed-what-if', book, facts], { cwd });
  assert.equal(all.status, 0, all.stderr);
  assert.equal(all.out().goal, null);
  assert.deepEqual(Object.keys(all.out().before.outputs).sort(), ['cancelBy', 'confirm', 'nights', 'startsWorking', 'workdays']);
  const pub = run(['typed-what-if', book, facts, 'nights'], { cwd });
  assert.equal(pub.out().goal, 'nights');
  assert.equal(pub.out().before.outputs.nights, 8);
  assert.ok(pub.out().alternatives.some((v) => v.field === 'end' && v.after.outputs.nights === 1));
  assert.equal(pub.out().format, undefined, 'the ordered contract has no format key');
});

test('typed-probe and typed-what-if: --goal, --focus or --limits select the rich report with its format and named fields', () => {
  const cwd = tmp();
  put(cwd, 'before.json', pricing(45));
  put(cwd, 'after.json', pricing(70));
  put(cwd, 'seed.json', { premium: false, night: false });
  put(cwd, 'supplied.json', { premium: false });
  put(cwd, 'book.json', pricing(45));
  const probe = run(['typed-probe', 'before.json', 'after.json', 'seed.json', '--pairs', '--limits', '{}'], { cwd });
  assert.equal(probe.status, 0, probe.stderr);
  assert.equal(probe.out().format, 'loom-typed-probe-changes-1');
  assert.equal(probe.out().witnesses[0].field, 'premium + night');
  const scoped = run(['typed-probe', 'before.json', 'after.json', 'seed.json', '--goal', 'charge'], { cwd }).out();
  assert.deepEqual([scoped.format, scoped.scope], ['loom-typed-probe-changes-1', 'goal']);
  const whatIf = run(['typed-what-if', 'book.json', 'supplied.json', 'charge', '--limits', '{}'], { cwd }).out();
  assert.equal(whatIf.format, 'loom-typed-what-if-inputs-1');
  assert.deepEqual(whatIf.goals, ['charge']);
});

test('typed-review, typed-seal, typed-replay: a plain report, a sealed receipt, a replay that recomputes', async () => {
  const cwd = tmp();
  const name = run(['typed-example']).out()[0].name;
  for (const section of ['before', 'after', 'profile']) put(cwd, `${section}.json`, run(['typed-example', name, section, ...(section === 'profile' ? ['--native'] : [])]).stdout);
  const review = run(['typed-review', 'before.json', 'after.json', 'profile.json'], { cwd });
  assert.ok([0, 1].includes(review.status), review.stderr);
  assert.equal(typeof review.out().passed, 'boolean');
  assert.equal(review.status, review.out().passed ? 0 : 1);
  const sealed = run(['typed-seal', 'before.json', 'after.json', 'profile.json'], { cwd });
  assert.equal(sealed.status, 0, sealed.stderr);
  put(cwd, 'receipt.json', sealed.stdout);
  const replay = run(['typed-replay', 'receipt.json'], { cwd });
  assert.equal(replay.status, 0, replay.stderr);
  assert.deepEqual(Object.keys(replay.out()), ['verified', 'fingerprint', 'report'], 'the default answer is the verified envelope');
  assert.equal(replay.out().verified, true);
  assert.equal(replay.out().fingerprint, read(cwd, 'receipt.json').fingerprint);
  assert.deepEqual(replay.out().report, read(cwd, 'receipt.json').report);
  assert.equal(replay.out().ok, undefined, 'the review engine\'s low-level fields live under native');
  assert.equal(replay.out().report.total, 8);
  // --diagnostics: the same verified report, with the review engine's own diagnostics from the same replay
  const diagnostics = run(['typed-replay', 'receipt.json', '--diagnostics'], { cwd });
  assert.equal(diagnostics.status, 0, diagnostics.stderr);
  assert.deepEqual(Object.keys(diagnostics.out()), ['verified', 'fingerprint', 'report', 'native']);
  assert.deepEqual(diagnostics.out().report, replay.out().report);
  assert.equal(diagnostics.out().native.fingerprintValid, true);
  // A receipt whose report says something else, with its fingerprint recomputed to match, is refused: the evidence is recalculated.
  const P = await lib('typed', 'public-review.mjs');
  const forged = read(cwd, 'receipt.json');
  forged.report.passed = !forged.report.passed;
  forged.fingerprint = P.receiptFingerprint(forged);
  put(cwd, 'forged.json', forged);
  const refused = run(['typed-replay', 'forged.json'], { cwd });
  assert.equal(refused.status, 1);
  assert.equal(refused.error().code, 'replay-refused');
  assert.equal(run(['typed-replay', 'receipt.json', 'before.json'], { cwd }).status, 2, 'a review carries its own policies');
  assert.equal(run(['typed-review', 'workflows']).status, 0);
});

test('typed-case-seal, typed-case-replay: replay is {verified, fingerprint, answer}; both digest spellings verify; a rehashed answer is refused', async () => {
  const cwd = tmp();
  const file = policy(cwd);
  const facts = put(cwd, 'facts.json', { kind: 'equipment', returned: '2026-04-03' });
  const sealed = run(['typed-case-seal', file, facts, 'feeCents'], { cwd });
  assert.equal(sealed.status, 0, sealed.stderr);
  put(cwd, 'case.json', sealed.stdout);
  const receipt = read(cwd, 'case.json');
  assert.deepEqual(Object.keys(receipt), ['format', 'book', 'facts', 'goal', 'answer', 'fingerprint']);
  const replay = run(['typed-case-replay', 'case.json'], { cwd });
  assert.equal(replay.status, 0, replay.stderr);
  assert.deepEqual(Object.keys(replay.out()), ['verified', 'fingerprint', 'answer']);
  assert.equal(replay.out().verified, true);
  assert.equal(replay.out().fingerprint, receipt.fingerprint);
  assert.deepEqual(replay.out().answer, receipt.answer);
  assert.equal(run(['typed-case', 'replay', 'case.json'], { cwd }).out().verified, true);
  // The prior native spelling of the digest (hash) still verifies.
  const { fingerprint, ...rest } = receipt;
  put(cwd, 'hash-form.json', { ...rest, hash: fingerprint });
  const old = run(['typed-case-replay', 'hash-form.json'], { cwd });
  assert.equal(old.status, 0, old.stderr);
  assert.equal(old.out().fingerprint, fingerprint);
  // A changed answer is refused even with a recomputed fingerprint, in both spellings.
  const C = await lib('typed', 'public-case.mjs');
  const forged = structuredClone(receipt);
  forged.answer.outputs.feeCents = 1;
  forged.fingerprint = C.typedCaseFingerprint(forged);
  put(cwd, 'forged.json', forged);
  const refused = run(['typed-case-replay', 'forged.json'], { cwd });
  assert.equal(refused.status, 1);
  assert.equal(refused.error().code, 'case-refused');
  assert.ok(refused.error().details.refused.includes('answer'));
  const { fingerprint: f2, ...forgedRest } = forged;
  put(cwd, 'forged-hash.json', { ...forgedRest, hash: f2 });
  assert.equal(run(['typed-case-replay', 'forged-hash.json'], { cwd }).status, 1);
  assert.equal(run(['replay', 'forged.json'], { cwd }).status, 1);
  assert.equal(run(['replay', 'forged-hash.json'], { cwd }).status, 1);
  // Current book: the same policy still verifies; another one does not.
  assert.equal(run(['typed-case-replay', 'case.json', file], { cwd }).status, 0);
  cpSync(path.join(ROOT, 'typed', 'fixtures', 'booking.policy.json'), path.join(cwd, 'other.json'));
  assert.equal(run(['typed-case-replay', 'case.json', 'other.json'], { cwd }).status, 1);
});

test('typed-case-export: verifies first, creates a fresh standalone offline page exclusively, returns {open, fingerprint}', () => {
  const cwd = tmp();
  const file = policy(cwd);
  const facts = put(cwd, 'facts.json', { kind: 'equipment', returned: '2026-04-03' });
  put(cwd, 'case.json', run(['typed-case-seal', file, facts, 'feeCents'], { cwd }).stdout);
  const receipt = read(cwd, 'case.json');
  const exported = run(['typed-case-export', 'case.json', 'new.html'], { cwd });
  assert.equal(exported.status, 0, exported.stderr);
  const out = exported.out();
  assert.deepEqual(Object.keys(out), ['open', 'fingerprint']);
  assert.equal(path.resolve(out.open), path.join(cwd, 'new.html'));
  assert.ok(path.isAbsolute(out.open));
  assert.equal(out.fingerprint, receipt.fingerprint);
  const html = readFileSync(out.open, 'utf8');
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i);
  // Never replaces a file.
  const again = run(['typed-case-export', 'case.json', 'new.html'], { cwd });
  assert.equal(again.status, 2);
  assert.equal(again.error().code, 'output-exists');
  assert.equal(readFileSync(out.open, 'utf8'), html);
  // A case that does not verify writes nothing.
  const forged = structuredClone(receipt);
  forged.answer.outputs.feeCents = 1;
  put(cwd, 'bad.json', forged);
  const bad = run(['typed-case', 'export', 'bad.json', 'bad.html'], { cwd });
  assert.equal(bad.status, 1);
  assert.equal(existsSync(path.join(cwd, 'bad.html')), false);
  assert.equal(run(['typed-case-export', 'case.json'], { cwd }).status, 2);
});

// ---- replay-compat ----------------------------------------------------------------------------------------------

const SHIPPING = path.join(ROOT, 'replay-compat', 'examples', 'shipping.policy.json');

test('case-reference, open-reference, case-package: positional signatures, relative paths', () => {
  const cwd = tmp();
  cpSync(SHIPPING, path.join(cwd, 'policy.json'));
  const facts = put(cwd, 'facts.json', { service: 'standard', arrival: 'late' });
  const ref = run(['case-reference', 'policy.json', facts], { cwd });
  assert.equal(ref.status, 0, ref.stderr);
  assert.deepEqual(Object.keys(ref.out()), ['reference']);
  const code = ref.out().reference;
  assert.match(code, /^[A-Za-z0-9_-]+$/);
  const opened = run(['open-reference', 'policy.json', code], { cwd });
  assert.equal(opened.status, 0, opened.stderr);
  assert.deepEqual(Object.keys(opened.out()), ['facts', 'goal', 'answer']);
  assert.deepEqual(opened.out().facts, { service: 'standard', arrival: 'late' });
  assert.equal(opened.out().goal, null);
  // the answer is the public consultation of the embedded edition, not the low-level {status, result, engines}
  assert.equal(opened.out().answer.book, 'shipping-credit');
  assert.equal(opened.out().answer.complete, true);
  assert.deepEqual(opened.out().answer.outcomes, [{ kind: 'decision', outcome: 'service_credit', cases: 2 }]);
  assert.equal(opened.out().answer.status, undefined);
  const tampered = `${code.slice(0, -2)}${code.endsWith('AA') ? 'BB' : 'AA'}`;
  assert.equal(run(['open-reference', 'policy.json', tampered], { cwd }).status, 1);
  const pkg = run(['case-package', 'policy.json', '{"service":"standard","arrival":"late"}'], { cwd });
  assert.equal(pkg.status, 0, pkg.stderr);
  assert.equal(pkg.stdout.trim().split('\n').length, 1, 'one compact line');
  assert.equal(JSON.parse(pkg.stdout).format, 'loom-case-package-1');
  assert.equal(JSON.parse(pkg.stdout).code, code);
  // typed policy with a goal
  const typed = policy(cwd, 'typed.json');
  const part = put(cwd, 'part.json', { kind: 'equipment' });
  const tref = run(['case-reference', typed, part, 'feeCents'], { cwd });
  assert.equal(tref.status, 0, tref.stderr);
  const topened = run(['open-reference', typed, tref.out().reference], { cwd }).out();
  assert.equal(topened.goal, 'feeCents');
  assert.deepEqual(topened.facts, { kind: 'equipment' });
  assert.equal(run(['case-reference', typed, part, 'nope'], { cwd }).status, 2);
  assert.equal(run(['case-reference', 'missing.json', facts], { cwd }).error().code, 'file-not-found');
  assert.equal(run(['case-reference', 'policy.json'], { cwd }).status, 2);
});

/** Seal a genuine precedent-loom/review-1 receipt from the historical airline fixtures, with the real sealer. */
async function receiptFor(kind, candidate) {
  const H = await lib('catalog', 'src', 'historical.mjs');
  const { renderPolicyMarkdown } = await lib('catalog', 'src', 'core.mjs');
  const A = await lib('web', 'public', 'js', 'features', 'review-workbench', 'archive.mjs');
  const doc = (book) => ({ book, source: renderPolicyMarkdown(book) });
  const selected = { fare: 'standard', disruption: 'delay_under_3h', cancelled_within_24h: false, ticket_state: 'unused' };
  const base = doc(H.airlineBaseline());
  const cand = candidate === 'broad' ? doc(H.airlineBroad()) : doc(H.airlineNarrow());
  return { receipt: A.resealReview({ kind, base: kind === 'verdict' ? cand : base, candidate: kind === 'verdict' ? null : cand, selected }), base, cand };
}

test('replay: genuine historical receipts verify by recomputation; evidence failures carry only id, expected, actual', async () => {
  const cwd = tmp();
  const { receipt: broad, base, cand } = await receiptFor('amendment', 'broad');
  assert.ok(broad.evidence.failures.length > 0, 'the broad amendment breaks a promise');
  for (const f of broad.evidence.failures) assert.deepEqual(Object.keys(f), ['id', 'expected', 'actual']);
  for (const id of broad.evidence.lost) assert.equal(typeof id, 'string', 'lost lists ids only');
  put(cwd, 'broad.json', broad);
  const r = run(['replay', 'broad.json'], { cwd });
  assert.equal(r.status, 0, r.stderr);
  const out = r.out();
  assert.equal(out.verified, true);
  assert.equal(out.kind, 'amendment');
  assert.equal(out.fingerprint, broad.fingerprint);
  assert.equal(out.baseline, broad.baseId, 'the recomputed base policy id');
  assert.equal(out.candidate, broad.candidateId);
  assert.deepEqual(out.selected, broad.selected);
  assert.deepEqual(out.evidence, broad.evidence, 'the evidence the compatible verifier recomputed');
  assert.ok(out.engines.includes('workspace/src'));
  assert.ok(out.checks.every((c) => c.ok));
  assert.equal(out.current, false);

  const { receipt: verdict } = await receiptFor('verdict', 'narrow');
  put(cwd, 'verdict.json', verdict);
  const verdictOut = run(['replay', 'verdict.json'], { cwd }).out();
  assert.equal(verdictOut.kind, 'verdict');
  assert.equal(verdictOut.baseline, verdict.baseId);
  assert.equal('candidate' in verdictOut, false);
  assert.deepEqual(verdictOut.selected, verdict.selected);
  assert.deepEqual(verdictOut.evidence, verdict.evidence);

  // The broad amendment reverses a protected case: a verified denial that records no approval and blocks adoption.
  assert.equal(out.denial, true);
  assert.equal(out.approved, false);
  assert.equal(out.adoption.eligible, false);
  // Current book and source: the baseline the receipt describes (CRLF Markdown is the same version).
  put(cwd, 'current.json', { sha256: sha(JSON.stringify(base.book)), book: base.book });
  put(cwd, 'current.md', base.source);
  put(cwd, 'current-crlf.md', base.source.replace(/\n/g, '\r\n'));
  const same = run(['replay', 'broad.json', 'current.json', 'current.md'], { cwd });
  assert.equal(same.status, 0, same.stderr);
  assert.equal(same.out().current, true);
  assert.equal(run(['replay', 'broad.json', 'current.json', 'current-crlf.md'], { cwd }).status, 0);
  // The proposal as current is refused: --current binds to the baseline.
  put(cwd, 'proposal.json', { sha256: sha(JSON.stringify(cand.book)), book: cand.book });
  put(cwd, 'proposal.md', cand.source);
  const asProposal = run(['replay', 'broad.json', 'proposal.json', 'proposal.md'], { cwd });
  assert.equal(asProposal.status, 1);
  assert.ok(asProposal.error().details.refused.includes('current'));
  const { cand: narrow } = await receiptFor('amendment', 'narrow');
  put(cwd, 'other.json', { sha256: sha(JSON.stringify(narrow.book)), book: narrow.book });
  put(cwd, 'other.md', narrow.source);
  const different = run(['replay', 'broad.json', 'other.json', 'other.md'], { cwd });
  assert.equal(different.status, 1);
  assert.equal(different.error().code, 'replay-refused');
  assert.ok(different.error().details.refused.includes('current'));

  // Evidence that says something else, with its fingerprint resealed, is refused: it is recomputed, never read back.
  const A = await lib('web', 'public', 'js', 'features', 'replay-compat-verify.mjs');
  const forged = structuredClone(broad);
  forged.evidence.passed = true;
  const { fingerprint: _drop, ...body } = forged;
  put(cwd, 'forged.json', A.rcSealReview(body));
  const refused = run(['replay', 'forged.json'], { cwd });
  assert.equal(refused.status, 1);
  assert.ok(refused.error().details.refused.includes('evidence'));
  // The extra native status field is not v1 evidence either.
  const withStatus = structuredClone(broad);
  withStatus.evidence.failures = withStatus.evidence.failures.map((f) => ({ ...f, status: 'reversed' }));
  const { fingerprint: _drop2, ...body2 } = withStatus;
  put(cwd, 'status.json', A.rcSealReview(body2));
  assert.equal(run(['replay', 'status.json'], { cwd }).status, 1);
  assert.equal(run(['replay', 'missing.json'], { cwd }).status, 2);
  assert.equal(run(['replay'], { cwd }).status, 2);
  // typed-replay recomputes the same historic receipt.
  const standalone = run(['typed-replay', 'broad.json'], { cwd }).out();
  assert.equal(standalone.verified, true);
  assert.equal(standalone.fingerprint, broad.fingerprint);
  assert.equal(standalone.baseline, broad.baseId);
  assert.equal(standalone.candidate, broad.candidateId);
  assert.equal(standalone.ok, undefined);
  assert.equal(run(['typed-replay', 'forged.json'], { cwd }).status, 1);
});

test('replay: a case package and a typed case are verified; the native readable CLI stays namespaced', () => {
  const cwd = tmp();
  cpSync(SHIPPING, path.join(cwd, 'policy.json'));
  const facts = put(cwd, 'facts.json', { service: 'priority' });
  put(cwd, 'pkg.json', run(['case-package', 'policy.json', facts], { cwd }).stdout);
  const r = run(['replay', 'pkg.json'], { cwd });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.out().format, 'loom-case-package-1');
  assert.equal(r.out().verified, true);
  assert.equal(r.out().kind, 'case-package');
  assert.equal(r.out().code, JSON.parse(readFileSync(path.join(cwd, 'pkg.json'), 'utf8')).code);
  const readable = run(['native', 'replay', 'pkg.json'], { cwd });
  assert.equal(readable.status, 0, readable.stderr);
  assert.match(readable.stdout, /\S/);
  assert.throws(() => JSON.parse(readable.stdout), 'the native readable output is text');
  const ns = run(['replay-compat', 'replay', 'pkg.json', '--json'], { cwd });
  assert.equal(ns.status, 0, ns.stderr);
  assert.equal(ns.out().ok, true);
  assert.equal(run(['replay-compat'], { cwd }).status, 2);
});

// ---- release, typed-workflows, expenses, import, setup -----------------------------------------------------------

test('preflight, preflight-github, preflight-replay: routed lazily to release/, relative paths, native namespaced forms kept', async () => {
  const cwd = tmp();
  const help = run(['preflight-github', '--help'], { cwd });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /usage: preflight-github <owner\/repo \| https:\/\/github.com\/owner\/repo> \[full-40-character-revision\]/);
  assert.match(help.stdout, /signed receipt itself/);
  const bad = run(['preflight-github', 'not a slug'], { cwd });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /owner\/repo/);
  assert.equal(run(['preflight-github'], { cwd }).status, 2);
  assert.equal(run(['preflight-replay'], { cwd }).status, 2);
  // A word is a revision (or a new file ending in .json) in the public form; a directory that is not a repository exits 3.
  assert.equal(run(['preflight', 'stray', '--repo', 'no-such-dir'], { cwd }).status, 3);
  assert.equal(run(['preflight', '--repo', 'no-such-dir'], { cwd }).status, 3);
  assert.equal(run(['preflight', 'a', 'b.json', 'c'], { cwd }).status, 2);
  // A receipt written beside the caller replays offline, by relative path.
  const core = await lib('web', 'public', 'js', 'features', 'release-core.mjs');
  put(cwd, 'receipt.json', core.buildReceipt(core.exampleEvidence(), {}));
  const replay = run(['preflight-replay', 'receipt.json', '--offline', '--json'], { cwd });
  assert.ok([0, 1].includes(replay.status), replay.stderr);
  assert.equal(typeof replay.out(), 'object');
  assert.equal(run(['preflight-replay', 'nope.json', '--offline'], { cwd }).status, 2);
  // The namespaced native forms answer the same.
  assert.equal(run(['release', 'preflight-github', 'not a slug'], { cwd }).status, 2);
  assert.equal(run(['native', 'preflight-github', 'not a slug'], { cwd }).status, 2);
  assert.equal(run(['release', 'preflight-replay', 'receipt.json', '--offline', '--json'], { cwd }).status, replay.status);
  assert.equal(run(['native', 'preflight-replay', 'receipt.json', '--offline', '--json'], { cwd }).stdout, replay.stdout);
});

test('typed-template, typed-author, typed-init: the public rate authoring (typed/public-author-cli.mjs); the native forms stay under their namespaces', () => {
  const cwd = tmp();
  const csv = run(['typed-template'], { cwd });
  assert.equal(csv.status, 0, csv.stderr);
  assert.equal(csv.stdout.split(/\r?\n/)[0], 'type,name,category,from,through,current,proposed,date,expected,currency,categoryField,dateField,source');
  put(cwd, 'rates.csv', csv.stdout);
  const authored = run(['typed-author', 'rates.csv'], { cwd });
  assert.equal(authored.status, 0, authored.stderr);
  assert.deepEqual(Object.keys(authored.out()), ['title', 'before', 'after', 'profile', 'facts']);
  assert.equal(authored.out().before.format, 'loom-typed-1');
  assert.equal(run(['typed-author', 'rates.csv', '--out', 'workspace.json'], { cwd }).out().written, 'workspace.json');
  const clash = run(['typed-author', 'rates.csv', '--out', 'workspace.json'], { cwd });
  assert.equal(clash.status, 2);
  assert.equal(JSON.parse(clash.stderr).error.code, 'FILE_EXISTS');
  const init = run(['typed-init', 'rates.csv', 'starter'], { cwd });
  assert.equal(init.status, 0, init.stderr);
  assert.deepEqual(readdirSync(path.join(cwd, 'starter')).sort(), ['index.html', 'rates.csv', 'review.receipt.json', 'workspace.json']);
  const again = run(['typed-init', 'rates.csv', 'starter'], { cwd });
  assert.equal(again.status, 2);
  assert.equal(JSON.parse(again.stderr).error.code, 'DIR_EXISTS');
  assert.equal(run(['typed-template', 'no-such-kind'], { cwd }).status, 2);
  // The old native shape is a usage error here, and the native engines answer under their own words.
  assert.equal(run(['typed-author', '--form', 'form.json'], { cwd }).status, 2);
  const native = run(['typed-workflows', 'template', '--list'], { cwd });
  assert.deepEqual(native.out().forms, ['fixed', 'percentage', 'capped', 'variants', 'schedule']);
  assert.deepEqual(run(['native', 'typed-template', '--list'], { cwd }).out().forms, native.out().forms);
});

test('quote, compare-expenses, import-table, setup: the remaining public words answer from the root process', () => {
  const quote = run(['quote', path.join(ROOT, 'expenses', 'examples', 'receipt.json'), 'WL-2026.2']);
  assert.equal(quote.status, 0, quote.stderr);
  assert.equal(quote.out().payableCents, 5000);
  assert.equal(run(['compare-expenses']).out().total, 180);
  const cwd = tmp();
  cpSync(path.join(ROOT, 'interchange', 'fixtures', 'png-1.0-ihdr.csv'), path.join(cwd, 'table.csv'));
  const table = run(['import-table', 'table.csv', '--name', 'png'], { cwd });
  assert.equal(table.status, 0, table.stderr);
  assert.equal(table.out().document.book.name, 'png');
  const target = path.join(cwd, 'project');
  mkdirSync(target);
  const setup = run(['setup', '--target', 'project', '--kiro-guard'], { cwd });
  assert.equal(setup.status, 0, setup.stderr);
  assert.equal(setup.out().mode, 'dry-run');
  assert.deepEqual(readdirSync(target), []);
  assert.ok(statSync(target).isDirectory());
});

// ---- generic replay: packages, consultations, two-version reviews ----------------------------------------------------

test('replay: a case package of either policy type is kind case-package with its compact code, facts, goal and the full recomputed consultation', async () => {
  const cwd = tmp();
  cpSync(SHIPPING, path.join(cwd, 'finite.json'));
  const typed = policy(cwd, 'typed.json');
  const finiteFacts = put(cwd, 'ff.json', { service: 'standard' });
  const typedFacts = put(cwd, 'tf.json', { kind: 'equipment' });
  const { preparePublicConsult } = await lib('workspace', 'src', 'public-consult.mjs');
  const E = await lib('typed', 'public-explore.mjs');
  for (const [file, facts, goal, expected] of [
    ['finite.json', finiteFacts, [], (f) => JSON.parse(JSON.stringify(preparePublicConsult(read(cwd, 'finite.json').book ?? read(cwd, 'finite.json')).consult(f, 'trace')))],
    [typed, typedFacts, ['feeCents'], (f) => JSON.parse(JSON.stringify(E.consultPreparedTyped(E.prepareExploreTyped(read(cwd, typed)), f, { goal: 'feeCents', evidence: 'full' })))],
  ]) {
    const pkgText = run(['case-package', file, facts, ...goal], { cwd }).stdout;
    put(cwd, 'pkg.json', pkgText);
    const pkg = JSON.parse(pkgText);
    const r = run(['replay', 'pkg.json'], { cwd });
    assert.equal(r.status, 0, r.stderr);
    const out = r.out();
    assert.equal(out.verified, true);
    assert.equal(out.kind, 'case-package', 'independent of the policy type');
    assert.equal(out.code, pkg.code);
    assert.deepEqual(out.facts, read(cwd, facts));
    assert.equal(out.goal, goal[0] ?? null);
    assert.deepEqual(out.evidence, expected(out.facts));
    assert.equal(out.evidence.status, undefined, 'not the low-level {status, result, engines}');
    // the package supplies its policy: an optional current path is refused, whatever it names
    const extra = run(['replay', 'pkg.json', file], { cwd });
    assert.equal(extra.status, 2);
    assert.equal(extra.error().code, 'usage');
    // an edited code is a tamper, not a quiet success
    const bad = { ...pkg, code: `${pkg.code.slice(0, -2)}${pkg.code.endsWith('AA') ? 'BB' : 'AA'}` };
    put(cwd, 'bad.json', bad);
    assert.equal(run(['replay', 'bad.json'], { cwd }).status, 1);
  }
  // typed open-reference: the public typed consultation, with its next question
  const ref = run(['case-reference', typed, put(cwd, 'part.json', { kind: 'equipment' }), 'feeCents'], { cwd }).out().reference;
  const opened = run(['open-reference', typed, ref], { cwd }).out();
  assert.equal(opened.answer.complete, false);
  assert.equal(opened.answer.nextQuestion, 'returned');
  assert.deepEqual(opened.answer.missing, ['due', 'returned']);
  for (const key of ['outputs', 'deciding', 'needed', 'evidence']) assert.ok(key in opened.answer, key);
  assert.equal(opened.answer.status, undefined);
});

test('replay: a typed case is kind consultation with the verified answer; one optional current policy binds, a separate Markdown is refused', () => {
  const cwd = tmp();
  const file = policy(cwd);
  put(cwd, 'case.json', run(['typed-case-seal', file, put(cwd, 'facts.json', { kind: 'equipment' }), 'feeCents'], { cwd }).stdout);
  const receipt = read(cwd, 'case.json');
  const r = run(['replay', 'case.json'], { cwd });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.out().verified, true);
  assert.equal(r.out().kind, 'consultation');
  assert.equal(r.out().fingerprint, receipt.fingerprint);
  assert.deepEqual(r.out().evidence, receipt.answer);
  assert.equal(r.out().evidence.complete, false);
  assert.equal(r.out().current, false);
  const same = run(['replay', 'case.json', file], { cwd });
  assert.equal(same.status, 0, same.stderr);
  assert.equal(same.out().current, true);
  const changed = read(cwd, file);
  changed.steps[0].source = `${changed.steps[0].source} (amended)`;
  put(cwd, 'other.json', changed);
  const different = run(['replay', 'case.json', 'other.json'], { cwd });
  assert.equal(different.status, 1);
  assert.ok(different.error().details.refused.includes('current'));
  put(cwd, 'notes.md', '# notes\n');
  assert.equal(run(['replay', 'case.json', file, 'notes.md'], { cwd }).status, 2);
  // a rehashed forged answer is still refused
  const forged = structuredClone(receipt);
  forged.answer.completions = 99;
  put(cwd, 'forged.json', forged);
  assert.equal(run(['replay', 'forged.json'], { cwd }).status, 1);
});

test('replay and typed-replay: a two-version typed review embeds its policies, is kind calculation, and an authentic failed review exits 1 with verified true', async () => {
  const cwd = tmp();
  const name = run(['typed-example']).out()[0].name;
  for (const section of ['before', 'after', 'broad', 'profile']) put(cwd, `${section}.json`, run(['typed-example', name, section]).stdout);
  for (const [after, passes] of [['after.json', true], ['broad.json', false]]) {
    put(cwd, 'receipt.json', run(['typed-seal', 'before.json', after, 'profile.json'], { cwd }).stdout);
    const receipt = read(cwd, 'receipt.json');
    assert.equal(receipt.report.passed, passes);
    const generic = run(['replay', 'receipt.json'], { cwd });
    assert.equal(generic.status, passes ? 0 : 1, generic.stderr);
    assert.equal(generic.out().verified, true);
    assert.equal(generic.out().kind, 'calculation');
    assert.equal(generic.out().fingerprint, receipt.fingerprint);
    assert.deepEqual(generic.out().evidence, receipt.report);
    const standalone = run(['typed-replay', 'receipt.json'], { cwd });
    assert.equal(standalone.status, passes ? 0 : 1);
    assert.deepEqual(Object.keys(standalone.out()), ['verified', 'fingerprint', 'report'], 'the default answer is the verified envelope');
    assert.equal(standalone.out().report.total, 8);
    const withDiagnostics = run(['typed-replay', 'receipt.json', '--diagnostics'], { cwd });
    assert.equal(withDiagnostics.status, passes ? 0 : 1);
    assert.deepEqual(withDiagnostics.out().report, standalone.out().report);
    assert.equal(withDiagnostics.out().native.evidenceDigest, receipt.evidenceDigest);
    // the review carries both policies: an extra current path is refused by both words
    assert.equal(run(['replay', 'receipt.json', after], { cwd }).status, 2);
    assert.equal(run(['typed-replay', 'receipt.json', after], { cwd }).status, 2);
  }
  // Tamper is never suppressed: an edited policy, an edited report and a resealed lie all refuse.
  const P = await lib('typed', 'public-review.mjs');
  const base = read(cwd, 'receipt.json');
  const edit = (mutate) => { const r = structuredClone(base); mutate(r); return r; };
  const lies = {
    'report.json': edit((r) => { r.report.passed = !r.report.passed; }),
    'policy.json': edit((r) => { r.after.steps[0].source = `${r.after.steps[0].source}!`; }),
  };
  for (const [file, lie] of Object.entries(lies)) {
    put(cwd, file, lie);
    for (const word of ['replay', 'typed-replay']) assert.equal(run([word, file], { cwd }).status, 1, `${word} ${file} unsealed`);
    put(cwd, `sealed-${file}`, { ...lie, fingerprint: P.receiptFingerprint(lie) });
    for (const word of ['replay', 'typed-replay']) assert.equal(run([word, `sealed-${file}`], { cwd }).status, 1, `${word} ${file} resealed`);
  }
});