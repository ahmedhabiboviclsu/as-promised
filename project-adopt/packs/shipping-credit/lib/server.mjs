// Offline consult server. Binds to 127.0.0.1, never writes a file, makes no outbound request.
//
// Every request looks at rulebooks/ and policies/ again, so a rulebook added while the server runs shows up in
// the selector, and an edit to a quote or to the Markdown is seen by the very next request (no restart, no cache,
// no size or timestamp shortcut). A rulebook whose quotes disagree with its Markdown, or whose checksum no longer
// matches, is refused with HTTP 409 and the exact problems.
//
//   GET  /api/rulebooks              { rulebooks: [{name, state, rules, promises, problems}] }   always 200
//   GET  /api/rulebook?name=NAME     { name, digest, inputs, questions, rules, promises }        409 on drift
//   POST /api/consult                { name?, facts } -> consult result with name and digest     409 on drift
//   GET  /api/cases?name=NAME        all input combinations with their decisions                  409 on drift
// `name` defaults to the first rulebook in name order.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { discover, readRulebook, checkPromises, allCases, isSlug } from './rulebook.mjs';
import { consult } from './consult.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MAX_BODY = 4096;
const STATIC = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'] };
const HEADERS = {
  'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};
const STATUS = { ok: 200, drift: 409, altered: 409, invalid: 422 };

const summary = (r) => ({
  name: r.name, state: r.state, digest: r.digest, problems: r.problems,
  rules: r.doc ? r.doc.book.rules.length : null, promises: r.doc ? r.promises.length : null,
});

/** What the page needs to draw a form, the sentences and the promises. Only for a rulebook in state ok. */
export function rulebookView(r) {
  const book = r.doc.book;
  return {
    name: r.name, digest: r.digest, inputs: book.inputs, questions: r.questions,
    rules: book.rules.map((x) => ({ id: x.id, source: x.source, status: x.status })),
    promises: checkPromises(r.doc, r.promises),
  };
}

/** Create (not start) the server. `root` is the folder that holds rulebooks/, policies/ and web/. */
export function createConsultServer({ root = ROOT } = {}) {
  const send = (res, status, body, type = 'application/json; charset=utf-8', extra = {}) => {
    res.writeHead(status, { ...HEADERS, 'content-type': type, ...extra });
    res.end(body);
  };
  const json = (res, status, value) => send(res, status, JSON.stringify(value));
  const fail = (res, status, code, message, extra = {}) => json(res, status, { error: { code, message, ...extra } });

  // Pick the rulebook for a request, reading the files now. Replies and returns null unless it is usable.
  const pick = (res, name) => {
    if (name !== undefined && name !== null && !isSlug(name)) { fail(res, 400, 'bad-name', 'rulebook names use letters, digits, - and _'); return null; }
    const chosen = name ?? discover(root)[0]?.name;
    if (!chosen) { fail(res, 404, 'no-rulebooks', 'there is no rulebook in rulebooks/'); return null; }
    const r = readRulebook(root, chosen);
    if (r.problems[0]?.code === 'unreadable') { fail(res, 404, 'unknown-rulebook', `there is no rulebook named ${chosen}`); return null; }
    if (r.state !== 'ok') {
      fail(res, STATUS[r.state], r.state === 'drift' ? 'source-drift' : r.state === 'altered' ? 'rulebook-altered' : 'rulebook-invalid',
        r.state === 'drift' ? `the quotes in ${chosen} no longer match policies/${chosen}.md` : r.problems[0]?.message ?? 'the rulebook cannot be used', { name: chosen, problems: r.problems });
      return null;
    }
    return r;
  };

  return createServer((req, res) => {
    try {
      const port = req.socket.localPort;
      const host = req.headers.host;
      // The Host check blocks DNS rebinding: a page on another name cannot reach this server.
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return fail(res, 403, 'bad-host', 'Use http://127.0.0.1 or http://localhost');
      let url;
      try { url = new URL(req.url, 'http://x'); } catch { return fail(res, 400, 'bad-url', 'Bad URL'); }
      const path = url.pathname;
      const get = req.method === 'GET' || req.method === 'HEAD';
      if (get && Object.hasOwn(STATIC, path)) {
        const [file, type] = STATIC[path];
        return send(res, 200, req.method === 'HEAD' ? undefined : readFileSync(join(root, 'web', file)), type);
      }
      if (get && path === '/api/rulebooks') return json(res, 200, { rulebooks: discover(root).map(summary) });
      if (get && path === '/api/rulebook') {
        const r = pick(res, url.searchParams.get('name') ?? undefined);
        return r ? json(res, 200, rulebookView(r)) : undefined;
      }
      if (get && path === '/api/cases') {
        const r = pick(res, url.searchParams.get('name') ?? undefined);
        return r ? json(res, 200, { name: r.name, digest: r.digest, cases: allCases(r.doc) }) : undefined;
      }
      if (path === '/api/consult') {
        if (req.method !== 'POST') return fail(res, 405, 'method', 'POST only', { allow: 'POST' });
        const origin = req.headers.origin;
        if (origin !== undefined && origin !== `http://${host}`) return fail(res, 403, 'bad-origin', 'Foreign origin');
        if (!/^application\/json(\s*;|$)/i.test(req.headers['content-type'] ?? '')) return fail(res, 415, 'content-type', 'Send application/json');
        const chunks = [];
        let size = 0, done = false;
        req.on('data', (c) => {
          size += c.length;
          if (size > MAX_BODY && !done) { done = true; fail(res, 413, 'too-large', `Body over ${MAX_BODY} bytes`); req.destroy(); } else if (!done) chunks.push(c);
        });
        req.on('end', () => {
          if (done) return;
          try {
            let body;
            try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return fail(res, 400, 'bad-json', 'Body is not valid JSON'); }
            const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
            if (!isObj(body) || (body.facts !== undefined && !isObj(body.facts)) || (body.name !== undefined && typeof body.name !== 'string')) {
              return fail(res, 400, 'bad-request', 'Send {"name"?: "rulebook", "facts": {name: value}}');
            }
            const r = pick(res, body.name);
            if (!r) return undefined;
            try { return json(res, 200, { name: r.name, digest: r.digest, ...consult(r, body.facts ?? {}) }); } catch (e) {
              if (e instanceof RangeError) return fail(res, 422, 'bad-facts', e.message);
              throw e;
            }
          } catch (e) { return fail(res, 500, 'internal', String(e.message ?? e)); }
        });
        return undefined;
      }
      return fail(res, get ? 404 : 405, get ? 'not-found' : 'method', get ? 'Not found' : 'GET and HEAD only');
    } catch (e) { return fail(res, 500, 'internal', String(e.message ?? e)); }
  });
}

/** Start on 127.0.0.1. Port 0 picks a free port. Resolves with { server, url }. */
export function startConsultServer({ port = 4180, ...options } = {}) {
  const server = createConsultServer(options);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}/` }));
  });
}
