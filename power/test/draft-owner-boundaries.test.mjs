// Owner boundaries of the draft server's legacy `{ name, json }` save_draft form, driven over real stdio JSON-RPC.
// For every refusal the saved draft AND the approved (live) book are hashed before and after: both stay byte-identical.
// On success rulebooks/drafts/<name>.json is the raw, complete rule book itself, which a later valid draft may replace.
// Each test has its own scratch workspace under the inherited temporary area.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { McpStdioClient } from '../scripts/mcp-client.mjs';
import {
  DRAFT_SERVER, R1, R2, checked, makeWorkspace, pretty, shippingBook, snapshot, sourceOf, writeFiles,
} from './draft-hook-fixtures.mjs';

const BOOK = 'parcel-credit';
const D1 = { ...R1, status: 'draft' };
const D2 = { ...R2, status: 'draft' }; // overrides R1, exactly as the approved R2 does
const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

function approvedWorkspace() {
  const w = makeWorkspace();
  writeFiles(w.ws, {
    [`rulebooks/${BOOK}.json`]: pretty(checked(shippingBook([R1, R2], BOOK))),
    [`policies/${BOOK}.md`]: sourceOf([R1, R2]),
  });
  w.live = join(w.ws, 'rulebooks', `${BOOK}.json`);
  w.draft = join(w.ws, 'rulebooks', 'drafts', `${BOOK}.json`);
  return w;
}
async function open(w) {
  const client = new McpStdioClient({ serverPath: DRAFT_SERVER, cwd: w.ws, env: w.env });
  await client.handshake();
  return client;
}
const errorOf = (call) => {
  assert.equal(call.result.isError, true, JSON.stringify(call.result));
  return JSON.parse(call.result.content[0].text).error;
};
const hashOf = (file) => (existsSync(file) ? sha(readFileSync(file, 'utf8')) : null);
const save = (client, name, json) => client.callTool('save_draft', { name, json });
async function withServer(fn) {
  const w = approvedWorkspace();
  const client = await open(w);
  try { await fn(w, client); } finally { await client.close(); w.cleanup(); }
}

test('an ordinary all-draft candidate is saved as the raw rule book with its original top-level fields', () => withServer(async (w, client) => {
  const book = shippingBook([D1, D2], BOOK);
  const call = await save(client, BOOK, book);
  assert.equal(call.result.isError, false, JSON.stringify(call.result));
  const out = call.result.structuredContent;
  assert.equal(out.file, `rulebooks/drafts/${BOOK}.json`);
  const text = readFileSync(w.draft, 'utf8');
  assert.equal(out.sha256, sha(text));
  assert.deepEqual(JSON.parse(text), book);
  assert.deepEqual(Object.keys(JSON.parse(text)), ['name', 'inputs', 'derived', 'rules', 'precedents']);
  // Ordinary growth is allowed: a new draft rule that adds no override and changes no input or derived value.
  const grown = shippingBook([D1, D2, { id: 'R3', source: 'Express is credited.', when: { service: 'express' }, then: { decide: 'credit' }, overrides: [], status: 'draft' }], BOOK);
  assert.equal((await save(client, BOOK, grown)).result.isError, false);
  assert.deepEqual(JSON.parse(readFileSync(w.draft, 'utf8')), grown);
}));

test('three disallowed proposals are rejected and leave both the draft and the approved book byte-identical', () => withServer(async (w, client) => {
  assert.equal((await save(client, BOOK, shippingBook([D1, D2], BOOK))).result.isError, false);
  const before = { draft: hashOf(w.draft), live: hashOf(w.live), all: snapshot(w.ws) };
  assert.ok(before.draft && before.live);

  const changedDomain = shippingBook([D1, D2], BOOK);
  changedDomain.inputs.zone = ['local', 'remote', 'island'];
  const removedInput = shippingBook([D1, D2], BOOK);
  delete removedInput.inputs.service;
  const addedInput = shippingBook([D1, D2], BOOK);
  addedInput.inputs.gift = [false, true];
  addedInput.precedents[0].facts.gift = false; // the precedent must still name a value for every input, so the book compiles
  const reorderedDomain = shippingBook([D1, D2], BOOK);
  reorderedDomain.inputs.zone = ['remote', 'local'];
  const newPrecedence = shippingBook([D1, D2, { id: 'R3', source: 'Local deliveries are not credited.', when: { zone: 'local' }, then: { decide: 'none' }, overrides: ['R2'], status: 'draft' }], BOOK);
  // R2 already overrides R1, but a new rule R3 does not: the precedence is checked on the same rule, not on the book.
  const otherRuleOverride = shippingBook([D1, D2, { id: 'R3', source: 'Local deliveries are not credited.', when: { zone: 'local' }, then: { decide: 'none' }, overrides: ['R1'], status: 'draft' }], BOOK);
  const nameMismatch = shippingBook([D1, D2], 'other-name');
  const approvedRule = shippingBook([D1, R2], BOOK);
  const cases = [
    [changedDomain, 'INVALID_INPUT', /the inputs or derived values differ from the checked book "parcel-credit"/],
    [removedInput, 'INVALID_DOCUMENT', /service/], // the precedent still uses `service`: the compiler refuses the whole book first
    [addedInput, 'INVALID_INPUT', /the inputs or derived values differ from the checked book "parcel-credit"/],
    [reorderedDomain, 'INVALID_INPUT', /the inputs or derived values differ from the checked book "parcel-credit"/],
    [newPrecedence, 'INVALID_INPUT', /rule "R3" would newly override "R2"/],
    [otherRuleOverride, 'INVALID_INPUT', /rule "R3" would newly override "R1"/],
    [nameMismatch, 'INVALID_INPUT', /named "other-name" but the draft is saved as "parcel-credit"/],
    [approvedRule, 'INVALID_INPUT', /rule "R2" has status "approved"; this form saves draft rules only/],
  ];
  for (const [json, code, message] of cases) {
    const err = errorOf(await save(client, BOOK, json));
    assert.equal(err.code, code, message.source);
    assert.match(err.message, message);
    assert.equal(hashOf(w.draft), before.draft, message.source);
    assert.equal(hashOf(w.live), before.live, message.source);
    assert.deepEqual(snapshot(w.ws), before.all, message.source);
  }
}));

test('a checked { sha256, book } submission is held to the same boundaries', () => withServer(async (w, client) => {
  const bad = shippingBook([D1, D2], BOOK);
  bad.inputs.delivery = ['late'];
  const before = snapshot(w.ws);
  errorOf(await save(client, BOOK, checked(bad)));
  errorOf(await save(client, BOOK, JSON.stringify(checked(bad)))); // a JSON string is read the same way
  assert.deepEqual(snapshot(w.ws), before);
  assert.equal(existsSync(join(w.ws, 'rulebooks', 'drafts')), false, 'a refused first save creates nothing');
}));

test('a genuine raw draft at the path is replaced by a valid later draft, and so is an earlier loom envelope', () => withServer(async (w, client) => {
  mkdirSync(join(w.ws, 'rulebooks', 'drafts'), { recursive: true });
  const raw = shippingBook([D1], BOOK);
  writeFileSync(w.draft, pretty(raw));
  const later = shippingBook([D1, D2], BOOK);
  const first = await save(client, BOOK, later);
  assert.equal(first.result.isError, false, JSON.stringify(first.result));
  assert.deepEqual(JSON.parse(readFileSync(w.draft, 'utf8')), later);

  const envelope = { format: 'loom-draft/1', draft: true, name: BOOK, book: raw, approvals: [], notice: 'Draft only.' };
  writeFileSync(w.draft, pretty(envelope));
  const second = await save(client, BOOK, later);
  assert.equal(second.result.isError, false, JSON.stringify(second.result));
  assert.deepEqual(JSON.parse(readFileSync(w.draft, 'utf8')), later, 'the envelope is replaced by the raw book');
  assert.equal(second.result.structuredContent.sha256, hashOf(w.draft));
}));

test('an existing file that is not a draft (approved book, foreign, corrupt, array) is refused and left as it is', () => withServer(async (w, client) => {
  mkdirSync(join(w.ws, 'rulebooks', 'drafts'), { recursive: true });
  const existing = {
    approved: pretty(shippingBook([R1, R2], BOOK)),
    mixed: pretty(shippingBook([D1, R2], BOOK)),
    checked: pretty(checked(shippingBook([D1], BOOK))),
    foreign: '{"hello": "world"}\n',
    corrupt: '{"name": "parcel-credit", "rules": [',
    array: '[]\n',
    envelopeLookalike: pretty({ format: 'someone-else/1', book: shippingBook([D1], BOOK) }),
  };
  for (const [label, text] of Object.entries(existing)) {
    writeFileSync(w.draft, text);
    const before = { draft: hashOf(w.draft), live: hashOf(w.live), all: snapshot(w.ws) };
    const err = errorOf(await save(client, BOOK, shippingBook([D1, D2], BOOK)));
    assert.equal(err.code, 'NOT_A_DRAFT', label);
    assert.equal(hashOf(w.draft), before.draft, label);
    assert.equal(hashOf(w.live), before.live, label);
    assert.deepEqual(snapshot(w.ws), before.all, label);
  }
}));

test('a draft is refused when no checked book of that name exists, and when the submitted book does not compile', () => withServer(async (w, client) => {
  const before = snapshot(w.ws);
  const fresh = shippingBook([D1], 'brand-new');
  const err = errorOf(await save(client, 'brand-new', fresh));
  assert.equal(err.code, 'POLICY_NOT_FOUND');
  assert.match(err.message, /no checked rule book named "brand-new"/);
  assert.deepEqual(snapshot(w.ws), before, 'nothing is written');
  assert.equal(existsSync(join(w.ws, 'rulebooks', 'drafts')), false, 'a refused save creates no folder');

  const broken = shippingBook([{ ...D1, when: { zone: 'mars' } }, D2], BOOK);
  errorOf(await save(client, BOOK, broken));
  assert.deepEqual(snapshot(w.ws), before, 'a book that does not compile is refused and nothing is written');
}));

test('the native form is separate: it still writes .runtime/drafts/<name>.draft.json from labeled text and records no approval', () => withServer(async (w, client) => {
  const liveBefore = hashOf(w.live);
  const call = await client.callTool('save_draft', { name: BOOK, base: BOOK, sourceText: sourceOf([{ ...R1, source: 'Late deliveries receive a small credit.' }, R2]) });
  assert.equal(call.result.isError, false, JSON.stringify(call.result));
  assert.equal(call.result.structuredContent.file, `.runtime/drafts/${BOOK}.draft.json`);
  const saved = JSON.parse(readFileSync(join(w.ws, '.runtime', 'drafts', `${BOOK}.draft.json`), 'utf8'));
  assert.equal(saved.format, 'loom-draft/1');
  assert.deepEqual(saved.approvals, []);
  assert.equal(saved.book.rules.find((r) => r.id === 'R1').status, 'draft');
  assert.deepEqual(saved.book.precedents, shippingBook([], BOOK).precedents, 'the owner expectations are copied unchanged');
  assert.equal(hashOf(w.live), liveBefore);
  assert.equal(existsSync(join(w.ws, 'rulebooks', 'drafts')), false);
}));
