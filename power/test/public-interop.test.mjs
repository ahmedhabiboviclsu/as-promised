// Public read-only interoperability, through a real stdio client.
//
// What this proves, from a consumer project that is NOT the package (its own ./rulebooks and ./policies, and a
// local book that deliberately shares its name with the package's fallback book but has a different rule):
//   * every successful public result is accepted by a strict, SDK-like check against the outputSchema that
//     tools/list exported (test/schema-validate.mjs), not only by a green JSON-RPC reply;
//   * the evaluator's outputs, deciding and trace sit at the TOP LEVEL of a public evaluate_calculation result;
//   * review_calculation { receipt: true } and evaluate_calculation { partial, receipt: true } return the sealed receipt
//     as the tool document, so the raw tool result, serialized whole, replays;
//   * replay_receipt takes `book` or the earlier `current_book`, refuses a conflicting pair, binds to the current
//     version and refuses source drift;
//   * the public library example defaults to its AFTER revision, with explicit before/after unchanged (300 / 0);
//   * probe_limit is 1..256;
//   * a project book beats the package fallback of the same name; two project books of one name stay ambiguous.
// Nothing is written to the consumer project, and the default server exposes no write tool.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { DEFAULT_SERVER, McpStdioClient } from './packed-mcp-client.mjs';
import { assertEvaluateChannels, repoRoot, snapshot } from './fixtures.mjs';
import { sdkAccepts, validate } from './schema-validate.mjs';

const req = createRequire(join(repoRoot, 'package.json'));
const EX = req(join(repoRoot, 'typed', 'examples-public', 'index.mjs'));
const ARCHIVED = req(join(repoRoot, 'typed', 'examples-public', 'archived.mjs'));
const HISTORIC = JSON.parse(readFileSync(join(repoRoot, 'samples', 'previous.review.json'), 'utf8'));
const PACKAGED_DEMO = JSON.parse(readFileSync(join(repoRoot, 'catalog', 'rulebooks', 'kiro-workspace-demo.json'), 'utf8'));
const DEMO_SOURCE = readFileSync(join(repoRoot, 'catalog', 'policies', 'kiro-workspace-demo.md'), 'utf8');

const LIBRARY = {
  equipment: { kind: 'equipment', due: '2026-04-01', returned: '2026-04-03' },
  book: { kind: 'book', due: '2026-04-01', returned: '2026-04-03' },
};
const PUBLISHED = new Set(['list_books', 'decide', 'explain', 'teach_exception', 'preview_amendment', 'review_calculation', 'replay_receipt']);
const json = (v) => JSON.stringify(v);

// The same book name as the package's kiro-workspace-demo, one different rule: K2 says "review", not "deny".
const localDemo = () => {
  const book = structuredClone(PACKAGED_DEMO.book);
  book.rules.find((r) => r.id === 'K2').then = { decide: 'review' };
  book.precedents = [{ id: 'preserve', facts: { target: 'workspace_settings' }, expected: 'review' }];
  return { book };
};

let tmp;
let proj;
let projBefore;
let client;
const cleanEnv = () => { const e = { ...process.env }; for (const k of ['LOOM_PROJECT_DIR', 'PRECEDENT_LOOM_RULEBOOKS', 'LOOM_WORKSPACE_DIR', 'LOOM_CATALOG_DIR']) delete e[k]; return e; };

function makeProject(dir) {
  mkdirSync(join(dir, 'rulebooks'), { recursive: true });
  mkdirSync(join(dir, 'policies'));
  writeFileSync(join(dir, 'rulebooks', 'kiro-workspace-demo.json'), `${json(localDemo())}\n`);
  writeFileSync(join(dir, 'policies', 'kiro-workspace-demo.md'), DEMO_SOURCE);
  writeFileSync(join(dir, 'rulebooks', 'shipping-credit.json'), `${json({ book: HISTORIC.base.book })}\n`);
  writeFileSync(join(dir, 'policies', 'shipping-credit.md'), HISTORIC.base.source);
}

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'loom-interop-'));
  proj = join(tmp, 'consumer');
  mkdirSync(proj);
  makeProject(proj);
  projBefore = snapshot(proj);
  client = new McpStdioClient({ serverPath: DEFAULT_SERVER, cwd: proj, env: cleanEnv() });
  await client.handshake();
});
after(async () => {
  await client.close();
  rmSync(tmp, { recursive: true, force: true });
});

// ---------- helpers: every success is also checked against the exported outputSchema ----------

let listing;
const tools = async () => (listing ??= (await client.listTools()).result.tools);
const toolOf = async (name) => (await tools()).find((t) => t.name === name);

/** The raw MCP result object of a call. */
const raw = async (name, args) => (await client.callTool(name, args)).result;

const ok = async (name, args) => {
  const r = await raw(name, args);
  assert.equal(r.isError, false, JSON.stringify(r.content));
  const text = JSON.parse(r.content[0].text);
  if (name === 'evaluate_calculation') assertEvaluateChannels(text, r.structuredContent, args);
  else if (!PUBLISHED.has(name)) assert.deepEqual(text, r.structuredContent, 'text and structuredContent are the same JSON unless the tool has a distinct text view');
  assert.deepEqual(sdkAccepts(await toolOf(name), r), [], `${name}: a strict SDK client would reject this result`);
  return r.structuredContent;
};
const errorOf = async (name, args) => {
  const r = await raw(name, args);
  assert.equal(r.isError, true, `expected an error from ${name}: ${r.content[0].text.slice(0, 200)}`);
  return JSON.parse(r.content[0].text).error;
};

describe('the strict schema check is real', () => {
  test('it rejects the exact response the authenticated host rejected, and a schema keyword it cannot check', () => {
    const oldSchema = { type: 'object', properties: { mode: { enum: ['run', 'prove', 'counterexamples', 'describe'] } } };
    const problems = validate(oldSchema, { mode: 'partial' });
    assert.match(problems[0], /data\/mode: must be equal to one of the allowed values/);
    assert.throws(() => validate({ type: 'object', patternProperties: {} }, {}), /not supported/);
  });
});

describe('tools/list: read-only, discoverable, honest schemas', () => {
  test('no write tool, and the public and native forms are described apart', async () => {
    const list = await tools();
    for (const t of list) {
      assert.equal(t.annotations.readOnlyHint, true, t.name);
      assert.doesNotMatch(t.name, /draft|save|write|apply|approve/, t.name);
      assert.equal(t.outputSchema?.type, 'object', t.name);
    }
    const evaluate = await toolOf('evaluate_calculation');
    assert.match(evaluate.description, /NATIVE form/);
    assert.match(evaluate.description, /PUBLIC form/);
    assert.match(evaluate.description, /kind, due and returned/);
    assert.match(evaluate.description, /asOf, graceDays and lines/);
    for (const k of ['help', 'facts_json', 'revision', 'partial', 'goal', 'evidence', 'receipt', 'mode']) assert.ok(k in evaluate.inputSchema.properties, k);
    assert.deepEqual(evaluate.outputSchema.properties.publicMode.enum, ['full', 'partial', 'describe']);
    assert.deepEqual(evaluate.outputSchema.properties.mode.enum, ['run', 'prove', 'counterexamples', 'describe']);
    const review = await toolOf('review_calculation');
    assert.equal(review.inputSchema.properties.probe_limit.maximum, 256);
    assert.equal(review.inputSchema.properties.probe_limit.minimum, 1);
    const replay = await toolOf('replay_receipt');
    for (const k of ['receipt_json', 'book', 'current_book', 'current_json', 'strict_source']) assert.ok(k in replay.inputSchema.properties, k);
  });
});

describe('evaluate_calculation: public library, top-level evaluator document', () => {
  test('equipment two days late: daysLate 2, feeCents 300 decided by L3, at the top level (before, as in the host run)', async () => {
    const r = await ok('evaluate_calculation', { example: 'library', revision: 'before', facts_json: json(LIBRARY.equipment) });
    const nativeEdition = await ok('evaluate_calculation', { example: 'library', edition: 'native', revision: 'before', facts_json: json(LIBRARY.equipment) });
    assert.deepEqual(r.outputs, { daysLate: 2, feeCents: 300 });
    assert.equal(r.deciding.feeCents, 'L3');
    assert.ok(Array.isArray(r.trace) && r.trace.some((t) => t.id === 'L3' && t.value === 300));
    assert.ok(!('result' in r), 'no wrapper');
    assert.equal(r.publicMode, 'full');
    assert.ok(!('mode' in r));
    assert.equal(r.policy.name, 'library');
    assert.equal(r.policy.revision, 'before');
    assert.deepEqual(r.facts, LIBRARY.equipment);
    // the numbers are the project evaluator's own
    const direct = EX.evaluatePublicExample('library', LIBRARY.equipment, 'before', { trace: true });
    assert.deepEqual({ outputs: nativeEdition.outputs, deciding: nativeEdition.deciding, trace: nativeEdition.trace }, { outputs: direct.outputs, deciding: direct.deciding, trace: direct.trace });
    assert.deepEqual({ outputs: r.outputs, deciding: r.deciding }, { outputs: direct.outputs, deciding: direct.deciding }, 'the archived edition gives the same numbers');
  });

  test('no revision means AFTER: a book two days late is 0 cents; explicit before 300 and after 0 are unchanged', async () => {
    const f = json(LIBRARY.book);
    const none = await ok('evaluate_calculation', { example: 'library', facts_json: f });
    assert.equal(none.outputs.feeCents, 0);
    assert.equal(none.policy.revision, 'after');
    assert.equal((await ok('evaluate_calculation', { example: 'library', revision: 'before', facts_json: f })).outputs.feeCents, 300);
    assert.equal((await ok('evaluate_calculation', { example: 'library', revision: 'after', facts_json: f })).outputs.feeCents, 0);
    assert.equal((await ok('evaluate_calculation', { example: 'library', edition: 'native', facts_json: f })).outputs.feeCents, 0);
    assert.equal((await ok('evaluate_calculation', { example: 'library', edition: 'native', revision: 'before', facts_json: f })).outputs.feeCents, 300);
    // equipment is protected: 300 in every revision that matters
    assert.equal((await ok('evaluate_calculation', { example: 'library', facts_json: json(LIBRARY.equipment) })).outputs.feeCents, 300);
  });

  test('the host call that was rejected on the output schema: partial {} with goal feeCents, revision before, evidence full', async () => {
    const incomplete = await ok('evaluate_calculation', { example: 'library', facts_json: '{}', partial: true, revision: 'before', goal: 'feeCents', evidence: 'full' });
    assert.equal(incomplete.publicMode, 'partial');
    assert.equal(incomplete.complete, false);
    assert.equal(incomplete.requiresSecondCall, true);
    assert.equal(incomplete.goal, 'feeCents');
    assert.ok(incomplete.nextQuestion);
    assert.ok('outputs' in incomplete && 'deciding' in incomplete && 'evidence' in incomplete);
    assert.ok(!('result' in incomplete));
    const complete = await ok('evaluate_calculation', { example: 'library', facts_json: json(LIBRARY.equipment), partial: true, revision: 'before', goal: 'feeCents', evidence: 'full' });
    assert.equal(complete.complete, true);
    assert.equal(complete.outputs.feeCents, 300);
    assert.equal(complete.deciding.feeCents, 'L3');
    assert.equal(complete.requiresSecondCall, false);
  });

  test('every evidence level and the book_json and native-edition forms pass the strict check', async () => {
    for (const evidence of [false, true, 'result', 'trace', 'deciding', 'full']) {
      await ok('evaluate_calculation', { example: 'library', facts_json: json({ kind: 'book' }), partial: true, evidence });
    }
    const policy = EX.loadPublicExample('library', 'before');
    const viaJson = await ok('evaluate_calculation', { book_json: json(policy), facts_json: json(LIBRARY.equipment) });
    assert.equal(viaJson.outputs.feeCents, 300);
    assert.equal(viaJson.policy.source, 'supplied');
    for (const name of EX.PUBLIC_EXAMPLE_NAMES) {
      const facts = EX.loadPublicExample(name, 'facts');
      const r = await ok('evaluate_calculation', { example: name, facts_json: json(facts) });
      assert.ok(r.outputs && r.deciding && r.trace, name);
      await ok('evaluate_calculation', { example: name, facts_json: '{}', partial: true });
    }
  });

  test('help: the public inputs, outputs and revisions are discoverable; native describe stays native and says so', async () => {
    const all = await ok('evaluate_calculation', { help: true });
    assert.equal(all.publicMode, 'describe');
    assert.equal(all.defaultRevision, 'after');
    const lib = all.examples.find((e) => e.name === 'library');
    assert.deepEqual(Object.keys(lib.inputs).sort(), ['due', 'kind', 'returned']);
    assert.deepEqual(Object.keys(lib.outputs).sort(), ['daysLate', 'feeCents']);
    assert.deepEqual(lib.revisions, ['before', 'after', 'broad']);
    const one = await ok('evaluate_calculation', { example: 'library', help: true });
    assert.deepEqual(Object.keys(one.inputs).sort(), ['due', 'kind', 'returned']);
    assert.deepEqual(one.sampleFacts, EX.loadPublicExample('library', 'facts'));
    assert.equal(one.policy.revision, 'after');
    const before = await ok('evaluate_calculation', { example: 'library', revision: 'before', mode: 'describe' });
    assert.equal(before.publicMode, 'describe');
    assert.equal(before.policy.revision, 'before');
    // mode alone is the native description of the native example: different fields, labelled as native
    const native = await ok('evaluate_calculation', { example: 'library', mode: 'describe' });
    assert.equal(native.nativeMode, 'describe');
    assert.equal(native.mode, 'describe');
    assert.deepEqual(native.policy.facts.map((f) => f.name), ['asOf', 'graceDays', 'lines']);
    assert.match(native.note, /help: true/);
    assert.equal((await errorOf('evaluate_calculation', { example: 'library', revision: 'before', mode: 'run', facts_json: '{}' })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('evaluate_calculation', { example: 'library', help: true, facts_json: '{}' })).code, 'INVALID_INPUT');
    // the native run is untouched
    const run = await ok('evaluate_calculation', { example: 'library', facts: { asOf: '2026-04-03', graceDays: 2, lines: [{ category: 'book', daysLate: 2 }] } });
    assert.equal(run.result.display, '0.00 USD');
    assert.equal(run.nativeMode, 'run');
  });
});

describe('tool-to-tool handoff: the raw result goes to replay_receipt without reshaping', () => {
  test('a typed case: evaluate { partial, receipt } replays from its own text, from the object and from the whole MCP result', async () => {
    const args = { example: 'library', facts_json: json({ kind: 'book' }), partial: true, revision: 'before', goal: 'feeCents', receipt: true };
    const result = await raw('evaluate_calculation', args);
    assert.equal(result.isError, false);
    assert.deepEqual(sdkAccepts(await toolOf('evaluate_calculation'), result), []);
    const doc = result.structuredContent;
    assert.equal(doc.format, 'loom-typed-case-1', 'the sealed case IS the document');
    assert.ok(!('receipt' in doc) && !('result' in doc));
    for (const piped of [result.content[0].text, doc, result]) {
      const r = await ok('replay_receipt', { receipt_json: piped });
      assert.equal(r.ok, true, JSON.stringify(r.result?.refused));
      assert.equal(r.detected, 'typed-case');
    }
    // the same text, replayed through the native spelling
    assert.equal((await ok('replay_receipt', { receipt: result.content[0].text })).ok, true);
    const forged = structuredClone(doc);
    forged.answer.outputs = { feeCents: 0 };
    assert.equal((await errorOf('replay_receipt', { receipt_json: json(forged) })).code, 'REPLAY_REFUSED');
  });

  test('a typed case is bound to the current version: the same policy verifies, a changed one is refused', async () => {
    const doc = (await raw('evaluate_calculation', { example: 'library', facts_json: json({ kind: 'book' }), partial: true, revision: 'before', receipt: true })).structuredContent;
    const sameVersion = await ok('replay_receipt', { receipt_json: json(doc), current_json: json(ARCHIVED.loadArchivedPublicExample('library', 'before')) });
    assert.equal(sameVersion.ok, true, JSON.stringify(sameVersion.result.refused));
    assert.equal(sameVersion.current.source, 'supplied');
    const changed = await errorOf('replay_receipt', { receipt_json: json(doc), current_json: json(ARCHIVED.loadArchivedPublicExample('library', 'after')) });
    assert.equal(changed.code, 'REPLAY_REFUSED');
  });

  test('a review receipt: a failing profile replays as a true record; a tampered receipt is refused', async () => {
    const failing = await ok('review_calculation', { example: 'library', revision: 'broad' });
    assert.equal(failing.verdict, 'profile-failed');
    const passing = await ok('review_calculation', { example: 'library' });
    assert.equal(passing.verdict, 'profile-passed');
    for (const revision of ['broad', 'after']) {
      const result = await raw('review_calculation', { example: 'library', revision, receipt: true });
      assert.deepEqual(sdkAccepts(await toolOf('review_calculation'), result), []);
      const doc = result.structuredContent;
      assert.equal(doc.format, 'loom-typed-receipt-1');
      assert.ok(!('receipt' in doc) && !('verdict' in doc));
      for (const piped of [result.content[0].text, doc, result]) {
        const r = await ok('replay_receipt', { receipt_json: piped });
        assert.equal(r.ok, true, `${revision}: ${JSON.stringify(r.result?.refused)}`);
        assert.equal(r.detected, 'typed-public-receipt');
      }
      const tampered = structuredClone(doc);
      tampered.report.passed = !tampered.report.passed;
      assert.equal((await errorOf('replay_receipt', { receipt_json: json(tampered) })).code, 'REPLAY_REFUSED', `${revision}: tampered receipt`);
    }
  });

  test('receipt: true cannot be mixed with a probe, and the probe limit is 1..256', async () => {
    const seed = json(EX.loadPublicExample('library', 'facts'));
    assert.equal((await errorOf('review_calculation', { example: 'library', receipt: true, probe_facts_json: seed })).code, 'INVALID_INPUT');
    for (const bad of [0, -1, 257, 100000, 1.5, '4', null]) {
      assert.equal((await errorOf('review_calculation', { example: 'library', probe_facts_json: seed, probe_limit: bad })).code, 'INVALID_INPUT', String(bad));
    }
    for (const good of [1, 40, 256]) {
      const r = await ok('review_calculation', { example: 'library', probe_facts_json: seed, probe_limit: good });
      assert.equal(r.probe.format, 'loom-typed-probe-changes-1', String(good));
    }
    assert.equal((await errorOf('review_calculation', { example: 'library', probe_limit: 5 })).code, 'INVALID_INPUT');
  });

  test('a finite amendment from the external project: current version bound, either spelling, a conflict refused', async () => {
    const piped = json(HISTORIC);
    const viaBook = await ok('replay_receipt', { receipt_json: piped, book: 'shipping-credit' });
    assert.equal(viaBook.ok, true, JSON.stringify(viaBook.result.refused));
    assert.equal(viaBook.detected, 'review-1');
    assert.equal(viaBook.current.source, 'workspace');
    assert.equal(viaBook.current.file, 'rulebooks/shipping-credit.json');
    assert.equal(viaBook.sourceVerification.status, 'in-sync');
    const viaAlias = await ok('replay_receipt', { receipt_json: piped, current_book: 'shipping-credit' });
    assert.deepEqual(viaAlias, viaBook, 'the earlier spelling gives the same answer');
    assert.equal((await ok('replay_receipt', { receipt_json: piped, book: 'shipping-credit', current_book: 'shipping-credit' })).ok, true, 'the same name twice is not a conflict');
    for (const args of [
      { book: 'shipping-credit', current_book: 'kiro-workspace-demo' },
      { book: 'shipping-credit', current_json: '{}' },
      { current_book: 'shipping-credit', current_json: '{}' },
    ]) assert.equal((await errorOf('replay_receipt', { receipt_json: piped, ...args })).code, 'INVALID_INPUT', json(args));
    assert.equal((await errorOf('replay_receipt', { receipt_json: piped, current_book: 7 })).code, 'INVALID_INPUT');
    // a different current version (an unrelated book) does not verify as the baseline of this amendment
    const other = await ok('replay_receipt', { receipt_json: piped, book: 'kiro-workspace-demo' }).catch(() => null);
    assert.ok(other === null || other.ok === false);
    const tampered = structuredClone(HISTORIC);
    tampered.evidence.after.outcome = 'no_credit';
    assert.equal((await errorOf('replay_receipt', { receipt_json: json(tampered), book: 'shipping-credit' })).code, 'REPLAY_REFUSED');
  });

  test('a Power-native sealed verdict: the whole consult result replays against the project book', async () => {
    const facts = { service: 'priority', arrival: 'late', zone: 'local' };
    const sealed = await raw('consult', { book: 'shipping-credit', facts, record: { by: 'interop test' } });
    assert.equal(sealed.isError, false);
    for (const args of [{ receipt_json: sealed }, { receipt_json: sealed.content[0].text }, { receipt: sealed.structuredContent }, { receipt: sealed }]) {
      const r = await ok('replay_receipt', { ...args, book: 'shipping-credit' });
      assert.equal(r.ok, true, json(Object.keys(args)));
      assert.equal(r.format, 'finite-verdict/1');
    }
    assert.equal((await ok('replay_receipt', { receipt_json: sealed, current_book: 'shipping-credit' })).ok, true);
  });

  test('source drift is refused, a restored source verifies again, and an edited book is re-evaluated', async () => {
    const mdFile = join(proj, 'policies', 'shipping-credit.md');
    const original = readFileSync(mdFile, 'utf8');
    const piped = json(HISTORIC);
    try {
      const drifted = original.replace('A shipment earns', 'B shipment earns'); // same size
      assert.equal(drifted.length, original.length);
      writeFileSync(mdFile, drifted);
      for (const args of [{ book: 'shipping-credit' }, { current_book: 'shipping-credit' }]) {
        assert.equal((await errorOf('replay_receipt', { receipt_json: piped, ...args })).code, 'SOURCE_DRIFT', json(args));
      }
      assert.equal((await errorOf('decide', { book: 'shipping-credit', facts: { service: 'priority', arrival: 'late', zone: 'local' } })).code, 'SOURCE_DRIFT');
      writeFileSync(mdFile, original);
      assert.equal((await ok('replay_receipt', { receipt_json: piped, book: 'shipping-credit' })).ok, true, 'restored');
      // an edit to the approved rules (source kept in step) is a different current version
      const bookFile = join(proj, 'rulebooks', 'shipping-credit.json');
      const originalBook = readFileSync(bookFile, 'utf8');
      try {
        const edited = structuredClone(HISTORIC.base.book);
        edited.rules.find((r) => r.id === 'S2').then = { decide: 'no_credit' };
        writeFileSync(bookFile, json({ book: edited }));
        const r = await errorOf('replay_receipt', { receipt_json: piped, book: 'shipping-credit' });
        assert.equal(r.code, 'REPLAY_REFUSED', 'the receipt no longer matches the current version');
        const d = await ok('decide', { book: 'shipping-credit', facts: { service: 'priority', arrival: 'late', zone: 'local' } });
        assert.equal(d.outcome, 'no_credit', 'the edit is re-evaluated, not served from a cache');
      } finally {
        writeFileSync(bookFile, originalBook);
      }
    } finally {
      writeFileSync(mdFile, original);
    }
    assert.equal((await ok('decide', { book: 'shipping-credit', facts: { service: 'priority', arrival: 'late', zone: 'local' } })).outcome, 'service_credit');
  });
});

describe('book lookup: the project beats the package fallback', () => {
  test('rulebooks/kiro-workspace-demo.json wins over the package book of the same name, in every tool', async () => {
    const facts = { target: 'workspace_settings' };
    const packaged = await ok('decide', { book: 'kiro-workspace-demo', source: 'catalog', facts });
    assert.equal(packaged.outcome, 'deny');
    assert.match(packaged.book.file, /catalog[\\/]rulebooks[\\/]kiro-workspace-demo\.json$/);
    const local = await ok('decide', { book: 'kiro-workspace-demo', facts });
    assert.equal(local.outcome, 'review', 'the local rule decides');
    assert.equal(local.book.source, 'workspace');
    assert.equal(local.book.file, 'rulebooks/kiro-workspace-demo.json');
    assert.equal(local.sourceVerification.status, 'in-sync');
    const listed = await ok('list_books', { name: 'kiro-workspace-demo' });
    assert.equal(listed.book.file, 'rulebooks/kiro-workspace-demo.json');
    assert.equal((await ok('consult', { book: 'kiro-workspace-demo', answers: facts })).winningRules[0], 'K2');
    assert.equal((await ok('consult', { book: 'kiro-workspace-demo', facts })).result.outcome, 'review');
    assert.equal((await ok('consult_policy', { book: 'kiro-workspace-demo', facts })).result.outcome, 'review');
    const many = (await ok('list_books', {})).books.filter((b) => b.name === 'kiro-workspace-demo').map((b) => b.source).sort();
    assert.deepEqual(many, ['catalog', 'workspace'], 'both are still listed; only a lookup by name prefers the project book');
  });

  test('the package catalog still answers when the project has no such book; two project books stay ambiguous', async () => {
    const bare = join(tmp, 'bare');
    mkdirSync(bare);
    const c = new McpStdioClient({ serverPath: DEFAULT_SERVER, cwd: bare, env: cleanEnv() });
    try {
      await c.handshake();
      const r = (await c.callTool('decide', { book: 'kiro-workspace-demo', facts: { target: 'workspace_settings' } })).result;
      assert.equal(r.isError, false, JSON.stringify(r.content));
      assert.equal(r.structuredContent.outcome, 'deny');
    } finally {
      await c.close();
    }
    const twice = join(tmp, 'twice');
    mkdirSync(join(twice, 'books'), { recursive: true });
    mkdirSync(join(twice, 'rulebooks'));
    for (const d of ['books', 'rulebooks']) writeFileSync(join(twice, d, 'kiro-workspace-demo.json'), json(localDemo()));
    const c2 = new McpStdioClient({ serverPath: DEFAULT_SERVER, cwd: twice, env: cleanEnv() });
    try {
      await c2.handshake();
      for (const [tool, args] of [['decide', { book: 'kiro-workspace-demo', facts: { target: 'documentation' } }], ['list_books', { name: 'kiro-workspace-demo' }]]) {
        const r = (await c2.callTool(tool, args)).result;
        assert.equal(r.isError, true, tool);
        const e = JSON.parse(r.content[0].text).error;
        assert.equal(e.code, 'AMBIGUOUS_BOOK', tool);
        assert.ok(e.details.matches.every((m) => m.source === 'workspace'), 'the clash is inside the project tier');
      }
    } finally {
      await c2.close();
    }
  });
});

describe('read-only', () => {
  test('nothing in the consumer project changed, and nothing was written to stderr', async () => {
    assert.deepEqual(snapshot(proj), projBefore);
    assert.equal(client.stderr, '');
  });
});
