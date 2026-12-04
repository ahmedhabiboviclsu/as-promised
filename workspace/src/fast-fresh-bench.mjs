#!/usr/bin/env node
// Fresh-compilation benchmark: compile a just-cloned policy, then trace 1, 16 or 256 distinct fact sets.
//
//   node src/fast-fresh-bench.mjs [--rounds 15] [--iters 40] [--seed 7] [--json] [--no-json]
//                                 [--baseline path/to/other/engine.mjs]
//
// Workloads (all generated here, all with checked content: every book passes validateBook):
//   overlap61   one 61-rule policy over 8 Boolean inputs with 3 derived facts, overlapping conditions,
//               overrides, conflicts and gaps;
//   heldout8    eight further unseen 61-rule programs of the same family, different seeds, one per iteration;
//   mixed       a held-out program with string and Boolean domains of different sizes, derived chains
//               two levels deep, drafts and overrides.
// Each iteration: structuredClone of the book (not timed), then timed compileBook + N decide calls with
// full traces on N distinct fact sets, each result JSON-serialized (the cited output; --no-json skips it). The reference side
// does the same with decideReference. Before timing, every decision of every workload is checked against
// the reference (deepEqual on full results). Paired rounds alternate which side runs first; each round
// reports the median iteration; the speedup is the median over rounds of reference/fast.
import { performance } from 'node:perf_hooks';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { compileBook, decide, decideReference, factsAt, combinationCount } from './engine.mjs';
import { validateBook, errorsOf } from './book.mjs';

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const ROUNDS = Number(opt('rounds', 15));
const ITERS = Number(opt('iters', 40));
const SEED = Number(opt('seed', 7));
const JSON_OUT = !argv.includes('--no-json');

export const prng = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pad = (i) => String(i).padStart(2, '0');

/** 61 rules over 8 Booleans; R00-R08 derive d0..d2, the rest decide (some test derived facts). */
export function overlapProgram(seed) {
  const r = prng(seed);
  const inputs = {};
  for (let i = 0; i < 8; i++) inputs[`b${i}`] = [false, true];
  const derived = { d0: [true, false], d1: [true, false], d2: [true, false] };
  const rules = [];
  for (let i = 0; i < 61; i++) {
    const when = {};
    const k = 1 + Math.floor(r() * 3);
    for (let q = 0; q < k; q++) when[`b${Math.floor(r() * 8)}`] = r() < 0.5;
    const rule = { id: `R${pad(i)}`, source: `Clause ${i}: the policy sentence for rule ${i}.`, when, status: 'approved', overrides: [] };
    if (i < 9) rule.then = { set: { [`d${i % 3}`]: r() < 0.5 } };
    else {
      if (r() < 0.3) when[`d${Math.floor(r() * 3)}`] = r() < 0.5;
      rule.then = { decide: ['allow', 'deny', 'review'][Math.floor(r() * 3)] };
      for (let j = 9; j < i; j++) if (r() < 0.04) rule.overrides.push(`R${pad(j)}`);
    }
    rules.push(rule);
  }
  return { name: `overlap-${seed}`, inputs, derived, rules, precedents: [] };
}

/** Held-out program of a different shape: mixed domains, two-level derived chain, drafts. */
export function mixedProgram(seed) {
  const r = prng(seed);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const inputs = {
    region: ['north', 'south', 'east', 'west'], tier: ['basic', 'plus', 'pro'], paid: [true, false],
    channel: ['web', 'phone', 'store', 'partner', 'other'], late: [false, true], member: [true, false],
  };
  const derived = { risk: ['low', 'high'], route: ['auto', 'manual', 'escalate'] };
  const names = Object.keys(inputs);
  const rules = [];
  for (let i = 0; i < 48; i++) {
    const when = {};
    const k = 1 + Math.floor(r() * 3);
    for (let q = 0; q < k; q++) { const f = pick(names); when[f] = pick(inputs[f]); }
    const rule = { id: `M${pad(i)}`, source: `Section ${i}. Mixed clause ${i}.`, when, status: r() < 0.08 ? 'draft' : 'approved', overrides: [] };
    if (i < 6) rule.then = { set: { risk: pick(derived.risk) } };
    else if (i < 12) { when.risk = pick(derived.risk); rule.then = { set: { route: pick(derived.route) } }; }
    else {
      if (r() < 0.4) when.route = pick(derived.route);
      rule.then = { decide: pick(['refund', 'credit', 'deny', 'review']) };
      for (let j = 12; j < i; j++) if (r() < 0.05) rule.overrides.push(`M${pad(j)}`);
    }
    rules.push(rule);
  }
  return { name: `mixed-${seed}`, inputs, derived, rules, precedents: [] };
}

function checked(book) {
  const errs = errorsOf(validateBook(book));
  if (errs.length) throw new Error(`${book.name}: ${errs[0].message}`);
  return book;
}

/** Distinct complete fact sets, deterministic, spread over the space. */
function factSets(book, count, seed) {
  const c = compileBook(book);
  const total = combinationCount(c);
  const r = prng(seed);
  const seen = new Set();
  const out = [];
  while (out.length < Math.min(count, total)) {
    const i = Math.floor(r() * total);
    if (!seen.has(i)) { seen.add(i); out.push(factsAt(c, i)); }
  }
  return out;
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); const h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };

export function workloads(seed = SEED) {
  return [
    { name: 'overlap61', books: [checked(overlapProgram(seed))] },
    { name: 'heldout8', books: Array.from({ length: 8 }, (_, i) => checked(overlapProgram(seed * 1000 + 101 + i))) },
    { name: 'mixed', books: [checked(mixedProgram(seed + 5))] },
  ];
}

/** Every decision of every workload agrees with the reference (full results). Returns the count. */
export function verify(wls, engines) {
  let n = 0;
  for (const w of wls) for (const b of w.books) {
    for (const f of factSets(b, 256, 1)) {
      for (const e of engines) {
        const c = e.compileBook(structuredClone(b));
        const want = decideReference(compileBook(b), f);
        if (!isDeepStrictEqual(e.decide(c, f), want)) throw new Error(`${w.name}/${b.name}: decision differs for ${JSON.stringify(f)}`);
        if (!isDeepStrictEqual(e.decide(c, f), want)) throw new Error(`${w.name}/${b.name}: repeat decision differs`);
      }
      n++;
    }
  }
  return n;
}

function iteration(engine, book, facts, n, offset) {
  const clone = structuredClone(book);
  let len = 0;
  const t0 = performance.now();
  const c = engine.compileBook(clone);
  for (let i = 0; i < n; i++) {
    const r = engine.decide(c, facts[(offset + i) % facts.length]);
    len += JSON_OUT ? JSON.stringify(r).length : r.trace.length + 1;
  }
  const t = performance.now() - t0;
  if (len === 0) throw new Error('empty output');
  return t * 1000;
}

function pairedFresh(sides, w, n) {
  const facts = w.books.map((b, i) => factSets(b, 256, 11 + i));
  const per = sides.map(() => []);
  for (let round = -2; round < ROUNDS; round++) {
    const order = sides.map((_, i) => i);
    if (round % 2) order.reverse();
    const meds = new Array(sides.length);
    for (const s of order) {
      const times = [];
      for (let it = 0; it < ITERS; it++) {
        const bi = it % w.books.length;
        times.push(iteration(sides[s].engine, w.books[bi], facts[bi], n, it * 7));
      }
      meds[s] = median(times);
    }
    if (round >= 0) sides.forEach((_, s) => per[s].push(meds[s]));
  }
  const out = { workload: w.name, decisionsPerCompile: n };
  sides.forEach((s, i) => { out[`${s.name}Us`] = +median(per[i]).toFixed(1); });
  // Speedups are medians of per-round ratios; above 1 means the fast side is quicker.
  out.fastVsReference = +median(per[0].map((x, r) => x / per[1][r])).toFixed(2);
  if (sides.length > 2) out.fastVsBaseline = +median(per[2].map((x, r) => x / per[1][r])).toFixed(2);

  return out;
}

async function main() {
  const reference = { name: 'reference', engine: { compileBook, decide: decideReference } };
  const fast = { name: 'fast', engine: { compileBook, decide } };
  const sides = [reference, fast];
  const basePath = opt('baseline', null);
  if (basePath) {
    const m = await import(pathToFileURL(path.resolve(basePath)).href);
    sides.push({ name: 'baseline', engine: { compileBook: m.compileBook, decide: m.decide } });
  }
  const wls = workloads();
  const verified = verify(wls, sides.map((s) => s.engine));
  const rows = [];
  for (const w of wls) for (const n of [1, 16, 256]) rows.push(pairedFresh(sides, w, n));
  const conditions = {
    node: process.version, platform: `${process.platform} ${process.arch}`, cpu: os.cpus()[0]?.model?.trim(), cores: os.cpus().length,
    rounds: ROUNDS, itersPerRound: ITERS, warmupRounds: 2, seed: SEED, baseline: basePath,
    verifiedDecisions: verified, engines: sides.map((s) => s.name),
    timed: `compileBook(fresh structuredClone) + N decide${JSON_OUT ? ' + JSON.stringify per result' : ''}; clone not timed`,
  };
  if (argv.includes('--json')) { console.log(JSON.stringify({ conditions, rows }, null, 2)); return; }
  console.log('Conditions:', JSON.stringify(conditions));
  for (const r of rows) console.log(JSON.stringify(r));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
