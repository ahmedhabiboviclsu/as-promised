import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSource } from '../source.mjs';
import { BaselineError, CASES_FILE, ROUNDS, SCHEMA, baselineRound, cli, createBaselineClient, loadCases, outcomesOf, parseArgs, runBenchmark } from '../benchmark/run.mjs';
import { EXPECTED, REFS, emptyRoot, fakeProvider, outbound } from './helpers.mjs';

const model = await createSource({ allowFallback: false }).get();
const sink = () => { let text = ''; return { write: (s) => { text += s; }, get text() { return text; } }; };
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const expectedOf = (ref) => model.bookings.find((b) => b.id === ref).expected;

test('the dataset holds 50 fictional cases in five families, each on a registered booking, with attribution', () => {
  const { cases, dataset } = loadCases();
  assert.equal(cases.length, 50);
  assert.equal(dataset.cases, 50);
  assert.equal(dataset.families, 5);
  assert.deepEqual(cases.map((c) => c.id), Array.from({ length: 50 }, (_, i) => `C${String(i + 1).padStart(2, '0')}`));
  for (const c of cases) assert.ok(REFS.includes(c.booking), `${c.id} names ${c.booking}`);
  const families = {};
  for (const c of cases) families[c.family] = (families[c.family] ?? 0) + 1;
  assert.deepEqual(Object.values(families), [10, 10, 10, 10, 10]);
  assert.match(readJson(CASES_FILE).attribution, /MIT-licensed/);
});

test('offline run: 50 engine answers in mode "form", no baseline, no provider call, no network call', async () => {
  const e = emptyRoot();
  try {
    const provider = fakeProvider(() => ({ intent: 'reason' }));
    let fetchCalls = 0;
    const r = await runBenchmark({
      mode: 'offline', outRoot: e.root, model, provider,
      env: { OPENAI_API_KEY: 'sk-test-not-real' },
      fetch: async () => { fetchCalls += 1; throw new Error('offline must not fetch'); },
    });
    assert.equal(r.status, 'complete');
    assert.equal(provider.calls.length, 0);
    assert.equal(fetchCalls, 0);
    assert.deepEqual(outbound.blocked, []);
    assert.equal(r.summary.dataset.cases, 50);
    assert.deepEqual([r.summary.engine.total, r.summary.engine.matched], [50, 50]);
    assert.deepEqual(r.summary.engine.answers, { form: 50, live: 0 });
    assert.equal(r.summary.baseline.status, 'not_run');
    const t = readJson(join(r.dir, 'diagnostics.json'));
    const rows = readJson(join(r.dir, 'transcripts.json'));
    assert.equal(rows.length, 50);
    for (const row of rows) {
      const response = row.transcript.response;
      assert.equal(row.round, 1);
      assert.equal(response.booking, row.booking);
      assert.equal(response.decision.outcome, row.actual);
      assert.deepEqual(response.decision.deciding, EXPECTED[row.booking].deciding);
      assert.ok(response.decision.trace.every((step) => step.source && step.matched && step.effect && step.overriddenBy));
      assert.ok(response.note && row.transcript.message && response.mode === row.mode);
    }
    assert.equal(t.groups.engine.rows.length, 50);
    assert.ok(t.groups.engine.rows.every((row) => row.mode === 'form' && row.matched && row.expected === EXPECTED[row.booking].outcome));
    assert.equal(t.groups.baseline.status, 'not_run');
    assert.equal(existsSync(join(r.dir, 'in-progress.json')), false, 'no progress file is left behind');
    for (const f of ['transcripts.json', 'diagnostics.json', 'summary.json', 'results.md']) assert.doesNotMatch(readFileSync(join(r.dir, f), 'utf8'), /sk-test/);
    assert.match(readFileSync(join(r.dir, 'results.md'), 'utf8'), new RegExp(`^<!-- ${SCHEMA} -->`));
  } finally { e.cleanup(); }
});

test('live run with fake provider and fake baseline: engine answers are "live", three baseline rounds of 50 stay in their own group', async () => {
  const e = emptyRoot();
  try {
    const provider = fakeProvider(() => ({ intent: 'eligibility' }));
    const baselineCalls = [];
    const baseline = { async decide({ booking }) { baselineCalls.push(booking); return { decision: expectedOf(booking) }; } };
    const r = await runBenchmark({ mode: 'live', outRoot: e.root, model, provider, baseline, modelName: 'fake-model' });
    assert.equal(r.status, 'complete');
    assert.equal(provider.calls.length, 50);
    assert.equal(baselineCalls.length, 50 * ROUNDS);
    assert.deepEqual(r.summary.engine.answers, { form: 0, live: 50 });
    assert.equal(r.summary.engine.matched, 50);
    assert.deepEqual(r.summary.baseline, { status: 'ok', rounds: ROUNDS, failures: [0, 0, 0], mean: 0, worst: 0, errors: 0 });
    assert.equal(r.summary.models.baseline, 'fake-model');
    const t = readJson(join(r.dir, 'diagnostics.json'));
    const trials = readJson(join(r.dir, 'transcripts.json'));
    assert.equal(trials.length, 200);
    for (let index = 0; index < trials.length; index += 4) {
      const [guided, ...rounds] = trials.slice(index, index + 4);
      assert.equal(guided.transcript.response.mode, 'live');
      assert.deepEqual(guided.transcript.response.decision.deciding, EXPECTED[guided.booking].deciding);
      assert.deepEqual(rounds.map((r) => r.round), [1, 2, 3]);
      assert.ok(rounds.every((r) => r.id === guided.id && r.mode === 'baseline' && r.transcript.response.decision === r.actual));
    }
    assert.equal(t.mode, 'live');
    assert.ok(t.groups.engine.rows.every((row) => row.mode === 'live'));
    assert.equal(t.groups.baseline.rounds.length, ROUNDS);
    t.groups.baseline.rounds.forEach((rows, i) => {
      assert.equal(rows.length, 50);
      assert.ok(rows.every((row) => row.mode === 'baseline' && row.round === i + 1));
    });
  } finally { e.cleanup(); }
});

test('live run: a failed provider call is a form answer with its kind; a failed baseline call is a failed trial', async () => {
  const e = emptyRoot();
  try {
    const provider = fakeProvider(() => { throw new Error('ECONNRESET'); });
    let n = 0;
    const { cases } = loadCases();
    const baseline = {
      async decide({ booking }) {
        n += 1;
        if (n === 50 + 7) throw new BaselineError('http_500'); // round 2, case C07
        return { decision: expectedOf(booking) };
      },
    };
    const r = await runBenchmark({ mode: 'live', outRoot: e.root, model, provider, baseline, modelName: 'fake-model' });
    assert.equal(r.summary.engine.answers.form, 50);
    assert.deepEqual(r.summary.engine.fallbacks, { network: 50 });
    assert.deepEqual(r.summary.baseline.failures, [0, 1, 0]);
    assert.equal(r.summary.baseline.errors, 1);
    assert.equal(r.summary.baseline.worst, 1);
    assert.equal(r.summary.baseline.mean, 0.33);
    const row = readJson(join(r.dir, 'diagnostics.json')).groups.baseline.rounds[1].find((x) => x.id === cases[6].id);
    assert.deepEqual([row.error, row.matched, row.decision], ['http_500', false, null]);
  } finally { e.cleanup(); }
});

test('a baseline that always says "escalate" fails every trial, so the score is the number of non-escalate bookings', async () => {
  const e = emptyRoot();
  try {
    const baseline = { async decide() { return { decision: 'escalate' }; } };
    const r = await runBenchmark({ mode: 'live', outRoot: e.root, model, provider: fakeProvider(() => ({ intent: 'reason' })), baseline, modelName: 'fake' });
    assert.deepEqual(r.summary.baseline.failures, [50, 50, 50]);
    assert.equal(r.summary.baseline.worst, 50);
  } finally { e.cleanup(); }
});

test('live without OPENAI_API_KEY is unavailable: no call, nothing written, and the CLI exits 2', async () => {
  const e = emptyRoot();
  try {
    let calls = 0;
    const r = await runBenchmark({ mode: 'live', outRoot: e.root, model, env: {}, fetch: async () => { calls += 1; throw new Error('must not fetch'); } });
    assert.equal(r.status, 'unavailable');
    assert.match(r.reason, /OPENAI_API_KEY is not set/);
    assert.equal(calls, 0);
    assert.equal(existsSync(join(e.root, 'live')), false);
    const out = sink();
    const err = sink();
    assert.equal(await cli(['--live', '--out', e.root], { stdout: out, stderr: err }), 2);
    assert.match(err.text, /live mode unavailable/);
    assert.equal(existsSync(join(e.root, 'live')), false);
  } finally { e.cleanup(); }
});

test('offline and live results land in separate folders and never mix', async () => {
  const e = emptyRoot();
  try {
    await runBenchmark({ mode: 'offline', outRoot: e.root, model });
    const live = await runBenchmark({ mode: 'live', outRoot: e.root, model, provider: fakeProvider(() => ({ intent: 'reason' })), baseline: { decide: async () => ({ decision: 'escalate' }) }, modelName: 'fake' });
    assert.equal(live.dir, join(e.root, 'live'));
    const offline = readJson(join(e.root, 'offline', 'summary.json'));
    assert.equal(offline.mode, 'offline');
    assert.equal(offline.baseline.status, 'not_run');
    assert.equal(readJson(join(e.root, 'live', 'summary.json')).baseline.status, 'ok');
    assert.equal(readJson(join(e.root, 'offline', 'diagnostics.json')).groups.baseline.status, 'not_run');
  } finally { e.cleanup(); }
});

test('a file this benchmark did not write is refused and left as it was; our own earlier output is replaced', async () => {
  const e = emptyRoot();
  try {
    const dir = join(e.root, 'offline');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'transcripts.json');
    for (const foreign of ['{"mine":true}', JSON.stringify([{ note: SCHEMA }]), JSON.stringify({ schema: SCHEMA, old: true })]) {
      writeFileSync(file, foreign);
      await assert.rejects(runBenchmark({ mode: 'offline', outRoot: e.root, model }), /refusing to overwrite .*transcripts\.json/);
      assert.equal(readFileSync(file, 'utf8'), foreign);
      assert.equal(existsSync(join(dir, 'summary.json')), false);
    }
    // Earlier grouped reports can be upgraded without losing the ability to rerun.
    writeFileSync(file, JSON.stringify({ schema: SCHEMA, mode: 'offline', groups: { engine: { rows: [] }, baseline: { status: 'not_run' } } }));
    await runBenchmark({ mode: 'offline', outRoot: e.root, model });
    await runBenchmark({ mode: 'offline', outRoot: e.root, model });
    const rows = readJson(file);
    assert.equal(rows.length, 50);
    rows[0].actual = 'owner edit';
    writeFileSync(file, JSON.stringify(rows));
    await assert.rejects(runBenchmark({ mode: 'offline', outRoot: e.root, model }), /refusing to overwrite/);
    assert.equal(readJson(file)[0].actual, 'owner edit');
  } finally { e.cleanup(); }
});

test('the baseline client sends one strict decision schema, maps failures to codes, and never shows the key', async () => {
  const key = 'sk-test-not-real';
  const outcomes = outcomesOf(model);
  assert.ok(outcomes.includes('no_refund') && outcomes.includes('escalate'));
  const sent = [];
  const reply = (content, status = 200) => async (url, init) => {
    sent.push({ url, body: JSON.parse(init.body) });
    return { ok: status < 400, status, text: async () => JSON.stringify({ choices: [{ message: { content } }] }) };
  };
  const ok = createBaselineClient({ apiKey: key, model: 'm', policy: 'POLICY TEXT', outcomes, fetch: reply(JSON.stringify({ decision: 'no_refund' })) });
  const answer = await ok.decide({ booking: 'LA-317', facts: { fare: 'basic' }, message: 'refund?' });
  assert.equal(answer.decision, 'no_refund');
  assert.deepEqual(answer.transcript.slice(0, -1), sent[0].body.messages);
  assert.deepEqual(JSON.parse(answer.transcript.at(-1).content), { decision: 'no_refund' });
  const body = sent[0].body;
  assert.equal(body.model, 'm');
  assert.equal(body.response_format.json_schema.strict, true);
  assert.deepEqual(body.response_format.json_schema.schema.properties.decision.enum, outcomes);
  assert.match(body.messages[0].content, /POLICY TEXT/);
  assert.doesNotMatch(JSON.stringify(body), /sk-test/);
  assert.match(sent[0].url, /\/chat\/completions$/);

  const code = async (client) => {
    try { await client.decide({ booking: 'LA-317', facts: {}, message: 'x' }); } catch (e) { assert.ok(!/sk-test/.test(e.message)); return e.code; }
    return 'no error';
  };
  const base = { apiKey: key, policy: 'p', outcomes };
  assert.equal(await code(createBaselineClient({ ...base, fetch: reply(JSON.stringify({ decision: 'full_refund_please' })) })), 'malformed');
  assert.equal(await code(createBaselineClient({ ...base, fetch: reply('not json') })), 'malformed');
  assert.equal(await code(createBaselineClient({ ...base, fetch: reply('{}', 500) })), 'http_500');
  assert.equal(await code(createBaselineClient({ ...base, fetch: async () => { throw new Error(`socket ${key}`); } })), 'network');
  assert.throws(() => createBaselineClient({ apiKey: '', policy: 'p', outcomes }), TypeError);
});

test('one baseline round scores each case against its stored expected outcome', async () => {
  const { cases } = loadCases();
  const rows = await baselineRound({ cases, model, round: 2, client: { decide: async ({ booking }) => ({ decision: expectedOf(booking) }) } });
  assert.equal(rows.length, 50);
  assert.ok(rows.every((r) => r.round === 2 && r.matched && r.expected === expectedOf(r.booking)));
});

test('command line: --offline is the default, both modes together and a missing --out value are usage errors', async () => {
  assert.equal(parseArgs([]).mode, 'offline');
  assert.equal(parseArgs(['--offline']).mode, 'offline');
  assert.equal(parseArgs(['--live', '--live']).mode, 'live');
  assert.throws(() => parseArgs(['--offline', '--live']), /not both/);
  assert.throws(() => parseArgs(['--out']), /needs a directory/);
  assert.throws(() => parseArgs(['--bogus']), /unknown option/);
  for (const argv of [['--offline', '--live'], ['--out'], ['--bogus']]) {
    const err = sink();
    assert.equal(await cli(argv, { stdout: sink(), stderr: err }), 2, argv.join(' '));
  }
  const out = sink();
  assert.equal(await cli(['--help'], { stdout: out, stderr: sink() }), 0);
  assert.match(out.text, /npm run benchmark/);
});
