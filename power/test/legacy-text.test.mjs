// The published text of the eleven legacy tools, over real stdio JSON-RPC.
//
// Two channels per call. A text client (the previously supported server's client) reads ONLY content[0].text: every
// assertion about the published JSON goes through `published()`, which never touches structuredContent. A native host
// (an SDK client) reads structuredContent and validates it against the exported outputSchema: `native()` does that
// with the strict test validator. The two must agree on the policy evidence they both carry.
//
// Nothing here contacts a network or a model. The project is a temporary directory; its checked files are compared
// byte for byte before and after, so a read-only tool that wrote something fails.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { DEFAULT_SERVER, McpStdioClient } from './packed-mcp-client.mjs';
import { PARKING, assertEvaluateChannels, pluginRoot, repoRoot, snapshot } from './fixtures.mjs';
import { sdkAccepts } from './schema-validate.mjs';

const req = createRequire(join(repoRoot, 'package.json'));
const EX = req(join(repoRoot, 'typed', 'examples-public', 'index.mjs'));
const ARCHIVED = req(join(repoRoot, 'typed', 'examples-public', 'archived.mjs'));
const HISTORIC = JSON.parse(readFileSync(join(repoRoot, 'samples', 'previous.review.json'), 'utf8'));
const DEMO_CHECKED = JSON.parse(readFileSync(join(repoRoot, 'catalog', 'rulebooks', 'kiro-workspace-demo.json'), 'utf8'));
const DEMO_SOURCE = readFileSync(join(repoRoot, 'catalog', 'policies', 'kiro-workspace-demo.md'), 'utf8');
const AIRLINE_CHECKED = JSON.parse(readFileSync(join(repoRoot, 'catalog', 'rulebooks', 'airline-refunds.json'), 'utf8'));
const AIRLINE_SOURCE = readFileSync(join(repoRoot, 'catalog', 'policies', 'airline-refunds.md'), 'utf8');

const json = (v) => JSON.stringify(v);
const rule = (id, source, when, then, overrides = [], status = 'approved') => ({ id, source, when, then, overrides, status });
const sourceOf = (book) => `# ${book.name}\n\n${book.rules.map((r) => `${r.id}. ${r.source}`).join('\n\n')}\n`;

// ---------- the owner's parcel book: six Boolean fields, one always-Standard rule, all-false protected ----------
const PARCEL_FIELDS = ['remote', 'fragile', 'oversize', 'overnight', 'gift', 'assembled'];
const allOf = (value) => Object.fromEntries(PARCEL_FIELDS.map((f) => [f, value]));
const PARCEL = {
  name: 'parcel',
  inputs: Object.fromEntries(PARCEL_FIELDS.map((f) => [f, [false, true]])),
  derived: {},
  fieldLabels: { fragile: 'Fragile parcel' },
  rules: [rule('N1', 'Every parcel ships Standard Normal.', {}, { decide: 'Standard' })],
  precedents: [{ id: 'all-false', facts: allOf(false), expected: 'Standard' }],
};
const PARCEL_SCENARIO = { book: 'parcel', fix: allOf(true), preserve: allOf(false), expected: 'Special', incumbent: 'N1' };
// The owner wants Special for remote AND fragile; this is the only thing the owner "knows".
const ownersAnswer = (facts) => facts.remote === true && facts.fragile === true;

// A book with a draft rule (no authority) and rules written out of id order.
const TRAFFIC = {
  name: 'traffic',
  inputs: { lane: ['bus', 'car'], hour: ['day', 'night'] },
  derived: {},
  rules: [
    rule('R6', 'Cars may enter.', { lane: 'car' }, { decide: 'enter' }),
    rule('R11', 'Daytime traffic may enter.', { hour: 'day' }, { decide: 'enter' }),
    rule('R1', 'Buses may enter.', { lane: 'bus' }, { decide: 'enter' }),
    rule('R2', 'Draft: nothing enters at night.', { hour: 'night' }, { decide: 'closed' }, [], 'draft'),
    rule('R0', 'Otherwise the gate is closed.', {}, { decide: 'closed' }),
  ],
  precedents: [],
};
TRAFFIC.rules[0].overrides = ['R0'];
TRAFFIC.rules[1].overrides = ['R0'];
TRAFFIC.rules[2].overrides = ['R0'];

let tmp;
let proj;
let before_;
let client;
const cleanEnv = () => { const e = { ...process.env }; for (const k of ['LOOM_PROJECT_DIR', 'PRECEDENT_LOOM_RULEBOOKS', 'LOOM_WORKSPACE_DIR', 'LOOM_CATALOG_DIR']) delete e[k]; return e; };

function addBook(dir, book) {
  writeFileSync(join(dir, 'rulebooks', `${book.name}.json`), `${json({ book })}\n`);
  writeFileSync(join(dir, 'policies', `${book.name}.md`), sourceOf(book));
}

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'loom-text-'));
  proj = join(tmp, 'project');
  mkdirSync(join(proj, 'rulebooks'), { recursive: true });
  mkdirSync(join(proj, 'policies'));
  writeFileSync(join(proj, 'rulebooks', 'kiro-workspace-demo.json'), `${json(DEMO_CHECKED)}\n`);
  writeFileSync(join(proj, 'policies', 'kiro-workspace-demo.md'), DEMO_SOURCE);
  writeFileSync(join(proj, 'rulebooks', 'airline-refunds.json'), `${json(AIRLINE_CHECKED)}\n`);
  writeFileSync(join(proj, 'policies', 'airline-refunds.md'), AIRLINE_SOURCE);
  addBook(proj, PARCEL);
  addBook(proj, TRAFFIC);
  addBook(proj, { ...HISTORIC.base.book });
  writeFileSync(join(proj, 'policies', `${HISTORIC.base.book.name}.md`), HISTORIC.base.source);
  before_ = snapshot(proj);
  client = new McpStdioClient({ serverPath: DEFAULT_SERVER, cwd: proj, env: cleanEnv() });
  await client.handshake();
});
after(async () => {
  await client.close();
  rmSync(tmp, { recursive: true, force: true });
});

// ---------- the two channels ----------

let listing;
const toolOf = async (name) => (listing ??= (await client.listTools()).result.tools).find((t) => t.name === name);
const raw = async (name, args) => (await client.callTool(name, args)).result;

/** What a text client sees: the first text JSON of a successful call, nothing else. */
async function published(name, args) {
  const r = await raw(name, args);
  assert.equal(r.isError, false, r.content?.[0]?.text);
  assert.equal(r.content[0].type, 'text');
  return JSON.parse(r.content[0].text);
}
/** What an SDK host sees: structuredContent, accepted by the strict check of the exported outputSchema. */
async function native(name, args) {
  const r = await raw(name, args);
  assert.equal(r.isError, false, r.content?.[0]?.text);
  assert.deepEqual(sdkAccepts(await toolOf(name), r), [], `${name}: a strict SDK client would reject this result`);
  return r.structuredContent;
}
/** An MCP error, as a text client reads it. */
async function failure(name, args) {
  const r = await raw(name, args);
  assert.equal(r.isError, true, `expected an error from ${name}: ${r.content[0].text.slice(0, 200)}`);
  assert.equal(r.structuredContent, undefined, 'an error carries no structuredContent');
  return JSON.parse(r.content[0].text).error;
}

// ---------- list_books ----------

describe('list_books', () => {
  test('without filters the first text JSON is an array of { name, inputs, precedents }; the structured result keeps the registry', async () => {
    const list = await published('list_books', {});
    assert.ok(Array.isArray(list));
    const byName = (n) => list.find((b) => b.name === n);
    assert.deepEqual(byName('kiro-workspace-demo').inputs, { target: ['documentation', 'workspace_settings'] });
    assert.equal(byName('kiro-workspace-demo').precedents, 1);
    assert.deepEqual(byName('parcel').inputs, Object.fromEntries(PARCEL_FIELDS.map((f) => [f, [false, true]])), 'field order and domains as declared');
    assert.deepEqual(Object.keys(byName('parcel').inputs), PARCEL_FIELDS);
    assert.equal(byName('parcel').precedents, 1);
    for (const b of list) {
      assert.equal(typeof b.name, 'string');
      assert.ok(b.inputs && typeof b.inputs === 'object' && Object.values(b.inputs).every(Array.isArray), b.name);
      assert.ok(Number.isInteger(b.precedents), b.name);
    }
    assert.equal(new Set(list.map((b) => b.name)).size, list.length, 'a name is listed once; the project book beats the packaged one');
    assert.equal(byName('kiro-workspace-demo').source, 'workspace');

    const nat = await native('list_books', {});
    assert.ok(!Array.isArray(nat));
    assert.equal(nat.registry.available, true);
    assert.ok(nat.books.some((b) => b.source === 'bundled'), 'native entries stay');
    assert.equal(nat.books.find((b) => b.name === 'parcel' && b.source === 'workspace').status, 'ok');
  });

  test('one named book keeps its full native document; a source filter is an array too', async () => {
    const one = await published('list_books', { name: 'parcel' });
    assert.equal(one.summary.name, 'parcel');
    assert.deepEqual(one.document.book.fieldLabels, { fragile: 'Fragile parcel' });
    const workspaceOnly = await published('list_books', { source: 'workspace' });
    assert.ok(Array.isArray(workspaceOnly) && workspaceOnly.every((b) => b.source === 'workspace'));
  });
});

// ---------- decide and explain ----------

describe('decide and explain', () => {
  const facts = { fare: 'flex', disruption: 'none', cancelled_within_24h: false, ticket_state: 'unused' };

  test('decide: outcome and deciding rule ids as strings, the cited sources as extra winners', async () => {
    const d = await published('decide', { book: 'airline-refunds', facts });
    assert.equal(d.kind, 'decision');
    assert.equal(d.outcome, 'full_refund');
    assert.deepEqual(d.deciding, ['R3']);
    assert.ok(d.deciding.every((x) => typeof x === 'string'));
    assert.deepEqual(d.winners.map((w) => w.id), ['R3']);
    assert.match(d.winners[0].source, /Flex fares are refunded in full/);
    assert.deepEqual(d.trace.map((t) => t.id), ['R11', 'R3']);
    for (const row of d.trace) assert.deepEqual(Object.keys(row), ['id', 'source', 'matched', 'effect', 'overriddenBy']);
    assert.deepEqual(d.trace.find((t) => t.id === 'R11').overriddenBy, ['R3']);
    const n = await native('decide', { book: 'airline-refunds', facts });
    assert.deepEqual(n.deciding, [{ id: 'R3', source: d.winners[0].source }], 'the structured result keeps its cited objects');
    assert.equal(n.outcome, d.outcome);
    assert.equal(n.trace.rows.length > 0, true, 'the native evaluation trace is still there');
  });

  test('explain: kind, outcome, deciding ids, public trace rows in English locale id order, and the nearest counterfactual', async () => {
    const e = await published('explain', { book: 'traffic', facts: { lane: 'bus', hour: 'day' } });
    assert.equal(e.kind, 'decision');
    assert.equal(e.outcome, 'enter');
    assert.deepEqual(e.deciding, ['R1', 'R11'], 'locale order, not rule-book order (R6, R11, R1) and not numeric');
    assert.deepEqual(e.trace.map((t) => t.id), ['R0', 'R1', 'R11']);
    assert.deepEqual(e.trace[0], { id: 'R0', source: 'Otherwise the gate is closed.', matched: {}, effect: { decide: 'closed' }, overriddenBy: ['R1', 'R11'] });
    assert.ok(!e.trace.some((t) => t.id === 'R2'), 'a draft has no authority and is not in the trace');
    // night + car is still "enter" (R6); night + bus is "enter" (R1); closed needs neither bus, car nor day: not reachable
    assert.equal(e.counterfactual, null, 'every one-fact and two-fact change still enters: there is none');
    const n = await native('explain', { book: 'traffic', facts: { lane: 'bus', hour: 'day' } });
    assert.ok(n.trace.rows.some((r) => r.id === 'R2' && r.status === 'draft'), 'the draft is described in the structured context');
    assert.deepEqual(n.deciding.map((d) => d.id), ['R1', 'R11']);

    const air = await published('explain', { book: 'airline-refunds', facts: { fare: 'basic', disruption: 'none', cancelled_within_24h: false, ticket_state: 'unused' } });
    assert.equal(air.kind, 'decision');
    assert.ok(air.counterfactual, 'a nearest counterfactual is derived from the same book');
    assert.deepEqual(Object.keys(air.counterfactual).sort(), ['changes', 'outcome'], 'exactly the changes and the outcome');
    assert.equal(Object.keys(air.counterfactual.changes).length, 1);
    assert.notEqual(air.counterfactual.outcome, air.outcome);
    // the counterfactual is real: deciding the changed facts with the same book gives that outcome
    const again = await published('decide', { book: 'airline-refunds', facts: { fare: 'basic', disruption: 'none', cancelled_within_24h: false, ticket_state: 'unused', ...air.counterfactual.changes } });
    assert.equal(again.outcome, air.counterfactual.outcome);
    // whyNot asks for a particular outcome
    const why = await published('explain', { book: 'airline-refunds', facts: { fare: 'basic', disruption: 'none', cancelled_within_24h: false, ticket_state: 'unused' }, whyNot: 'full_refund' });
    assert.equal(why.counterfactual.outcome, 'full_refund');
    const partial = await failure('explain', { book: 'airline-refunds', facts: { fare: 'basic' } });
    assert.equal(partial.code, 'INVALID_INPUT');
    assert.ok(partial.details.missing.includes('disruption'));
  });

  test('an owner-provided checked book with reordered rules gives the same locale order', async () => {
    const reordered = { sha256: DEMO_CHECKED.sha256, book: { ...DEMO_CHECKED.book, rules: [...DEMO_CHECKED.book.rules].reverse() } };
    const d = await published('decide', { policy: reordered, facts: { target: 'documentation' } });
    assert.equal(d.outcome, 'deny');
    assert.deepEqual(d.deciding, ['K1']);
    const odd = {
      book: {
        name: 'odd', inputs: { x: ['a'] }, derived: {},
        rules: ['b1', 'a2', 'R10', 'R9'].map((id) => rule(id, `Rule ${id} says ok.`, {}, { decide: 'ok' })),
        precedents: [],
      },
    };
    const e = await published('explain', { policy: odd, facts: { x: 'a' } });
    assert.deepEqual(e.deciding, ['a2', 'b1', 'R10', 'R9'], 'English locale collation: a2 before b1 whatever the case, R10 before R9');
    assert.deepEqual(e.trace.map((t) => t.id), e.deciding);
  });

  test('a conflict and a gap are named kinds, with no outcome', async () => {
    const clash = { book: { name: 'clash', inputs: { x: ['a'] }, derived: {}, rules: [rule('C1', 'One says yes.', {}, { decide: 'yes' }), rule('C2', 'Two says no.', {}, { decide: 'no' })], precedents: [] } };
    const c = await published('decide', { policy: clash, facts: { x: 'a' } });
    assert.equal(c.kind, 'conflict');
    assert.equal(c.outcome, null);
    assert.deepEqual(c.deciding, ['C1', 'C2']);
    const gap = { book: { name: 'gap', inputs: { x: ['a', 'b'] }, derived: {}, rules: [rule('G1', 'Only a decides.', { x: 'a' }, { decide: 'yes' })], precedents: [] } };
    const g = await published('decide', { policy: gap, facts: { x: 'b' } });
    assert.equal(g.kind, 'gap');
    assert.equal(g.outcome, null);
    assert.deepEqual(g.deciding, []);
  });
});

// ---------- teach_exception ----------

// ---------- the independent client: the public serialization written out from its description alone ----------
// Nothing here imports the server. A second client that knows only the protocol must be able to rebuild every id.
const hex = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const factsText = (facts) => JSON.stringify(Object.entries(facts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const versionOf = (book, markdown) => hex(JSON.stringify([book, markdown.replace(/\r\n/g, '\n')]));
const openContext = (baseline, s) => hex(JSON.stringify(['loom-scope-interview-1', baseline, factsText(s.fix), factsText(s.preserve), s.expected, s.incumbent]));
const cartesianIndex = (book, facts) => Object.entries(book.inputs).reduce((n, [field, domain]) => n * domain.length + domain.indexOf(facts[field]), 0);
const idOf = (book, context, question) => hex(JSON.stringify([context, cartesianIndex(book, question.facts), factsText(question.facts), question.keep]));
const PARCEL_VERSION = versionOf(PARCEL, sourceOf(PARCEL));

describe('teach_exception', () => {
  const demo = { book: 'kiro-workspace-demo', fix: { target: 'documentation' }, preserve: { target: 'workspace_settings' }, expected: 'allow', incumbent: 'K1' };

  test('the demo agrees at once: 2 modeled, 1 viable, one changed and one preserved, with the real changed row', async () => {
    const t = await published('teach_exception', { ...demo, answers: [] });
    assert.equal(t.status, 'agreed');
    assert.equal(t.baseline, versionOf(DEMO_CHECKED.book, DEMO_SOURCE), 'the baseline is the review version id of the checked book with its Markdown');
    assert.notEqual(t.baseline, DEMO_CHECKED.sha256, 'it is not just the digest of the book');
    assert.equal(t.modeled, 2);
    assert.equal(t.viable, 1);
    assert.ok(!('calculated' in t) && !('remaining' in t));
    assert.deepEqual(t.fieldLabels, { target: 'target' });
    assert.deepEqual(t.when, { target: 'documentation' });
    assert.equal(t.changed, 1);
    assert.equal(t.preserved, 1);
    assert.deepEqual(t.changes, [{ facts: { target: 'documentation' }, before: 'deny', after: 'allow' }]);
    assert.equal(t.offset, 0);
    assert.equal(t.next_offset, null);
    const n = await native('teach_exception', { ...demo });
    assert.equal(n.status, 'resolved', 'the structured result is the engine\'s own inspection');
    assert.deepEqual(n.inspection.proposal.scope, { target: 'documentation' });
  });

  test('six owner answers settle the parcel scope: an independent client rebuilds every id; 16 changed in pages of 10 and 6, 48 preserved', async () => {
    const scenario = { ...PARCEL_SCENARIO };
    // the fix may name the fragile field by its displayed label
    scenario.fix = { remote: true, 'Fragile parcel': true, oversize: true, overnight: true, gift: true, assembled: true };
    const real = { fix: allOf(true), preserve: allOf(false), expected: 'Special', incumbent: 'N1' };
    let context = openContext(PARCEL_VERSION, real);
    let history = [];
    const asked = [];
    const viable = [];
    for (let round = 0; round < 12; round++) {
      const t = await published('teach_exception', { ...scenario, answers: history });
      assert.equal(t.modeled, 64);
      assert.deepEqual(t.fieldLabels, { remote: 'remote', fragile: 'Fragile parcel', oversize: 'oversize', overnight: 'overnight', gift: 'gift', assembled: 'assembled' });
      assert.equal(t.baseline, PARCEL_VERSION);
      assert.equal(t.answered, history.length);
      if (t.status === 'agreed') {
        assert.equal(history.length, 6, 'six real answers');
        assert.deepEqual(viable.slice(0, 3), [63, 32, 16], 'the viable scope count shrinks with the answers');
        assert.deepEqual(viable, [...viable].sort((a, b) => b - a));
        assert.equal(t.viable, 1, 'the remaining count is the viable count');
        assert.deepEqual(t.when, { remote: true, fragile: true });
        assert.equal(t.changed, 16);
        assert.equal(t.preserved, 48);
        assert.equal(t.offset, 0);
        assert.equal(t.changes.length, 10);
        assert.equal(t.next_offset, 10);
        const second = await published('teach_exception', { ...scenario, answers: history, offset: t.next_offset });
        assert.equal(second.status, 'agreed');
        assert.equal(second.changes.length, 6);
        assert.equal(second.offset, 10);
        assert.equal(second.next_offset, null);
        const rows = [...t.changes, ...second.changes];
        assert.equal(new Set(rows.map((r) => json(r.facts))).size, 16, 'sixteen distinct rows');
        assert.ok(rows.every((r) => r.facts.remote && r.facts.fragile && r.before === 'Standard' && r.after === 'Special'));
        const last = await published('teach_exception', { ...scenario, answers: history, offset: 15 });
        assert.equal(last.changes.length, 1);
        assert.equal(last.next_offset, null);
        assert.equal((await failure('teach_exception', { ...scenario, answers: history, offset: 16 })).details.code, 'offset-out-of-range', 'offset 16 of 16 changed rows is past the last one');
        assert.equal(asked.length, 6);
        assert.equal(new Set(asked).size, 6, 'six different question ids');
        return;
      }
      assert.equal(t.status, 'question', 'a public text caller stops unless the status is exactly "question"');
      assert.match(t.question.id, /^[0-9a-f]{64}$/, 'the question id is lowercase hex');
      assert.equal(t.question.id, idOf(PARCEL, context, t.question), 'the id is the protocol\'s own digest, rebuilt by a client that shares no code');
      assert.equal(t.question.keep, 'Standard');
      assert.equal(t.question.apply, 'Special');
      assert.equal(t.question.keepScopes + t.question.applyScopes, t.viable, 'the two answers split the viable scopes');
      if (round === 0) {
        assert.equal(t.viable, 63);
        assert.deepEqual(t.question.facts, { remote: false, fragile: true, oversize: true, overnight: true, gift: true, assembled: true });
        assert.deepEqual([t.question.keepScopes, t.question.applyScopes], [32, 31]);
      }
      viable.push(t.viable);
      asked.push(t.question.id);
      const change = ownersAnswer(t.question.facts);
      context = JSON.stringify([t.question.id, change]);
      history = [...history, { question_id: t.question.id, change }];
    }
    assert.fail('the interview did not finish');
  });

  test('the first two keep answers leave 32 then 16 viable scopes', async () => {
    const first = await published('teach_exception', { ...PARCEL_SCENARIO });
    assert.equal(first.viable, 63);
    const a1 = { question_id: first.question.id, change: false };
    const second = await published('teach_exception', { ...PARCEL_SCENARIO, answers: [a1] });
    assert.equal(second.viable, first.question.keepScopes);
    assert.equal(second.viable, 32);
    const third = await published('teach_exception', { ...PARCEL_SCENARIO, answers: [a1, { question_id: second.question.id, change: false }] });
    assert.equal(third.viable, second.question.keepScopes);
    assert.equal(third.viable, 16);
    const applied = await published('teach_exception', { ...PARCEL_SCENARIO, answers: [{ question_id: first.question.id, change: true }] });
    assert.equal(applied.viable, first.question.applyScopes);
    assert.equal(applied.viable, 31);
  });

  test('a question id is bound to its place: wrong, out-of-order, reused, mixed, stale and malformed answers are refused', async () => {
    const first = await published('teach_exception', { ...PARCEL_SCENARIO });
    const answer1 = { question_id: first.question.id, change: ownersAnswer(first.question.facts) };
    const second = await published('teach_exception', { ...PARCEL_SCENARIO, answers: [answer1] });
    assert.notEqual(second.question.id, first.question.id);
    assert.equal((await failure('teach_exception', { ...PARCEL_SCENARIO, answers: [{ question_id: second.question.id, change: true }] })).details.code, 'wrong-question', 'out of order');
    assert.equal((await failure('teach_exception', { ...PARCEL_SCENARIO, answers: [answer1, answer1] })).details.code, 'wrong-question', 'a reused id');
    assert.equal((await failure('teach_exception', { ...PARCEL_SCENARIO, answers: [{ question_id: 'f'.repeat(64), change: true }] })).details.code, 'wrong-question');
    assert.equal((await failure('teach_exception', { ...PARCEL_SCENARIO, answers: [{ question_id: first.question.id.toUpperCase(), change: true }] })).details.code, 'bad-question-id');
    assert.equal((await failure('teach_exception', { ...PARCEL_SCENARIO, answers: [{ question_id: 'abc', change: true }] })).code, 'INVALID_INPUT');
    assert.equal((await failure('teach_exception', { ...PARCEL_SCENARIO, answers: [answer1, { question_id: 3, change: true }] })).details.code, 'bad-question-id', 'ids and integers are not mixed');
    assert.equal((await failure('teach_exception', { ...PARCEL_SCENARIO, answers: [{ question_id: first.question.id }] })).code, 'INVALID_INPUT', 'change is required');
    // the id binds the scenario: the same question in another scenario has another id, and its id is refused here
    const other = await published('teach_exception', { ...PARCEL_SCENARIO, expected: 'Express' });
    assert.notEqual(other.question.id, first.question.id);
    assert.equal((await failure('teach_exception', { ...PARCEL_SCENARIO, answers: [{ question_id: other.question.id, change: true }] })).details.code, 'wrong-question');
    // an answer is a different one when the owner answers the other way: the next id follows the answer
    const flipped = await published('teach_exception', { ...PARCEL_SCENARIO, answers: [{ question_id: first.question.id, change: !answer1.change }] });
    assert.notEqual(flipped.question.id, second.question.id);
    // and the baseline is the same for the same book and source
    assert.equal(second.baseline, first.baseline);
  });

  test('the source is part of the id: the same Markdown with CRLF resumes, a changed Markdown is stale', async () => {
    const file = join(proj, 'policies', 'parcel.md');
    const original = readFileSync(file, 'utf8');
    const first = await published('teach_exception', { ...PARCEL_SCENARIO });
    const answer1 = { question_id: first.question.id, change: false };
    try {
      writeFileSync(file, original.replace(/\n/g, '\r\n'));
      const crlf = await published('teach_exception', { ...PARCEL_SCENARIO, answers: [answer1] });
      assert.equal(crlf.baseline, first.baseline, 'CRLF is read as LF');
      assert.equal(crlf.status, 'question');
      writeFileSync(file, `${original}\n`);
      const changed = await raw('teach_exception', { ...PARCEL_SCENARIO, answers: [answer1] });
      assert.equal(changed.isError, true, 'a source edited since the question was asked is stale');
      assert.equal(JSON.parse(changed.content[0].text).error.details.code, 'wrong-question');
      const fresh = await published('teach_exception', { ...PARCEL_SCENARIO });
      assert.notEqual(fresh.baseline, first.baseline);
      assert.notEqual(fresh.question.id, first.question.id);
    } finally {
      writeFileSync(file, original);
    }
  });

  test('an interview that is already settled has nothing more to ask, and nothing is paged before it settles', async () => {
    let history = [];
    const first = await published('teach_exception', { ...PARCEL_SCENARIO });
    assert.deepEqual(await published('teach_exception', { ...PARCEL_SCENARIO, offset: 0 }), first, 'offset 0 is the omitted offset while a question is open');
    for (const offset of [10]) {
      assert.equal((await failure('teach_exception', { ...PARCEL_SCENARIO, offset })).details.code, 'premature-paging', 'no answer yet');
      assert.equal((await failure('teach_exception', { ...PARCEL_SCENARIO, answers: [{ question_id: first.question.id, change: false }], offset })).details.code, 'premature-paging', 'one answer');
    }
    for (let round = 0; round < 10; round += 1) {
      const t = await published('teach_exception', { ...PARCEL_SCENARIO, answers: history });
      if (t.status === 'agreed') break;
      history = [...history, { question_id: t.question.id, change: ownersAnswer(t.question.facts) }];
    }
    const extra = await failure('teach_exception', { ...PARCEL_SCENARIO, answers: [...history, { question_id: '0'.repeat(64), change: true }] });
    assert.equal(extra.details.code, 'out-of-order');
    const early = await failure('teach_exception', { ...PARCEL_SCENARIO, answers: history.slice(0, -1), offset: 10 });
    assert.equal(early.details.code, 'premature-paging', 'five answers are not an agreement');
  });

  test('a label two fields share, or a label that is another field\'s name, is ambiguous and refused', async () => {
    addBook(proj, { ...PARCEL, name: 'twin-label', fieldLabels: { fragile: 'Special handling', oversize: 'Special handling' } });
    addBook(proj, { ...PARCEL, name: 'name-label', fieldLabels: { gift: 'remote' } });
    const shared = await failure('teach_exception', { book: 'twin-label', preserve: allOf(false), expected: 'Special', incumbent: 'N1', fix: { remote: true, 'Special handling': true, oversize: true, overnight: true, gift: true, assembled: true } });
    assert.equal(shared.details.code, 'ambiguous-field-label');
    assert.deepEqual([...shared.details.fields].sort(), ['fragile', 'oversize']);
    const clash = await failure('teach_exception', { book: 'name-label', preserve: allOf(false), expected: 'Special', incumbent: 'N1', fix: allOf(true) });
    assert.equal(clash.details.code, 'ambiguous-field-label', '"remote" is a field and also the label of "gift"');
    assert.deepEqual([...clash.details.fields].sort(), ['gift', 'remote']);
    const both = await failure('teach_exception', { ...PARCEL_SCENARIO, fix: { ...allOf(true), 'Fragile parcel': true } });
    assert.equal(both.details.code, 'duplicate-field', 'the name and its label together name one field twice');
    // an unknown key is still refused by the engine, not guessed
    assert.equal((await failure('teach_exception', { ...PARCEL_SCENARIO, fix: { ...allOf(true), colour: 'red' } })).code, 'INVALID_INPUT');
    // an engine message names the book's own fields, never an alias
    const missing = await failure('teach_exception', { ...PARCEL_SCENARIO, fix: { remote: true } });
    assert.doesNotMatch(JSON.stringify(missing), /field_\d/);
    // the displayed label resolves to the canonical field in the preserve case too
    const labelled = await published('teach_exception', { ...PARCEL_SCENARIO, preserve: { ...allOf(false), fragile: undefined, 'Fragile parcel': false } });
    assert.equal(labelled.baseline, (await published('teach_exception', { ...PARCEL_SCENARIO })).baseline);
    assert.equal(labelled.question.id, (await published('teach_exception', { ...PARCEL_SCENARIO })).question.id, 'the label and the field name give the same scenario, so the same question id');
  });

  test('a shipping scope: unfinished, then answered; replaying the same answers gives the same document', async () => {
    const shipping = { book: 'shipping-credit', fix: { service: 'standard', arrival: 'late', zone: 'remote' }, preserve: { service: 'standard', arrival: 'on_time', zone: 'local' }, expected: 'service_credit', incumbent: 'S1' };
    const unfinished = await published('teach_exception', shipping);
    assert.equal(unfinished.status, 'question');
    assert.equal(unfinished.modeled, 8);
    assert.equal(unfinished.viable, 6);
    assert.equal(unfinished.question.keep, 'no_credit');
    assert.equal(unfinished.question.apply, 'service_credit');
    assert.equal(unfinished.question.keepScopes + unfinished.question.applyScopes, 6);
    assert.ok(!('changes' in unfinished) && !('when' in unfinished), 'no scope is claimed before the owner has agreed');
    // the owner's rule: every late standard shipment, whatever the zone
    let history = [];
    let current = unfinished;
    while (current.status === 'question') {
      history = [...history, { question_id: current.question.id, change: current.question.facts.arrival === 'late' }];
      current = await published('teach_exception', { ...shipping, answers: history });
    }
    assert.equal(current.status, 'agreed');
    assert.deepEqual(current.when, { arrival: 'late' });
    assert.equal(current.changed, 2);
    assert.equal(current.preserved, 6);
    assert.deepEqual(current.changes.map((c) => c.facts.zone), ['local', 'remote']);
    assert.equal(current.next_offset, null);
    const replayed = await published('teach_exception', { ...shipping, answers: history });
    assert.deepEqual(replayed, current, 'the same history is the same document');
    const smaller = await published('teach_exception', { ...shipping, answers: history.slice(0, 1) });
    assert.equal(smaller.status, 'question', 'a shorter history is the earlier state');
    assert.equal(smaller.answered, 1);
  });

  test('the integer answers of the structured result still work, and the source stays unchanged', async () => {
    const first = await native('teach_exception', { ...PARCEL_SCENARIO });
    assert.equal(first.status, 'ambiguous');
    assert.equal(typeof first.question.question_id, 'number');
    assert.ok(!('id' in first.question), 'the structured question has its integer id only');
    const next = await native('teach_exception', { ...PARCEL_SCENARIO, answers: [{ question_id: first.question.question_id, change: ownersAnswer(first.question.facts) }] });
    assert.equal(next.inspection.answered, 1);
    // a text client that holds integer answers still gets a published document, with an id while the answers were each to the open question
    const text = await published('teach_exception', { ...PARCEL_SCENARIO, answers: [{ question_id: first.question.question_id, change: ownersAnswer(first.question.facts) }] });
    assert.equal(text.status, 'question');
    assert.equal(text.answered, 1);
  });

  test('both numberings of the engine reach the same scope for the same owner, with and without derived facts', async () => {
    addBook(proj, PARKING);
    const cases = [
      { scenario: { ...PARCEL_SCENARIO }, owner: ownersAnswer },
      { scenario: { book: 'parking', fix: { vehicle: 'truck', permit: 'resident' }, preserve: { vehicle: 'car', permit: 'none' }, expected: 'allowed', incumbent: 'P3' }, owner: (facts) => facts.vehicle === 'truck' },
    ];
    for (const { scenario, owner } of cases) {
      let ints = [];
      let n;
      for (let i = 0; i < 12; i++) {
        n = await native('teach_exception', { ...scenario, answers: ints });
        if (n.question === null) break;
        ints = [...ints, { question_id: n.question.question_id, change: owner(n.question.facts) }];
      }
      let ids = [];
      let t;
      for (let i = 0; i < 12; i++) {
        t = await published('teach_exception', { ...scenario, answers: ids });
        if (t.status !== 'question') break;
        ids = [...ids, { question_id: t.question.id, change: owner(t.question.facts) }];
      }
      assert.equal(n.status, 'resolved', scenario.book);
      assert.equal(t.status, 'agreed', scenario.book);
      assert.deepEqual(t.when, n.inspection.proposal.scope, `${scenario.book}: the same scope`);
      assert.equal(t.changed, n.inspection.candidates[0].impact.count);
      // a text client that sends the integer history of the structured result gets the same agreement
      const viaInts = await published('teach_exception', { ...scenario, answers: ints });
      assert.deepEqual([viaInts.status, viaInts.when, viaInts.changed], ['agreed', t.when, t.changed]);
    }
  });
  test('a digest history gives the same inspection as the integer history of the same answers', async () => {
    const first = await published('teach_exception', { ...PARCEL_SCENARIO });
    const answer = { question_id: first.question.id, change: false };
    const viaDigest = await native('teach_exception', { ...PARCEL_SCENARIO, answers: [answer] });
    const text = await published('teach_exception', { ...PARCEL_SCENARIO, answers: [answer] });
    assert.equal(viaDigest.inspection.answered, 1);
    assert.equal(viaDigest.inspection.scopeCount, text.viable, 'both channels count the same viable scopes');
  });
});

// ---------- preview_amendment ----------
// The published text is the public `preview` command's report. `structural` is the candidate's own structural check
// ({ passed, total, covered, dead, problems }); `changes[].expected` says whether the candidate's own saved cases adjudicate
// the change; `passed` needs a sound structure, no disagreeing or lost case, a sound source and every change adjudicated.

describe('preview_amendment', () => {
  const demoBook = DEMO_CHECKED.book;
  const candidate = (mutate) => {
    const book = structuredClone(demoBook);
    mutate(book);
    return json({ book });
  };
  const SOUND = (total) => ({ passed: true, total, covered: total, dead: [], problems: [] });

  test('a self preview passes with nothing changed: total 2, covered 2, unchanged 2', async () => {
    const p = await published('preview_amendment', { book: 'kiro-workspace-demo', candidate_json: json(DEMO_CHECKED) });
    assert.equal(p.passed, true);
    assert.deepEqual(p.structural, SOUND(2));
    assert.equal(p.total, 2);
    assert.equal(p.covered, 2);
    assert.deepEqual(p.dead, []);
    assert.deepEqual(p.problems, []);
    assert.equal(p.unchanged, 2);
    assert.deepEqual(p.failures, []);
    assert.deepEqual(p.changes, []);
    assert.deepEqual(p.groups, []);
    assert.deepEqual(p.lost, []);
    assert.deepEqual(p.cases, []);
    assert.deepEqual(p.sources, []);
    assert.equal(p.explanationOnly, 0);
    for (const k of ['passed', 'structural', 'cases', 'lost', 'sources', 'changes', 'explanationOnly', 'unchanged', 'groups']) assert.ok(k in p, k);
    const n = await native('preview_amendment', { book: 'kiro-workspace-demo', candidate_json: json(DEMO_CHECKED) });
    assert.equal(n.applied, false);
    assert.equal(n.promotable, true, 'the structured result is the workspace review envelope');
  });

  test('a change the candidate\'s saved cases adjudicate is accepted; one nobody adjudicated, or one that breaks the protected case, is denied', async () => {
    const narrowBook = (adjudicate) => (b) => {
      b.rules.find((r) => r.id === 'K1').then = { decide: 'allow' };
      if (adjudicate) b.precedents.push({ id: 'docs-allow', facts: { target: 'documentation' }, expected: 'allow' });
    };
    const adjudicated = await published('preview_amendment', { book: 'kiro-workspace-demo', candidate_json: candidate(narrowBook(true)) });
    assert.equal(adjudicated.passed, true);
    assert.deepEqual(adjudicated.changes, [{ facts: { target: 'documentation' }, before: 'deny', after: 'allow', expected: true }]);
    assert.equal(adjudicated.unchanged, 1);
    assert.deepEqual(adjudicated.groups, [{ before: 'deny', after: 'allow', count: 1, kind: 'decision', clauses: [{ id: 'K1', cause: 'decides differently', witness: { target: 'documentation' } }] }]);
    assert.deepEqual([adjudicated.lost, adjudicated.cases, adjudicated.sources], [[], [], []]);
    const unadjudicated = await published('preview_amendment', { book: 'kiro-workspace-demo', candidate_json: candidate(narrowBook(false)) });
    assert.equal(unadjudicated.passed, false, 'a change nobody adjudicated is refused');
    assert.deepEqual(unadjudicated.changes.map((c) => c.expected), [false]);
    assert.deepEqual(unadjudicated.structural, SOUND(2), 'the structure is sound; the refusal is about the change');
    const broad = await published('preview_amendment', { book: 'kiro-workspace-demo', candidate_json: candidate((b) => { for (const r of b.rules) r.then = { decide: 'allow' }; }) });
    assert.equal(broad.passed, false);
    assert.deepEqual(broad.cases, [{ id: 'preserve', expected: 'deny', actual: 'allow' }], 'the protected case no longer holds');
    assert.equal(broad.changes.length, 2);
    assert.equal(broad.unchanged, 0);
    assert.deepEqual(broad.groups, [{ before: 'deny', after: 'allow', count: 2, kind: 'decision', clauses: [
      { id: 'K1', cause: 'decides differently', witness: { target: 'documentation' } },
      { id: 'K2', cause: 'decides differently', witness: { target: 'workspace_settings' } },
    ] }]);
    assert.deepEqual(broad.sources, [], 'no sentence changed');
    const dropped = await published('preview_amendment', { book: 'kiro-workspace-demo', candidate_json: candidate((b) => { b.precedents = []; }) });
    assert.deepEqual(dropped.lost, ['preserve'], 'a protected case the candidate no longer carries is lost');
    assert.equal(dropped.passed, false);
    const n = await native('preview_amendment', { book: 'kiro-workspace-demo', candidate_json: candidate((b) => { for (const r of b.rules) r.then = { decide: 'allow' }; }) });
    assert.equal(n.promotable, false);
  });

  test('grouped text distinguishes changes to outcomes and citations and keeps the first witness in declared order', async () => {
    const base = {
      name: 'grouped-changes', inputs: { zone: ['east', 'west'], access: ['guest', 'member'] }, derived: {}, precedents: [],
      rules: [
        rule('R1', 'The regular rate applies.', {}, { decide: 'regular' }),
        rule('R2', 'Members receive a discount.', { access: 'member' }, { decide: 'discount' }, ['R1']),
      ],
    };
    addBook(proj, base);
    const candidate = structuredClone(base);
    candidate.rules[0].source = 'The ordinary rate applies.';
    candidate.rules[1].then.decide = 'free';
    const r = await raw('preview_amendment', { book: base.name, candidate_json: json(candidate), source_markdown: sourceOf(candidate), include_explanations: true });
    assert.equal(r.isError, false);
    const text = JSON.parse(r.content[0].text);
    assert.deepEqual(Object.keys(text), ['passed', 'structural', 'cases', 'lost', 'sources', 'changes', 'explanationOnly', 'unchanged', 'groups']);
    assert.equal(text.explanationOnly, 2);
    assert.equal(text.unchanged, 0);
    const expected = [
      { kind: 'outcome', before: 'discount', after: 'free', differences: ['R1 citation changed', 'R2 effect changed'], count: 2, witness: { zone: 'east', access: 'member' } },
      { kind: 'explanation', before: 'regular', after: 'regular', differences: ['R1 citation changed'], count: 2, witness: { zone: 'east', access: 'guest' } },
    ];
    assert.equal(json(text.groups), json(expected), 'group fields, witnesses and differences follow the published order');
    assert.equal(r.structuredContent.applied, false);
    assert.ok(r.structuredContent.previewDiagnostics.groups[0].clauses.length > 0);
  });

  test('a freshly imported book is previewed from its file; a reworded sentence is judged against its Markdown; a book that cannot be compared is a finding, not a crash', async () => {
    const fresh = { name: 'fresh-import', inputs: { size: ['s', 'l'] }, derived: {}, rules: [rule('F0', 'Everything is standard.', {}, { decide: 'standard' })], precedents: [{ id: 'p1', facts: { size: 's' }, expected: 'standard' }] };
    addBook(proj, fresh);
    const self = await published('preview_amendment', { book: 'fresh-import', candidate_json: json({ book: fresh }) });
    assert.equal(self.passed, true);
    assert.equal(self.total, 2);
    assert.equal(self.unchanged, 2);
    const reworded = structuredClone(fresh);
    reworded.rules[0].source = 'Everything ships standard.';
    const stale = await published('preview_amendment', { book: 'fresh-import', candidate_json: json({ book: reworded }) });
    assert.equal(stale.passed, false, 'the current Markdown still says the old sentence');
    assert.deepEqual(stale.sources.map((s) => [s.id, s.why]), [['F0', 'changed or duplicated']]);
    const r = await published('preview_amendment', { book: 'fresh-import', candidate_json: json({ book: reworded }), source_markdown: sourceOf(reworded) });
    assert.equal(r.passed, true);
    assert.deepEqual(r.sources, []);
    assert.equal(r.unchanged, 2);
    assert.equal(r.explanationOnly, 2);
    const narrower = structuredClone(fresh);
    narrower.inputs.size = ['s'];
    const w = await published('preview_amendment', { book: 'fresh-import', candidate_json: json({ book: narrower }), source_markdown: sourceOf(narrower) });
    assert.equal(w.passed, false);
    assert.equal(w.structural.passed, false);
    assert.match(JSON.stringify(w.structural.problems), /different inputs or values/);
    const wider = structuredClone(fresh);
    wider.inputs.size = ['s', 'm', 'l'];
    const grown = await published('preview_amendment', { book: 'fresh-import', candidate_json: json({ book: wider }), source_markdown: sourceOf(wider) });
    assert.equal(grown.passed, false, 'a newly reachable value nobody adjudicated is refused');
    assert.ok(grown.changes.some((c) => c.facts.size === 'm' && c.before === 'outside previous domain' && c.expected === false));
  });

  describe('an owner\'s labeled parcel book', () => {
    const SPECIAL = rule('A1', 'Remote fragile parcels ship Special.', { remote: true, fragile: true }, { decide: 'Special' }, ['N1']);
    const sixteen = [];
    for (const oversize of [false, true]) for (const overnight of [false, true]) for (const gift of [false, true]) for (const assembled of [false, true]) sixteen.push({ remote: true, fragile: true, oversize, overnight, gift, assembled });
    const amended = ({ adjudicate = true } = {}) => ({
      ...PARCEL,
      rules: [...PARCEL.rules, SPECIAL],
      precedents: [...PARCEL.precedents, ...(adjudicate ? sixteen.map((facts, i) => ({ id: `special-${i + 1}`, facts, expected: 'Special' })) : [])],
    });
    const checked = (book) => ({ sha256: hex(JSON.stringify(book)), book });

    test('the untouched labeled book, as a plain or a checked document, passes with all 64 held', async () => {
      for (const doc of [{ book: PARCEL }, checked(PARCEL), PARCEL]) {
        const p = await published('preview_amendment', { book: 'parcel', candidate_json: json(doc) });
        assert.equal(p.passed, true, JSON.stringify(p.structural));
        assert.deepEqual(p.structural, SOUND(64));
        assert.deepEqual([p.changes, p.cases, p.lost, p.sources], [[], [], [], []]);
        assert.equal(p.unchanged, 64);
        assert.equal(p.total, 64);
        assert.equal(p.explanationOnly, 0);
      }
    });

    test('16 explicitly adjudicated changes and 48 held pass, with the changed rows exact', async () => {
      const book = amended();
      const p = await published('preview_amendment', { book: 'parcel', candidate_json: json(checked(book)), source_markdown: sourceOf(book) });
      assert.equal(p.passed, true, JSON.stringify([p.structural, p.cases, p.lost, p.sources]));
      assert.deepEqual(p.structural, SOUND(64));
      assert.equal(p.changes.length, 16);
      assert.equal(p.unchanged, 48);
      assert.equal(p.groups.length, 1);
      const [group] = p.groups;
      assert.deepEqual([group.before, group.after, group.count, group.kind], ['Standard', 'Special', 16, 'decision']);
      // the clauses that explain the 16 changes are read from the two books: N1 still matches but no longer decides, A1 is
      // new, and the deciding rule changes from N1 to A1; the witness of each is the first changed scenario, in field order
      assert.deepEqual(group.clauses, [
        { id: 'A1', cause: 'begins matching', witness: sixteen[0] },
        { id: 'N1', cause: 'loses precedence', witness: sixteen[0] },
        { cause: 'deciding rule changes', before: ['N1'], after: ['A1'], witness: sixteen[0] },
      ]);
      assert.deepEqual(Object.keys(group.clauses[0].witness), Object.keys(PARCEL.inputs), 'a witness is written in the book\'s own field order');
      assert.deepEqual(p.changes.map((c) => c.facts), sixteen, 'the sixteen assignments with remote and fragile, in the book\'s own order');
      assert.ok(p.changes.every((c) => c.before === 'Standard' && c.after === 'Special' && c.expected === true));
      assert.deepEqual([p.cases, p.lost, p.sources], [[], [], []]);
      assert.deepEqual(p.failures, []);
    });

    test('the same 16 changes without the owner\'s adjudication are refused', async () => {
      const book = amended({ adjudicate: false });
      const p = await published('preview_amendment', { book: 'parcel', candidate_json: json({ book }), source_markdown: sourceOf(book) });
      assert.equal(p.passed, false);
      assert.deepEqual(p.structural, SOUND(64), 'nothing is wrong with the structure');
      assert.equal(p.changes.length, 16);
      assert.ok(p.changes.every((c) => c.expected === false));
      const part = amended();
      part.precedents = part.precedents.slice(0, -1);
      const one = await published('preview_amendment', { book: 'parcel', candidate_json: json({ book: part }), source_markdown: sourceOf(part) });
      assert.equal(one.passed, false, 'fifteen of sixteen adjudicated is not enough');
      assert.deepEqual(one.changes.map((c) => c.expected).filter((e) => !e), [false]);
    });

    test('an inadmissible source or candidate is refused', async () => {
      const book = amended();
      // no Markdown for the new clause: the current Markdown has no paragraph A1
      const none = await published('preview_amendment', { book: 'parcel', candidate_json: json({ book }) });
      assert.equal(none.passed, false);
      assert.deepEqual(none.sources.map((s) => [s.id, s.why]), [['A1', 'missing']]);
      assert.equal(none.sources[0].affected, 16);
      // a Markdown that words the clause differently
      const other = await published('preview_amendment', { book: 'parcel', candidate_json: json({ book }), source_markdown: sourceOf(book).replace('ship Special.', 'ship Express.') });
      assert.deepEqual(other.sources.map((s) => [s.id, s.why]), [['A1', 'changed or duplicated']]);
      assert.equal(other.passed, false);
      // a candidate that is not a usable book: the clause tests a value outside its domain
      const broken = structuredClone(book);
      broken.rules[1].when = { remote: 'maybe' };
      const bad = await published('preview_amendment', { book: 'parcel', candidate_json: json({ book: broken }), source_markdown: sourceOf(broken) });
      assert.equal(bad.passed, false);
      assert.equal(bad.structural.passed, false);
      assert.ok(bad.structural.problems.length > 0);
      assert.deepEqual([bad.changes, bad.cases, bad.lost, bad.sources], [[], [], [], []]);
      // a candidate whose new rule leaves two decisions in conflict is unsound
      const conflict = structuredClone(book);
      conflict.rules[1].overrides = [];
      const clash = await published('preview_amendment', { book: 'parcel', candidate_json: json({ book: conflict }), source_markdown: sourceOf(conflict) });
      assert.equal(clash.passed, false);
      assert.equal(clash.structural.passed, false);
      assert.equal(clash.structural.problems.filter((p) => p.kind === 'conflict').length, 16);
      // a tampered checked document is an error, not a preview
      const tampered = checked(book);
      tampered.sha256 = '0'.repeat(64);
      const e = await failure('preview_amendment', { book: 'parcel', candidate_json: json(tampered), source_markdown: sourceOf(book) });
      assert.ok(['INVALID_INPUT', 'INVALID_DOCUMENT'].includes(e.code), e.code);
    });
  });
});

// ---------- review_calculation ----------

describe('review_calculation', () => {
  test('the published report: a source library against itself with a one-case profile is exhaustive with nothing changed', async () => {
    const lib = ARCHIVED.loadArchivedPublicExample('library', 'before');
    const profile = { mode: 'exhaustive', cases: [EX.loadPublicExample('library', 'profile').cases[0]] };
    profile.cases[0].expected = { feeCents: 150 };
    const t = await published('review_calculation', { before_json: json(lib), after_json: json(lib), profile_json: json(profile) });
    for (const k of ['passed', 'mode', 'total', 'profileCases', 'addedPrecedentCases', 'changed', 'explanationOnly', 'unchanged', 'changes', 'failures', 'sourceChanges']) assert.ok(k in t, k);
    assert.equal(t.passed, true);
    assert.equal(t.mode, 'exhaustive');
    assert.equal(t.total, 8);
    assert.equal(t.profileCases, 1);
    assert.equal(t.changed, 0);
    assert.equal(t.unchanged, 8);
    assert.deepEqual(t.changes, []);
    assert.deepEqual(t.failures, []);
    assert.deepEqual(t.sourceChanges, []);
    const n = await native('review_calculation', { before_json: json(lib), after_json: json(lib), profile_json: json(profile) });
    assert.equal(n.verdict, 'profile-passed', 'the verdict and origin ride in the native channel, not the published text');
    assert.equal(n.policies.source, 'supplied');
    assert.deepEqual(t, n.report, 'the published text is the portable form of the native report, which has no failures to change');
  });

  test('a failing profile is reported faithfully; receipt: true answers the raw sealed document in both channels', async () => {
    const failing = await published('review_calculation', { example: 'library', revision: 'broad' });
    const failingNative = await native('review_calculation', { example: 'library', revision: 'broad' });
    assert.equal(failing.passed, false);
    assert.equal(failingNative.verdict, 'profile-failed');
    assert.equal(failingNative.report.passed, false);
    assert.ok(failing.failures.length > 0);
    const r = await raw('review_calculation', { example: 'library', receipt: true });
    assert.equal(r.isError, false);
    assert.deepEqual(JSON.parse(r.content[0].text), r.structuredContent, 'the sealed receipt is the same raw document');
    assert.equal(r.structuredContent.format, 'loom-typed-receipt-1');
    assert.deepEqual(sdkAccepts(await toolOf('review_calculation'), r), []);
  });
});

// ---------- replay_receipt ----------

describe('replay_receipt', () => {
  test('a sealed review handed straight back verifies: verified, kind, fingerprint and the report', async () => {
    const sealed = await raw('review_calculation', { example: 'library', receipt: true });
    for (const piped of [sealed.content[0].text, sealed.structuredContent, sealed]) {
      const t = await published('replay_receipt', { receipt_json: piped });
      assert.equal(t.verified, true);
      assert.equal(t.kind, 'calculation');
      assert.equal(t.fingerprint, sealed.structuredContent.fingerprint);
      assert.equal(t.evidence.passed, true);
      assert.deepEqual(t.report, t.evidence);
      assert.equal(t.native.ok, true);
      assert.equal(t.native.fingerprintValid, true);
    }
    const n = await native('replay_receipt', { receipt_json: sealed.content[0].text });
    assert.equal(n.ok, true, 'the full native verifier is still in structuredContent');
    assert.equal(n.detected, 'typed-public-receipt');
    assert.ok(n.result.checks.length > 0);
  });

  test('an authentic review that failed its profile is a faithful success with passed: false', async () => {
    const sealed = await raw('review_calculation', { example: 'library', revision: 'broad', receipt: true });
    const t = await published('replay_receipt', { receipt_json: sealed.content[0].text });
    assert.equal(t.verified, true);
    assert.equal(t.kind, 'calculation');
    assert.equal(t.evidence.passed, false);
    assert.equal(t.report.passed, false);
  });

  test('an altered fingerprint or evidence, and a wrong current policy or source, are MCP errors', async () => {
    const sealed = (await raw('review_calculation', { example: 'library', receipt: true })).structuredContent;
    const badPrint = { ...sealed, fingerprint: '0'.repeat(64) };
    const e1 = await failure('replay_receipt', { receipt_json: json(badPrint) });
    assert.equal(e1.code, 'REPLAY_REFUSED');
    assert.ok(e1.details.refused.includes('fingerprint'));
    assert.equal(e1.details.fingerprint, '0'.repeat(64));
    const badEvidence = structuredClone(sealed);
    badEvidence.report.passed = !badEvidence.report.passed;
    assert.equal((await failure('replay_receipt', { receipt_json: json(badEvidence) })).code, 'REPLAY_REFUSED');
    // an amendment review receipt of the shipping policy: the right book verifies, a wrong book or source does not
    const ok = await published('replay_receipt', { receipt_json: json(HISTORIC), book: 'shipping-credit' });
    assert.equal(ok.verified, true);
    assert.ok(['verdict', 'amendment'].includes(ok.kind));
    assert.match(ok.fingerprint, /^[0-9a-f]{64}$/);
    assert.ok(ok.evidence, 'the recomputed evidence');
    assert.equal(ok.baseline, HISTORIC.baseId);
    assert.equal(ok.current, true, 'the receipt was bound to the current policy');
    const edited = structuredClone(HISTORIC.base.book);
    edited.rules.find((r) => r.id === 'S2').then = { decide: 'no_credit' };
    const wrongBook = await failure('replay_receipt', { receipt_json: json(HISTORIC), current_json: json({ book: edited, source: HISTORIC.base.source.replace('S2.', 'S2.') }) });
    assert.equal(wrongBook.code, 'REPLAY_REFUSED');
    const wrongSource = await failure('replay_receipt', { receipt_json: json(HISTORIC), current_json: json({ book: HISTORIC.base.book, source: `${HISTORIC.base.source}\n\nS9. Something else entirely.\n` }) });
    assert.equal(wrongSource.code, 'REPLAY_REFUSED');
    const tampered = structuredClone(HISTORIC);
    tampered.evidence.after.outcome = 'no_credit';
    assert.equal((await failure('replay_receipt', { receipt_json: json(tampered), book: 'shipping-credit' })).code, 'REPLAY_REFUSED');
  });

  test('a signed consult reply handed immediately back verifies in both channels', async () => {
    const reply = await raw('consult', { book: 'shipping-credit', facts: { service: 'priority', arrival: 'late', zone: 'local' }, record: { by: 'text test' } });
    assert.equal(reply.isError, false);
    for (const piped of [reply, reply.content[0].text, reply.structuredContent]) {
      const n = await native('replay_receipt', { receipt: piped, book: 'shipping-credit' });
      assert.equal(n.ok, true);
      const t = await published('replay_receipt', { receipt: piped, book: 'shipping-credit' });
      assert.equal(t.ok, true);
    }
  });

  test('a typed case receipt verifies, and a forged answer is refused', async () => {
    const sealed = await raw('evaluate_calculation', { example: 'reimbursement', facts_json: '{"disruption":"delay"}', partial: true, evidence: true, receipt: true });
    assert.deepEqual(JSON.parse(sealed.content[0].text), sealed.structuredContent, 'a raw sealed document is identical in both channels');
    const t = await published('replay_receipt', { receipt_json: sealed.content[0].text });
    assert.equal(t.verified, true);
    assert.equal(t.kind, 'consultation');
    assert.match(t.fingerprint, /^[0-9a-f]{64}$/);
    assert.ok(t.evidence);
    const forged = structuredClone(sealed.structuredContent);
    forged.answer.outputs = { eligibility: 'ineligible' };
    assert.equal((await failure('replay_receipt', { receipt_json: json(forged) })).code, 'REPLAY_REFUSED');
  });
});

// ---------- the tools whose published text is the native document ----------

describe('evaluate_calculation: the text is the evaluator document; structured keeps every rich field', () => {
  const equipment = json({ kind: 'equipment', due: '2026-04-01', returned: '2026-04-03' });
  const DOCUMENT_FIELDS = ['outputs', 'deciding', 'trace'];
  const DIAGNOSTICS = ['publicMode', 'policy', 'facts', 'requiresSecondCall', 'nextStep', 'backend'];

  test('full evaluation: text has the evaluator fields only; structured has them plus every diagnostic', async () => {
    const r = await raw('evaluate_calculation', { example: 'library', revision: 'before', facts_json: equipment });
    assert.equal(r.isError, false, r.content?.[0]?.text);
    const text = JSON.parse(r.content[0].text);
    const structured = r.structuredContent;
    assertEvaluateChannels(text, structured, { example: 'library', revision: 'before', facts_json: equipment });
    for (const k of [...DOCUMENT_FIELDS, ...DIAGNOSTICS]) assert.ok(Object.hasOwn(structured, k), `structured has ${k}`);
    for (const k of DIAGNOSTICS) assert.ok(!Object.hasOwn(text, k), `text has no ${k}`);
    assert.deepEqual(text.outputs, { daysLate: 2, feeCents: 300 });
    assert.equal(text.deciding.feeCents, 'L3');
    assert.equal(structured.publicMode, 'full');
    assert.equal(structured.requiresSecondCall, false);
    assert.equal(structured.nextStep, null);
    assert.equal(structured.policy.revision, 'before');
    assert.deepEqual(structured.facts, JSON.parse(equipment));
    assert.deepEqual(sdkAccepts(await toolOf('evaluate_calculation'), r), []);
  });

  test('partial consultation: text is the bare consultation; structured adds goal, the next step and the diagnostics', async () => {
    const args = { example: 'library', revision: 'before', facts_json: '{}', partial: true, goal: 'feeCents', evidence: 'full' };
    const r = await raw('evaluate_calculation', args);
    assert.equal(r.isError, false, r.content?.[0]?.text);
    const text = JSON.parse(r.content[0].text);
    const structured = r.structuredContent;
    assertEvaluateChannels(text, structured, args);
    for (const k of ['outputs', 'deciding', 'evidence', 'complete', 'nextQuestion', ...DIAGNOSTICS, 'goal']) assert.ok(Object.hasOwn(structured, k), `structured has ${k}`);
    for (const k of [...DIAGNOSTICS, 'goal']) assert.ok(!Object.hasOwn(text, k), `text has no ${k}`);
    assert.equal(text.complete, false);
    assert.equal(structured.goal, 'feeCents');
    assert.equal(structured.requiresSecondCall, true);
    assert.match(structured.nextStep, /Not decided yet/);
    const done = await raw('evaluate_calculation', { ...args, facts_json: equipment });
    const doneText = JSON.parse(done.content[0].text);
    assertEvaluateChannels(doneText, done.structuredContent, { ...args, facts_json: equipment });
    assert.equal(done.structuredContent.complete, true);
    assert.equal(done.structuredContent.requiresSecondCall, false);
    assert.equal(done.structuredContent.nextStep, null);
    assert.equal(doneText.outputs.feeCents, 300);
  });

  test('explicit native edition keeps the same two channels', async () => {
    const args = { example: 'library', edition: 'native', revision: 'before', facts_json: equipment };
    const r = await raw('evaluate_calculation', args);
    assert.equal(r.isError, false, r.content?.[0]?.text);
    assertEvaluateChannels(JSON.parse(r.content[0].text), r.structuredContent, args);
    assert.equal(r.structuredContent.policy.edition, 'native');
    assert.equal(r.structuredContent.publicMode, 'full');
  });

  test('a sealed receipt is the bare document in both channels, with no diagnostics added', async () => {
    const args = { example: 'library', revision: 'before', facts_json: '{}', partial: true, goal: 'feeCents', receipt: true };
    const r = await raw('evaluate_calculation', args);
    assert.equal(r.isError, false, r.content?.[0]?.text);
    assertEvaluateChannels(JSON.parse(r.content[0].text), r.structuredContent, args);
    assert.equal(r.structuredContent.format, 'loom-typed-case-1');
    assert.deepEqual(r.structuredContent.facts, JSON.parse(args.facts_json), 'the sealed case carries the input facts');
    for (const k of DIAGNOSTICS.filter((key) => key !== 'facts')) assert.ok(!Object.hasOwn(r.structuredContent, k), `receipt has no ${k}`);
  });
});

describe('consult, quotes and typed evaluation: both channels carry the one document', () => {
  test('the $3 equipment fee and every citation reach a native host and a text client alike', async () => {
    const args = { example: 'library', facts_json: json({ kind: 'equipment', due: '2026-04-01', returned: '2026-04-03' }) };
    const r = await raw('evaluate_calculation', args);
    assert.equal(r.isError, false);
    assertEvaluateChannels(JSON.parse(r.content[0].text), r.structuredContent, args);
    assert.deepEqual(sdkAccepts(await toolOf('evaluate_calculation'), r), []);
    assert.equal(r.structuredContent.outputs.feeCents, 300, 'USD 3.00 for two days late on equipment');
    assert.equal(r.structuredContent.deciding.feeCents, 'L3');
    const cited = r.structuredContent.trace.map((s) => s.id);
    for (const id of ['L1', 'L3']) assert.ok(cited.includes(id), `${id} is cited`);
    assert.ok(r.structuredContent.trace.every((s) => typeof s.source === 'string' && s.source !== ''));
    const c = await raw('consult', { book: 'shipping-credit', facts: { service: 'priority' } });
    assert.deepEqual(JSON.parse(c.content[0].text), c.structuredContent);
    const q = await raw('quote_reimbursement', { expense: { disruption: 'delay', expenseType: 'meals', claimedCents: 100, voucherCents: 0 } });
    assert.equal(q.isError, false, q.content[0].text);
    assert.deepEqual(JSON.parse(q.content[0].text), q.structuredContent);
  });

  test('registration context and draft rules stay in the structured result, never in the published decision', async () => {
    const list = await native('list_books', {});
    const entry = list.books.find((b) => b.name === 'traffic' && b.source === 'workspace');
    assert.equal(entry.draftRows, 1);
    assert.equal(entry.status, 'ok');
    assert.equal(entry.sourceStatus, 'in-sync');
    const text = (await published('list_books', {})).find((b) => b.name === 'traffic');
    assert.deepEqual(Object.keys(text).sort(), ['inputs', 'name', 'precedents', 'rows', 'source']);
    const d = await published('decide', { book: 'traffic', facts: { lane: 'car', hour: 'night' } });
    assert.ok(!d.trace.some((t) => t.id === 'R2'));
    assert.equal(d.sourceVerification.status, 'in-sync');
  });
});

// ---------- the small text caller, and nothing was written ----------

describe('a text-only caller and a read-only project', () => {
  test('scripts/text-caller.mjs prints the first text JSON and nothing else', () => {
    const run = spawnSync(process.execPath, [join(pluginRoot, 'scripts', 'text-caller.mjs'), 'list_books', '{}', DEFAULT_SERVER], { cwd: proj, env: cleanEnv(), encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const list = JSON.parse(run.stdout);
    assert.ok(Array.isArray(list) && list.some((b) => b.name === 'parcel'));
    const bad = spawnSync(process.execPath, [join(pluginRoot, 'scripts', 'text-caller.mjs'), 'decide', '{"book":"parcel","facts":{}}', DEFAULT_SERVER], { cwd: proj, env: cleanEnv(), encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.equal(JSON.parse(bad.stdout).error.code, 'INVALID_INPUT');
  });

  test('no checked file changed', () => {
    const now = snapshot(proj);
    for (const [file, hash] of Object.entries(before_)) assert.equal(now[file], hash, file);
  });
});
