// The consult client's prefetch queue and the reachable-neighbour list, without a browser. The client talks to the real
// API handler through an injected fetch; gates control the order in which the replies arrive.
import test from 'node:test';
import assert from 'node:assert/strict';
import { handleConsultApi, resetConsultApiCache } from '../features/public-consult-api.mjs';
import { PRELOAD_LIMIT, createClient, factsOf, reachableNeighbours } from '../public/js/features/public-consult-model.mjs';

resetConsultApiCache();
const { books } = handleConsultApi({ method: 'GET', path: '/api/consult/books' }).body;
const airline = books.find((b) => b.slug === 'airline-refunds');
const synthetic = { slug: 'wide', revision: 'a'.repeat(64), inputs: Object.fromEntries(['a', 'b', 'c'].map((k) => [k, Array.from({ length: 50 }, (_, i) => `${k}${i}`)])) };

/** A fetch that answers from the real handler. `gate(path, body)` may hold a reply until the test releases it. */
function realFetch({ gate = async () => {} } = {}) {
  const log = [];
  let active = 0;
  let peak = 0;
  const fetch = async (url, init) => {
    const path = url.replace('/api/consult', '');
    const body = init?.method === 'POST' ? JSON.parse(init.body) : undefined;
    log.push(`${path}${body ? ` ${body.detail} ${JSON.stringify(body.facts)}` : ''}`);
    active++; peak = Math.max(peak, active);
    try {
      await gate(path, body);
      const r = handleConsultApi({ method: body ? 'POST' : 'GET', path: `/api/consult${path}`, body });
      return { ok: r.status < 300, status: r.status, json: async () => r.body };
    } finally { active--; }
  };
  return { fetch, log, peak: () => peak };
}

const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const flush = () => new Promise((r) => setTimeout(r, 0));

test('reachable neighbours: the suggested values, then the values either side of the field last changed', () => {
  const answers = [['fare', 'standard'], ['disruption', 'none']];
  const next = { key: 'cancelled_within_24h', values: [false, true] };
  const list = reachableNeighbours(airline, answers, next, { field: 'fare' });
  assert.deepEqual(list, [
    { cancelled_within_24h: false, disruption: 'none', fare: 'standard' },
    { cancelled_within_24h: true, disruption: 'none', fare: 'standard' },
    { disruption: 'none', fare: 'flex' },
    { disruption: 'none', fare: 'basic' },
  ]);
  assert.equal(new Set(list.map((f) => JSON.stringify(f))).size, list.length, 'nothing repeats');
  assert.ok(!list.some((f) => JSON.stringify(f) === JSON.stringify(factsOf(answers))), 'the current answers are not listed');
});

test('reachable neighbours at the end of a domain have one side only', () => {
  assert.deepEqual(reachableNeighbours(airline, [['fare', 'award']], null, { field: 'fare' }), [{ fare: 'flex' }]);
  assert.deepEqual(reachableNeighbours(airline, [['fare', 'basic']], null, { field: 'fare' }), [{ fare: 'standard' }]);
});

test('without a field every other value of every answer is listed, then each removal', () => {
  const all = reachableNeighbours(airline, [['fare', 'basic'], ['disruption', 'none']], null);
  assert.equal(all.length, 3 + 3 + 2);
  assert.ok(all.some((f) => f.fare === 'award' && f.disruption === 'none'));
  assert.ok(all.some((f) => f.disruption === undefined && f.fare === 'basic'), 'removing disruption');
  assert.ok(all.some((f) => f.fare === undefined && f.disruption === 'none'), 'removing fare');
});

test('nextOnly keeps just the suggested question, as the previous prefetch did', () => {
  const next = { key: 'ticket_state', values: ['unused', 'partly_used', 'no_show'] };
  assert.deepEqual(reachableNeighbours(airline, [['fare', 'flex']], next, { nextOnly: true }), [
    { fare: 'flex', ticket_state: 'unused' }, { fare: 'flex', ticket_state: 'partly_used' }, { fare: 'flex', ticket_state: 'no_show' },
  ]);
});

test('the list is bounded for any book: the sum of domain sizes is capped by the limit, not their product', () => {
  const answers = [['a', 'a5'], ['b', 'b0'], ['c', 'c0']];
  const big = reachableNeighbours(synthetic, answers, { key: 'a', values: synthetic.inputs.a }, {});
  assert.equal(big.length, PRELOAD_LIMIT, 'the product of the domains would be 125,000 questions');
  assert.equal(reachableNeighbours(synthetic, answers, null, { field: 'a' }).length, 2, 'one keypress either side of a5');
  assert.equal(reachableNeighbours(synthetic, answers, null, { limit: 5 }).length, 5);
});

test('a suggested key the answers already contain is not listed twice, and the current value is skipped', () => {
  const list = reachableNeighbours(airline, [['fare', 'basic']], { key: 'fare', values: ['basic', 'flex'] }, { field: 'fare' });
  assert.deepEqual(list, [{ fare: 'flex' }, { fare: 'standard' }]);
});

test('the client sends prefetch questions one at a time, and a foreground question for a queued one jumps the queue', async () => {
  const gates = new Map();
  const net = realFetch({
    gate: async (path, body) => {
      if (!body) return;
      const g = deferred();
      gates.set(JSON.stringify(body.facts), g);
      await g.promise;
    },
  });
  const client = createClient({ fetch: net.fetch });
  await client.loadBooks();
  const b = client.books.find((x) => x.slug === 'airline-refunds');
  const q1 = { fare: 'basic' }; const q2 = { fare: 'standard' }; const q3 = { fare: 'award' };
  client.prefetch(b, 'outcome', [q1, q2, q3]);
  await flush();
  assert.equal(net.peak(), 1, 'one background request at a time');
  assert.deepEqual(net.log, ['/books', '/query outcome {"fare":"basic"}']);
  // The user asks for q3 while q1 is on the wire: q3 starts at once, and q2 stays queued behind the prefetch.
  const answer = client.query(b, 'outcome', q3);
  await flush();
  assert.equal(client.stats.promoted, 1);
  assert.equal(net.log.at(-1), '/query outcome {"fare":"award"}', 'the foreground question went out before the rest of the queue');
  assert.equal(net.log.some((l) => l.includes('standard')), false, 'the second prefetch has not started');
  gates.get(JSON.stringify(q1)).resolve();
  gates.get(JSON.stringify(q3)).resolve();
  assert.equal((await answer).compatible, 24, 'fare award: 24 of 96');
  await flush();
  gates.get(JSON.stringify(q2)).resolve();
  await client.idle();
  assert.equal(client.stats.prefetched, 3);
  assert.ok(client.peek(b, 'outcome', q2), 'the queued question was answered and cached');
});

test('a foreground question for a prefetch already on the wire joins it: one request, counted as a wait', async () => {
  const hold = deferred();
  const net = realFetch({ gate: async (path, body) => { if (body && body.facts.fare === 'flex') await hold.promise; } });
  const client = createClient({ fetch: net.fetch });
  await client.loadBooks();
  const b = client.books.find((x) => x.slug === 'airline-refunds');
  client.prefetch(b, 'outcome', [{ fare: 'flex' }]);
  await flush();
  const joined = client.query(b, 'outcome', { fare: 'flex' });
  hold.resolve();
  assert.equal((await joined).compatible, 24);
  assert.equal(net.log.filter((l) => l.includes('flex')).length, 1, 'only one request for the question');
  assert.equal(client.stats.joined, 1);
  assert.equal(client.stats.promoted, 0);
  assert.equal(client.stats.misses, 0, 'a prefetch that the user waits for is a join, not a miss');
});

test('a new prefetch list replaces the queue that has not started, and cached questions are skipped', async () => {
  const hold = deferred();
  const net = realFetch({ gate: async (path, body) => { if (body && body.facts.fare === 'basic') await hold.promise; } });
  const client = createClient({ fetch: net.fetch });
  await client.loadBooks();
  const b = client.books.find((x) => x.slug === 'airline-refunds');
  await client.query(b, 'outcome', { fare: 'award' }); // cached: a prefetch of it is skipped
  client.prefetch(b, 'outcome', [{ fare: 'basic' }, { fare: 'standard' }, { fare: 'flex' }]);
  await flush();
  client.prefetch(b, 'outcome', [{ fare: 'flex' }, { fare: 'award' }]); // standard is dropped; flex is queued again
  hold.resolve();
  await client.idle();
  const sent = net.log.filter((l) => l.startsWith('/query')).map((l) => l.replace('/query outcome ', ''));
  assert.deepEqual(sent, ['{"fare":"award"}', '{"fare":"basic"}', '{"fare":"flex"}']);
  assert.equal(client.stats.prefetched, 4, 'three from the first list and one from the replacement');
});

test('verify is never answered from the cache: every share check reaches the server', async () => {
  const net = realFetch();
  const client = createClient({ fetch: net.fetch });
  await client.loadBooks();
  const b = client.books.find((x) => x.slug === 'airline-refunds');
  await client.query(b, 'outcome', { fare: 'flex' });
  const payload = { book: b.slug, revision: b.revision, detail: 'outcome', facts: { fare: 'flex' } };
  assert.equal((await client.verify(payload)).check.ok, true);
  assert.equal((await client.verify(payload)).check.ok, true);
  assert.equal(net.log.filter((l) => l.startsWith('/verify')).length, 2);
});

test('idle resolves at once when nothing is queued, and waits for the queue otherwise', async () => {
  const client = createClient({ fetch: realFetch().fetch });
  await client.idle();
  await client.loadBooks();
  const b = client.books.find((x) => x.slug === 'airline-refunds');
  client.prefetch(b, 'outcome', [{ fare: 'basic' }, { fare: 'award' }]);
  await client.idle();
  assert.ok(client.peek(b, 'outcome', { fare: 'award' }));
  assert.ok(client.peek(b, 'outcome', { fare: 'basic' }));
});
