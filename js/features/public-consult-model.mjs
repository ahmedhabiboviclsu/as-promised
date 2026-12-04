// Public consult: API client with a revision-keyed cache, and pure interview helpers. No DOM.
// Browser-safe; also imported by Node tests with an injected `fetch`.
import { DETAILS } from './public-consult-link.mjs';
import { checkSnapshot, createLocal } from './public-consult-local.mjs';

export const API_BASE = '/api/consult';
const CACHE_LIMIT = 500;
/** Most background (prefetch) questions queued for one screen. Bounds the work per settled answer. */
export const PRELOAD_LIMIT = 24;

export class ApiError extends Error {
  constructor(status, code, message) { super(message); this.name = 'ApiError'; this.status = status; this.code = code; }
}

/** Facts as the API wants them: one plain object, keys sorted. */
export function factsOf(answers) {
  const out = {};
  for (const [k, v] of [...answers].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) out[k] = v;
  return out;
}

/** Add or change one answer. A changed answer keeps its place in the history; a new one goes last. */
export function withAnswer(answers, field, value) {
  const at = answers.findIndex(([k]) => k === field);
  if (at < 0) return [...answers, [field, value]];
  return answers.map((a, i) => (i === at ? [field, value] : a));
}
export const withoutAnswer = (answers, field) => answers.filter(([k]) => k !== field);

/** Keep only answers the book still accepts. */
export function pruneAnswers(answers, book) {
  return answers.filter(([k, v]) => Object.hasOwn(book.inputs, k) && book.inputs[k].includes(v));
}

export const nextDetail = (detail) => DETAILS[Math.min(DETAILS.indexOf(detail) + 1, DETAILS.length - 1)];

/** Fields not yet answered, the suggested next question first, the rest in book order. */
export function unansweredFields(book, answers, next) {
  const done = new Set(answers.map(([k]) => k));
  const rest = Object.keys(book.inputs).filter((k) => !done.has(k));
  return next && rest.includes(next.key) ? [next.key, ...rest.filter((k) => k !== next.key)] : rest;
}

/**
 * The questions one step away from the current answers, most useful first, at most `limit` of them: each value the
 * suggested question can take, then the values either side of the current value of `field` (the answer the user last
 * changed; one keypress reaches each of them). Without such a field: each other value of every answered field, then
 * each removal. `nextOnly` keeps just the suggested question's values. The number is the sum of the domain sizes of
 * the fields involved, never the product, so it stays small for any book.
 * @returns {object[]} facts objects (keys sorted), none equal to the current answers
 */
export function reachableNeighbours(book, answers, next, { limit = PRELOAD_LIMIT, field, nextOnly = false } = {}) {
  const base = answers.map(([k, v]) => [k, v]);
  const seen = new Set([JSON.stringify(factsOf(base))]);
  const out = [];
  const add = (pairs) => {
    const facts = factsOf(pairs);
    const key = JSON.stringify(facts);
    if (seen.has(key) || out.length >= limit) return;
    seen.add(key);
    out.push(facts);
  };
  if (next && Object.hasOwn(book.inputs, next.key)) {
    for (const v of next.values) add([...withoutAnswer(base, next.key), [next.key, v]]);
  }
  if (nextOnly) return out;
  const focus = field !== undefined && base.some(([k]) => k === field) ? field : undefined;
  if (focus !== undefined) {
    // The keyboard moves a select one value at a time, so the values either side of the current one are the
    // questions a next edit asks. Anything further is reached by a later step and costs nothing now.
    const values = book.inputs[focus];
    const at = values.indexOf(base.find(([k]) => k === focus)[1]);
    for (const i of [at + 1, at - 1]) if (i >= 0 && i < values.length) add(withAnswer(base, focus, values[i]));
  } else {
    for (const [k] of base) for (const v of book.inputs[k]) add(withAnswer(base, k, v));
    for (const [k] of base) add(withoutAnswer(base, k));
  }
  return out;
}

/**
 * Talks to the consult API. Results are cached per (revision, detail, facts); a book whose revision changes
 * on the server loses its entries, and a stale-revision reply reloads the books before the caller retries.
 *
 * Foreground questions (`query`) start at once. Background questions (`prefetch`) wait in one queue that runs
 * one request at a time, and a foreground question for a queued one moves it to the front. A new `prefetch` call
 * replaces the queued list, so the work follows the screen the user is looking at.
 */
export function createClient({ fetch: fetchImpl = globalThis.fetch?.bind(globalThis), base = API_BASE } = {}) {
  const cache = new Map();
  const inflight = new Map();   // key -> job (queued, running or foreground)
  const queued = [];            // background jobs not yet started, in order
  const stats = { hits: 0, misses: 0, requests: 0, invalidated: 0, prefetched: 0, promoted: 0, joined: 0, local: 0, snapshots: 0, snapshotRefused: 0 };
  const locals = new Map();       // "revision|digest" -> engine over a checked snapshot of that exact edition
  const snapshotJobs = new Map(); // same key -> promise of the engine (or null when refused)
  const refusedSnapshots = new Set(); // keys whose snapshot was refused: the server answers that edition, no retry loop
  const localKey = (book) => (book?.snapshot ? `${book.revision}|${book.snapshot.digest}` : null);
  let books = [];
  let backgroundRunning = false;
  let idleWaiters = [];

  async function call(path, body) {
    stats.requests++;
    const res = await fetchImpl(`${base}${path}`, body === undefined ? { headers: { Accept: 'application/json' } } : { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
    let json = null;
    try { json = await res.json(); } catch { /* handled below */ }
    if (!res.ok) throw new ApiError(res.status, json?.error?.code ?? 'http_error', json?.error?.message ?? `The server answered ${res.status}.`);
    if (!json) throw new ApiError(res.status, 'bad_reply', 'The server reply was not JSON.');
    return json;
  }

  const keyOf = (book, detail, facts) => `${book.revision}|${detail}|${JSON.stringify(factsOf(Object.entries(facts)))}`;

  function job(book, detail, facts, key) {
    const j = { key, started: false, foreground: false };
    j.promise = new Promise((resolve, reject) => { j.resolve = resolve; j.reject = reject; });
    j.run = async () => {
      j.started = true;
      try {
        const json = await call('/query', { book: book.slug, revision: book.revision, detail, facts: factsOf(Object.entries(facts)) });
        if (cache.size >= CACHE_LIMIT) cache.clear();
        cache.set(key, json.result);
        j.resolve(json.result);
      } catch (e) {
        if (j.foreground && e instanceof ApiError && e.code === 'stale_revision') await api.loadBooks().catch(() => {});
        j.reject(e);
      } finally { inflight.delete(key); }
    };
    return j;
  }

  function settleIdle() {
    if (backgroundRunning || queued.length) return;
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const w of waiters) w();
  }

  function pumpBackground() {
    if (backgroundRunning) return;
    const next = queued.shift();
    if (!next) { settleIdle(); return; }
    backgroundRunning = true;
    next.run().finally(() => {
      backgroundRunning = false;
      pumpBackground();
    });
  }

  function adopt(list) {
    const known = new Map(books.map((b) => [b.slug, b.revision]));
    const current = new Map(list.map((b) => [b.slug, b.revision]));
    for (const key of [...cache.keys()]) {
      const rev = key.slice(0, key.indexOf('|'));
      if (![...current.values()].includes(rev)) { cache.delete(key); stats.invalidated++; }
    }
    for (const [slug, rev] of known) if (current.get(slug) !== rev) stats.invalidated++;
    books = list;
    const live = new Set(list.map(localKey));
    for (const k of [...locals.keys()]) if (!live.has(k)) locals.delete(k);
    for (const k of [...snapshotJobs.keys()]) if (!live.has(k)) snapshotJobs.delete(k);
    for (const k of [...refusedSnapshots]) if (!live.has(k)) refusedSnapshots.delete(k);
  }

  const api = {
    stats,
    get books() { return books; },
    get size() { return cache.size; },
    keyOf,
    /** Load the book list (and the server's ready-made first consult). Drops cache entries of changed books. */
    async loadBooks() {
      const json = await call('/books');
      adopt(json.books);
      if (json.initial) cache.set(keyOf(json.books.find((b) => b.slug === json.initial.book), json.initial.detail, json.initial.facts), json.initial.result);
      return json;
    },
    /** The cached result, or null. Counts as a hit. */
    peek(book, detail, facts) {
      const hit = cache.get(keyOf(book, detail, facts));
      if (hit) stats.hits++;
      return hit ?? null;
    },
    /** Cached or fetched consult result. Rejects with ApiError; a `stale_revision` reply reloads the books first. */
    async query(book, detail, facts) {
      const key = keyOf(book, detail, facts);
      if (cache.has(key)) { stats.hits++; return cache.get(key); }
      const pending = inflight.get(key);
      if (pending) {
        if (!pending.started) {
          // A queued prefetch for this question: run it now instead of waiting for the rest of the queue.
          queued.splice(queued.indexOf(pending), 1);
          pending.foreground = true;
          stats.promoted++;
          pending.run();
          settleIdle();
        } else if (!pending.foreground) {
          // A prefetch already on the wire: the caller waits for it, and it is now counted as a foreground wait.
          pending.foreground = true;
          stats.joined++;
        }
        return pending.promise;
      }
      stats.misses++;
      const j = job(book, detail, facts, key);
      j.foreground = true;
      inflight.set(key, j);
      j.run();
      return j.promise;
    },
    /**
     * Warm the cache with questions the user may ask next. Replaces the queued list; questions already cached or in
     * flight are skipped. Failures are ignored: a later foreground question asks again.
     */
    prefetch(book, detail, list) {
      for (const j of queued.splice(0)) inflight.delete(j.key);
      for (const facts of list.slice(0, PRELOAD_LIMIT)) {
        const key = keyOf(book, detail, facts);
        if (cache.has(key) || inflight.has(key)) continue;
        const j = job(book, detail, facts, key);
        j.promise.catch(() => {});
        inflight.set(key, j);
        queued.push(j);
        stats.prefetched++;
      }
      pumpBackground();
    },
    /** True when this edition can be answered from a snapshot (listed, not refused): loaded or still to come. */
    usable(book) { const k = localKey(book); return k !== null && !refusedSnapshots.has(k); },
    /** The local engine for this exact edition (revision and snapshot digest), or null while none is loaded and checked. */
    local(book) { const k = localKey(book); return k ? locals.get(k) ?? null : null; },
    /**
     * Fetch, check and keep the snapshot of one edition: one request per revision and digest, never for another book.
     * Resolves to the engine, or null when the book has no snapshot or the reply was refused (the server then answers).
     */
    loadSnapshot(book) {
      const k = localKey(book);
      if (!k) return Promise.resolve(null);
      if (locals.has(k)) return Promise.resolve(locals.get(k));
      if (refusedSnapshots.has(k)) return Promise.resolve(null);
      if (snapshotJobs.has(k)) return snapshotJobs.get(k);
      const job = (async () => {
        try {
          const reply = await call(`/snapshot/${encodeURIComponent(book.slug)}/${book.revision}`);
          const engine = createLocal(checkSnapshot(reply, book));
          if (localKey(books.find((b) => b.slug === book.slug)) === k) { locals.set(k, engine); stats.snapshots++; }
          return engine;
        } catch (e) {
          stats.snapshotRefused++;
          refusedSnapshots.add(k);
          if (e instanceof ApiError && e.code === 'stale_revision') await api.loadBooks().catch(() => {});
          return null;
        } finally { snapshotJobs.delete(k); }
      })();
      snapshotJobs.set(k, job);
      return job;
    },
    /** Answer from the checked snapshot with no request. Null when this edition has no loaded snapshot. */
    consultLocal(book, detail, facts) {
      const engine = this.local(book);
      if (!engine) return null;
      stats.local++;
      return engine.consult(factsOf(Object.entries(facts)), detail);
    },
    /** Resolves when no prefetch is queued or running. */
    idle() {
      if (!backgroundRunning && queued.length === 0) return Promise.resolve();
      return new Promise((resolve) => idleWaiters.push(resolve));
    },
    /** Store a result that was verified elsewhere, so the next identical question is a cache hit. */
    seed(book, detail, facts, result) { cache.set(keyOf(book, detail, facts), result); },
    /** Uncached re-evaluation with the independent cross-check, for share links and receipts. */
    async verify(payload) {
      try {
        return await call('/verify', { book: payload.book, revision: payload.revision, detail: payload.detail, facts: payload.facts });
      } catch (e) {
        // The edition changed under the page: refresh the list (this drops its snapshot) before reporting the refusal.
        if (e instanceof ApiError && e.code === 'stale_revision') await api.loadBooks().catch(() => {});
        throw e;
      }
    },
    clear() { cache.clear(); },
  };
  return api;
}
