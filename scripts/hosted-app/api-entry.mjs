// Fetch adapter for the hosted web application. Keep the same feature handlers
// as the loopback server so imports, reviews, decisions and receipts are computed
// from the same user input and the same released catalog.
import { handleNodeRequest as importApi } from '../../web/features/import-api.mjs';
import { handleNodeRequest as timelineApi } from '../../web/features/policy-timeline-api.mjs';
import { handleNodeRequest as calculationApi } from '../../web/features/public-calculation-api.mjs';
import { handleNodeRequest as consultApi } from '../../web/features/public-consult-api.mjs';
import { handleNodeRequest as reviewApi } from '../../web/features/review-api.mjs';
import { createGuidedHandler } from '../../guided/handler.mjs';

const guided = createGuidedHandler({ provider: null, allowFallback: false });
const handlers = [importApi, timelineApi, calculationApi, consultApi, reviewApi, guided.handleNodeRequest];

function jsonError(status, message, method, extra = {}) {
  return new Response(method === 'HEAD' ? null : JSON.stringify({ error: message }), {
    status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra },
  });
}

function nodeRequest(request, path) {
  const headers = Object.fromEntries(request.headers);
  headers.host = new URL(request.url).host;
  // handleHostedRequest has already checked the actual origin including the
  // scheme. The loopback import handler expects its internal HTTP origin.
  if (headers.origin) headers.origin = `http://${headers.host}`;
  const listeners = new Map();
  const req = {
    url: path, method: request.method, headers,
    async *[Symbol.asyncIterator]() {
      const reader = request.body?.getReader();
      if (!reader) return;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          yield Buffer.from(value);
        }
      } finally {
        reader.releaseLock();
      }
    },
    resume() { return request.body?.cancel(); },
    // The consult handler uses Node's data/end/error events while the other
    // handlers consume the same chunks through the async iterator.
    on(name, listener) {
      listeners.set(name, listener);
      if (name === 'data') queueMicrotask(async () => {
        try {
          for await (const chunk of req) listener(chunk);
          listeners.get('end')?.();
        } catch (error) {
          listeners.get('error')?.(error);
        }
      });
      return req;
    },
  };
  return req;
}

async function githubGet(input, init = {}) {
  const url = new URL(input);
  if (url.protocol !== 'https:' || !['api.github.com', 'raw.githubusercontent.com'].includes(url.hostname)) {
    throw new Error('Unknown GitHub endpoint');
  }
  const headers = new Headers(init.headers);
  headers.delete('user-agent');
  return fetch(url, { headers, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer' });
}

/** Dispatch a feature API Request. logicalPath can omit the Pages project
 * prefix. The original query string is retained when only a pathname is given.
 * The host serves static resources, capabilities, and the two sample documents.
 */
export async function handleHostedRequest(request, logicalPath) {
  const url = new URL(request.url);
  const path = logicalPath ?? url.pathname;
  const target = path.includes('?') ? path : path + url.search;
  const method = request.method;
  if (!['GET', 'HEAD', 'POST', 'OPTIONS'].includes(method)) {
    return jsonError(405, 'Only GET and HEAD are accepted here (POST only under /api/)', method, { Allow: 'GET, HEAD' });
  }
  const origin = request.headers.get('origin');
  if ((method === 'POST' || method === 'OPTIONS') && origin !== null && origin !== url.origin) {
    return jsonError(403, 'Cross-origin request refused', method);
  }
  const req = nodeRequest(request, target);
  let status;
  let headers;
  let response;
  const res = {
    get headersSent() { return status !== undefined; },
    writeHead(code, fields) { status = code; headers = fields; },
    end(body) { response = new Response(body ?? null, { status, headers }); },
  };
  try {
    for (const handle of handlers) {
      if (await handle(req, res, handle === importApi ? { fetchImpl: githubGet } : undefined)) return response;
    }
    return jsonError(404, 'Not found', method);
  } catch (error) {
    return new Response(method === 'HEAD' ? null : JSON.stringify({ error: 'Server error', detail: String(error?.message ?? error) }), {
      status: 500, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
}
