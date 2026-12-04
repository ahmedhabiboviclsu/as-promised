// Node handler for the guided desk. Public contract (mounted by web/server.mjs):
//
//   import { handleNodeRequest, createGuidedHandler } from './guided/handler.mjs';
//   handleNodeRequest(req, res) -> Promise<boolean>   true when it replied, false for "not mine"
//   createGuidedHandler(options) -> { handle({method,url,headers,bodyText,remote}), handleNodeRequest }
//
// Routes (all JSON):
//   GET  /api/guided/bookings               -> { data, bookings: [{id,route,label,facts,expected,target}] }
//   GET  /api/guided/desk?booking=LA-204    -> desk view guided-desk/3 (see desk.mjs): the CLI booking shape
//                                              {booking, route, facts, kind, outcome, label, deciding, trace, winners}
//                                              plus decision (the complete decision with counterfactual), share,
//                                              clauses, results, exceptions, regression, passengers, sentence, downloads
//   POST /api/chat  {booking, message}      -> {booking, decision, outcome, label, mode, note}
//        decision is the complete decision object; outcome is its scalar outcome. mode is "form" or "live".
//        Native detail is in headers only: x-guided-mode: offline|model|fallback, x-guided-degraded: <failure kind>.
//
// Errors:
//   /api/chat          {error: "<sentence a visitor can read>", diagnostic: {code}}
//   /api/guided/*      {error: {code, message}}
// Statuses: 400 bad input (bad_request, invalid_booking, invalid_message), 403 foreign origin, 404 unknown booking
// (guided only), 405 method, 413 body too large, 415 content type, 429 rate limit (Retry-After; chat 10 per minute per
// client address), 503 data unusable (never replaced by other data).
//
// Optional model: OPENAI_API_KEY (+ OPENAI_MODEL) are read from process.env on first use, only when
// no provider is injected. Tests inject provider (a fake or null) and never read the environment.
import { RulebookError } from './errors.mjs';
import { createSource } from './source.mjs';
import { buildDesk, listBookings } from './desk.mjs';
import { answerChat, createRateLimiter, InputError, CHAT_LIMIT_PER_MINUTE, CHAT_BUSY, INPUT_HELP } from './chat.mjs';
import { providerFromEnv, ProviderError } from './intent.mjs';

export const MAX_BODY_BYTES = 8 * 1024; // 1000 characters can be 4000 bytes in UTF-8, plus JSON framing
export const MAX_PROVIDER_IN_FLIGHT = 4;
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };

const originHost = (o) => { try { return new URL(o).host; } catch { return null; } };
const reply = (status, body, headers = {}) => ({ status, headers: { ...JSON_HEADERS, ...headers }, body: JSON.stringify(body) });
const fail = (status, code, message, headers) => reply(status, { error: { code, message } }, headers);
/** Public chat error: the sentence is the error, the code is a separate diagnostic. */
const chatFail = (status, code, text, headers) => reply(status, { error: text, diagnostic: { code } }, headers);

/**
 * Creates a handler. Options (all optional):
 *   provider   fake or real { classify } object; null forces offline. When the key is absent the
 *              environment is read once (env, default process.env) via OPENAI_API_KEY.
 *   env, fetch used only for the environment provider
 *   root       project root holding catalog/ and workspace/ (default: this checkout)
 *   source     a data source { get() } (tests); otherwise createSource({ root, helper, allowFallback })
 *   helper     decision engine for the synthetic fallback only (tests)
 *   chatLimiter, deskLimiter, timeoutMs
 */
export function createGuidedHandler(options = {}) {
  const source = options.source ?? createSource({ root: options.root, helper: options.helper, allowFallback: options.allowFallback });
  const chatLimiter = options.chatLimiter ?? createRateLimiter({ limit: CHAT_LIMIT_PER_MINUTE, windowMs: 60_000 });
  const deskLimiter = options.deskLimiter ?? createRateLimiter({ limit: 120, windowMs: 60_000 });
  const timeoutMs = options.timeoutMs ?? 4000;
  let provider;
  let providerReady = false;
  const getProvider = () => {
    if (!providerReady) {
      provider = 'provider' in options ? options.provider : providerFromEnv(options.env ?? process.env, options.fetch);
      providerReady = true;
    }
    return provider;
  };
  let inFlight = 0;
  const limited = (p) => (p ? {
    async classify(input, opts) {
      if (inFlight >= MAX_PROVIDER_IN_FLIGHT) throw new ProviderError('Too many model calls at once.', 'busy');
      inFlight += 1;
      try { return await p.classify(input, opts); } finally { inFlight -= 1; }
    },
  } : null);

  async function handle({ method, url, headers = {}, bodyText = '', remote = 'local' }) {
    let u;
    try { u = new URL(url, 'http://localhost'); } catch { return fail(400, 'bad_request', 'The URL is not valid.'); }
    const path = u.pathname;
    const isChat = path === '/api/chat';
    const isGuided = path.startsWith('/api/guided/');
    if (!isChat && !isGuided) return null;
    const error = isChat ? chatFail : fail;

    try {
      if (isChat) {
        if (method !== 'POST') return chatFail(405, 'method_not_allowed', 'Use POST for /api/chat.', { allow: 'POST' });
        const host = headers.host;
        if (headers.origin && (!host || originHost(headers.origin) !== host)) return chatFail(403, 'bad_origin', 'Requests from another origin are not accepted.');
        if (!/^application\/json\s*(;|$)/i.test(headers['content-type'] ?? '')) return chatFail(415, 'unsupported_media_type', 'Send Content-Type: application/json.');
        if (Buffer.byteLength(bodyText, 'utf8') > MAX_BODY_BYTES) return chatFail(413, 'too_large', `The request is larger than ${MAX_BODY_BYTES} bytes.`);
        const gate = chatLimiter.check(remote);
        if (!gate.ok) return chatFail(429, 'rate_limited', CHAT_BUSY, { 'retry-after': String(gate.retryAfterSeconds) });
        let body;
        try { body = JSON.parse(bodyText); } catch { return chatFail(400, 'bad_request', INPUT_HELP); }
        const model = await source.get();
        const { public: out, meta } = await answerChat({ body, model, provider: limited(getProvider()), timeoutMs });
        return reply(200, out, { 'x-guided-mode': meta.mode, ...(meta.degraded ? { 'x-guided-degraded': meta.degraded } : {}) });
      }

      if (method !== 'GET' && method !== 'HEAD') return fail(405, 'method_not_allowed', 'Only GET and HEAD are accepted here.', { allow: 'GET, HEAD' });
      const gate = deskLimiter.check(remote);
      if (!gate.ok) return fail(429, 'rate_limited', 'Too many requests. Wait a moment and try again.', { 'retry-after': String(gate.retryAfterSeconds) });
      const model = await source.get();
      if (path === '/api/guided/bookings') {
        return reply(200, { data: model.data, bookings: listBookings(model) });
      }
      if (path === '/api/guided/desk') {
        const id = u.searchParams.get('booking') ?? model.bookings[0].id;
        if (!model.bookings.some((b) => b.id === id)) return fail(404, 'unknown_booking', 'That booking is not one of the available bookings.');
        return reply(200, buildDesk(model, id));
      }
      return fail(404, 'not_found', 'No such guided route.');
    } catch (e) {
      if (e instanceof InputError) return error(e.status, e.code, e.message);
      if (e instanceof RulebookError) return error(503, e.code, `The refund data cannot be used: ${e.message}`);
      return error(500, 'internal', 'The desk could not answer this request.');
    }
  }

  async function handleNodeRequest(req, res) {
    const path = (req.url ?? '').split('?')[0];
    if (path !== '/api/chat' && !path.startsWith('/api/guided/')) return false;
    let bodyText = '';
    if (req.method === 'POST' && path === '/api/chat') {
      const declared = Number(req.headers['content-length']);
      if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
        send(res, chatFail(413, 'too_large', `The request is larger than ${MAX_BODY_BYTES} bytes.`));
        req.resume();
        return true;
      }
      const chunks = [];
      let size = 0;
      let over = false;
      for await (const c of req) {
        size += c.length;
        if (size > MAX_BODY_BYTES) { over = true; chunks.length = 0; continue; } // keep draining, store nothing
        if (!over) chunks.push(c);
      }
      if (over) { send(res, chatFail(413, 'too_large', `The request is larger than ${MAX_BODY_BYTES} bytes.`)); return true; }
      bodyText = Buffer.concat(chunks).toString('utf8');
    }
    const out = await handle({ method: req.method, url: req.url, headers: req.headers, bodyText, remote: req.socket?.remoteAddress ?? 'local' });
    if (!out) return false;
    send(res, out, req.method === 'HEAD');
    return true;
  }

  return { handle, handleNodeRequest };
}

function send(res, out, head = false) {
  if (res.headersSent) return;
  res.writeHead(out.status, { ...out.headers, 'content-length': Buffer.byteLength(out.body) });
  res.end(head ? undefined : out.body);
}

let shared;
/** Default instance: catalog/fallback data, provider from the environment (offline when no key). */
export function handleNodeRequest(req, res) {
  shared ??= createGuidedHandler();
  return shared.handleNodeRequest(req, res);
}
