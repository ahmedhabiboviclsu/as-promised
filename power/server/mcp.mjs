// Minimal MCP server over stdio: newline-delimited JSON-RPC 2.0.
// Implements initialize, ping, tools/list and tools/call. stdout carries only
// protocol messages; diagnostics go to stderr.
import { ToolError, isObject } from './errors.mjs';
import { LIMITS } from './inputs.mjs';
import { ALL_TOOLS, callTool } from './tools.mjs';

// Largest request line, in bytes. It is derived from the public argument limits rather than fixed at 1 MiB, so a legitimate
// replay_receipt call is not refused by the transport. replay_receipt takes a receipt and may also take a current policy, the
// largest combination of text arguments any tool accepts. A JSON string can spend up to six bytes on one UTF-16 unit (a \uXXXX
// escape; raw UTF-8 needs at most three), and the request envelope keeps the former 1 MiB allowance.
const MAX_CALL_TEXT_CHARS = LIMITS.maxReceiptChars + LIMITS.maxDocumentChars;
const MAX_WIRE_BYTES_PER_CHAR = 6;
const ENVELOPE_BYTES = 1_048_576;
export const MAX_MESSAGE_BYTES = MAX_CALL_TEXT_CHARS * MAX_WIRE_BYTES_PER_CHAR + ENVELOPE_BYTES;
const MAX_RESULT_CHARS = 900_000;
const LATEST = '2025-06-18';
const SUPPORTED = [LATEST, '2025-03-26', '2024-11-05'];

const RPC = { parse: -32700, request: -32600, method: -32601, params: -32602, internal: -32603, notInitialized: -32002 };

const DEFAULT_INSTRUCTIONS =
  'Read-only As Promised tools. check_promises and check_disputed_promise audit earlier promises against a later policy; list_books, decide, explain and consult work on a book looked up by name or an inline policy; check_team_edits evaluates a fictional team guard. Omit document arguments to run the bundled example.';


// Two distinct channels. `value` is the native, SDK-validated document (structuredContent). `textValue` is the
// published JSON that earlier clients read from content[0].text; it is the same document unless a tool has a text view.
function toolResult(value, textValue = value) {
  const text = typeof textValue === 'string' ? textValue : JSON.stringify(textValue, null, 2);
  const structured = textValue === value ? text : JSON.stringify(value);
  const size = Math.max(text.length, structured.length);
  if (size > MAX_RESULT_CHARS) {
    return toolError('LIMIT_EXCEEDED', `the result is ${size} characters; the limit is ${MAX_RESULT_CHARS}. Use a smaller policy or fewer cases.`);
  }
  return { content: [{ type: 'text', text }], structuredContent: value, isError: false };
}

const isThenable = (v) => v !== null && typeof v === 'object' && typeof v.then === 'function';

function toolError(code, message, details) {
  const error = details === undefined ? { code, message } : { code, message, details };
  return { content: [{ type: 'text', text: JSON.stringify({ error }, null, 2) }], isError: true };
}

export function createServer({ name, version, write, log = () => {}, tools = ALL_TOOLS, instructions = DEFAULT_INSTRUCTIONS }) {
  let initialized = false;
  const listing = tools.map(({ handler, textView, ...definition }) => definition);

  const reply = (id, result) => write({ jsonrpc: '2.0', id, result });
  const fail = (id, code, message) => write({ jsonrpc: '2.0', id, error: { code, message } });

  function handleCall(id, params) {
    if (!isObject(params) || typeof params.name !== 'string') {
      return fail(id, RPC.params, '`name` is required');
    }
    const args = params.arguments ?? {};
    const failed = (e) => {
      if (e instanceof ToolError) return reply(id, toolError(e.code, e.message, e.details));
      log(`internal error in ${params.name}: ${e?.stack ?? e}`);
      return reply(id, toolError('INTERNAL', 'unexpected server error; see the server log'));
    };
    const done = (value) => {
      if (value === undefined) return fail(id, RPC.params, `unknown tool "${params.name}"`);
      let text = value;
      try {
        const view = tools.find((t) => t.name === params.name)?.textView;
        if (view) text = view(value, args);
      } catch (e) {
        return failed(e);
      }
      return reply(id, toolResult(value, text));
    };
    let value;
    try {
      value = callTool(params.name, args, tools);
    } catch (e) {
      return failed(e);
    }
    // A handler may answer later (a verifier that loads modules asynchronously). Replies keep request order: see handleLine.
    return isThenable(value) ? value.then(done, failed) : done(value);
  }

  function handleMessage(msg) {
    const isRequest = Object.hasOwn(msg, 'id');
    const { id, method, params } = msg;
    if (msg.jsonrpc !== '2.0' || typeof method !== 'string') {
      if (isRequest) fail(id ?? null, RPC.request, 'not a JSON-RPC 2.0 request');
      return;
    }
    if (!isRequest) {
      if (method === 'notifications/initialized') initialized = true;
      return; // other notifications are ignored
    }
    if (typeof id !== 'string' && typeof id !== 'number') return fail(null, RPC.request, '`id` must be a string or number');

    switch (method) {
      case 'initialize': {
        const asked = isObject(params) ? params.protocolVersion : undefined;
        initialized = true;
        return reply(id, {
          protocolVersion: SUPPORTED.includes(asked) ? asked : LATEST,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name, version },
          instructions,
        });
      }
      case 'ping':
        return reply(id, {});
      case 'tools/list':
        if (!initialized) return fail(id, RPC.notInitialized, 'send initialize first');
        return reply(id, { tools: listing });
      case 'tools/call':
        if (!initialized) return fail(id, RPC.notInitialized, 'send initialize first');
        return handleCall(id, params);
      default:
        return fail(id, RPC.method, `method "${method}" is not supported`);
    }
  }

  // Messages are handled one at a time, in arrival order, so an asynchronous tool never lets a later reply overtake an earlier one.
  let chain = Promise.resolve();
  const enqueue = (work) => { chain = chain.then(work).catch((e) => log(`internal error: ${e?.stack ?? e}`)); };

  async function processLine(text) {
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return fail(null, RPC.parse, 'message is not valid JSON');
    }
    if (!isObject(msg)) return fail(null, RPC.request, 'expected a single JSON-RPC object (batches are not supported)');
    try {
      await handleMessage(msg);
    } catch (e) {
      log(`internal error: ${e?.stack ?? e}`);
      if (Object.hasOwn(msg, 'id')) fail(msg.id ?? null, RPC.internal, 'internal error');
    }
  }

  return {
    handleLine(text) {
      enqueue(() => processLine(text));
    },
    overflow() {
      enqueue(() => fail(null, RPC.request, `message exceeds the ${MAX_MESSAGE_BYTES} byte limit`));
    },
  };
}

// Reads newline-delimited messages from a stream, enforcing the size bound.
export function serveStream(input, server) {
  let chunks = [];
  let size = 0;
  let overflowed = false;

  const append = (part) => {
    if (overflowed) return;
    size += part.length;
    if (size > MAX_MESSAGE_BYTES) {
      overflowed = true;
      chunks = [];
    } else chunks.push(part);
  };
  const flush = () => {
    if (overflowed) server.overflow();
    else if (size > 0) {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (text !== '') server.handleLine(text);
    }
    chunks = [];
    size = 0;
    overflowed = false;
  };

  input.on('data', (buf) => {
    let start = 0;
    for (;;) {
      const nl = buf.indexOf(0x0a, start);
      if (nl === -1) {
        append(buf.subarray(start));
        return;
      }
      append(buf.subarray(start, nl));
      flush();
      start = nl + 1;
    }
  });
  input.on('end', flush);
}
