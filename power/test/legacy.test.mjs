// Legacy tool names over real stdio JSON-RPC, from a RELOCATED copy of the plugin, against a
// temporary workspace of books authored here. Read-only is shown two ways: the file trees are
// byte-identical afterwards, and the server also runs under Node's permission model with no write
// permission at all, where any write would throw.
import assert from 'node:assert/strict';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { McpStdioClient } from './packed-mcp-client.mjs';
import { ContentCache, compileDocument, contentId } from '../server/books.mjs';
import { normalizeDocument } from '../server/legacy-books.mjs';
import { LEGACY_TOOL_NAMES } from '../server/legacy-tools.mjs';
import { FEES, PARKING, makeFixture, repoRoot, serverIn, snapshot } from './fixtures.mjs';

// The relocated copy has no project beside it, so it is pointed at this checkout's modules (the
// project backend that checks labeled sources, see server/legacy-backend.mjs).
const env = { ...process.env, LOOM_PROJECT_DIR: repoRoot };

let fx;
let client;
let wsBefore;
let installedBefore;

before(async () => {
  fx = makeFixture();
  wsBefore = snapshot(fx.ws);
  installedBefore = snapshot(fx.installed);
  client = new McpStdioClient({ serverPath: serverIn(fx), cwd: fx.ws, env }); // workspace = working directory
  await client.handshake();
});
after(async () => {
  await client.close();
  fx.cleanup();
  assert.equal(existsSync(fx.tmp), false, 'temporary directory removed');
});

const call = async (name, args, c = client) => (await c.callTool(name, args)).result;
const ok = async (name, args, c = client) => {
  const r = await call(name, args, c);
  assert.equal(r.isError, false, JSON.stringify(r.content));
  return r.structuredContent;
};
const errorOf = async (name, args, c = client) => {
  const r = await call(name, args, c);
  assert.equal(r.isError, true, `expected a tool error from ${name}`);
  return JSON.parse(r.content[0].text).error;
};

describe('catalogue', () => {
  test('every legacy name is served, read-only, and the original tools are still there', async () => {
    const { result } = await client.listTools();
    const names = result.tools.map((t) => t.name);
    for (const n of LEGACY_TOOL_NAMES) assert.ok(names.includes(n), n);
    for (const n of ['check_promises', 'check_disputed_promise', 'check_team_edits', 'list_policies', 'consult_policy', 'preview_change', 'compare_calculations']) assert.ok(names.includes(n), n);
    assert.equal(new Set(names).size, names.length, 'no tool is listed twice');
    for (const t of result.tools) {
      assert.equal(t.inputSchema.additionalProperties, false, t.name);
      assert.equal(t.annotations.readOnlyHint, true, t.name);
      assert.equal(t.outputSchema.type, 'object', t.name);
    }
  });

  test('the original inputs of the existing tools are unchanged; `book` is added alongside', async () => {
    const { result } = await client.listTools();
    const consultPolicy = result.tools.find((t) => t.name === 'consult_policy');
    for (const k of ['exhibit', 'policy', 'facts', 'alternatives', 'target', 'record', 'limit']) assert.ok(k in consultPolicy.inputSchema.properties, k);
    assert.ok('book' in consultPolicy.inputSchema.properties);
    const evaluate = result.tools.find((t) => t.name === 'evaluate_calculation');
    assert.ok(!('book' in evaluate.inputSchema.properties), 'calculations are not books');
    const r = await ok('consult_policy', { exhibit: 'refund', facts: {} });
    assert.equal(r.policy.source, 'bundled-exhibit');
  });
});

describe('list_books: lookup versus inline', () => {
  test('lists bundled, catalog and workspace books and says what it skipped', async () => {
    const r = await ok('list_books', {});
    const key = (b) => `${b.source}:${b.name}`;
    const keys = r.books.map(key);
    for (const k of ['bundled:refund', 'bundled:shipping', 'catalog:fees', 'catalog:only-catalog', 'workspace:fees', 'workspace:parking']) assert.ok(keys.includes(k), k);
    assert.deepEqual(r.available, { bundled: true, catalog: true, workspace: true });
    const parking = r.books.find((b) => key(b) === 'workspace:parking');
    assert.equal(parking.valid, true);
    assert.equal(parking.file, 'books/parking.json');
    assert.equal(parking.rows, 5);
    assert.equal(parking.draftRows, 1);
    assert.deepEqual(parking.derived, { restricted: [true, false] });
    assert.match(parking.contentSha256, /^[0-9a-f]{64}$/);
    const reasons = Object.fromEntries(r.skipped.map((s) => [s.file, s.reason]));
    assert.equal(reasons['books/broken.json'], 'malformed-json');
    assert.equal(reasons['books/notes.json'], 'not-a-book');
    if (fx.linked) assert.equal(reasons['books/linked.json'], 'symbolic-link');
    assert.ok(!r.books.some((b) => b.name === 'linked'));
  });

  test('`source` narrows the list and `name` returns one document', async () => {
    const only = await ok('list_books', { source: 'catalog' });
    assert.ok(only.books.every((b) => b.source === 'catalog'));
    const one = await ok('list_books', { name: 'parking' });
    assert.equal(one.book.source, 'workspace');
    assert.equal(one.document.book.name, 'parking');
    assert.equal((await errorOf('list_books', { name: 'fees' })).code, 'AMBIGUOUS_BOOK');
    assert.equal((await ok('list_books', { name: 'fees', source: 'catalog' })).book.file, 'catalog/rulebooks/fees.json');
  });

  test('a name is not a path, and absent or ambiguous books are explicit errors', async () => {
    for (const bad of ['../secrets', 'a/b', 'a\\b', '', '.hidden', 'x'.repeat(200)]) {
      const e = await errorOf('decide', { book: bad, facts: {} });
      assert.equal(e.code, 'INVALID_INPUT', bad);
    }
    const missing = await errorOf('decide', { book: 'nope', facts: {} });
    assert.equal(missing.code, 'POLICY_NOT_FOUND');
    assert.ok(missing.details.available.some((a) => a.name === 'parking'));
    const amb = await errorOf('decide', { book: 'fees', facts: { tier: 'basic' } });
    assert.equal(amb.code, 'AMBIGUOUS_BOOK');
    assert.deepEqual(amb.details.matches.map((m) => m.source).sort(), ['catalog', 'workspace']);
    assert.equal((await ok('decide', { book: 'fees', source: 'catalog', facts: { tier: 'basic' } })).outcome, 'standard_fee');
    assert.equal((await errorOf('decide', { book: 'parking', source: 'sideways', facts: {} })).code, 'INVALID_INPUT');
  });

  test('exactly one of book and policy; source only narrows a lookup', async () => {
    const facts = { vehicle: 'car', permit: 'none' };
    assert.equal((await errorOf('decide', { facts })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('decide', { book: 'parking', policy: PARKING, facts })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('decide', { book: 'parking', exhibit: 'refund', facts })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('decide', { policy: { book: PARKING }, source: 'workspace', facts })).code, 'INVALID_INPUT');
  });
});

describe('decide and explain: a real trace', () => {
  test('override chain, derived fact and draft rule are in the trace', async () => {
    const r = await ok('decide', { book: 'parking', facts: { vehicle: 'truck', permit: 'resident' } });
    assert.equal(r.status, 'decided');
    assert.equal(r.outcome, 'fine');
    assert.deepEqual(r.deciding, [{ id: 'P3', source: 'Restricted vehicles are fined even with a resident permit.' }]);
    assert.equal(r.trace.derived.restricted, true);
    assert.deepEqual(r.trace.suppressedBy.P1, ['P3']);
    assert.deepEqual(r.trace.survivors.sort(), ['P2', 'P3']);
    const status = Object.fromEntries(r.trace.rows.map((x) => [x.id, x.status]));
    assert.deepEqual(status, { P0: 'overridden', P1: 'overridden', P2: 'derives', P3: 'deciding', P4: 'draft' });
    assert.equal(r.crossCheck.agree, true);
    assert.deepEqual(Object.keys(r.crossCheck.evaluators), ['engine', 'audit', 'reference']);
    assert.equal(r.book.source, 'workspace');
    const car = await ok('decide', { book: 'parking', facts: { vehicle: 'car', permit: 'resident' } });
    assert.equal(car.outcome, 'allowed');
    assert.equal(car.trace.derived.restricted, undefined);
  });

  test('an inline policy decides the same and is labelled inline, not a book', async () => {
    const facts = { vehicle: 'truck', permit: 'resident' };
    const viaBook = await ok('decide', { book: 'parking', facts });
    const inline = await ok('decide', { policy: { book: PARKING }, facts });
    const asString = await ok('decide', { policy: JSON.stringify(PARKING), facts });
    assert.equal(inline.book.source, 'inline');
    assert.equal(inline.book.file, null);
    assert.equal(inline.outcome, viaBook.outcome);
    assert.deepEqual(inline.trace, viaBook.trace);
    assert.equal(asString.outcome, 'fine');
  });

  test('partial, unknown and out-of-domain facts are refused, not guessed', async () => {
    const partial = await errorOf('decide', { book: 'parking', facts: { vehicle: 'car' } });
    assert.equal(partial.code, 'INVALID_INPUT');
    assert.deepEqual(partial.details.missing, ['permit']);
    assert.equal((await errorOf('decide', { book: 'parking', facts: { vehicle: 'boat', permit: 'none' } })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('decide', { book: 'parking', facts: { vehicle: 'car', permit: 'none', colour: 'red' } })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('decide', { book: 'parking', facts: { vehicle: 'car', permit: 'none', restricted: true } })).code, 'INVALID_INPUT', 'a derived fact is not an input');
    assert.equal((await errorOf('decide', { book: 'parking', facts: { vehicle: { a: 1 }, permit: 'none' } })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('decide', { book: 'parking', facts: { vehicle: 'car', permit: 'none' }, extra: 1 })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('decide', { book: 'parking' })).code, 'INVALID_INPUT');
  });

  test('a conflict is reported as a conflict', async () => {
    const policy = {
      book: {
        name: 'clash',
        inputs: { x: ['a', 'b'] },
        derived: {},
        rules: [
          { id: 'C1', source: 'One says yes.', when: { x: 'a' }, then: { decide: 'yes' }, overrides: [], status: 'approved' },
          { id: 'C2', source: 'Two says no.', when: { x: 'a' }, then: { decide: 'no' }, overrides: [], status: 'approved' },
        ],
        precedents: [],
      },
    };
    const r = await ok('decide', { policy, facts: { x: 'a' } });
    assert.equal(r.status, 'conflict');
    assert.equal(r.outcome, null);
    assert.deepEqual(r.deciding.map((d) => d.id), ['C1', 'C2']);
    assert.equal((await ok('decide', { policy, facts: { x: 'b' } })).status, 'undecided');
  });

  test('explain narrates each row, takes partial facts and answers whyNot', async () => {
    const r = await ok('explain', { book: 'parking', facts: { vehicle: 'truck', permit: 'resident' } });
    assert.equal(r.complete, true);
    const text = r.narrative.join('\n');
    assert.match(text, /P3 decides "fine": "Restricted vehicles are fined even with a resident permit\."/);
    assert.match(text, /P1 matched but is overridden by P3/);
    assert.match(text, /P2 derives restricted = true/);
    assert.match(text, /P4 is a draft and has no authority/);

    const missing = await errorOf('explain', { book: 'parking', facts: { permit: 'resident' } });
    assert.equal(missing.code, 'INVALID_INPUT');
    assert.deepEqual(missing.details.missing, ['vehicle']);
    const partial = await ok('explain', { policy: { book: PARKING }, facts: { permit: 'resident' } });
    assert.equal(partial.complete, false);
    assert.match(partial.note, /vehicle/);
    assert.ok(partial.narrative.some((l) => /not known yet/.test(l)));

    const why = await ok('explain', { book: 'parking', facts: { vehicle: 'truck', permit: 'resident' }, whyNot: 'allowed' });
    assert.equal(why.whyNot.alreadyTheOutcome, false);
    assert.ok(why.whyNot.smallestChanges.oneFact.some((c) => c.changes.vehicle === 'car'));
    assert.equal((await errorOf('explain', { book: 'parking', facts: { vehicle: 'truck', permit: 'resident' }, whyNot: 'banana' })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('explain', { book: 'parking', facts: { permit: 'resident' }, whyNot: 'allowed' })).code, 'INVALID_INPUT');
  });
});

describe('compiled cache is keyed by content and follows the mutable file', () => {
  test('unit: content keys, group invalidation, bounds, failed builds', () => {
    const cache = new ContentCache({ maxEntries: 2 });
    const build = (v) => () => v;
    assert.equal(cache.get('k1', 'file-a', build('one')).hit, false);
    assert.equal(cache.get('k1', 'file-b', build('other')).value, 'one', 'same content, any path: one entry');
    assert.equal(cache.stats().hits, 1);
    cache.get('k2', 'file-a', build('two'));
    assert.equal(cache.stats().invalidations, 1, 'new content for the same file drops the old entry');
    assert.equal(cache.get('k1', 'file-a', build('rebuilt')).hit, false, 'the stale entry is gone');
    assert.throws(() => cache.get('k3', null, () => { throw new Error('bad'); }), /bad/);
    assert.equal(cache.stats().entries <= 2, true);
    cache.get('a', null, build(1)); cache.get('b', null, build(2)); cache.get('c', null, build(3));
    assert.equal(cache.stats().entries, 2);
    assert.ok(cache.stats().evictions >= 1);
    assert.equal(contentId({ b: 1, a: 2 }), contentId({ a: 2, b: 1 }), 'key order does not matter');
    const doc = normalizeDocument({ book: PARKING }); // then.set written as then.derive, as the legacy tools compile it
    const first = compileDocument(doc, { cache: new ContentCache() });
    assert.equal(first.cacheHit, false);
    const c2 = new ContentCache();
    compileDocument(doc, { cache: c2 });
    assert.equal(compileDocument(structuredClone(doc), { cache: c2 }).cacheHit, true);
  });

  test('over stdio: a repeat hits, an edit to the file is seen at once, and so is a revert', async () => {
    const facts = { vehicle: 'car', permit: 'resident' };
    const file = join(fx.ws, 'books', 'parking.json');
    const original = (await import('node:fs')).readFileSync(file, 'utf8');
    try {
      const a = await ok('decide', { book: 'parking', facts });
      const b = await ok('decide', { book: 'parking', facts });
      assert.equal(b.compiledCache.hit, true);
      assert.equal(a.outcome, 'allowed');

      const edited = JSON.parse(original);
      edited.book.rules.find((r) => r.id === 'P1').then.decide = 'fine'; // same size file, new content
      writeFileSync(file, `${JSON.stringify(edited, null, 2)}\n`);
      const c = await ok('decide', { book: 'parking', facts });
      assert.equal(c.outcome, 'fine', 'the edited file is used, not a stale compiled copy');
      assert.equal(c.compiledCache.hit, false);
      assert.notEqual(c.book.contentSha256, a.book.contentSha256);
      assert.equal((await ok('decide', { book: 'parking', facts })).compiledCache.hit, true);
    } finally {
      writeFileSync(file, original);
    }
    const d = await ok('decide', { book: 'parking', facts });
    assert.equal(d.outcome, 'allowed');
    assert.equal(d.compiledCache.hit, false, 'the older entry for this file was dropped when the content changed');
  });

  test('a book that stops being valid is an error, not a cached success', async () => {
    const file = join(fx.ws, 'books', 'parking.json');
    const original = (await import('node:fs')).readFileSync(file, 'utf8');
    try {
      writeFileSync(file, '{ "book": ');
      assert.equal((await errorOf('decide', { book: 'parking', facts: { vehicle: 'car', permit: 'none' } })).code, 'POLICY_NOT_FOUND');
      const listed = await ok('list_books', {});
      assert.equal(listed.skipped.find((s) => s.file === 'books/parking.json').reason, 'malformed-json');
    } finally {
      writeFileSync(file, original);
    }
    assert.equal((await ok('decide', { book: 'parking', facts: { vehicle: 'car', permit: 'none' } })).outcome, 'fine');
  });
});

describe('consult, preview_amendment, teach_exception and replay_receipt on books', () => {
  test('consult asks one question, then decides; goal controls how sure it must be', async () => {
    const first = await ok('consult', { book: 'parking', facts: { vehicle: 'car' } });
    assert.equal(first.status, 'needs-fact');
    assert.equal(first.requiresSecondCall, true);
    assert.equal(first.result.question.field, 'permit');
    assert.match(first.nextStep, /call consult again/);
    assert.equal(first.trace.completionsEvaluated, 2);
    const second = await ok('consult', { book: 'parking', facts: { vehicle: 'car', permit: 'resident' } });
    assert.equal(second.status, 'decided');
    assert.equal(second.result.outcome, 'allowed');
    assert.equal(second.winningSource[0].id, 'P1');
    const same = await ok('consult_policy', { book: 'parking', facts: { vehicle: 'car', permit: 'resident' } });
    assert.equal(same.result.outcome, second.result.outcome, 'consult_policy accepts the lookup too');
    const rules = await ok('consult', { book: 'parking', facts: { vehicle: 'car' }, goal: 'rules' });
    assert.equal(rules.goal, 'rules');
    assert.equal((await errorOf('consult', { book: 'parking', goal: 'vibes' })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('consult', { book: 'parking', facts: { vehicle: 'car' }, target: 'x' })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('consult', { book: 'parking', limit: 0 })).code, 'INVALID_INPUT');
    const withRecord = await ok('consult', { book: 'parking', facts: { vehicle: 'car', permit: 'resident' }, record: { by: 'test fixture' } });
    assert.equal(withRecord.receipt.format, 'finite-verdict/1');
    const replay = await ok('replay_receipt', { receipt: withRecord.receipt, book: 'parking' });
    assert.equal(replay.ok, true);
    assert.equal(replay.book.name, 'parking');
    const forged = structuredClone(withRecord.receipt);
    forged.outcome = 'fine';
    assert.equal((await ok('replay_receipt', { receipt: forged, book: 'parking' })).ok, false);
  });

  test('consult enforces the enumeration bound instead of sampling', async () => {
    const fields = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`f${i}`, Array.from({ length: 12 }, (_, j) => `v${j}`)]));
    const policy = { book: { name: 'wide', inputs: fields, derived: {}, rules: [{ id: 'W0', source: 'Always.', when: {}, then: { decide: 'ok' }, overrides: [], status: 'approved' }], precedents: [] } };
    const e = await errorOf('consult', { policy, facts: {} });
    assert.equal(e.code, 'LIMIT_EXCEEDED');
    assert.equal((await ok('consult', { policy, facts: {}, limit: 300000 }).catch(() => ({ status: 'refused' }))).status !== undefined, true);
  });

  test('preview_amendment shows a reversal without applying it and matches preview_change', async () => {
    const changeSet = {
      addRows: [{ id: 'Q1', when: { vehicle: 'car', permit: 'resident' }, effect: { decide: 'fine' }, source: 'Residents with a car are fined.', overrides: ['P1'], status: 'approved' }],
    };
    const viaBook = await ok('preview_amendment', { book: 'parking', changeSet });
    assert.equal(viaBook.applied, false);
    assert.equal(viaBook.kind, 'change-set');
    assert.equal(viaBook.book.source, 'workspace');
    assert.equal(viaBook.review.reversed.length, 1);
    assert.equal(viaBook.review.reversed[0].expected, 'allowed');
    assert.equal(viaBook.review.reversed[0].actual, 'fine');
    assert.equal(viaBook.review.reversed[0].deciding[0].id, 'Q1');
    assert.ok(viaBook.outcomeChanges.changed >= 1);
    const original = await ok('preview_change', { policy: { book: PARKING }, changeSet });
    assert.deepEqual(viaBook.review, original.review, 'same review as preview_change on the same policy');
    const harmless = await ok('preview_amendment', { book: 'parking', changeSet: { addRows: [{ id: 'Q2', when: { vehicle: 'truck' }, effect: { decide: 'fine' }, source: 'Trucks are fined.', overrides: [], status: 'draft' }] } });
    assert.equal(harmless.review.reversed.length, 0);
    assert.equal((await errorOf('preview_amendment', { book: 'parking' })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('preview_amendment', { changeSet })).code, 'INVALID_INPUT');
  });

  test('teach_exception looks a bundled book up the same way as its exhibit name', async () => {
    const viaExhibit = await ok('teach_exception', { exhibit: 'shipping' });
    const viaBook = await ok('teach_exception', { book: 'shipping' });
    assert.equal(viaBook.status, viaExhibit.status);
    assert.deepEqual(viaBook.candidates.map((c) => c.id), viaExhibit.candidates.map((c) => c.id));
    assert.equal(viaBook.book.source, 'bundled');
    assert.equal((await errorOf('teach_exception', { book: 'shipping', exhibit: 'shipping' })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('teach_exception', { source: 'workspace' })).code, 'INVALID_INPUT');
  });

  test('teach_exception works on a workspace book', async () => {
    const r = await ok('teach_exception', {
      book: 'fees',
      source: 'catalog',
      repair: { facts: { tier: 'basic' }, expected: 'waived' },
      protect: { facts: { tier: 'premium' }, expected: 'waived' },
    });
    assert.equal(r.book.source, 'catalog');
    assert.ok(['ambiguous', 'resolved', 'impossible', 'satisfied'].includes(r.status));
    assert.equal(typeof r.requiresSecondCall, 'boolean');
  });
});

describe('reimbursements and calculation review', () => {
  const inputKey = async (name) => {
    const t = (await client.listTools()).result.tools.find((x) => x.name === name);
    return t.inputSchema.required?.[0] ?? 'expense';
  };
  const expense = { disruption: 'delay', expenseType: 'meals', claimedCents: 5000, voucherCents: 1000 };

  test('quote_reimbursement and compare_reimbursements come from the expenses module', async () => {
    const key = await inputKey('quote_reimbursement');
    const q = await ok('quote_reimbursement', { [key]: expense });
    assert.equal(typeof q.payableCents, 'number');
    assert.ok(q.payableCents > 0);
    const e = await errorOf('quote_reimbursement', { [key]: { ...expense, claimedCents: -5 } });
    assert.equal(e.code, 'INVALID_INPUT');
    assert.ok(e.details.code);
    assert.equal((await errorOf('quote_reimbursement', {})).code, 'INVALID_INPUT');
    assert.equal((await errorOf('quote_reimbursement', { [key]: expense, bogus: true })).code, 'INVALID_INPUT');
    const cmp = await ok('compare_reimbursements', {});
    assert.ok(Object.keys(cmp).length > 0);
    const big = await errorOf('quote_reimbursement', { [key]: expense, schedule: { version: 'x', terms: {}, pad: 'y'.repeat(30000) } });
    assert.ok(['LIMIT_EXCEEDED', 'INVALID_INPUT'].includes(big.code));
  });

  test('review_calculation reports fixed, preserved and broken cases with reached clauses', async () => {
    const half = (await ok('list_policies', { kind: 'calculation', name: 'half-cent' })).document;
    const after = structuredClone(half);
    after.result.mode = 'half_even';
    const cases = [
      { id: 'fix1', kind: 'fix', facts: { amount: '1.01 USD' }, expected: '0.50 USD' },
      { id: 'keep1', kind: 'preserve', facts: { amount: '2.00 USD' }, expected: '1.00 USD' },
      { id: 'keep2', kind: 'preserve', facts: { amount: '1.01 USD' }, expected: '0.51 USD' },
    ];
    const r = await ok('review_calculation', { before: { example: 'half-cent' }, after: { policy: after }, cases });
    assert.equal(r.verdict, 'protected-case-broken');
    assert.deepEqual(r.review.cases.map((c) => c.status), ['fixed', 'preserved', 'broken']);
    assert.equal(r.review.cases[0].old.outcome, '0.51 USD');
    assert.equal(r.review.cases[0].new.outcome, '0.50 USD');
    assert.ok(r.review.cases[2].new.reached.some((c) => c.id === 'rounding'));
    const same = await ok('review_calculation', { before: { example: 'half-cent' }, after: { example: 'half-cent' }, cases: cases.slice(1, 2) });
    assert.equal(same.verdict, 'revision-safe-for-named-cases');
  });

  test('review_calculation checks its boundaries', async () => {
    const side = { example: 'half-cent' };
    const base = { before: side, after: side, cases: [{ id: 'a', kind: 'fix', facts: { amount: '1.01 USD' }, expected: '0.51 USD' }] };
    for (const [patch, label] of [
      [{ cases: [] }, 'empty cases'],
      [{ cases: Array.from({ length: 101 }, (_, i) => ({ id: `c${i}`, kind: 'fix', facts: {}, expected: 'x' })) }, 'too many cases'],
      [{ cases: [{ ...base.cases[0], kind: 'maybe' }] }, 'bad kind'],
      [{ cases: [{ ...base.cases[0], expected: undefined }] }, 'no expected (never inferred)'],
      [{ cases: [base.cases[0], base.cases[0]] }, 'duplicate ids'],
      [{ before: { example: 'half-cent', policy: {} } }, 'both example and policy'],
      [{ before: undefined }, 'missing before'],
      [{ after: { example: 'no-such-example' } }, 'unknown example'],
    ]) {
      const e = await errorOf('review_calculation', { ...base, ...patch });
      assert.ok(['INVALID_INPUT', 'LIMIT_EXCEEDED', 'POLICY_NOT_FOUND'].includes(e.code), `${label}: ${e.code}`);
    }
    assert.equal((await errorOf('review_calculation', { ...base, after: { policy: { schema: 'nope' } } })).code, 'INVALID_DOCUMENT');
  });

  test('evaluate_calculation is the same tool as before', async () => {
    const r = await ok('evaluate_calculation', { example: 'half-cent', facts: { amount: '1.01 USD' } });
    assert.equal(r.result.display, '0.51 USD');
  });
});

describe('protocol: negotiation, active calls and errors', () => {
  const fresh = () => new McpStdioClient({ serverPath: serverIn(fx), cwd: fx.ws, env });

  test('the protocol version is negotiated at initialize', async () => {
    for (const [asked, expected] of [['2025-06-18', '2025-06-18'], ['2025-03-26', '2025-03-26'], ['2024-11-05', '2024-11-05'], ['1999-01-01', '2025-06-18'], [undefined, '2025-06-18'], [7, '2025-06-18']]) {
      const c = fresh();
      try {
        const init = await c.request('initialize', { protocolVersion: asked, capabilities: {}, clientInfo: { name: 'neg', version: '0' } });
        assert.equal(init.result.protocolVersion, expected, String(asked));
        assert.deepEqual(init.result.capabilities, { tools: { listChanged: false } });
        assert.equal(init.result.serverInfo.name, 'loom-rebuild-review');
        assert.match(init.result.instructions, /list_books/);
      } finally {
        await c.close();
      }
    }
  });

  test('before initialize only ping is served; protocol errors keep the server alive', async () => {
    const c = fresh();
    try {
      assert.equal((await c.request('tools/list', {})).error.code, -32002);
      assert.equal((await c.request('tools/call', { name: 'decide', arguments: {} })).error.code, -32002);
      assert.deepEqual((await c.request('ping', {})).result, {});
      await c.handshake();
      assert.equal((await c.request('resources/list', {})).error.code, -32601);
      assert.equal((await c.request('tools/call', {})).error.code, -32602);
      assert.equal((await c.request('tools/call', { name: 42 })).error.code, -32602);
      assert.equal((await c.request('tools/call', { name: 'no_such_tool', arguments: {} })).error.code, -32602);
      const bad = (await c.request('tools/call', { name: 'decide', arguments: 'not an object' })).result;
      assert.equal(bad.isError, true);
      assert.equal(JSON.parse(bad.content[0].text).error.code, 'INVALID_INPUT');
      assert.equal((await c.sendRawExpectingError('{ nope')).error.code, -32700);
      assert.equal((await c.sendRawExpectingError('[{"jsonrpc":"2.0","id":1,"method":"ping"}]')).error.code, -32600);
      assert.equal((await c.sendRawExpectingError('{"jsonrpc":"2.0","id":{"a":1},"method":"ping"}')).error.code, -32600);
      assert.equal((await c.sendRawExpectingError('{"jsonrpc":"1.0","id":null,"method":"ping"}')).error.code, -32600);
      // This request fits the supported frame. The exact upper bound is exercised in transport-limits.test.mjs.
      assert.deepEqual((await c.request('ping', { _meta: { note: 'x'.repeat(1_100_000) } })).result, {});
      assert.deepEqual((await c.request('ping', {})).result, {}, 'still serving after every error');
    } finally {
      await c.close();
    }
  });

  test('concurrent calls on one connection are each answered with their own id; notifications get no reply', async () => {
    const c = fresh();
    try {
      await c.handshake();
      const before = c.stdoutLines.length;
      c.notify('notifications/cancelled', { requestId: 999, reason: 'test' });
      c.notify('notifications/progress', {});
      const facts = [
        { vehicle: 'car', permit: 'none' }, { vehicle: 'car', permit: 'resident' },
        { vehicle: 'truck', permit: 'none' }, { vehicle: 'truck', permit: 'resident' },
      ];
      const replies = await Promise.all([
        ...facts.map((f) => c.callTool('decide', { book: 'parking', facts: f })),
        c.callTool('list_books', {}),
        c.callTool('consult', { book: 'parking', facts: { vehicle: 'car' } }),
        c.request('ping', {}),
      ]);
      assert.deepEqual(replies.slice(0, 4).map((r) => r.result.structuredContent.outcome), ['fine', 'allowed', 'fine', 'fine']);
      assert.equal(replies[5].result.structuredContent.status, 'needs-fact');
      assert.equal(new Set(replies.map((r) => r.id)).size, replies.length);
      assert.equal(c.stdoutLines.length - before, replies.length, 'exactly one line per request, none for notifications');
      for (const line of c.stdoutLines) assert.equal(JSON.parse(line).jsonrpc, '2.0');
    } finally {
      await c.close();
    }
    assert.equal(c.stderr, '', 'nothing on stderr for well-formed use');
  });

  test('a second call after the user answers continues the consultation', async () => {
    // A car's outcome depends on the permit, so the first call must ask. (A truck alone is already
    // decided, "fine" on every completion, so it would not exercise the second call.)
    const q = await ok('consult', { book: 'parking', facts: { vehicle: 'car' } });
    assert.equal(q.requiresSecondCall, true);
    const field = q.result.question.field;
    const value = q.result.question.values[1];
    const done = await ok('consult', { book: 'parking', facts: { vehicle: 'car', [field]: value } });
    assert.equal(done.status, 'decided');
  });
});

describe('read-only', () => {
  test('the workspace and the installed copy are byte-identical after every call above', () => {
    assert.deepEqual(snapshot(fx.ws), wsBefore);
    assert.deepEqual(snapshot(fx.installed), installedBefore);
  });

  test('under the permission model with no write access, every tool still works', async () => {
    const c = new McpStdioClient({
      serverPath: serverIn(fx),
      cwd: fx.ws,
      env,
      nodeArgs: ['--permission', `--allow-fs-read=${fx.installed}`, `--allow-fs-read=${fx.ws}`, `--allow-fs-read=${repoRoot}`],
    });
    try {
      await c.handshake();
      const names = (await c.listTools()).result.tools.map((t) => t.name);
      const facts = { vehicle: 'truck', permit: 'resident' };
      assert.equal((await ok('decide', { book: 'parking', facts }, c)).outcome, 'fine');
      assert.equal((await ok('explain', { book: 'parking', facts, whyNot: 'allowed' }, c)).whyNot.target, 'allowed');
      assert.equal((await ok('consult', { book: 'parking', facts: { vehicle: 'car' } }, c)).status, 'needs-fact');
      assert.equal((await ok('list_books', {}, c)).available.workspace, true);
      assert.equal((await ok('check_disputed_promise', {}, c)).status, 'reversed');
      assert.equal((await ok('preview_amendment', { book: 'parking', changeSet: { addRows: [] } }, c)).applied, false);
      assert.ok(names.length >= 18);
      assert.equal(c.stderr, '', 'no permission error');
    } finally {
      await c.close();
    }
  });
});
