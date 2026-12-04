// Request-line bounds and the replay_receipt boundary. The line reader is driven directly with chunks, and the receipt
// cases go through the real stdio server. Nothing else here depends on the server's internals.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { after, before, describe, test } from 'node:test';
import { McpStdioClient } from '../scripts/mcp-client.mjs';
import { DRAFT_TOOLS } from '../server/draft-tools.mjs';
import { MAX_MESSAGE_BYTES, createServer, serveStream } from '../server/mcp.mjs';

const settle = async (replies, count) => {
  for (let i = 0; i < 200 && replies.length < count; i += 1) await new Promise((r) => setImmediate(r));
  assert.equal(replies.length, count, `expected ${count} replies, got ${replies.length}`);
};

function lineReader() {
  const replies = [];
  const server = createServer({ name: 'transport-test', version: '0.0.0', write: (m) => replies.push(m) });
  const input = new EventEmitter();
  serveStream(input, server);
  return { replies, input };
}

const pingLine = (id, extra = {}) => Buffer.from(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'ping', ...extra })}\n`);

describe('request lines', () => {
  test('the bound covers the largest text call and is larger than the old 1 MiB', () => {
    assert.ok(MAX_MESSAGE_BYTES > 1_048_576);
    // 2,000,000 receipt characters plus 500,000 policy characters, each allowed six bytes as JSON.
    assert.ok(MAX_MESSAGE_BYTES >= (2_000_000 + 500_000) * 6);
  });

  test('frames split across chunks, and several frames in one chunk, each get their own reply in order', async () => {
    const { replies, input } = lineReader();
    const all = Buffer.concat([pingLine('a'), pingLine(2), Buffer.from('{"jsonrpc":"2.0","id":"c","method":"ping"}')]);
    input.emit('data', all.subarray(0, 7));
    input.emit('data', all.subarray(7, 40));
    input.emit('data', all.subarray(40));
    input.emit('end');
    await settle(replies, 3);
    assert.deepEqual(replies.map((m) => m.id), ['a', 2, 'c']);
    for (const m of replies) assert.deepEqual(m.result, {});
  });

  test('a line of exactly the bound is served; one byte more is refused with a null id, and the next line is served', async () => {
    const base = Buffer.byteLength(JSON.stringify({ jsonrpc: '2.0', id: 'edge', method: 'ping', params: { pad: '' } }));
    const exact = pingLine('edge', { params: { pad: 'x'.repeat(MAX_MESSAGE_BYTES - base) } });
    assert.equal(exact.length - 1, MAX_MESSAGE_BYTES);
    const over = pingLine('edge', { params: { pad: 'x'.repeat(MAX_MESSAGE_BYTES - base + 1) } });
    const { replies, input } = lineReader();
    input.emit('data', exact);
    await settle(replies, 1);
    assert.equal(replies[0].id, 'edge');
    assert.deepEqual(replies[0].result, {});
    input.emit('data', over);
    input.emit('data', pingLine('after'));
    await settle(replies, 3);
    assert.equal(replies[1].id, null);
    assert.equal(replies[1].error.code, -32600);
    assert.match(replies[1].error.message, /byte limit/);
    assert.equal(replies[2].id, 'after');
  });

  test('an oversized line delivered in many chunks is dropped without buffering it, then the next line is served', async () => {
    const { replies, input } = lineReader();
    const chunk = Buffer.alloc(1_000_000, 0x78);
    const chunks = Math.ceil(MAX_MESSAGE_BYTES / 1_000_000) + 1;
    for (let i = 0; i < chunks; i += 1) input.emit('data', chunk);
    input.emit('data', Buffer.from('\n'));
    input.emit('data', pingLine('next'));
    await settle(replies, 2);
    assert.equal(replies[0].error.code, -32600);
    assert.equal(replies[1].id, 'next');
  });
});

describe('replay_receipt through the stdio server', () => {
  let client;
  let receipt;
  before(async () => {
    client = new McpStdioClient();
    await client.handshake();
    const made = await client.callTool('review_calculation', { example: 'library', receipt: true });
    assert.equal(made.result.isError, false, JSON.stringify(made.result.content));
    receipt = made.result.structuredContent ?? JSON.parse(made.result.content[0].text);
    assert.equal(receipt.format, 'loom-typed-receipt-1');
  });
  after(async () => {
    await client.close();
  });

  // The same receipt with harmless whitespace after its opening brace, so the text is exactly `chars` characters long.
  const padded = (chars) => {
    const compact = JSON.stringify(receipt);
    assert.ok(chars >= compact.length);
    return `{${' '.repeat(chars - compact.length)}${compact.slice(1)}`;
  };
  const replay = (text, extra = {}) => client.request('tools/call', { name: 'replay_receipt', arguments: { receipt_json: text, ...extra } }, 120000);

  test('a genuine receipt of 1,999,999 and of exactly 2,000,000 characters verifies', async () => {
    for (const chars of [1_999_999, 2_000_000]) {
      const text = padded(chars);
      assert.equal(text.length, chars);
      const r = await replay(text);
      assert.equal(r.error, undefined, JSON.stringify(r.error));
      assert.equal(r.result.isError, false, JSON.stringify(r.result.content));
      assert.equal(JSON.parse(r.result.content[0].text).verified, true);
    }
  });

  test('a receipt of 2,000,001 characters is refused by the tool with LIMIT_EXCEEDED, not by the transport', async () => {
    const r = await replay(padded(2_000_001));
    assert.equal(r.error, undefined, 'the transport must not refuse the line');
    assert.equal(r.result.isError, true);
    assert.equal(JSON.parse(r.result.content[0].text).error.code, 'LIMIT_EXCEEDED');
  });

  test('a 2,000,000-character receipt sent with a 500,000-character current policy reaches the tool', async () => {
    const policy = `{${' '.repeat(500_000 - 2)}}`;
    const r = await replay(padded(2_000_000), { current_json: policy });
    assert.equal(r.error, undefined, 'the transport must not refuse the line');
    assert.equal(r.result.isError, true);
    // A typed review receipt carries its own policies, so a supplied current policy is a tool-level refusal.
    assert.equal(JSON.parse(r.result.content[0].text).error.code, 'INVALID_INPUT');
  });
});

describe('save_draft legacy json limit', () => {
  const save = DRAFT_TOOLS.find((t) => t.name === 'save_draft').handler;
  test('a legacy json over 150,000 characters is refused before it is parsed', () => {
    assert.throws(() => save({ name: 'legacy-limit', json: 'x'.repeat(150_001) }), (e) => e.code === 'LIMIT_EXCEEDED');
  });
  test('a legacy json of 150,000 characters passes the size check (it then fails as a document, writing nothing)', () => {
    assert.throws(() => save({ name: 'legacy-limit', json: ` ${'x'.repeat(149_999)}` }), (e) => e.code === 'INVALID_DOCUMENT');
  });
});
