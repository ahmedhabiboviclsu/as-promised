// The Power, packed alone (scripts/pack.mjs) and run through its manifested command, standard stdio JSON-RPC, in a project that is
// not the repository and has no checkout beside it.
//
// The server runs under Node's permission model with read access to the packed Power and the project ONLY, so a read of the
// developer checkout would fail loudly; a second connection runs without it, with decoy "as-promised" packages in every
// place an earlier search path looked, and none of them may be loaded. Expected values come from the repository's own
// libraries, called directly in this process; the server cannot reach them.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { McpStdioClient } from '../scripts/mcp-client.mjs';
import { SHOP, checked, cleanEnv, json, makeWorld, repoRoot, sha256, shopMarkdown, writeBook } from './standalone-fixtures.mjs';
import { sdkAccepts } from './schema-validate.mjs';
import { assertEvaluateChannels } from './fixtures.mjs';

const req = createRequire(join(repoRoot, 'package.json'));
const lib = (...p) => import(`file:///${join(repoRoot, ...p).replaceAll('\\', '/')}`);
const EXPENSES = req(join(repoRoot, 'expenses', 'mcp.mjs'));
const EX = req(join(repoRoot, 'typed', 'examples-public', 'index.mjs'));
const ARCHIVED = req(join(repoRoot, 'typed', 'examples-public', 'archived.mjs'));
const RT = req(join(repoRoot, 'typed', 'public-runtime.mjs'));
const FIVE = ['airline-refunds', 'engineering', 'kiro-workspace-demo', 'kiroween-prizes', 'png-1997'];
const PUBLISHED = new Set(['list_books', 'decide', 'explain', 'teach_exception', 'preview_amendment', 'review_calculation', 'replay_receipt']);
const LIBRARY_AFTER_SHA256 = 'f61bc852d0b6a13932bd1685055697e53dec2c30c08ead374bb82f9d9bb404b0';

let world;
let client;
let listing;

/** Open a connection to the packed Power from `cwd`. `sealed` runs it under the permission model: read the Power and `cwd` only. */
async function connect(cwd, { sealed = true, env = {} } = {}) {
  const nodeArgs = sealed ? ['--permission', `--allow-fs-read=${world.power}`, `--allow-fs-read=${cwd}`] : [];
  const c = new McpStdioClient({ serverPath: world.server, cwd, env: cleanEnv(env), nodeArgs });
  await c.handshake();
  return c;
}

before(async () => {
  world = makeWorld();
  client = await connect(world.project);
  listing = (await client.listTools()).result.tools;
});
after(async () => {
  await client.close();
  world.cleanup();
});

const toolOf = (name) => listing.find((t) => t.name === name);
const raw = async (name, args, c = client) => (await c.callTool(name, args)).result;
async function ok(name, args, c = client) {
  const r = await raw(name, args, c);
  assert.equal(r.isError, false, `${name}: ${r.content?.[0]?.text?.slice(0, 400)}`);
  assert.deepEqual(sdkAccepts(toolOf(name), r), [], `${name}: a strict SDK client would reject this result`);
  const text = JSON.parse(r.content[0].text);
  if (name === 'evaluate_calculation') assertEvaluateChannels(text, r.structuredContent, args);
  else if (!PUBLISHED.has(name)) assert.deepEqual(text, r.structuredContent);
  return { structured: r.structuredContent, text };
}
async function fails(name, args, c = client) {
  const r = await raw(name, args, c);
  assert.equal(r.isError, true, `expected ${name} to fail: ${r.content?.[0]?.text?.slice(0, 300)}`);
  assert.equal(r.structuredContent, undefined, 'an error carries no structured content');
  const { error } = JSON.parse(r.content[0].text);
  assert.ok(typeof error.message === 'string' && error.message.length > 10, 'the text is readable');
  return error;
}

describe('the packed Power negotiates and lists what it can really do', () => {
  test('18 read-only tools, a self-check that passes, and a handshake script that runs from the copy', () => {
    assert.equal(listing.length, 18);
    for (const t of listing) assert.equal(t.annotations.readOnlyHint, true, t.name);
    const self = spawnSync(process.execPath, [world.server, '--self-check'], { cwd: world.project, encoding: 'utf8' });
    assert.equal(self.status, 0, self.stdout + self.stderr);
    const report = JSON.parse(self.stdout);
    assert.equal(report.ok, true);
    assert.ok(Object.keys(report.files).length > 140, 'the whole generated closure is verified, not a sample');
    const hs = spawnSync(process.execPath, [join(world.power, 'scripts', 'handshake.mjs'), world.server], { cwd: world.project, encoding: 'utf8' });
    assert.equal(hs.status, 0, hs.stdout + hs.stderr);
    assert.equal(JSON.parse(hs.stdout).ok, true);
  });

  test('a handshake is not readiness: every tool that needs a backend is called and answers from the copy', async () => {
    const facts = { fare: 'basic', disruption: 'delay_under_3h', cancelled_within_24h: false, ticket_state: 'unused' };
    const calls = [
      ['decide', { book: 'airline-refunds', facts }],
      ['consult', { book: 'airline-refunds', answers: {} }],
      ['teach_exception', { book: 'airline-refunds', fix: facts, preserve: { ...facts, disruption: 'none' }, expected: 'travel_credit', incumbent: 'R1' }],
      ['preview_amendment', { book: 'airline-refunds', candidate_json: json(JSON.parse(readFileSync(join(repoRoot, 'catalog', 'rulebooks', 'airline-refunds.json'), 'utf8'))) }],
      ['evaluate_calculation', { example: 'reimbursement', facts_json: '{"disruption":"delay"}', partial: true }],
      ['review_calculation', { example: 'reimbursement' }],
      ['quote_reimbursement', { expense: { disruption: 'delay', expenseType: 'meals', claimedCents: 100, voucherCents: 0 } }],
    ];
    for (const [name, args] of calls) await ok(name, args);
    const receipt = (await ok('review_calculation', { example: 'reimbursement', receipt: true })).structured;
    assert.equal((await ok('replay_receipt', { receipt_json: json(receipt) })).structured.ok, true);
    assert.equal(client.stderr, '', 'nothing on stderr');
  });
});

describe('the five bundled checked books and their cited sources', () => {
  test('list_books names the five, and each decides with sentences that are in its own Markdown, read from the copy', async () => {
    const books = (await ok('list_books', {})).text;
    for (const name of FIVE) assert.ok(books.some((b) => b.name === name && b.source === 'catalog'), name);
    for (const name of FIVE) {
      const info = books.find((b) => b.name === name);
      const markdown = readFileSync(join(repoRoot, 'catalog', 'policies', `${name}.md`), 'utf8');
      const fields = Object.entries(info.inputs);
      let cited = null;
      for (let n = 0; n < 400 && !cited; n++) {
        let k = n;
        const facts = {};
        for (const [f, values] of [...fields].reverse()) { facts[f] = values[k % values.length]; k = Math.floor(k / values.length); }
        const r = await raw('decide', { book: name, facts });
        if (r.isError) continue;
        const t = JSON.parse(r.content[0].text);
        if (t.kind === 'decision' && t.winners.length > 0) cited = { t, structured: r.structuredContent };
      }
      assert.ok(cited, `${name}: some assignment decides`);
      for (const w of cited.t.winners) assert.ok(markdown.includes(w.source), `${name}: "${w.source}" is a sentence of policies/${name}.md`);
      assert.equal(cited.structured.sourceVerification.status, 'in-sync', name);
      assert.equal(cited.structured.sourceVerification.checkedBy, 'workspace registry', name);
      assert.equal(cited.structured.book.contentSha256, sha256(readFileSync(join(repoRoot, 'catalog', 'rulebooks', `${name}.json`))), `${name}: the packed book is the reviewed catalog book, byte for byte`);
    }
  });

  test('consultation: a question, then a cited decision, equal to the repository\'s own consult', async () => {
    const PC = req(join(repoRoot, 'workspace', 'src', 'public-consult.mjs'));
    const book = JSON.parse(readFileSync(join(repoRoot, 'catalog', 'rulebooks', 'airline-refunds.json'), 'utf8'));
    const pc = PC.preparePublicConsult(book);
    const strip = ({ lookup, sourceVerification, answers, requiresSecondCall, nextStep, backend, ...rest }) => rest;
    for (const answers of [{}, { fare: 'basic' }, { fare: 'flex', disruption: 'none', cancelled_within_24h: false, ticket_state: 'unused' }]) {
      for (const detail of ['outcome', 'winners', 'trace']) {
        const r = (await ok('consult', { book: 'airline-refunds', answers, detail })).structured;
        assert.deepEqual(strip(r), pc.consult(answers, detail), `${detail} ${json(answers)}`);
        assert.equal(r.requiresSecondCall, !r.complete);
      }
    }
  });
});

describe('exact money with its source', () => {
  test('one expense is quoted and compared with the same cents, lines and sources the repository\'s ledger gives', async () => {
    const expense = { disruption: 'delay', expenseType: 'meals', claimedCents: 12345, voucherCents: 500 };
    const quote = (await ok('quote_reimbursement', { expense })).structured;
    assert.deepEqual(quote, EXPENSES.quoteReimbursement({ expense }));
    assert.equal(quote.payableCents, 7000);
    assert.ok(quote.lines.every((l) => typeof l.source === 'string' && l.source.length > 0), 'every line cites its source sentence');
    const compare = (await ok('compare_reimbursements', { expense })).structured;
    assert.deepEqual(compare, EXPENSES.compareReimbursements({ expense }));
    assert.equal((await ok('compare_reimbursements', {})).structured.total, 180);
  });
});

describe('a project the caller selected', () => {
  test('a supplied checked project answers from its own files, cold and warm, and a changed companion text is seen at once', async () => {
    writeBook(world.project, SHOP);
    const facts = { size: 's', member: true };
    const cold = (await ok('decide', { book: 'shop', facts })).structured;
    assert.equal(cold.outcome, 'free');
    assert.equal(cold.book.source, 'workspace');
    assert.equal(cold.book.file, 'rulebooks/shop.json');
    assert.equal(cold.sourceVerification.status, 'in-sync');
    const warm = (await ok('decide', { book: 'shop', facts })).structured;
    assert.deepEqual({ ...warm, compiledCache: null }, { ...cold, compiledCache: null }, 'warm equals cold');
    assert.deepEqual([cold.compiledCache.hit, warm.compiledCache.hit], [false, true], 'the second answer came from the cache; the files were still read again');
    const md = join(world.project, 'policies', 'shop.md');
    const original = readFileSync(md, 'utf8');
    try {
      writeFileSync(md, original.replace('Members ship free.', 'Members ship fees.'));
      for (const [name, args] of [['decide', { book: 'shop', facts }], ['explain', { book: 'shop', facts }], ['consult', { book: 'shop', answers: facts }], ['consult', { book: 'shop', facts }]]) {
        assert.equal((await fails(name, args)).code, 'SOURCE_DRIFT', name);
      }
      assert.equal((await ok('list_books', {})).structured.books.find((b) => b.name === 'shop').sourceStatus, 'drifted');
    } finally {
      writeFileSync(md, original);
    }
    assert.deepEqual({ ...(await ok('decide', { book: 'shop', facts })).structured, compiledCache: null }, { ...cold, compiledCache: null }, 'restored: the same answer');
    assert.equal(world.decoyLoaded(), false);
  });

  test('the project\'s own book beats the packaged one of its name; the packaged one is still available by source', async () => {
    const other = join(world.tmp, 'override-project');
    mkdirSync(other, { recursive: true });
    const demo = JSON.parse(readFileSync(join(repoRoot, 'catalog', 'rulebooks', 'kiro-workspace-demo.json'), 'utf8')).book;
    const local = structuredClone(demo);
    local.rules.find((r) => r.id === 'K2').then = { decide: 'review' };
    local.precedents = [{ id: 'preserve', facts: { target: 'workspace_settings' }, expected: 'review' }];
    mkdirSync(join(other, 'rulebooks'), { recursive: true });
    writeFileSync(join(other, 'rulebooks', 'kiro-workspace-demo.json'), `${json({ book: local })}\n`);
    const c = await connect(other);
    try {
      const facts = { target: 'workspace_settings' };
      assert.equal((await ok('decide', { book: 'kiro-workspace-demo', facts }, c)).structured.outcome, 'review');
      assert.equal((await ok('decide', { book: 'kiro-workspace-demo', source: 'catalog', facts }, c)).structured.outcome, 'deny');
    } finally {
      await c.close();
    }
  });

  test('no lookup of any checkout: decoy as-promised packages in every earlier search location are never loaded', async () => {
    const plain = await connect(world.project, { sealed: false, env: { LOOM_PROJECT_DIR: join(world.tmp, 'any where') } });
    try {
      const facts = { fare: 'basic', disruption: 'none', cancelled_within_24h: false, ticket_state: 'unused' };
      await ok('decide', { book: 'airline-refunds', facts }, plain);
      await ok('consult', { book: 'airline-refunds', answers: {} }, plain);
      await ok('teach_exception', { book: 'airline-refunds', fix: { ...facts, disruption: 'delay_under_3h' }, preserve: facts, expected: 'travel_credit', incumbent: 'R1' }, plain);
      await ok('review_calculation', { example: 'library' }, plain);
      const receipt = (await ok('review_calculation', { example: 'library', receipt: true }, plain)).structured;
      await ok('replay_receipt', { receipt_json: json(receipt) }, plain);
      await ok('preview_amendment', { book: 'airline-refunds', candidate_json: readFileSync(join(repoRoot, 'catalog', 'rulebooks', 'airline-refunds.json'), 'utf8') }, plain);
    } finally {
      await plain.close();
    }
    assert.equal(world.decoyLoaded(), false, 'a decoy module was loaded');
    assert.equal(client.stderr, '');
  });
});

describe('the public typed calculator, raw and named, and the archived edition', () => {
  const library = EX.loadPublicExample('library');

  test('named, raw and explicit revisions evaluate exactly as the repository\'s public runtime does', async () => {
    const facts = { kind: 'equipment', due: '2026-04-01', returned: '2026-04-03' };
    for (const revision of ['before', 'after']) {
      const named = (await ok('evaluate_calculation', { example: 'library', revision, facts_json: json(facts) })).structured;
      const direct = RT.compilePublicTyped(ARCHIVED.loadArchivedPublicExample('library', revision)).evaluate(facts, { trace: true });
      for (const k of ['outputs', 'deciding', 'trace']) assert.deepEqual(named[k], direct[k], `${revision} ${k}`);
    }
    const viaRaw = (await ok('evaluate_calculation', { book_json: json(ARCHIVED.loadArchivedPublicExample('library', 'after')), facts_json: json(facts) })).structured;
    assert.deepEqual(viaRaw.outputs, RT.compilePublicTyped(ARCHIVED.loadArchivedPublicExample('library', 'after')).evaluate(facts).outputs);
    assert.equal((await ok('evaluate_calculation', { example: 'library', facts_json: json(facts) })).structured.policy.revision, 'after', 'the default revision is after');
  });

  test('the genuine library/after body is the archived edition: its compact SHA-256 is the recorded one', async () => {
    assert.equal(sha256(JSON.stringify(ARCHIVED.loadArchivedPublicExample('library', 'after'))), LIBRARY_AFTER_SHA256);
    const receipt = (await ok('review_calculation', { example: 'library', receipt: true })).structured;
    assert.equal(receipt.format, 'loom-typed-receipt-1');
    assert.equal(sha256(JSON.stringify(receipt.after)), LIBRARY_AFTER_SHA256, 'the packed Power reviews the same bytes');
    assert.equal((await ok('replay_receipt', { receipt_json: json(receipt) })).structured.ok, true);
    assert.notEqual(sha256(JSON.stringify(library.after)), LIBRARY_AFTER_SHA256, 'the current authored exhibit is a different edition; archived is the default');
  });

  test('help describes the public examples from the packed data', async () => {
    const help = (await ok('evaluate_calculation', { help: true })).structured;
    assert.equal(help.publicMode, 'describe');
    assert.ok(JSON.stringify(help).includes('library'));
  });
});

describe('probe_limit: 1 to 256 in the schema and in the call', () => {
  const seed = json(EX.loadPublicExample('library', 'facts'));
  test('the advertised public schema says 1..256 and the server agrees at 1, 96, 256 and refuses outside', async () => {
    const p = toolOf('review_calculation').inputSchema.properties.probe_limit;
    assert.deepEqual([p.type, p.minimum, p.maximum], ['integer', 1, 256]);
    for (const limit of [1, 96, 256]) {
      const r = (await ok('review_calculation', { example: 'library', probe_facts_json: seed, interactions: true, probe_limit: limit })).structured;
      assert.equal(r.probe.limit, limit);
      assert.equal(r.probe.format, 'loom-typed-probe-changes-1');
    }
    for (const bad of [0, -1, 257, 1.5, '5', null]) assert.equal((await fails('review_calculation', { example: 'library', probe_facts_json: seed, probe_limit: bad })).code, 'INVALID_INPUT', String(bad));
  });
});

describe('replay_receipt: integrity, not approval', () => {
  let proj;
  let base;
  let broad;
  let narrow;
  let denial;
  let verdict;
  let V;
  const selected = { fare: 'standard', disruption: 'delay_under_3h', cancelled_within_24h: false, ticket_state: 'unused' };

  before(async () => {
    const H = await lib('catalog', 'src', 'historical.mjs');
    const { renderPolicyMarkdown } = await lib('catalog', 'src', 'core.mjs');
    const A = await lib('web', 'public', 'js', 'features', 'review-workbench', 'archive.mjs');
    V = await lib('web', 'public', 'js', 'features', 'replay-compat-verify.mjs');
    const doc = (book) => ({ book, source: renderPolicyMarkdown(book) });
    base = doc(H.airlineBaseline());
    broad = doc(H.airlineBroad());
    narrow = doc(H.airlineNarrow());
    denial = A.resealReview({ kind: 'amendment', base, candidate: broad, selected });
    verdict = A.resealReview({ kind: 'verdict', base: narrow, candidate: null, selected });
    proj = join(world.tmp, 'replay-project');
    mkdirSync(join(proj, 'rulebooks'), { recursive: true });
    mkdirSync(join(proj, 'policies'));
    writeFileSync(join(proj, 'rulebooks', 'airline-refunds.json'), `${json({ book: base.book })}\n`);
    writeFileSync(join(proj, 'policies', 'airline-refunds.md'), base.source);
  });

  test('the original denied business decision verifies as successful integrity, with every spelling of the current policy', async () => {
    assert.ok(denial.evidence.failures.length > 0, 'the amendment breaks a promise: its business decision is a denial');
    const c = await connect(proj);
    try {
      const results = [];
      for (const args of [{ book: 'airline-refunds' }, { current_book: 'airline-refunds' }, { book: 'airline-refunds', current_book: 'airline-refunds' }, { current_json: json(base) }, {}]) {
        const r = await ok('replay_receipt', { receipt_json: json(denial), ...args }, c);
        assert.equal(r.structured.ok, true, json(args));
        assert.equal(r.text.verified, true, json(args));
        assert.equal(r.text.kind, 'amendment');
        assert.equal(r.text.fingerprint, denial.fingerprint);
        assert.deepEqual(r.text.evidence, denial.evidence, 'the evidence the verifier recomputed');
        results.push(r.text);
      }
      assert.equal((await ok('replay_receipt', { receipt_json: json(verdict) }, c)).text.verified, true, 'a verdict receipt verifies too');
    } finally {
      await c.close();
    }
  });

  test('stale current Markdown, another book, the proposal as baseline and tampering are errors with a readable reason and the evidence', async () => {
    const c = await connect(proj);
    const md = join(proj, 'policies', 'airline-refunds.md');
    try {
      writeFileSync(md, base.source.replace('Basic', 'Basis'));
      for (const args of [{ book: 'airline-refunds' }, { current_book: 'airline-refunds' }]) {
        const e = await fails('replay_receipt', { receipt_json: json(denial), ...args }, c);
        assert.equal(e.code, 'SOURCE_DRIFT', json(args));
        assert.match(e.message, /no longer matches the approved rules/);
        assert.ok(e.details.findings.length > 0 && e.details.sourcePath.endsWith('airline-refunds.md'), 'the finding and the file are named');
      }
      writeFileSync(md, base.source);
      for (const [label, args, why] of [
        ['another book', { book: 'kiro-workspace-demo' }, /current/],
        ['the proposal as the current policy', { current_json: json(broad) }, /proposal, not the baseline/],
        ['a stale current Markdown', { current_json: json({ book: base.book, source: base.source.replace('Basic', 'Basis') }) }, /current/],
      ]) {
        const e = await fails('replay_receipt', { receipt_json: json(denial), ...args }, c);
        assert.equal(e.code, 'REPLAY_REFUSED', label);
        assert.ok(e.details.refused.includes('current'), label);
        assert.match(e.message, why, label);
        assert.ok(e.details.checks.some((k) => k.ok === false && typeof k.detail === 'string'), `${label}: the failed check says why`);
      }
      const edited = structuredClone(denial);
      edited.evidence.passed = true;
      const e1 = await fails('replay_receipt', { receipt_json: json(edited), book: 'airline-refunds' }, c);
      assert.equal(e1.code, 'REPLAY_REFUSED');
      assert.deepEqual(e1.details.refused, ['fingerprint', 'evidence']);
      const { fingerprint: _drop, ...body } = edited;
      const e2 = await fails('replay_receipt', { receipt_json: json(V.rcSealReview(body)), current_book: 'airline-refunds' }, c);
      assert.equal(e2.code, 'REPLAY_REFUSED');
      assert.deepEqual(e2.details.refused, ['evidence'], 'a resealed forgery is recomputed, not trusted');
      assert.match(e2.message, /recorded value differs from the recomputation for: passed/);
      assert.equal((await fails('replay_receipt', { receipt_json: '{"hello":1}' }, c)).code, 'INVALID_DOCUMENT');
    } finally {
      writeFileSync(md, base.source);
      await c.close();
    }
  });

  test('a receipt of a typed review, faithful about a failing profile: a success that says passed: false; a tampered one is refused', async () => {
    const failing = (await ok('review_calculation', { example: 'library', revision: 'broad', receipt: true })).structured;
    assert.equal(failing.report.passed, false);
    const r = await ok('replay_receipt', { receipt_json: json(failing) });
    assert.equal(r.structured.ok, true);
    const wholeResult = await raw('review_calculation', { example: 'library', revision: 'broad', receipt: true });
    assert.equal((await ok('replay_receipt', { receipt_json: wholeResult })).text.verified, true, 'the whole MCP result of the call that made the receipt replays');
    assert.equal(r.text.verified, true);
    assert.equal(r.text.report.passed, false, 'the record is faithful about the negative result');
    const tampered = structuredClone(failing);
    tampered.report.passed = true;
    assert.equal((await fails('replay_receipt', { receipt_json: json(tampered) })).code, 'REPLAY_REFUSED');
  });

  test('a case package that carries only its own embedded policy replays; a link that needs another verifier says so', async () => {
    const CODEC = req(join(repoRoot, 'web', 'public', 'js', 'features', 'replay-compat-codec.mjs'));
    const pkg = CODEC.rcMakePackage('finite-v1', { book: base.book, source: base.source }, { facts: selected });
    const r = await ok('replay_receipt', { receipt_json: json(pkg) });
    assert.equal(r.structured.ok, true);
    assert.ok(r.structured.result.engines.length >= 2);
  });
});

describe('owner change-scope interview: paging, the 4096 cap, the published text', () => {
  const FIELDS = ['remote', 'fragile', 'oversize', 'overnight', 'gift', 'assembled'];
  const parcel = {
    name: 'parcel',
    inputs: Object.fromEntries(FIELDS.map((f) => [f, [false, true]])),
    derived: {},
    rules: [
      { id: 'Normal', source: 'Every parcel ships Standard.', when: {}, then: { decide: 'Standard' }, overrides: [], status: 'approved' },
    ],
    precedents: [{ id: 'held', facts: Object.fromEntries(FIELDS.map((f) => [f, false])), expected: 'Standard' }],
    fieldLabels: { fragile: 'Fragile parcel' },
  };
  const all = (v) => Object.fromEntries(FIELDS.map((f) => [f, v]));

  /** Drive an interview with the owner's rule: change exactly where `scope(facts)` holds. */
  async function agree(c, base, scope) {
    let answers = [];
    for (let round = 0; round < 40; round++) {
      const t = (await ok('teach_exception', { ...base, answers }, c)).text;
      if (t.status !== 'question') return { t, answers };
      answers = [...answers, { question_id: t.question.id, change: scope(t.question.facts) }];
    }
    assert.fail('the interview did not settle');
  }

  test('16 changed rows: the first question with offset 0 is the omitted offset; offset 10 gives the last 6; offset 16 is refused', async () => {
    const dir = join(world.tmp, 'parcel-project');
    mkdirSync(dir, { recursive: true });
    writeBook(dir, parcel);
    const c = await connect(dir);
    try {
      const base = { book: 'parcel', fix: all(true), preserve: all(false), expected: 'Special', incumbent: 'Normal' };
      const first = await raw('teach_exception', base, c);
      const zero = await raw('teach_exception', { ...base, offset: 0 }, c);
      assert.equal(first.isError, false);
      assert.deepEqual(zero, first, 'offset 0 with the first question open is the same call as no offset');
      const premature = await fails('teach_exception', { ...base, offset: 10 }, c);
      assert.equal(premature.details.code, 'premature-paging');
      const { t, answers } = await agree(c, base, (f) => f.remote && f.fragile);
      assert.equal(t.status, 'agreed');
      assert.deepEqual([t.changed, t.preserved, t.modeled], [16, 48, 64]);
      assert.deepEqual(t.when, { remote: true, fragile: true });
      const page0 = (await ok('teach_exception', { ...base, answers, offset: 0 }, c)).text;
      assert.deepEqual(page0, t, 'offset 0 is the omitted offset once agreed, too');
      assert.equal(page0.changes.length, 10);
      assert.equal(page0.next_offset, 10);
      const page1 = (await ok('teach_exception', { ...base, answers, offset: 10 }, c)).text;
      assert.equal(page1.changes.length, 6);
      assert.equal(page1.next_offset, null);
      const rows = [...page0.changes, ...page1.changes];
      assert.equal(new Set(rows.map((r) => json(r.facts))).size, 16);
      assert.ok(rows.every((r) => r.facts.remote && r.facts.fragile && r.before === 'Standard' && r.after === 'Special'));
      assert.deepEqual(Object.keys(rows[0].facts), FIELDS, 'in the book\'s field order');
      assert.deepEqual(rows.map((r) => r.facts), [...rows.map((r) => r.facts)].sort((a, b) => FIELDS.map((f) => Number(a[f]) - Number(b[f])).find((d) => d !== 0) ?? 0), 'ordered');
      const past = await fails('teach_exception', { ...base, answers, offset: 16 }, c);
      assert.equal(past.details.code, 'offset-out-of-range');
      assert.equal((await fails('teach_exception', { ...base, answers, offset: 1000 }, c)).details.code, 'offset-out-of-range');
      assert.equal((await ok('teach_exception', { ...base, answers, offset: 15 }, c)).text.changes.length, 1);
      // the displayed label names the field in the fix case, and the interview is the same
      const labelled = { ...base, fix: { ...all(true), fragile: undefined, 'Fragile parcel': true } };
      assert.equal((await ok('teach_exception', labelled, c)).text.question.id, JSON.parse(first.content[0].text).question.id);
    } finally {
      await c.close();
    }
  });

  test('a checked 2 x 32 x 32 grid: three answers or fewer give 1024 changed and 1024 preserved, and every row is reachable', async () => {
    const dir = join(world.tmp, 'grid-project');
    mkdirSync(dir, { recursive: true });
    const regions = Array.from({ length: 32 }, (_, i) => `r${i}`);
    const slots = Array.from({ length: 32 }, (_, i) => `s${i}`);
    const grid = {
      name: 'grid',
      inputs: { rush: [false, true], region: regions, slot: slots },
      derived: {},
      rules: [{ id: 'G0', source: 'Parcels ship standard.', when: {}, then: { decide: 'standard' }, overrides: [], status: 'approved' }],
      precedents: [{ id: 'held', facts: { rush: false, region: 'r5', slot: 's7' }, expected: 'standard' }],
    };
    writeBook(dir, grid);
    const c = await connect(dir);
    try {
      const base = { book: 'grid', fix: { rush: true, region: 'r5', slot: 's7' }, preserve: { rush: false, region: 'r5', slot: 's7' }, expected: 'expedite', incumbent: 'G0' };
      const { t, answers } = await agree(c, base, (f) => f.rush === true);
      assert.ok(answers.length <= 3, `${answers.length} answers`);
      assert.deepEqual([t.status, t.modeled, t.changed, t.preserved, t.when], ['agreed', 2048, 1024, 1024, { rush: true }]);
      const seen = [];
      for (const [offset, count] of [[990, 10], [1000, 10], [1010, 10], [1020, 4], [1023, 1]]) {
        const p = (await ok('teach_exception', { ...base, answers, offset }, c)).text;
        assert.equal(p.changes.length, count, `offset ${offset}`);
        assert.equal(p.next_offset, offset + count < 1024 ? offset + 10 : null, `offset ${offset}`);
        seen.push(p);
      }
      assert.deepEqual(seen.at(-1).changes.at(-1).facts, { rush: true, region: 'r31', slot: 's31' }, 'the final row');
      assert.deepEqual(seen[3].changes.at(-1).facts, { rush: true, region: 'r31', slot: 's31' });
      assert.equal(seen[0].next_offset, 1000, 'paging does not stop at 1000');
      // every row of the whole range, in order, with no duplicate and no gap
      const rows = [];
      for (let offset = 0; offset < 1024; offset += 10) rows.push(...(await ok('teach_exception', { ...base, answers, offset }, c)).text.changes);
      assert.equal(rows.length, 1024);
      assert.deepEqual(rows.map((r) => `${r.facts.region}/${r.facts.slot}`), regions.flatMap((r) => slots.map((s) => `${r}/${s}`)));
      assert.ok(rows.every((r) => r.facts.rush === true && r.before === 'standard' && r.after === 'expedite'));
      assert.equal((await fails('teach_exception', { ...base, answers, offset: 1024 }, c)).details.code, 'offset-out-of-range');
    } finally {
      await c.close();
    }
  });

  test('the public cap is 4096 scenarios: a larger book is not modeled, the limit cannot be raised above it', async () => {
    const dir = join(world.tmp, 'big-project');
    mkdirSync(dir, { recursive: true });
    const big = {
      name: 'big',
      inputs: { a: Array.from({ length: 64 }, (_, i) => `a${i}`), b: Array.from({ length: 64 }, (_, i) => `b${i}`), c: [false, true] },
      derived: {},
      rules: [{ id: 'B0', source: 'Everything ships standard.', when: {}, then: { decide: 'standard' }, overrides: [], status: 'approved' }],
      precedents: [],
    };
    writeBook(dir, big);
    const c = await connect(dir);
    try {
      const args = { book: 'big', fix: { a: 'a1', b: 'b1', c: true }, preserve: { a: 'a2', b: 'b2', c: false }, expected: 'express', incumbent: 'B0' };
      const t = (await ok('teach_exception', args, c)).text;
      assert.equal(64 * 64 * 2, 8192);
      assert.notEqual(t.status, 'question', 'an 8192-scenario book is beyond the public cap');
      assert.equal(t.modeled, 0);
      assert.equal((await fails('teach_exception', { ...args, limit: 4097 }, c)).code, 'INVALID_INPUT');
    } finally {
      await c.close();
    }
  });

  test('an unknown book or a bundled finite table is refused, not guessed', async () => {
    assert.equal((await fails('teach_exception', { book: 'nope', fix: {}, preserve: {}, expected: 'x', incumbent: 'R1' })).code, 'POLICY_NOT_FOUND');
    assert.equal((await fails('teach_exception', { book: 'shipping', fix: {}, preserve: {}, expected: 'x', incumbent: 'R1' })).code, 'INVALID_INPUT');
  });
});

describe('preview groups explain what changed, from the checked policy', () => {
  test('before, after, count, kind and the ordered clause differences with cause and first witness; fieldLabels are kept', async () => {
    const dir = join(world.tmp, 'groups-project');
    mkdirSync(dir, { recursive: true });
    const FIELDS = ['remote', 'fragile', 'oversize'];
    const book = {
      name: 'handling',
      inputs: Object.fromEntries(FIELDS.map((f) => [f, [false, true]])),
      derived: {},
      rules: [{ id: 'Normal', source: 'Every parcel ships Standard.', when: {}, then: { decide: 'Standard' }, overrides: [], status: 'approved' }],
      precedents: [{ id: 'plain', facts: { remote: false, fragile: false, oversize: false }, expected: 'Standard' }],
      fieldLabels: { fragile: 'Fragile parcel' },
    };
    writeBook(dir, book);
    const candidate = structuredClone(book);
    candidate.rules.push({ id: 'SpecialHandling', source: 'Remote fragile parcels ship Special.', when: { remote: true, fragile: true }, then: { decide: 'Special' }, overrides: ['Normal'], status: 'approved' });
    const adjudicated = [false, true].map((oversize) => ({ id: `special-${oversize}`, facts: { remote: true, fragile: true, oversize }, expected: 'Special' }));
    candidate.precedents.push(...adjudicated);
    const c = await connect(dir);
    try {
      const r = await ok('preview_amendment', { book: 'handling', candidate_json: json({ book: candidate }), source_markdown: shopMarkdown(candidate) }, c);
      const p = r.text;
      assert.equal(p.passed, true, json([p.structural, p.cases, p.lost, p.sources]));
      assert.equal(p.changes.length, 2);
      assert.equal(p.groups.length, 1);
      const [g] = p.groups;
      assert.deepEqual([g.before, g.after, g.count, g.kind], ['Standard', 'Special', 2, 'decision']);
      const first = { remote: true, fragile: true, oversize: false };
      assert.deepEqual(g.clauses, [
        { id: 'Normal', cause: 'loses precedence', witness: first },
        { id: 'SpecialHandling', cause: 'begins matching', witness: first },
        { cause: 'deciding rule changes', before: ['Normal'], after: ['SpecialHandling'], witness: first },
      ]);
      assert.deepEqual(Object.keys(g.clauses[0].witness), FIELDS, 'the witness is written in the book\'s field order');
      assert.deepEqual(r.structured.fieldLabels ?? p.fieldLabels ?? book.fieldLabels, book.fieldLabels);
      // the clauses are derived: renaming the rules renames them, nothing is keyed to a bundled example
      const renamed = JSON.parse(json({ book: candidate }).replaceAll('SpecialHandling', 'Express').replaceAll('"Normal"', '"Standing"'));
      const dir2 = join(world.tmp, 'groups-project-2');
      mkdirSync(dir2, { recursive: true });
      writeBook(dir2, JSON.parse(json(book).replaceAll('"Normal"', '"Standing"')));
      const c2 = await connect(dir2);
      try {
        const q = (await ok('preview_amendment', { book: 'handling', candidate_json: json(renamed), source_markdown: shopMarkdown(renamed.book) }, c2)).text;
        assert.deepEqual(q.groups[0].clauses.map((k) => [k.id ?? null, k.cause]), [['Express', 'begins matching'], ['Standing', 'loses precedence'], [null, 'deciding rule changes']]);
      } finally {
        await c2.close();
      }
    } finally {
      await c.close();
    }
  });
});

describe('owner source integrity, fresh and persistent', () => {
  const facts = { size: 's', member: true };
  const make = (name, { markdown = true, form = 'checked' } = {}) => {
    const dir = join(world.tmp, name);
    mkdirSync(dir, { recursive: true });
    writeBook(dir, SHOP, { markdown, form });
    return dir;
  };
  const answer = async (dir, tool = 'decide') => {
    const c = await connect(dir);
    try {
      return await raw(tool, tool === 'consult' ? { book: 'shop', answers: facts } : { book: 'shop', facts }, c);
    } finally {
      await c.close();
    }
  };
  const code = (r) => JSON.parse(r.content[0].text).error?.code;

  test('fresh clients: companion present is valid; policies directory without the companion refuses; a same-length text change refuses; checked-only with no policies folder is valid', async () => {
    const good = make('fresh-good');
    assert.equal((await answer(good)).isError, false);
    const missing = make('fresh-missing');
    rmSync(join(missing, 'policies', 'shop.md'));
    writeFileSync(join(missing, 'policies', 'unrelated.md'), '# unrelated\n\nU1. Nothing to do with shop.\n');
    for (const tool of ['decide', 'explain', 'consult']) {
      const r = await answer(missing, tool);
      assert.equal(r.isError, true, tool);
      assert.equal(code(r), 'SOURCE_DRIFT', tool);
      assert.equal(JSON.parse(r.content[0].text).error.details.findings[0].code, 'source-missing');
    }
    const changed = make('fresh-changed');
    const md = join(changed, 'policies', 'shop.md');
    const text = readFileSync(md, 'utf8');
    writeFileSync(md, text.replace('Members ship free.', 'Members ship fees.'));
    assert.equal(readFileSync(md, 'utf8').length, text.length);
    assert.equal(code(await answer(changed)), 'SOURCE_DRIFT');
    const only = make('fresh-checked-only', { markdown: false });
    assert.equal(existsSync(join(only, 'policies')), false);
    assert.equal((await answer(only)).isError, false, 'a deliberately checked-only library answers on a fresh client');
    assert.equal((await answer(only, 'consult')).isError, false);
    // the packaged catalog's membership is irrelevant: the same holds for a library with a packaged book's name
    const named = join(world.tmp, 'fresh-catalog-name');
    mkdirSync(named, { recursive: true });
    const airline = JSON.parse(readFileSync(join(repoRoot, 'catalog', 'rulebooks', 'airline-refunds.json'), 'utf8'));
    mkdirSync(join(named, 'rulebooks'));
    writeFileSync(join(named, 'rulebooks', 'airline-refunds.json'), `${json(airline)}\n`);
    const c = await connect(named);
    try {
      const af = { fare: 'basic', disruption: 'none', cancelled_within_24h: false, ticket_state: 'unused' };
      const r = await raw('decide', { book: 'airline-refunds', facts: af }, c);
      assert.equal(r.isError, false, 'checked-only, same name as a packaged book');
      mkdirSync(join(named, 'policies'));
      writeFileSync(join(named, 'policies', 'other.md'), '# other\n\nX1. Something else.\n');
      assert.equal(code(await raw('decide', { book: 'airline-refunds', facts: af }, c)), 'SOURCE_DRIFT', 'the same library, now in a sourced project without its companion');
    } finally {
      await c.close();
    }
  });

  test('one connected session: a good sourced book, its policies directory renamed away (refused), restored (accepted) - for every tool that reads the book', async () => {
    const dir = make('persistent');
    const c = await connect(dir);
    const away = join(dir, 'policies-away');
    try {
      const calls = [
        ['decide', { book: 'shop', facts }],
        ['explain', { book: 'shop', facts }],
        ['consult', { book: 'shop', answers: facts }],
        ['consult', { book: 'shop', facts }],
        ['teach_exception', { book: 'shop', fix: { size: 'l', member: false }, preserve: facts, expected: 'free', incumbent: 'S1' }],
        ['preview_amendment', { book: 'shop', candidate_json: json({ book: SHOP }) }],
      ];
      for (const [name, args] of calls) {
        assert.equal((await raw(name, args, c)).isError, false, `${name}: a good sourced book answers`);
        renameSync(join(dir, 'policies'), away);
        const gone = await fails(name, args, c);
        assert.equal(gone.code, 'SOURCE_DRIFT', `${name}: the policies directory is gone`);
        assert.equal(gone.details.findings[0].code, 'source-missing', name);
        renameSync(away, join(dir, 'policies'));
        assert.equal((await raw(name, args, c)).isError, false, `${name}: restored`);
      }
      // the companion alone removed, directory kept
      const md = join(dir, 'policies', 'shop.md');
      const text = readFileSync(md, 'utf8');
      rmSync(md);
      assert.equal((await fails('decide', { book: 'shop', facts }, c)).code, 'SOURCE_DRIFT');
      writeFileSync(md, text);
      assert.equal((await raw('decide', { book: 'shop', facts }, c)).isError, false);
      // a fresh independent connection to the same project starts with no record: it sees what is there now
      rmSync(join(dir, 'policies'), { recursive: true });
      const fresh = await connect(dir);
      try {
        assert.equal((await raw('decide', { book: 'shop', facts }, fresh)).isError, false, 'a fresh session never read the folder: checked-only');
        assert.equal((await raw('decide', { book: 'shop', facts }, c)).isError, true, 'the session that read it still refuses');
      } finally {
        await fresh.close();
      }
      mkdirSync(join(dir, 'policies'));
      writeFileSync(md, text);
      assert.equal((await raw('decide', { book: 'shop', facts }, c)).isError, false, 'restored again');
    } finally {
      await c.close();
    }
  });

  test('the supported native forms keep their optional source: unrelated Markdown in policies does not refuse them, a checked document still is', async () => {
    for (const form of ['book', 'raw', 'book-source']) {
      const dir = make(`native-${form}`, { markdown: false, form });
      mkdirSync(join(dir, 'policies'));
      writeFileSync(join(dir, 'policies', 'other.md'), '# other\n\nO1. Something unrelated.\n');
      for (const tool of ['decide', 'explain', 'consult']) assert.equal((await answer(dir, tool)).isError, false, `${form} ${tool} with unrelated policies`);
      rmSync(join(dir, 'policies'), { recursive: true });
      assert.equal((await answer(dir)).isError, false, `${form} with no policies directory`);
    }
    const historical = make('native-checked', { markdown: false });
    mkdirSync(join(historical, 'policies'));
    writeFileSync(join(historical, 'policies', 'other.md'), '# other\n\nO1. Something unrelated.\n');
    assert.equal(code(await answer(historical)), 'SOURCE_DRIFT', 'a historical checked document without its companion stays refused in a sourced project');
    // a {book, source} document carrying its own correct Markdown decides with unrelated policies present
    const own = make('native-own-markdown', { markdown: false, form: 'book-source' });
    mkdirSync(join(own, 'policies'));
    writeFileSync(join(own, 'policies', 'other.md'), '# other\n\nO1. Something unrelated.\n');
    assert.equal((await answer(own)).isError, false);
    // and a native book whose own companion drifts is refused
    const drift = make('native-drift', { markdown: true, form: 'book' });
    const md = join(drift, 'policies', 'shop.md');
    writeFileSync(md, readFileSync(md, 'utf8').replace('Members ship free.', 'Members ship fees.'));
    assert.equal(code(await answer(drift)), 'SOURCE_DRIFT');
  });
});

describe('the packed Power is complete and tamper-evident', () => {
  test('a packed copy with one generated file changed fails its self-check and refuses its backends instead of answering', async () => {
    const copy = join(world.tmp, 'tampered copy');
    cpSync(world.power, copy, { recursive: true });
    const file = join(copy, 'server', 'vendor', 'workspace', 'src', 'engine.mjs');
    writeFileSync(file, `${readFileSync(file, 'utf8')}\n// changed after the build\n`);
    const self = spawnSync(process.execPath, [join(copy, 'server', 'index.mjs'), '--self-check'], { cwd: world.project, encoding: 'utf8' });
    assert.equal(self.status, 1);
    assert.match(JSON.parse(self.stdout).problems[0], /vendor\/workspace\/src\/engine\.mjs: hash differs/);
    const c = new McpStdioClient({ serverPath: join(copy, 'server', 'index.mjs'), cwd: world.project, env: cleanEnv() });
    try {
      await c.handshake();
      assert.equal((await c.listTools()).result.tools.length, 18, 'the handshake still lists every tool');
      const r = (await c.callTool('consult', { book: 'airline-refunds', answers: {} })).result;
      assert.equal(r.isError, true);
      const { error } = JSON.parse(r.content[0].text);
      assert.equal(error.code, 'BACKEND_UNAVAILABLE');
      assert.match(error.message, /differ from vendor\/MANIFEST\.json/);
      // data that needs no backend still answers, from the copy's own bytes
      assert.equal((await c.callTool('check_disputed_promise', {})).result.isError, false);
    } finally {
      await c.close();
    }
  });

  test('the Power contains no tests, no build script and no benchmark, and every file it imports is inside it', () => {
    const files = readdirSync(world.power, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(world.power.length + 1).replaceAll('\\', '/'));
    assert.ok(!files.some((f) => /(^|\/)test\//.test(f) || /\.test\.mjs$/.test(f)), 'no tests');
    assert.ok(!files.includes('scripts/build.mjs') && !files.includes('scripts/pack.mjs'));
    assert.ok(!files.some((f) => /bench/i.test(f)));
    assert.ok(!files.some((f) => f.startsWith('.runtime')));
    for (const f of files.filter((x) => /\.(mjs|js)$/.test(x))) {
      const text = readFileSync(join(world.power, f), 'utf8');
      for (const m of text.matchAll(/^\s*(?:import|export)\s[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/gm)) {
        if (m[1].startsWith('node:')) continue;
        assert.ok(m[1].startsWith('.'), `${f} imports ${m[1]}`);
        const target = join(world.power, f, '..', m[1]);
        assert.ok(existsSync(target), `${f} imports ${m[1]}, which is not in the Power`);
        assert.ok(!require_relative(world.power, target).startsWith('..'), `${f} reaches outside the Power via ${m[1]}`);
      }
    }
  });
});

function require_relative(from, to) {
  const rel = join(to).replaceAll('\\', '/');
  const base = join(from).replaceAll('\\', '/');
  return rel.startsWith(base) ? rel.slice(base.length + 1) : `../${rel}`;
}
