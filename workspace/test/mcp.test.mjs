import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { withTmp, layout, shipping, md, listing, read, mcp, init, callMsg, bin } from './helpers.mjs';

const payload = (r) => JSON.parse(r.result.content[0].text);
const FACTS = { service: 'priority', arrival: 'late', zone: 'remote' };

test('read-only MCP: lists four tools, answers project-contextual calls, writes nothing', async () => {
  await withTmp(async (dir) => {
    layout(dir, { ship: shipping() });
    const before = listing(dir);
    const { responses, err } = await mcp(bin('loom-workspace-mcp.mjs'), [
      ...init,
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      callMsg(3, 'list_books', {}),
      callMsg(4, 'decide', { facts: FACTS }),
      callMsg(5, 'explain', { book: 'ship', facts: FACTS }),
      callMsg(6, 'consult', { book: 'shipping-credit', facts: { service: 'priority' } }),
      callMsg(7, 'decide', { book: 'ship', facts: { service: 'priority' } }),
      callMsg(8, 'decide', { book: '../../etc/passwd', facts: FACTS }),
      callMsg(9, 'approve', {}),
      { jsonrpc: '2.0', id: 10, method: 'bogus' },
    ], { cwd: dir });
    assert.equal(err, '');
    const by = Object.fromEntries(responses.map((r) => [r.id, r]));
    assert.deepEqual(by[2].result.tools.map((t) => t.name), ['list_books', 'decide', 'explain', 'consult']);
    assert.ok(by[2].result.tools.every((t) => t.annotations.readOnlyHint === true));
    const books = payload(by[3]).books;
    assert.deepEqual(books.map((b) => [b.id, b.origin, b.status]), [['ship', 'cwd', 'ok']]);
    assert.equal(JSON.stringify(by[3]).includes(dir.replace(/\\/g, '\\\\')), false, 'no absolute paths leak');
    assert.deepEqual([payload(by[4]).kind, payload(by[4]).outcome], ['decision', 'service_credit']);
    assert.equal(by[4].result.structuredContent.trace.length, 2);
    assert.match(payload(by[5]).explanation[1], /^S2 matched/);
    assert.equal(payload(by[6]).question.field, 'arrival');
    assert.equal(by[7].result.isError, true);
    assert.equal(payload(by[7]).error.code, 'missing-facts');
    assert.equal(payload(by[8]).error.code, 'book-not-found');
    assert.equal(by[9].error.code, -32602, 'there is no approve tool');
    assert.equal(by[10].error.code, -32601);
    assert.deepEqual(listing(dir), before);
  });
});

test('read-only MCP needs initialize first and survives bad input', async () => {
  const { responses } = await mcp(bin('loom-workspace-mcp.mjs'), [{ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { jsonrpc: '2.0', id: 2, method: 'ping' }]);
  assert.equal(responses[0].error.code, -32002);
  assert.deepEqual(responses[1].result, {});
});

test('read-only MCP reads PRECEDENT_LOOM_RULEBOOKS', async () => {
  await withTmp(async (dir) => {
    const d = layout(path.join(dir, 'p'), { ship: shipping() });
    const { responses } = await mcp(bin('loom-workspace-mcp.mjs'), [...init, callMsg(2, 'list_books', {})], { cwd: dir, env: { PRECEDENT_LOOM_RULEBOOKS: path.join(d, 'rulebooks') } });
    assert.deepEqual(payload(responses[1]).books.map((b) => [b.id, b.origin]), [['ship', 'env']]);
  });
});

test('draft MCP: only drafting tools, writes only inside the draft area, never promotes', async () => {
  await withTmp(async (dir) => {
    layout(dir, { ship: shipping() });
    const r = shipping();
    r.rules.push({ id: 'RegionalCredit', source: 'Late local shipments earn a credit.', when: { arrival: 'late', zone: 'local' }, then: { decide: 'service_credit' }, overrides: ['S1'], status: 'approved' });
    // The one decision this rule changes (standard, late, local) gets its own named case, as a preview requires.
    r.precedents.push({ id: 'late-local-standard', facts: { service: 'standard', arrival: 'late', zone: 'local' }, expected: 'service_credit' });
    const bookBefore = [read(path.join(dir, 'rulebooks', 'ship.json')), read(path.join(dir, 'policies', 'ship.md'))];
    const { responses, err } = await mcp(bin('loom-workspace-draft-mcp.mjs'), [
      ...init,
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      callMsg(3, 'save_draft', { candidate: r, source: md(r), base: 'ship', title: 'late local' }),
      callMsg(4, 'save_draft', { candidate: r, source: md(r), base: 'ship', title: 'late local' }),
      callMsg(5, 'list_drafts', {}),
      callMsg(6, 'save_draft', { candidate: { nope: 1 } }),
      callMsg(7, 'approve', {}),
      callMsg(8, 'decide', { facts: FACTS }),
    ], { cwd: dir });
    assert.equal(err, '');
    const by = Object.fromEntries(responses.map((x) => [x.id, x]));
    assert.deepEqual(by[2].result.tools.map((t) => t.name), ['save_draft', 'list_drafts', 'preview_draft']);
    const saved = payload(by[3]);
    assert.equal(saved.status, 'saved');
    assert.equal(payload(by[4]).status, 'unchanged');
    assert.equal(payload(by[5]).drafts.length, 1);
    assert.equal(payload(by[6]).error.code, 'not-a-book');
    assert.equal(by[7].error.code, -32602);
    assert.equal(by[8].error.code, -32602);
    assert.deepEqual([read(path.join(dir, 'rulebooks', 'ship.json')), read(path.join(dir, 'policies', 'ship.md'))], bookBefore);
    assert.deepEqual(listing(dir).filter((p) => !p.startsWith('.loom-drafts')), ['policies', 'policies/ship.md', 'rulebooks', 'rulebooks/ship.json']);
    assert.deepEqual(listing(path.join(dir, '.loom-drafts')), [`${saved.id}.json`]);

    const second = await mcp(bin('loom-workspace-draft-mcp.mjs'), [...init, callMsg(2, 'preview_draft', { draft: saved.id }), callMsg(3, 'preview_draft', { draft: '../x' }), callMsg(4, 'preview_draft', { draft: 'missing' })], { cwd: dir });
    const prev = payload(second.responses[1]);
    assert.equal(prev.promotable, true);
    assert.match(prev.digest, /^[0-9a-f]{64}$/);
    assert.equal(payload(second.responses[2]).error.code, 'bad-draft-id');
    assert.equal(payload(second.responses[3]).error.code, 'draft-not-found');
    assert.deepEqual([read(path.join(dir, 'rulebooks', 'ship.json'))], [bookBefore[0]]);
  });
});

test('draft MCP honors PRECEDENT_LOOM_DRAFTS', async () => {
  await withTmp(async (dir) => {
    layout(dir, { ship: shipping() });
    const target = path.join(dir, 'my-drafts');
    await mcp(bin('loom-workspace-draft-mcp.mjs'), [...init, callMsg(2, 'save_draft', { candidate: shipping() })], { cwd: dir, env: { PRECEDENT_LOOM_DRAFTS: target } });
    assert.equal(listing(target).length, 1);
    assert.equal(listing(path.join(dir, '.loom-drafts')).length, 0);
  });
});
