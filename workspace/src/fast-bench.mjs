#!/usr/bin/env node
// Local benchmark for prepared finite decisions: reference interpreter vs the prepared fast path.
//
//   node src/fast-bench.mjs [--rounds 15] [--reps 40] [--seed 1] [--json] [--no-cold]
//
// Everything runs offline in this process (plus short child processes for the cold-start numbers).
// Each scenario runs the reference and the fast path in alternating, paired rounds on the identical
// input stream, and reports the per-round time of each plus the median of the paired ratios.
// Outputs the conditions (node, CPU, load sizes, seeds) with the results so numbers can be compared.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { compileBook, decide, decideReference, decideShared, decideJson, factsAt, combinationCount, clearFastCaches } from './engine.mjs';
import { FastDecider } from './fast-decide.mjs';
import { readBookText, validateBook, errorsOf } from './book.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? Number(argv[i + 1]) : dflt; };
const flag = (name) => argv.includes(`--${name}`);
const ROUNDS = opt('rounds', 15);
const REPS = opt('reps', 40);
const SEED = opt('seed', 1);
const SET_COUNT = 146;

const prng = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// ---- books -------------------------------------------------------------------------------------

/** A larger synthetic book with derived facts, overrides and many unseen combinations. */
function syntheticBook() {
  const inputs = {};
  for (let i = 0; i < 6; i++) inputs[`f${i}`] = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  inputs.vip = [true, false];
  const rules = [
    { id: 'S01', source: 'Group one members are trusted.', when: { f0: 'a' }, then: { set: { trusted: true } }, overrides: [], status: 'approved' },
    { id: 'S02', source: 'Group two members are not trusted.', when: { f1: 'b' }, then: { set: { trusted: false } }, overrides: ['S01'], status: 'approved' },
    { id: 'S03', source: 'Trusted VIPs may enter.', when: { trusted: true, vip: true }, then: { decide: 'enter' }, overrides: [], status: 'approved' },
  ];
  for (let i = 4; i <= 14; i++) {
    rules.push({ id: `S${String(i).padStart(2, '0')}`, source: `Synthetic rule ${i}.`, when: { [`f${i % 6}`]: 'abcdefgh'[i % 8], [`f${(i + 1) % 6}`]: 'abcdefgh'[(i * 3) % 8] }, then: { decide: i % 3 ? 'allow' : 'deny' }, overrides: i % 4 === 0 ? [`S${String(i - 1).padStart(2, '0')}`] : [], status: 'approved' });
  }
  return { name: 'synthetic-large', inputs, derived: { trusted: [true, false] }, rules, precedents: [] };
}

function loadBooks() {
  const books = [];
  const dir = path.resolve(here, '../../catalog/rulebooks');
  if (existsSync(dir)) {
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
      try {
        const { book } = readBookText(readFileSync(path.join(dir, file), 'utf8'), file);
        if (!errorsOf(validateBook(book)).length) books.push({ label: file.replace(/\.json$/, ''), book });
      } catch { /* skip unreadable books */ }
    }
  }
  const synth = syntheticBook();
  const sCompiled = errorsOf(validateBook(synth)).length ? null : synth;
  return { books, synth: sCompiled };
}

// ---- measurement -------------------------------------------------------------------------------

const median = (a) => { const s = [...a].sort((x, y) => x - y); const h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
const quant = (a, q) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * q))];

/** Nanoseconds per call for `fn` over the whole `stream`, repeated `reps` times. */
function timeStream(fn, stream, reps) {
  let sink = 0;
  const t0 = performance.now();
  for (let r = 0; r < reps; r++) for (let i = 0; i < stream.length; i++) sink += fn(stream[i]).trace.length;
  const ns = ((performance.now() - t0) * 1e6) / (reps * stream.length);
  if (sink < 0) console.log(sink);
  return ns;
}

/**
 * Paired comparison. `setup()` returns {base(item), fast(item), stream, reps}; it is called afresh each
 * round for each side so cache state at the start of a round is the same (and never leaks between sides).
 */
function paired(name, makePair, rounds = ROUNDS) {
  const base = [];
  const fast = [];
  const ratios = [];
  let note;
  for (let r = -2; r < rounds; r++) { // two untimed warmup rounds
    const first = r % 2 === 0; // alternate which side goes first
    const a = makePair();
    const b = makePair();
    let tb;
    let tf;
    if (first) { tb = timeStream(a.base, a.stream, a.reps); tf = timeStream(b.fast, b.stream, b.reps); }
    else { tf = timeStream(b.fast, b.stream, b.reps); tb = timeStream(a.base, a.stream, a.reps); }
    note = b.note?.();
    if (r < 0) continue;
    base.push(tb);
    fast.push(tf);
    ratios.push(tb / tf);
  }
  return { name, baseNs: median(base), fastNs: median(fast), baseP90: quant(base, 0.9), fastP90: quant(fast, 0.9), speedupMedianPaired: median(ratios), speedupMin: Math.min(...ratios), note };
}

const jsonOf = (fn) => (item) => { const r = fn(item); JSON.stringify(r); return r; };

function run() {
  const { books, synth } = loadBooks();
  const all = books.map((b) => ({ label: b.label, c: compileBook(b.book) }));
  if (synth) all.push({ label: synth.name, c: compileBook(synth) });
  if (!all.length) throw new Error('no books to benchmark');
  const catalogOnly = all.filter((b) => b.label !== 'synthetic-large');

  // The 146 hot fact sets: spread over the catalog books (or all books when the catalog is missing).
  const pool = catalogOnly.length ? catalogOnly : all;
  const rnd = prng(SEED);
  const hot = [];
  for (let i = 0; i < SET_COUNT; i++) {
    const b = pool[i % pool.length];
    hot.push({ c: b.c, facts: factsAt(b.c, Math.floor(rnd() * combinationCount(b.c))) });
  }

  // Stream with half repeats of the hot sets and half draws from the whole space of all books (unseen unless drawn twice).
  const mixedStream = [];
  const rnd2 = prng(SEED + 1);
  for (let i = 0; i < SET_COUNT * 4; i++) {
    if (i % 2 === 0) mixedStream.push(hot[Math.floor(rnd2() * hot.length)]);
    else { const b = all[Math.floor(rnd2() * all.length)]; mixedStream.push({ c: b.c, facts: factsAt(b.c, Math.floor(rnd2() * combinationCount(b.c))) }); }
  }
  const synthItem = all.find((b) => b.label === 'synthetic-large');
  const unseenStream = [];
  if (synthItem) {
    const rnd3 = prng(SEED + 2);
    const total = combinationCount(synthItem.c);
    for (let i = 0; i < SET_COUNT * 4; i++) unseenStream.push({ c: synthItem.c, facts: factsAt(synthItem.c, Math.floor(rnd3() * total)) });
  }

  const ref = (it) => decideReference(it.c, it.facts);
  const results = [];

  // Fresh compiled copies per round so each round starts with empty caches for the fast side.
  const fresh = (items) => {
    const map = new Map();
    clearFastCaches(); // identical content would otherwise share a warm decider across rounds
    return items.map((it) => {
      if (!map.has(it.c)) map.set(it.c, compileBook(it.c.__book ?? bookOf(it.c)));
      return { c: map.get(it.c), facts: it.facts };
    });
  };
  const bookOf = (c) => allBooks.get(c);
  const allBooks = new Map();
  for (const b of books) allBooks.set(all.find((x) => x.label === b.label).c, b.book);
  if (synth) allBooks.set(synthItem.c, synth);

  results.push(paired('hot repeats (146 sets, warm)', () => {
    const items = fresh(hot);
    for (const it of items) decide(it.c, it.facts); // warm
    return { base: ref, fast: (it) => decide(it.c, it.facts), stream: items, reps: REPS };
  }));
  results.push(paired('hot repeats, full cited JSON (decide + JSON.stringify)', () => {
    const items = fresh(hot);
    for (const it of items) decide(it.c, it.facts);
    return { base: jsonOf(ref), fast: jsonOf((it) => decide(it.c, it.facts)), stream: items, reps: REPS };
  }));
  results.push(paired('hot repeats, full cited JSON text via decideJson (cached string)', () => {
    const items = fresh(hot);
    for (const it of items) decideJson(it.c, it.facts);
    return { base: jsonOf(ref), fast: (it) => ({ trace: decideJson(it.c, it.facts) }), stream: items, reps: REPS };
  }));
  results.push(paired('hot repeats, shared frozen result', () => {
    const items = fresh(hot);
    for (const it of items) decideShared(it.c, it.facts);
    return { base: ref, fast: (it) => decideShared(it.c, it.facts), stream: items, reps: REPS };
  }));
  results.push(paired('mixed 50% repeat / 50% unseen (empty caches at round start)', () => {
    const items = fresh(mixedStream);
    return { base: ref, fast: (it) => decide(it.c, it.facts), stream: items, reps: 1, note: () => ({ pass: 'single pass over stream, caches cold at start', length: items.length }) };
  }));
  results.push(paired('mixed, repeated passes (caches warm for the second pass on)', () => {
    const items = fresh(mixedStream);
    return { base: ref, fast: (it) => decide(it.c, it.facts), stream: items, reps: 5 };
  }));
  if (synthItem) {
    results.push(paired('all unseen, large space, cache disabled in effect (2 entries): pure cold compute', () => {
      const c = compileBook(synth);
      const d = new FastDecider(c, decideReference, { maxEntries: 2, maxBytes: 1024 });
      const items = unseenStream.map((it) => ({ c, facts: it.facts }));
      return { base: ref, fast: (it) => d.decide(it.facts), stream: items, reps: REPS };
    }));
    results.push(paired('unseen stream, default cache (cache fills, rarely repeats)', () => {
      const c = compileBook(synth);
      const items = unseenStream.map((it) => ({ c, facts: it.facts }));
      return { base: ref, fast: (it) => decide(it.c, it.facts), stream: items, reps: 1 };
    }));
  }

  // Per-policy hot numbers.
  const perPolicy = [];
  for (const b of pool) {
    const mine = hot.filter((h) => h.c === b.c);
    perPolicy.push({ policy: b.label, sets: mine.length, ...paired(`policy ${b.label}`, () => {
      const items = fresh(mine);
      for (const it of items) decide(it.c, it.facts);
      return { base: ref, fast: (it) => decide(it.c, it.facts), stream: items, reps: REPS * 4 };
    }, Math.max(5, ROUNDS >> 1)) });
  }
  return { results, perPolicy, hotSets: hot.length, policies: pool.map((p) => p.label), books: all.map((b) => ({ label: b.label, combinations: combinationCount(b.c), approvedRules: b.c.approved.length })), allBooks, all };
}

// ---- memory and cold start ---------------------------------------------------------------------

function memory({ all }) {
  if (typeof globalThis.gc !== 'function') return { skipped: 'run with --expose-gc (the launcher does this automatically)' };
  const heap = () => { globalThis.gc(); globalThis.gc(); return process.memoryUsage().heapUsed; };
  const out = [];
  for (const b of all) {
    const book = b.c;
    const total = combinationCount(book);
    const COPIES = 400;
    const base = heap();
    const decs = [];
    const tp = performance.now();
    for (let k = 0; k < COPIES; k++) decs.push(new FastDecider(book, decideReference));
    const prepareUs = ((performance.now() - tp) * 1000) / COPIES;
    const afterPrepare = heap();
    const d = decs[0];
    const preparedKBEach = (afterPrepare - base) / COPIES / 1024;
    const n = Math.min(total, 4096);
    const keep = [];
    for (let i = 0; i < n; i++) keep.push(factsAt(book, Math.floor((i * total) / n)));
    for (const f of keep) d.decide(f);
    const afterFill = heap();
    const s = d.stats();
    out.push({ book: b.label, prepareUs: +prepareUs.toFixed(0), preparedKB: +preparedKBEach.toFixed(1), entries: s.entries, filledKB: +((afterFill - afterPrepare) / 1024).toFixed(1), bytesPerEntry: s.entries ? Math.round((afterFill - afterPrepare) / s.entries) : 0, estimatedBytes: s.estimatedBytes, maxBytes: s.maxBytes, d: undefined });
    d.clear();
    if (decs.length !== COPIES) throw new Error('unreachable'); // keeps the prepared copies alive until here
  }
  return out.map(({ d, ...r }) => r);
}

function coldChild(label) {
  const t0 = performance.now();
  const dir = path.resolve(here, '../../catalog/rulebooks');
  const file = path.join(dir, `${label}.json`);
  const { book } = readBookText(readFileSync(file, 'utf8'), label);
  const t1 = performance.now();
  const c = compileBook(book);
  const t2 = performance.now();
  const f = factsAt(c, 0);
  const mode = argv[argv.indexOf('--mode') + 1];
  const t3 = performance.now();
  const r = mode === 'ref' ? decideReference(c, f) : decide(c, f);
  const t4 = performance.now();
  const r2 = mode === 'ref' ? decideReference(c, factsAt(c, combinationCount(c) - 1)) : decide(c, factsAt(c, combinationCount(c) - 1));
  const t5 = performance.now();
  process.stdout.write(JSON.stringify({ load: t1 - t0, compile: t2 - t1, firstDecide: t4 - t3, secondDecide: t5 - t4, ok: !!(r && r2) }));
}

function cold(labels) {
  const out = [];
  const self = fileURLToPath(import.meta.url);
  for (const label of labels) {
    const row = { policy: label };
    for (const mode of ['ref', 'fast']) {
      const runs = [];
      for (let i = 0; i < 7; i++) {
        const p = spawnSync(process.execPath, [self, '--cold-child', label, '--mode', mode], { encoding: 'utf8' });
        if (p.status !== 0) { runs.push(null); continue; }
        runs.push(JSON.parse(p.stdout));
      }
      const good = runs.filter(Boolean);
      row[mode] = good.length ? { compileMs: +median(good.map((x) => x.compile)).toFixed(3), firstDecideMs: +median(good.map((x) => x.firstDecide)).toFixed(3), secondDecideMs: +median(good.map((x) => x.secondDecide)).toFixed(3) } : 'failed';
    }
    out.push(row);
  }
  return out;
}

// ---- main --------------------------------------------------------------------------------------

if (argv.includes('--cold-child')) {
  coldChild(argv[argv.indexOf('--cold-child') + 1]);
} else if (typeof globalThis.gc !== 'function' && !argv.includes('--no-relaunch')) {
  const p = spawnSync(process.execPath, ['--expose-gc', fileURLToPath(import.meta.url), ...argv, '--no-relaunch'], { stdio: 'inherit' });
  process.exit(p.status ?? 1);
} else {
  const started = Date.now();
  const r = run();
  const mem = memory(r);
  const labels = r.policies.filter((p) => existsSync(path.resolve(here, `../../catalog/rulebooks/${p}.json`)));
  const coldRows = flag('no-cold') ? 'skipped (--no-cold)' : cold(labels);
  const conditions = {
    node: process.version, v8: process.versions.v8, platform: `${process.platform} ${process.arch}`, os: os.release(),
    cpu: os.cpus()[0]?.model, cores: os.cpus().length, loadAvg: os.loadavg().map((x) => +x.toFixed(2)),
    rounds: ROUNDS, repsPerRound: REPS, seed: SEED, warmupRounds: 2, hotFactSets: r.hotSets, policies: r.policies, books: r.books,
    method: 'paired alternating rounds, median of per-round ratio (reference ns / fast ns); fresh compiled books and empty caches per round',
    gcExposed: typeof globalThis.gc === 'function', wallSeconds: +((Date.now() - started) / 1000).toFixed(1),
  };
  const report = { conditions, scenarios: r.results, perPolicy: r.perPolicy, memory: mem, coldStart: coldRows };
  if (flag('json')) console.log(JSON.stringify(report, null, 2));
  else {
    const f = (n) => (n >= 1000 ? `${(n / 1000).toFixed(2)}us` : `${n.toFixed(0)}ns`);
    console.log('Conditions:', JSON.stringify(conditions));
    console.log('\nScenario                                                                  reference     fast    median paired speedup (min)');
    for (const s of r.results) console.log(`${s.name.padEnd(74)}${f(s.baseNs).padStart(9)} ${f(s.fastNs).padStart(9)}    ${s.speedupMedianPaired.toFixed(2)}x (${s.speedupMin.toFixed(2)}x)`);
    console.log('\nPer policy, hot repeats:');
    for (const s of r.perPolicy) console.log(`${s.policy.padEnd(26)} sets ${String(s.sets).padStart(3)}  ${f(s.baseNs).padStart(9)} -> ${f(s.fastNs).padStart(9)}  ${s.speedupMedianPaired.toFixed(2)}x`);
    console.log('\nMemory (heap after gc):');
    if (Array.isArray(mem)) for (const m of mem) console.log(`${m.book.padEnd(26)} prepare ${String(m.prepareUs).padStart(5)} us, ${String(m.preparedKB).padStart(6)} KB each;  ${m.entries} cached results = ${String(m.filledKB).padStart(8)} KB (${m.bytesPerEntry} B each; estimate ${m.estimatedBytes} of ${m.maxBytes} cap)`);
    else console.log(mem);
    console.log('\nCold start (separate processes, median of 7, ms):');
    if (Array.isArray(coldRows)) for (const c of coldRows) console.log(`${c.policy.padEnd(26)} reference: ${JSON.stringify(c.ref)}  fast: ${JSON.stringify(c.fast)}`);
    else console.log(coldRows);
  }
}
