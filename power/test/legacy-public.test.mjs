// Public argument forms of the legacy tools, over real stdio JSON-RPC.
//
// 1. The in-tree server (power/server/index.mjs, the default project beside it) runs in a temporary
//    project whose ./rulebooks and ./policies make a workspace registry. Each public form is compared
//    with the project module it must use, called directly here, so the tool cannot answer on its own.
// 2. A relocated copy whose generated closure (server/vendor) is incomplete still negotiates and lists every tool; the tools
//    that need a project module say BACKEND_UNAVAILABLE instead of answering, and nothing outside the copy is consulted.
// 3. The public as-promised-mcp alias serves this read-only Power (all eleven legacy names), and the
//    workspace alias still serves the four workspace tools.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { DEFAULT_SERVER, McpStdioClient } from './packed-mcp-client.mjs';
import { LEGACY_TOOL_NAMES } from '../server/legacy-tools.mjs';
import { assertEvaluateChannels, pluginRoot, repoRoot, snapshot } from './fixtures.mjs';
import { sdkAccepts } from './schema-validate.mjs';

const req = createRequire(join(repoRoot, 'package.json'));
const project = (rel) => req(join(repoRoot, ...rel.split('/')));
const PC = project('workspace/src/public-consult.mjs');
const SCOPE = project('finite/scope-fast.mjs');
const RT = project('typed/public-runtime.mjs');
const RV = project('typed/public-review.mjs');
const EX = project('typed/examples-public/index.mjs');
const AR = project('typed/examples-public/archived.mjs');
const CODEC = project('web/public/js/features/replay-compat-codec.mjs');
const EXPENSES = project('expenses/mcp.mjs');

const PUBLISHED = new Set(['list_books', 'decide', 'explain', 'teach_exception', 'preview_amendment', 'review_calculation', 'replay_receipt']);
const BOOK_ID = 'airline-refunds';
const CHECKED = JSON.parse(readFileSync(join(repoRoot, 'catalog', 'rulebooks', `${BOOK_ID}.json`), 'utf8'));
const SOURCE_MD = readFileSync(join(repoRoot, 'catalog', 'policies', `${BOOK_ID}.md`), 'utf8');
const FIX = { fare: 'basic', disruption: 'delay_under_3h', cancelled_within_24h: false, ticket_state: 'unused' };
const PRESERVE = { fare: 'basic', disruption: 'none', cancelled_within_24h: false, ticket_state: 'unused' };

let tmp;
let proj;
let client;
let projBefore;
const env = () => { const e = { ...process.env }; delete e.LOOM_PROJECT_DIR; delete e.PRECEDENT_LOOM_RULEBOOKS; delete e.LOOM_WORKSPACE_DIR; delete e.LOOM_CATALOG_DIR; return e; };

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'loom-public-'));
  proj = join(tmp, 'project');
  mkdirSync(join(proj, 'rulebooks'), { recursive: true });
  mkdirSync(join(proj, 'policies'));
  writeFileSync(join(proj, 'rulebooks', `${BOOK_ID}.json`), `${JSON.stringify(CHECKED, null, 2)}\n`);
  writeFileSync(join(proj, 'policies', `${BOOK_ID}.md`), SOURCE_MD);
  projBefore = snapshot(proj);
  client = new McpStdioClient({ serverPath: DEFAULT_SERVER, cwd: proj, env: env() });
  await client.handshake();
});
after(async () => {
  await client.close();
  rmSync(tmp, { recursive: true, force: true });
});

const call = async (name, args, c = client) => (await c.callTool(name, args)).result;
// Every successful call must also be accepted by a strict, SDK-like check of structuredContent against the
// outputSchema this server exported in tools/list: a green raw JSON-RPC reply alone is not enough.
const listings = new WeakMap();
const toolOf = async (name, c) => {
  if (!listings.has(c)) listings.set(c, (await c.listTools()).result.tools);
  return listings.get(c).find((t) => t.name === name);
};
const ok = async (name, args, c = client) => {
  const r = await call(name, args, c);
  assert.equal(r.isError, false, JSON.stringify(r.content));
  // The text is the published JSON. It is the structured document itself unless the tool has a distinct text view (see legacy-text.mjs).
  const text = JSON.parse(r.content[0].text);
  if (name === 'evaluate_calculation') assertEvaluateChannels(text, r.structuredContent, args);
  else if (!PUBLISHED.has(name)) assert.deepEqual(text, r.structuredContent, 'the text content is the same JSON as structuredContent');
  assert.deepEqual(sdkAccepts(await toolOf(name, c), r), [], `${name}: the SDK would reject this result`);
  return r.structuredContent;
};
const errorOf = async (name, args, c = client) => {
  const r = await call(name, args, c);
  assert.equal(r.isError, true, `expected a tool error from ${name}: ${r.content[0].text.slice(0, 300)}`);
  return JSON.parse(r.content[0].text).error;
};
const strip = (o, keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

describe('registered books: lookup and labeled-source verification', () => {
  test('list_books {} marks registered books with the registry id, status and source status', async () => {
    const r = await ok('list_books', {});
    const mine = r.books.find((b) => b.name === BOOK_ID && b.source === 'workspace');
    assert.equal(mine.id, BOOK_ID);
    assert.equal(mine.status, 'ok');
    assert.equal(mine.sourceStatus, 'in-sync');
    assert.equal(r.registry.available, true);
    assert.equal(r.registry.origin, 'cwd');
    assert.ok(r.books.some((b) => b.source === 'bundled' && b.status === undefined), 'bundled exhibits are not registry books');
  });

  test('decide and explain on a slug report the registry check; a drifted source is refused, then served again', async () => {
    const facts = { fare: 'flex', disruption: 'none', cancelled_within_24h: false, ticket_state: 'unused' };
    const d = await ok('decide', { book: BOOK_ID, facts });
    assert.equal(d.outcome, 'full_refund');
    assert.deepEqual(d.deciding.map((x) => x.id), ['R3']);
    assert.equal(d.sourceVerification.checkedBy, 'workspace registry');
    assert.equal(d.sourceVerification.status, 'in-sync');
    assert.equal(d.sourceVerification.sourcePath, `policies/${BOOK_ID}.md`);
    const md = join(proj, 'policies', `${BOOK_ID}.md`);
    try {
      writeFileSync(md, SOURCE_MD.replace('refunded in full', 'refunded in part'));
      for (const [name, args] of [
        ['decide', { book: BOOK_ID, facts }],
        ['explain', { book: BOOK_ID, facts }],
        ['consult', { book: BOOK_ID, facts: {} }],
        ['consult', { book: BOOK_ID, answers: {} }],
        ['teach_exception', { book: BOOK_ID, fix: FIX, preserve: PRESERVE, expected: 'travel_credit', incumbent: 'R1' }],
        ['preview_amendment', { book: BOOK_ID, candidate_json: JSON.stringify({ book: CHECKED.book }) }],
      ]) {
        const e = await errorOf(name, args);
        assert.equal(e.code, 'SOURCE_DRIFT', name);
        assert.ok(e.details.findings.some((f) => f.rule === 'R3'), name);
      }
      const listed = await ok('list_books', {});
      assert.equal(listed.books.find((b) => b.id === BOOK_ID).sourceStatus, 'drifted', 'list_books still lists it, marked drifted');
    } finally {
      writeFileSync(md, SOURCE_MD);
    }
    assert.equal((await ok('decide', { book: BOOK_ID, facts })).outcome, 'full_refund');
  });
});

describe('consult { book, answers, detail }', () => {
  test('returns exactly what workspace/src/public-consult.mjs returns, at every detail level', async () => {
    const pc = PC.preparePublicConsult(CHECKED);
    for (const detail of ['outcome', 'winners', 'trace']) {
      for (const answers of [{}, { fare: 'basic' }, { fare: 'standard', ticket_state: 'unused' }, FIX]) {
        const r = await ok('consult', { book: BOOK_ID, answers, detail });
        assert.deepEqual(strip(r, ['lookup', 'sourceVerification', 'answers', 'requiresSecondCall', 'nextStep', 'backend']), pc.consult(answers, detail), `${detail} ${JSON.stringify(answers)}`);
        assert.equal(r.requiresSecondCall, !r.complete);
        assert.equal(r.sourceVerification.checkedBy, 'workspace registry');
      }
    }
    const first = await ok('consult', { book: BOOK_ID, answers: {} });
    assert.equal(first.detail, 'outcome');
    assert.match(first.nextStep, new RegExp(first.next.key));
    assert.equal((await errorOf('consult', { book: BOOK_ID, detail: 'everything' })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('consult', { book: BOOK_ID, answers: { fare: 'gold' } })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('consult', { answers: {} })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('consult', { book: 'shipping', answers: {} })).code, 'INVALID_INPUT', 'a bundled finite table is not a rule book');
  });

  test('the original consult form is unchanged', async () => {
    const r = await ok('consult', { book: BOOK_ID, facts: { fare: 'basic' } });
    assert.ok(['needs-fact', 'decided'].includes(r.status));
    assert.ok('result' in r && 'winningSource' in r);
  });
});

describe('teach_exception { book, fix, preserve, expected, incumbent, answers, offset }', () => {
  const base = { book: BOOK_ID, fix: FIX, preserve: PRESERVE, expected: 'travel_credit', incumbent: 'R1' };

  test('asks the owner the same questions finite/scope-fast.mjs asks, one answer at a time', async () => {
    const iv = SCOPE.prepareScopeInterview({ book: CHECKED.book, source: SOURCE_MD }, { fix: FIX, preserve: PRESERVE, expected: 'travel_credit' }, 'R1');
    let answers = [];
    for (let round = 0; round < 10; round++) {
      const r = await ok('teach_exception', { ...base, answers: answers.map((a) => ({ question_id: a.index, change: a.change })) });
      const direct = iv.inspect(answers);
      assert.deepEqual(strip(r.inspection, ['question']), strip(direct, ['question']));
      if (direct.question === null) {
        assert.equal(r.question, null);
        assert.equal(r.requiresSecondCall, false);
        assert.ok(['resolved', 'satisfied', 'impossible'].includes(r.status));
        return;
      }
      assert.equal(r.status, 'ambiguous');
      assert.equal(r.requiresSecondCall, true);
      assert.equal(r.question.question_id, direct.question.index);
      assert.equal(r.question.prompt, direct.question.prompt);
      answers = [...answers, { index: direct.question.index, change: round % 2 === 0 }];
    }
    assert.fail('the interview did not finish in 10 rounds');
  });

  test('offset pages the changed scenarios once the interview is settled; offset 0 is the omitted offset before, and later offsets are refused before; bad arguments are refused', async () => {
    const omitted = await ok('teach_exception', { ...base });
    assert.deepEqual(await ok('teach_exception', { ...base, offset: 0 }), omitted, 'offset 0 with a question open is the same call as no offset');
    const early = await errorOf('teach_exception', { ...base, offset: 1 });
    assert.equal(early.details.code, 'premature-paging', 'nothing is paged while a question is open');
    let answers = [];
    for (let round = 0; round < 12; round++) {
      const r = await ok('teach_exception', { ...base, answers });
      if (r.question === null) break;
      answers = [...answers, { question_id: r.question.question_id, change: round % 2 === 0 }];
    }
    const all = await ok('teach_exception', { ...base, answers, offset: 0 });
    assert.equal(all.changesPage.offset, 0);
    assert.equal(all.changesPage.total, all.inspection.candidates[0].impact.count);
    assert.ok(all.changesPage.returned <= all.changesPage.pageSize);
    if (all.changesPage.total > 1) {
      const later = await ok('teach_exception', { ...base, answers, offset: 1 });
      const rows = (r) => r.inspection.candidates[0].impact.changes;
      assert.equal(later.changesPage.returned, Math.min(later.changesPage.pageSize, all.changesPage.total - 1));
      assert.deepEqual(rows(later).slice(0, rows(all).length - 1), rows(all).slice(1));
    }    const past = await errorOf('teach_exception', { ...base, answers, offset: all.changesPage.total });
    assert.equal(past.details.code, 'offset-out-of-range');    for (const [patch, label] of [
      [{ incumbent: undefined }, 'no incumbent'],
      [{ fix: undefined }, 'no fix'],
      [{ expected: '' }, 'empty expected'],
      [{ answers: [{ question_id: -1, change: true }] }, 'negative question id'],
      [{ answers: [{ question_id: 1, change: 'yes' }] }, 'change not boolean'],
      [{ offset: -1 }, 'negative offset'],
      [{ incumbent: 'R5' }, 'incumbent that does not win the fix case'],
    ]) {
      const e = await errorOf('teach_exception', { ...base, ...patch });
      assert.equal(e.code, 'INVALID_INPUT', label);
    }
  });

  test('the original exhibit form is unchanged', async () => {
    const r = await ok('teach_exception', { exhibit: 'shipping' });
    assert.ok(Array.isArray(r.candidates));
  });
});

describe('preview_amendment { book, candidate_json, source_markdown, include_explanations }', () => {
  test('a candidate that reverses a promise is not promotable; explanations come from the workspace engine', async () => {
    const candidate = structuredClone(CHECKED.book);
    candidate.rules.find((r) => r.id === 'R2').then = { decide: 'full_refund' };
    const r = await ok('preview_amendment', { book: BOOK_ID, candidate_json: JSON.stringify({ book: candidate }), include_explanations: true });
    assert.equal(r.applied, false);
    assert.equal(r.promotable, false);
    const broken = r.blockers.find((b) => b.code === 'promise-not-upheld');
    assert.equal(broken.precedent, 'preserve');
    const ex = r.explanations.find((x) => x.kind === 'promise' && x.id === 'preserve');
    assert.equal(ex.before.outcome, 'travel_credit');
    assert.equal(ex.after.outcome, 'full_refund');
    assert.ok(ex.after.sentences.some((s) => s.startsWith('R2 decides "full_refund"')));
    assert.ok(r.decisionChanges.changed > 0);
    assert.match(r.digest, /^[0-9a-f]{64}$/);

    const same = await ok('preview_amendment', { book: BOOK_ID, candidate_json: JSON.stringify({ book: CHECKED.book }), source_markdown: SOURCE_MD });
    assert.equal(same.promotable, true);
    assert.equal(same.decisionChanges.changed, 0);
    assert.equal(same.explanations, undefined);
    assert.equal((await errorOf('preview_amendment', { book: BOOK_ID, candidate_json: '{ nope' })).code, 'INVALID_DOCUMENT');
    assert.equal((await errorOf('preview_amendment', { candidate_json: '{}' })).code, 'INVALID_INPUT');
  });
});

describe('evaluate_calculation { book_json | example, revision, facts_json, partial, goal, evidence, receipt }', () => {
  const ex = EX.loadPublicExample('reimbursement');
  const arc = AR.loadArchivedPublicExample('reimbursement');

  test('full facts: the public runtime result, for an example revision and for book_json', async () => {
    for (const revision of ['before', 'after']) {
      // an example is the archived edition unless edition: native asks for the current authored exhibit
      const r = await ok('evaluate_calculation', { example: 'reimbursement', revision, facts_json: JSON.stringify(ex.facts) });
      const decision = RT.compilePublicTyped(arc[revision]).evaluate(ex.facts, { trace: true });
      for (const k of ['outputs', 'deciding', 'trace']) assert.deepEqual(r[k], decision[k], `${k} is the evaluator's, at the top level`);
      assert.ok(!('result' in r), 'no wrapper around the evaluator document');
      assert.equal(r.publicMode, 'full');
      assert.ok(!('mode' in r), 'the public form never reports a native mode');
      assert.deepEqual(r.policy, { source: 'public-example', name: 'reimbursement', revision, edition: 'archived', format: arc[revision].format ?? null });
      const n = await ok('evaluate_calculation', { example: 'reimbursement', edition: 'native', revision, facts_json: JSON.stringify(ex.facts) });
      const nativeDecision = RT.compilePublicTyped(ex[revision]).evaluate(ex.facts, { trace: true });
      for (const k of ['outputs', 'deciding', 'trace']) assert.deepEqual(n[k], nativeDecision[k]);
      assert.equal(n.policy.edition, 'native');
    }
    assert.equal((await errorOf('evaluate_calculation', { example: 'reimbursement', edition: 'other', facts_json: JSON.stringify(ex.facts) })).code, 'INVALID_INPUT');
    const viaJson = await ok('evaluate_calculation', { book_json: JSON.stringify(ex.after), facts_json: JSON.stringify(ex.facts) });
    assert.equal(viaJson.outputs.payableCents, RT.compilePublicTyped(ex.after).evaluate(ex.facts).outputs.payableCents);
  });

  test('partial facts: consultation, then a sealed case that replays, and a forged one that does not', async () => {
    const r = await ok('evaluate_calculation', { example: 'reimbursement', facts_json: '{"disruption":"delay"}', partial: true, evidence: true });
    assert.equal(r.publicMode, 'partial');
    assert.equal(r.complete, false);
    assert.equal(r.requiresSecondCall, true);
    assert.ok(r.evidence);
    // receipt: true returns the sealed case itself, so the whole returned object goes straight to replay_receipt
    const sealed = await ok('evaluate_calculation', { example: 'reimbursement', facts_json: '{"disruption":"delay"}', partial: true, evidence: true, receipt: true });
    assert.equal(sealed.format, 'loom-typed-case-1');
    assert.ok(!('receipt' in sealed));
    const replay = await ok('replay_receipt', { receipt_json: JSON.stringify(sealed) });
    assert.equal(replay.ok, true, JSON.stringify(replay.result.refused));
    assert.equal(replay.detected, 'typed-case');
    const forged = structuredClone(sealed);
    forged.answer.outputs = { eligibility: 'ineligible' };
    assert.equal((await errorOf('replay_receipt', { receipt_json: JSON.stringify(forged) })).code, 'REPLAY_REFUSED');
  });

  test('argument rules; the original form still runs the bundled calc-policy examples', async () => {
    const facts_json = JSON.stringify(ex.facts);
    for (const [args, code] of [
      [{ example: 'reimbursement', book_json: '{}', facts_json }, 'INVALID_INPUT'],
      [{ example: 'reimbursement' , revision: 'later', facts_json }, 'INVALID_INPUT'],
      [{ example: 'reimbursement', facts_json, goal: 'payableCents' }, 'INVALID_INPUT'],
      [{ example: 'reimbursement', facts_json, receipt: true }, 'INVALID_INPUT'],
      [{ example: 'reimbursement', facts_json: '[1]' }, 'INVALID_INPUT'],
      [{ example: 'reimbursement', facts_json: 'not json' }, 'INVALID_INPUT'],
      [{ example: 'no-such', facts_json }, 'POLICY_NOT_FOUND'],
      [{ book_json: JSON.stringify(ex.after), revision: 'after', facts_json }, 'INVALID_INPUT'],
    ]) assert.equal((await errorOf('evaluate_calculation', args)).code, code, JSON.stringify(args).slice(0, 80));
    assert.equal((await ok('evaluate_calculation', { example: 'half-cent', facts: { amount: '1.01 USD' } })).result.display, '0.51 USD');
  });
});

describe('review_calculation { before_json, after_json, profile_json } | { example }', () => {
  const ex = EX.loadPublicExample('reimbursement');

  test('the report is typed/public-review.mjs on every profile case; the receipt replays; a probe is the project probe', async () => {
    const expected = RV.reviewPublicTyped(ex.before, ex.after, ex.profile);
    const viaJson = await ok('review_calculation', { before_json: JSON.stringify(ex.before), after_json: JSON.stringify(ex.after), profile_json: JSON.stringify(ex.profile) });
    assert.deepEqual(viaJson.report, expected);
    const viaExample = await ok('review_calculation', { example: 'reimbursement', probe_facts_json: JSON.stringify(ex.facts), interactions: true, probe_limit: 40 });
    const archived = AR.loadArchivedPublicExample('reimbursement');
    const archivedProfile = AR.loadArchivedPublicExample('reimbursement', 'profile');
    const archivedReport = RV.reviewPublicTyped(archived.before, archived.after, archivedProfile);
    assert.deepEqual(viaExample.report, archivedReport);
    assert.equal(viaExample.verdict, archivedReport.passed ? 'profile-passed' : 'profile-failed');
    const native = await ok('review_calculation', { example: 'reimbursement', edition: 'native' });
    assert.deepEqual(native.report, expected);
    assert.equal(viaExample.probe.format, 'loom-typed-probe-changes-1');
    assert.equal(viaExample.probe.pairs, true);
    // receipt: true returns the sealed receipt itself, so the whole returned object goes straight to replay_receipt
    const sealed = await ok('review_calculation', { example: 'reimbursement', receipt: true });
    assert.equal(sealed.format, 'loom-typed-receipt-1');
    assert.ok(!('receipt' in sealed));
    const replay = await ok('replay_receipt', { receipt_json: JSON.stringify(sealed) });
    assert.equal(replay.ok, true);
    assert.equal(replay.detected, 'typed-public-receipt');
    const tampered = structuredClone(sealed);
    tampered.report.changed += 1;
    assert.equal((await errorOf('replay_receipt', { receipt_json: JSON.stringify(tampered) })).code, 'REPLAY_REFUSED');
    assert.equal((await errorOf('review_calculation', { example: 'reimbursement', before_json: '{}' })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('review_calculation', { before_json: '{}', after_json: '{}' })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('review_calculation', { example: 'reimbursement', interactions: true })).code, 'INVALID_INPUT');
  });
});

describe('replay_receipt { receipt_json, book?, current_json? }', () => {
  test('a case package is re-evaluated by independent engines; a tampered one is refused', async () => {
    const pkg = CODEC.rcMakePackage('finite-v1', { book: CHECKED.book, source: SOURCE_MD }, { facts: FIX });
    const r = await ok('replay_receipt', { receipt_json: JSON.stringify(pkg) });
    assert.equal(r.ok, true, JSON.stringify(r.result.checks));
    assert.equal(r.result.recomputed.outcome, 'no_refund');
    assert.ok(r.result.engines.length >= 2);
    const bad = { ...pkg, code: `${pkg.code.slice(0, -1)}${pkg.code.endsWith('A') ? 'B' : 'A'}` };
    assert.equal((await errorOf('replay_receipt', { receipt_json: JSON.stringify(bad) })).code, 'REPLAY_REFUSED');
    assert.equal((await errorOf('replay_receipt', { receipt_json: '{"hello":1}' })).code, 'INVALID_DOCUMENT');
    assert.equal((await errorOf('replay_receipt', { receipt_json: JSON.stringify(pkg), book: BOOK_ID, current_json: '{}' })).code, 'INVALID_INPUT');
  });

  test('a Power-native finite receipt in receipt_json goes to the original replay with the book', async () => {
    const sealed = await ok('consult', { book: BOOK_ID, facts: FIX, record: { by: 'test fixture' } });
    const r = await ok('replay_receipt', { receipt_json: JSON.stringify(sealed.receipt), book: BOOK_ID });
    assert.equal(r.ok, true);
    assert.equal(r.book.name, BOOK_ID);
  });
});

describe('reimbursements keep the exact public ledger', () => {
  test('quote and compare equal the project expenses module, including the 180-expense portfolio', async () => {
    const expense = { disruption: 'delay', expenseType: 'meals', claimedCents: 12345, voucherCents: 500 };
    assert.deepEqual(await ok('quote_reimbursement', { expense }), EXPENSES.quoteReimbursement({ expense }));
    assert.deepEqual(await ok('quote_reimbursement', { expense, schedule: 'WL-2026.2' }), EXPENSES.quoteReimbursement({ expense, schedule: 'WL-2026.2' }));
    assert.deepEqual(await ok('compare_reimbursements', { expense }), EXPENSES.compareReimbursements({ expense }));
    const portfolio = await ok('compare_reimbursements', {});
    assert.deepEqual(portfolio, EXPENSES.compareReimbursements({}));
    assert.equal(portfolio.total, 180);
  });
});

describe('protocol and read-only', () => {
  test('tools/list: every legacy name once, read-only, no draft tool, object schemas without top-level combinators', async () => {
    const { result } = await client.listTools();
    const names = result.tools.map((t) => t.name);
    for (const n of LEGACY_TOOL_NAMES) assert.equal(names.filter((x) => x === n).length, 1, n);
    for (const t of result.tools) {
      assert.equal(t.annotations.readOnlyHint, true, t.name);
      assert.equal(t.inputSchema.type, 'object', t.name);
      assert.equal(t.inputSchema.additionalProperties, false, t.name);
      for (const k of ['anyOf', 'oneOf', 'allOf']) assert.ok(!(k in t.inputSchema), `${t.name} has a top-level ${k}`);
      assert.ok(!/draft/.test(t.name), t.name);
    }
    for (const n of ['save_draft', 'list_drafts', 'preview_draft', 'draft_rules', 'verify_draft']) assert.ok(!names.includes(n), n);
  });

  test('repeated calls on one connection: one JSON-RPC line each, nothing on stderr, the project unchanged', async () => {
    const c = new McpStdioClient({ serverPath: DEFAULT_SERVER, cwd: proj, env: env() });
    try {
      await c.handshake();
      await c.listTools();
      const replies = await Promise.all(Array.from({ length: 3 }, () => [
        c.callTool('list_books', {}),
        c.callTool('consult', { book: BOOK_ID, answers: { fare: 'basic' }, detail: 'trace' }),
        c.callTool('teach_exception', { book: BOOK_ID, fix: FIX, preserve: PRESERVE, expected: 'travel_credit', incumbent: 'R1' }),
        c.callTool('evaluate_calculation', { example: 'invoice', facts_json: '{}', partial: true }),
      ]).flat());
      assert.ok(replies.every((r) => r.result.isError === false), JSON.stringify(replies.find((r) => r.result.isError)?.result));
      assert.equal(new Set(replies.map((r) => r.id)).size, replies.length);
      for (const line of c.stdoutLines) assert.equal(JSON.parse(line).jsonrpc, '2.0');
      assert.equal(c.stdoutLines.length, replies.length + 2, 'initialize, tools/list and one line per call');
    } finally {
      await c.close();
    }
    assert.equal(c.stderr, '');
    assert.deepEqual(snapshot(proj), projBefore);
  });
});

describe('lazy backends', () => {
  test('a copy whose bundled closure is incomplete negotiates and lists every tool, and refuses instead of answering', async () => {
    const copy = join(tmp, 'lonely plugin');
    cpSync(pluginRoot, copy, { recursive: true, filter: (src) => !src.includes(join(pluginRoot, '.runtime')) && !src.includes(join(pluginRoot, 'test')) });
    rmSync(join(copy, 'server', 'vendor', 'workspace'), { recursive: true }); // no developer checkout is consulted to make up for it
    const c = new McpStdioClient({ serverPath: join(copy, 'server', 'index.mjs'), cwd: proj, env: env() });
    try {
      const init = await c.handshake();
      assert.equal(init.result.serverInfo.name, 'loom-rebuild-review');
      const names = (await c.listTools()).result.tools.map((t) => t.name);
      for (const n of LEGACY_TOOL_NAMES) assert.ok(names.includes(n), n);
      for (const [name, args] of [
        ['decide', { book: BOOK_ID, facts: FIX }],
        ['consult', { book: BOOK_ID, answers: {} }],
        ['teach_exception', { book: BOOK_ID, fix: FIX, preserve: PRESERVE, expected: 'travel_credit', incumbent: 'R1' }],
        ['preview_amendment', { book: BOOK_ID, candidate_json: '{}' }],
        ['evaluate_calculation', { example: 'reimbursement', facts_json: '{}' }],
        ['review_calculation', { example: 'reimbursement' }],
        ['replay_receipt', { receipt_json: '{}' }],
      ]) {
        const e = await errorOf(name, args, c);
        assert.equal(e.code, 'BACKEND_UNAVAILABLE', name);
      }
      // Bundled data needs no project module.
      assert.equal((await ok('decide', { book: 'shipping', facts: { service: 'standard', arrival: 'late', zone: 'remote' } }, c)).outcome, 'no_credit');
      assert.equal(typeof (await ok('quote_reimbursement', { expense: { disruption: 'delay', expenseType: 'meals', claimedCents: 100, voucherCents: 0 } }, c)).payableCents, 'number');
      assert.equal((await ok('list_books', {}, c)).registry.available, false);
    } finally {
      await c.close();
    }
    assert.equal(c.stderr, '');
  });
});

describe('MCP aliases', () => {
  const rpc = (file, messages) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file], { cwd: proj, env: env(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('error', reject);
    child.on('close', () => resolve(out.split('\n').filter(Boolean).map((l) => JSON.parse(l))));
    child.stdin.end(`${messages.map((m) => JSON.stringify(m)).join('\n')}\n`);
  });
  const handshake = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_books', arguments: {} } },
  ];

  test('as-promised-mcp serves this read-only Power; loom-workspace-mcp still serves the workspace tools', async () => {
    const power = await rpc(join(repoRoot, 'bin', 'as-promised-mcp.mjs'), handshake);
    assert.equal(power.find((m) => m.id === 1).result.serverInfo.name, 'loom-rebuild-review');
    const names = power.find((m) => m.id === 2).result.tools.map((t) => t.name);
    for (const n of LEGACY_TOOL_NAMES) assert.ok(names.includes(n), n);
    assert.ok(!names.includes('save_draft'));
    const listed = power.find((m) => m.id === 3).result.structuredContent;
    assert.equal(listed.books.find((b) => b.id === BOOK_ID).status, 'ok');
    const ws = await rpc(join(repoRoot, 'bin', 'loom-workspace-mcp.mjs'), handshake);
    assert.deepEqual(ws.find((m) => m.id === 2).result.tools.map((t) => t.name), ['list_books', 'decide', 'explain', 'consult']);
  });
});
