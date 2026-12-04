// Minimal MCP server over stdio (newline-delimited JSON-RPC 2.0): initialize, ping,
// tools/list, tools/call. stdout carries only protocol messages.
import { WorkspaceError, toErrorJson } from './errors.mjs';
import { isObj } from './json.mjs';

export const MAX_MESSAGE_BYTES = 1_048_576;
const MAX_RESULT_CHARS = 900_000;
const LATEST = '2025-06-18';
const SUPPORTED = [LATEST, '2025-03-26', '2024-11-05'];
const RPC = { parse: -32700, request: -32600, method: -32601, params: -32602, internal: -32603, notInitialized: -32002 };

const errorResult = (e) => ({ content: [{ type: 'text', text: JSON.stringify(toErrorJson(e), null, 2) }], isError: true });
const okResult = (value) => {
  const text = JSON.stringify(value, null, 2);
  if (text.length > MAX_RESULT_CHARS) return errorResult(new WorkspaceError('limit-exceeded', `The result is ${text.length} characters; the limit is ${MAX_RESULT_CHARS}.`));
  return { content: [{ type: 'text', text }], structuredContent: value, isError: false };
};

/**
 * @param {{name:string, version:string, instructions:string, tools:Array<{name:string,description:string,inputSchema:object,annotations?:object,handler:Function}>, write:Function, log?:Function}} cfg
 */
export function createMcpServer({ name, version, instructions, tools, write, log = () => {} }) {
  let initialized = false;
  const listing = tools.map(({ handler, ...def }) => def);
  const byName = new Map(tools.map((t) => [t.name, t]));
  const reply = (id, result) => write({ jsonrpc: '2.0', id, result });
  const fail = (id, code, message) => write({ jsonrpc: '2.0', id, error: { code, message } });

  function call(id, params) {
    if (!isObj(params) || typeof params.name !== 'string') return fail(id, RPC.params, '`name` is required');
    const tool = byName.get(params.name);
    if (!tool) return fail(id, RPC.params, `unknown tool "${params.name}"`);
    const args = params.arguments ?? {};
    if (!isObj(args)) return reply(id, errorResult(new WorkspaceError('bad-arguments', '`arguments` must be an object.')));
    try {
      return reply(id, okResult(tool.handler(args)));
    } catch (e) {
      if (e instanceof WorkspaceError) return reply(id, errorResult(e));
      log(`internal error in ${params.name}: ${e?.stack ?? e}`);
      return reply(id, errorResult(new WorkspaceError('internal', 'unexpected server error; see the server log')));
    }
  }

  function handle(msg) {
    const isRequest = Object.hasOwn(msg, 'id');
    const { id, method, params } = msg;
    if (msg.jsonrpc !== '2.0' || typeof method !== 'string') { if (isRequest) fail(id ?? null, RPC.request, 'not a JSON-RPC 2.0 request'); return; }
    if (!isRequest) { if (method === 'notifications/initialized') initialized = true; return; }
    if (typeof id !== 'string' && typeof id !== 'number') return fail(null, RPC.request, '`id` must be a string or number');
    switch (method) {
      case 'initialize': {
        const asked = isObj(params) ? params.protocolVersion : undefined;
        initialized = true;
        return reply(id, { protocolVersion: SUPPORTED.includes(asked) ? asked : LATEST, capabilities: { tools: { listChanged: false } }, serverInfo: { name, version }, instructions });
      }
      case 'ping': return reply(id, {});
      case 'tools/list': return initialized ? reply(id, { tools: listing }) : fail(id, RPC.notInitialized, 'send initialize first');
      case 'tools/call': return initialized ? call(id, params) : fail(id, RPC.notInitialized, 'send initialize first');
      default: return fail(id, RPC.method, `method "${method}" is not supported`);
    }
  }

  return {
    handleLine(text) {
      let msg;
      try { msg = JSON.parse(text); } catch { return fail(null, RPC.parse, 'message is not valid JSON'); }
      if (!isObj(msg)) return fail(null, RPC.request, 'expected a single JSON-RPC object (batches are not supported)');
      try { handle(msg); } catch (e) { log(`internal error: ${e?.stack ?? e}`); if (Object.hasOwn(msg, 'id')) fail(msg.id ?? null, RPC.internal, 'internal error'); }
    },
    overflow() { fail(null, RPC.request, `message exceeds the ${MAX_MESSAGE_BYTES} byte limit`); },
  };
}

export function serveStream(input, server) {
  let chunks = [];
  let size = 0;
  let overflowed = false;
  const append = (part) => {
    if (overflowed) return;
    size += part.length;
    if (size > MAX_MESSAGE_BYTES) { overflowed = true; chunks = []; } else chunks.push(part);
  };
  const flush = () => {
    if (overflowed) server.overflow();
    else if (size > 0) { const t = Buffer.concat(chunks).toString('utf8').trim(); if (t) server.handleLine(t); }
    chunks = []; size = 0; overflowed = false;
  };
  input.on('data', (buf) => {
    let start = 0;
    for (;;) {
      const nl = buf.indexOf(0x0a, start);
      if (nl === -1) { append(buf.subarray(start)); return; }
      append(buf.subarray(start, nl));
      flush();
      start = nl + 1;
    }
  });
  input.on('end', flush);
}
