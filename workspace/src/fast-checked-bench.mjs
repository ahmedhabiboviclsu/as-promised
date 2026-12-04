#!/usr/bin/env node
// Checked fresh-entry benchmark: take a brand-new, untrusted policy, VALIDATE it, compile it, then trace
// 1, 16 or 256 distinct fact sets. Validation is inside the clock on every fresh policy, on every side.
//
//   node src/fast-checked-bench.mjs [--rounds 19] [--iters 40] [--seed 7] [--no-json] [--json]
//
// Sides (all timed per iteration on a fresh structuredClone, which is not timed):
//   original   the original validateBook (test/validate-reference.mjs) + compileBook + decide
//   checked    prepareBook (the production validate + compile pipeline) + decide
//   trusted    compileBook + decide, NO validation. For a policy somebody already validated. It is reported
//              in its own column and is never a substitute for `checked`: an untrusted policy needs `checked`.
// Before timing, for every workload book: diagnostics of `checked` equal `original` (fields and order), the
// compiled books give equal decisions, and 256 full-trace decisions per book equal decideReference.
// A second group measures the normal entry itself (workspace.prepareCandidate, which every loader and review path uses):
//   entryOriginal  what the entry did before: original validator on the parsed book, structuredClone + deepFreeze, then compileBook
//   entry          prepareCandidate as shipped: clone, one prepareBook on the clone, freeze
// Both include the clone, freeze and the entry's bookkeeping, so that ratio is the whole entry, not just validation.
// Rounds alternate which side runs first; each round reports the median iteration; speedups are medians of
// per-round ratios (above 1 means the first-named side is slower, i.e. original/checked).
//
// The prepared (warm) path is unchanged by this work and is measured by src/fast-bench.mjs.
import { performance } from 'node:perf_hooks';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { compileBook, decide, decideReference, factsAt, combinationCount } from './engine.mjs';
import { prepareCandidate } from './workspace.mjs';
import { PreparedCache } from './cache.mjs';
import { deepFreeze } from './json.mjs';
import { validateBook, errorsOf } from './book.mjs';
import { prepareBook } from './prepare.mjs';
import { validateBookReference } from '../test/validate-reference.mjs';
import { overlapProgram, mixedProgram, prng } from './fast-fresh-bench.mjs';

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const ROUNDS = Number(opt('rounds', 19));
const ITERS = Number(opt('iters', 40));
const SEED = Number(opt('seed', 7));
const JSON_OUT = !argv.includes('--no-json');
const median = (a) => { const s = [...a].sort((x, y) => x - y); const h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };

export function workloads(seed = SEED) {
  const checked = (b) => { const errs = errorsOf(validateBook(b)); if (errs.length) throw new Error(`${b.name}: ${errs[0].message}`); return b; };
  return [
    { name: 'overlap61', books: [checked(overlapProgram(seed))] },
    { name: 'heldout8', books: Array.from({ length: 8 }, (_, i) => checked(overlapProgram(seed * 1000 + 101 + i))) },
    { name: 'mixed', books: [checked(mixedProgram(seed + 5))] },
  ];
}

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

export const SIDES = {
  original: (book) => { const errs = errorsOf(validateBookReference(book)); if (errs.length) throw new Error('invalid'); return compileBook(book); },
  checked: (book) => { const p = prepareBook(book); if (!p.valid) throw new Error('invalid'); return p.compiled; },
  trusted: (book) => compileBook(book),
  entryOriginal: (book) => {
    const errs = errorsOf(validateBookReference(book));
    if (errs.length) throw new Error('invalid');
    JSON.stringify(book).length; // the entry sized its cache charge from the book text
    return compileBook(deepFreeze(structuredClone(book)));
  },
  entry: (book) => {
    const e = prepareCandidate({ cache: new PreparedCache() }, { parsed: { book, sha256: 'bench' } });
    if (!e.valid) throw new Error('invalid');
    return e.compiled;
  },
};

/** Diagnostics, compiled books and every decision agree between the sides. Returns the number of decisions compared. */
export function verify(wls) {
  let n = 0;
  for (const w of wls) for (const b of w.books) {
    const a = validateBookReference(structuredClone(b));
    const p = prepareBook(structuredClone(b));
    if (JSON.stringify(a) !== JSON.stringify(p.diagnostics)) throw new Error(`${b.name}: diagnostics differ`);
    const viaEntry = prepareCandidate({ cache: new PreparedCache() }, { parsed: { book: structuredClone(b), sha256: 'verify' } });
    if (!viaEntry.valid || JSON.stringify(a) !== JSON.stringify(viaEntry.diagnostics)) throw new Error(`${b.name}: entry diagnostics differ`);
    const ref = compileBook(structuredClone(b));
    for (const f of factSets(b, 256, 1)) {
      const want = decideReference(ref, f);
      for (const side of Object.values(SIDES)) {
        const c = side(structuredClone(b));
        if (!isDeepStrictEqual(decide(c, f), want)) throw new Error(`${w.name}/${b.name}: decision differs for ${JSON.stringify(f)}`);
      }
      n++;
    }
  }
  return n;
}

function iteration(side, book, facts, size, offset) {
  const clone = structuredClone(book);
  let len = 0;
  const t0 = performance.now();
  const c = SIDES[side](clone);
  for (let i = 0; i < size; i++) {
    const r = decide(c, facts[(offset + i) % facts.length]);
    len += JSON_OUT ? JSON.stringify(r).length : r.trace.length + 1;
  }
  const t = performance.now() - t0;
  if (len === 0) throw new Error('empty output');
  return t * 1000;
}

function paired(w, size, names) {
  const facts = w.books.map((b, i) => factSets(b, 256, 11 + i));
  const per = names.map(() => []);
  for (let round = -2; round < ROUNDS; round++) {
    const order = names.map((_, i) => i);
    if (round % 2) order.reverse();
    const meds = new Array(names.length);
    for (const s of order) {
      const times = [];
      for (let it = 0; it < ITERS; it++) {
        const bi = it % w.books.length;
        times.push(iteration(names[s], w.books[bi], facts[bi], size, it * 7));
      }
      meds[s] = median(times);
    }
    if (round >= 0) names.forEach((_, s) => per[s].push(meds[s]));
  }
  const out = { workload: w.name, decisionsPerPolicy: size };
  names.forEach((n, i) => { out[`${n}Us`] = +median(per[i]).toFixed(1); });
  const ratio = (i, j) => +median(per[i].map((x, r) => x / per[j][r])).toFixed(2);
  // Distribution of the per-round paired ratios of side 0 over side 1 (above 1: side 0 slower).
  const dist = (i, j) => {
    const q = per[i].map((x, r) => x / per[j][r]).sort((a, b) => a - b);
    return { min: +q[0].toFixed(2), p25: +q[q.length >> 2].toFixed(2), median: +median(q).toFixed(2), p75: +q[(q.length * 3) >> 2].toFixed(2), max: +q[q.length - 1].toFixed(2), roundsAboveOne: q.filter((x) => x > 1).length, rounds: q.length };
  };
  if (names[0] === 'original') {
    out.originalOverChecked = ratio(0, 1);
    out.checkedOverTrusted = ratio(1, 2);
    out.originalOverCheckedRounds = dist(0, 1);
  } else {
    out.entryOriginalOverEntry = ratio(0, 1);
    out.entryOriginalOverEntryRounds = dist(0, 1);
  }
  return out;
}

async function main() {
  const wls = workloads();
  const verified = verify(wls);
  const names = ['original', 'checked', 'trusted'];
  const rows = [];
  for (const w of wls) for (const n of [1, 16, 256]) rows.push(paired(w, n, names));
  for (const w of wls) for (const n of [1, 16, 256]) rows.push(paired(w, n, ['entryOriginal', 'entry']));
  const conditions = {
    node: process.version, platform: `${process.platform} ${process.arch}`, cpu: os.cpus()[0]?.model?.trim(), cores: os.cpus().length,
    rounds: ROUNDS, itersPerRound: ITERS, warmupRounds: 2, seed: SEED, verifiedDecisionsPerSide: verified,
    timed: `validation + compile + N decide${JSON_OUT ? ' + JSON.stringify per result' : ''} on a fresh clone; clone not timed. `
      + '`trusted` skips validation and answers a different question than `original`/`checked`.',
  };
  if (argv.includes('--json')) { console.log(JSON.stringify({ conditions, rows }, null, 2)); return; }
  console.log('Conditions:', JSON.stringify(conditions));
  for (const r of rows) console.log(JSON.stringify(r));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
