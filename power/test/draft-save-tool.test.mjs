// Direct tests of the draft server's save_draft tool over real stdio JSON-RPC (power/server/draft-index.mjs), and
// of the read-only default server (power/server/index.mjs), which must never list a draft tool. Each test runs in its
// own scratch workspace. The legacy { name, json } form writes rulebooks/drafts/<name>.json and nothing else; the
// native form writes .runtime/drafts/<name>.draft.json. Neither approves a rule or edits the approved book.
//
// The workspace book is named "parcel-credit": "shipping" is also a bundled exhibit, and a lookup by that name
// would be ambiguous (AMBIGUOUS_BOOK) by design.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { McpStdioClient } from '../scripts/mcp-client.mjs';
import {
  DRAFT_SERVER, READ_SERVER, R1, R2, checked, makeWorkspace, pretty, shippingBook, snapshot, sourceOf, writeFiles,
} from './draft-hook-fixtures.mjs';

const BOOK = 'parcel-credit';
const DRAFT_R1 = { ...R1, status: 'draft' };

/** A workspace with the approved, checked book rulebooks/parcel-credit.json and its source policies/parcel-credit.md. */
function approvedWorkspace() {
  const w = makeWorkspace();
  writeFiles(w.ws, {
    [`rulebooks/${BOOK}.json`]: pretty(checked(shippingBook([R1, R2], BOOK))),
    [`policies/${BOOK}.md`]: sourceOf([R1, R2]),
  });
  return w;
}

async function open(serverPath, w) {
  const client = new McpStdioClient({ serverPath, cwd: w.ws, env: w.env });
  await client.handshake();
  return client;
}

/** The error object of a failed tool call (isError true), or fail the test. */
function errorOf(call) {
  assert.equal(call.result.isError, true, JSON.stringify(call.result));
  return JSON.parse(call.result.content[0].text).error;
}

test('the read-only default server lists no draft tool, and the draft server lists save_draft', async () => {
  const w = approvedWorkspace();
  const read = await open(READ_SERVER, w);
  const draft = await open(DRAFT_SERVER, w);
  try {
    const readNames = (await read.listTools()).result.tools.map((t) => t.name);
    assert.ok(readNames.length > 0);
    assert.deepEqual(readNames.filter((n) => /draft/i.test(n)), [], 'no draft tool on the read-only server');

    const draftTools = (await draft.listTools()).result.tools;
    const save = draftTools.find((t) => t.name === 'save_draft');
    assert.ok(save, 'save_draft is on the draft server');
    assert.equal(save.annotations.readOnlyHint, false);
    assert.ok(save.inputSchema.properties.json, 'the legacy json argument is in the schema');
  } finally {
    await read.close();
    await draft.close();
    w.cleanup();
  }
});

test('legacy { name, json } with draft rules writes only rulebooks/drafts/<name>.json and leaves the approved book alone', async () => {
  const w = approvedWorkspace();
  const client = await open(DRAFT_SERVER, w);
  try {
    const before = snapshot(w.ws);
    const call = await client.callTool('save_draft', { name: BOOK, json: shippingBook([DRAFT_R1], BOOK) });
    assert.equal(call.result.isError, false, JSON.stringify(call.result));
    const out = call.result.structuredContent;
    assert.equal(out.written, true);
    assert.equal(out.file, `rulebooks/drafts/${BOOK}.json`);
    assert.match(out.sha256, /^[0-9a-f]{64}$/);
    assert.equal(call.result.content[0].text, `Saved rulebooks/drafts/${BOOK}.json for review.`);

    const after = snapshot(w.ws);
    const added = Object.keys(after).filter((k) => !(k in before));
    const removed = Object.keys(before).filter((k) => !(k in after));
    const changed = Object.keys(before).filter((k) => k in after && before[k] !== after[k]);
    assert.deepEqual(added.sort(), ['rulebooks/drafts', `rulebooks/drafts/${BOOK}.json`]);
    assert.deepEqual(removed, []);
    assert.deepEqual(changed, [], `no existing file changes, including rulebooks/${BOOK}.json`);

    // The file is the raw, complete rule book itself, not an envelope.
    const saved = JSON.parse(readFileSync(join(w.ws, 'rulebooks', 'drafts', `${BOOK}.json`), 'utf8'));
    assert.deepEqual(saved, shippingBook([DRAFT_R1], BOOK));
    assert.deepEqual(Object.keys(saved), ['name', 'inputs', 'derived', 'rules', 'precedents']);
    assert.equal(saved.format, undefined);
  } finally {
    await client.close();
    w.cleanup();
  }
});

test('legacy form refuses a rule that is not a draft: nothing is written', async () => {
  const w = approvedWorkspace();
  const client = await open(DRAFT_SERVER, w);
  try {
    const before = snapshot(w.ws);
    const call = await client.callTool('save_draft', { name: BOOK, json: shippingBook([R1], BOOK) }); // R1 is approved
    const err = errorOf(call);
    assert.equal(err.code, 'INVALID_INPUT');
    assert.match(err.message, /rule "R1" has status "approved"; this form saves draft rules only/);
    assert.deepEqual(snapshot(w.ws), before);
  } finally {
    await client.close();
    w.cleanup();
  }
});

test('legacy form also accepts the checked { sha256, book } shape', async () => {
  const w = approvedWorkspace();
  const client = await open(DRAFT_SERVER, w);
  try {
    const call = await client.callTool('save_draft', { name: BOOK, json: checked(shippingBook([DRAFT_R1], BOOK)) });
    assert.equal(call.result.isError, false, JSON.stringify(call.result));
    assert.equal(call.result.structuredContent.file, `rulebooks/drafts/${BOOK}.json`);
    const saved = JSON.parse(readFileSync(join(w.ws, 'rulebooks', 'drafts', `${BOOK}.json`), 'utf8'));
    assert.deepEqual(saved, shippingBook([DRAFT_R1], BOOK), 'the checked wrapper is removed: the raw book is saved');
  } finally {
    await client.close();
    w.cleanup();
  }
});

test('legacy form rejects mixed native arguments, a missing name and a path-like name', async () => {
  const w = approvedWorkspace();
  const client = await open(DRAFT_SERVER, w);
  try {
    const before = snapshot(w.ws);
    const mixed = errorOf(await client.callTool('save_draft', { name: BOOK, json: shippingBook([DRAFT_R1], BOOK), sourceText: sourceOf([R1]) }));
    assert.equal(mixed.code, 'INVALID_INPUT');
    assert.match(mixed.message, /unknown argument\(s\): sourceText/);

    const noName = errorOf(await client.callTool('save_draft', { json: shippingBook([DRAFT_R1], BOOK) }));
    assert.equal(noName.code, 'INVALID_INPUT');

    const pathLike = errorOf(await client.callTool('save_draft', { name: '../parcel-credit', json: shippingBook([DRAFT_R1], BOOK) }));
    assert.equal(pathLike.code, 'INVALID_INPUT');

    assert.deepEqual(snapshot(w.ws), before, 'none of the refused calls writes a file');
  } finally {
    await client.close();
    w.cleanup();
  }
});

test('the native form writes .runtime/drafts/<name>.draft.json and never creates rulebooks/drafts', async () => {
  const w = approvedWorkspace();
  const client = await open(DRAFT_SERVER, w);
  try {
    const changedR1 = { ...R1, source: 'Late deliveries receive a credit of five dollars.' };
    const call = await client.callTool('save_draft', { name: BOOK, base: BOOK, sourceText: sourceOf([changedR1, R2]) });
    assert.equal(call.result.isError, false, JSON.stringify(call.result));
    const out = call.result.structuredContent;
    assert.equal(out.file, `.runtime/drafts/${BOOK}.draft.json`);
    assert.equal(out.summary.changes.textChanged.length, 1);

    assert.ok(existsSync(join(w.ws, '.runtime', 'drafts', `${BOOK}.draft.json`)));
    assert.equal(existsSync(join(w.ws, 'rulebooks', 'drafts')), false, 'the legacy folder is not created by the native form');
    const saved = JSON.parse(readFileSync(join(w.ws, '.runtime', 'drafts', `${BOOK}.draft.json`), 'utf8'));
    assert.equal(saved.book.rules.find((r) => r.id === 'R1').status, 'draft', 'a changed rule is a draft');
    assert.equal(saved.book.rules.find((r) => r.id === 'R2').status, 'approved', 'an unchanged approved rule is carried over, not promoted');
  } finally {
    await client.close();
    w.cleanup();
  }
});
