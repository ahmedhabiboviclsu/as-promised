// Paired benchmark of the public typed consultation: node typed/public-consult-bench.mjs [--base <typed dir>] [--pairs 17] [--reps 100] [--json]
//
// Two implementations of the same API are loaded side by side: this checkout (the "new" side) and, with --base, another
// copy of the typed directory (the "base" side, for example a snapshot taken before a change). For every workload the
// two sides answer the same inputs; the answers must be byte-for-byte equal (JSON text, key order included) or the
// workload is reported as INVALID and no timing is claimed. Timing: every workload gets a full warm-up on both sides,
// then `pairs` alternating pairs of `reps` calls; the side that goes first flips each pair and the workload order is
// rotated each pair. Reported: median microseconds per call per side, the ratio, and the pair-wise spread.
// Without --base the new side is compared with itself (ratio ~1), which still checks the entry points agree.
//
// Workloads: invoice / library / refinement, each partial and complete, through three entry points:
//   raw       consultPreparedTyped(policyObject, ...)            compiles per call (policy is never cached)
//   prepared  consultPreparedTyped(prepareExploreTyped(p), ...) prepare once, reuse
//   explore   runExplore('consult', { policy: prepared, ... })  CLI / agent / browser entry
// and two fact modes: "same" (one object reused) and "fresh" (a new equal object every call).
import { readFileSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); return i < 0 ? dflt : args[i + 1]; };
const PAIRS = Number(opt('--pairs', 17));
const REPS = Number(opt('--reps', 100));
const JSON_OUT = args.includes('--json');
const here = path.dirname(fileURLToPath(import.meta.url));
const baseDir = opt('--base', null);

const load = async (dir) => {
  const url = (f) => pathToFileURL(path.join(dir, f)).href;
  const ex = await import(url('public-explore.mjs'));
  return { consult: ex.consultPreparedTyped, prepare: ex.prepareExploreTyped, run: ex.runExplore };
};

const policyFile = (name) => JSON.parse(readFileSync(path.join(here, '..', 'calculation-policies', `${name}.json`), 'utf8'));
const ref = (name) => ({ ref: name });
const refinement = () => ({
  format: 'loom-typed-1', name: 'refinement',
  inputs: { anchor: { type: 'integer', min: 0, max: 2 }, choice: { type: 'integer', min: 0, max: 1 }, a: { type: 'boolean' }, b: { type: 'boolean' } },
  steps: [
    { id: 'Zero', source: 'Zero.', expr: 0 },
    { id: 'Anchor', source: 'The anchor.', expr: ref('anchor') },
    { id: 'Pick', source: 'Choice 0 gives zero, otherwise the anchor.', expr: { op: 'choose', branches: [{ when: { op: 'eq', args: [ref('choice'), 0] }, clause: 'Zero' }], fallback: 'Anchor' } },
    { id: 'Enter', source: 'Entry is always allowed.', expr: true },
    { id: 'Fee', source: 'The fee is 5 with a, else 7.', expr: { op: 'if', args: [ref('a'), 5, 7] } },
    { id: 'Both', source: 'Both flags.', expr: { op: 'and', args: [ref('b'), ref('a')] } },
  ],
  outputs: { picked: 'Pick', canEnter: 'Enter', fee: 'Fee', both: 'Both' },
});

// Each input is a function of the call index so "fresh" facts differ in value as well as identity (the answers of
// different indexes may differ; both sides see the same sequence, so equality is checked per index).
const invoiceLines = (k) => Array.from({ length: 1 + (k % 4) }, (_, j) => ({ category: (k + j) % 2 ? 'service' : 'hardware', amount: 100 * (j + 1) + k % 7 }));
const WORKLOADS = [
  { name: 'invoice partial', policy: () => policyFile('invoice-payment'), facts: () => ({}) },
  { name: 'invoice complete', policy: () => policyFile('invoice-payment'), facts: (k) => ({ lines: invoiceLines(k) }) },
  { name: 'library partial (4 completions)', policy: () => policyFile('library-lending'), facts: () => ({ kind: 'book', due: '2026-04-01' }) },
  { name: 'library complete', policy: () => policyFile('library-lending'), facts: (k) => ({ kind: k % 2 ? 'book' : 'equipment', due: '2026-04-01', returned: `2026-04-0${1 + (k % 4)}` }) },
  { name: 'refinement partial', policy: refinement, facts: () => ({ choice: 0 }) },
  { name: 'refinement complete', policy: refinement, facts: (k) => ({ choice: k % 2, anchor: k % 3, a: !!(k % 2), b: !(k % 3) }) },
];

const FRESH_COUNT = 64; // distinct fact sets cycled through in "fresh" mode

function makeSide(api) {
  const side = { api, cases: [] };
  for (const w of WORKLOADS) {
    const prepared = api.prepare(w.policy());
    const sets = Array.from({ length: FRESH_COUNT }, (_, k) => w.facts(k));
    for (const entry of ['raw', 'prepared', 'explore']) {
      for (const mode of ['same', 'fresh']) {
        const same = sets[0];
        const policy = w.policy(); // a private mutable object for the raw entry
        const factsFor = (k) => (mode === 'same' ? same : structuredClone(sets[k % FRESH_COUNT]));
        const call = entry === 'raw' ? (f) => api.consult(policy, f)
          : entry === 'prepared' ? (f) => api.consult(prepared, f)
            : (f) => api.run('consult', { policy: prepared, facts: f }).result;
        side.cases.push({ id: `${w.name} | ${entry} | ${mode}`, workload: w.name, call, factsFor });
      }
    }
  }
  return side;
}

const now = () => performance.now();
function timeBlock(c, reps, k0) {
  let sink = 0;
  const t0 = now();
  for (let i = 0; i < reps; i++) sink += c.call(c.factsFor(k0 + i)).completions ?? 0;
  const us = (now() - t0) * 1000 / reps;
  return { us, sink };
}

const mk = async () => {
  const nw = makeSide(await load(here));
  const bs = baseDir ? makeSide(await load(path.resolve(baseDir))) : makeSide(await load(here));
  return { nw, bs };
};
const { nw, bs } = await mk();

// 1. equality: every case, every fact index, byte for byte (also guards against the answer being mutated by a caller).
const invalid = new Set();
for (let ci = 0; ci < nw.cases.length; ci++) {
  for (let k = 0; k < FRESH_COUNT; k++) {
    const a = JSON.stringify(nw.cases[ci].call(nw.cases[ci].factsFor(k)));
    const b = JSON.stringify(bs.cases[ci].call(bs.cases[ci].factsFor(k)));
    if (a !== b) { invalid.add(nw.cases[ci].id); break; }
  }
}

// 2. full warm-up of every case on both sides (enough calls to reach optimized code), then paired alternating blocks.
for (let w = 0; w < 3; w++) for (let ci = 0; ci < nw.cases.length; ci++) { timeBlock(nw.cases[ci], 300, 0); timeBlock(bs.cases[ci], 300, 0); }

const results = nw.cases.map((c) => ({ id: c.id, nw: [], bs: [] }));
let sink = 0;
for (let p = 0; p < PAIRS; p++) {
  const order = nw.cases.map((_, i) => (i + p) % nw.cases.length); // rotate workload order every pair
  for (const ci of order) {
    const newFirst = (p + ci) % 2 === 0; // alternate which side goes first
    const k0 = p * REPS;
    for (const which of newFirst ? ['nw', 'bs'] : ['bs', 'nw']) {
      const side = which === 'nw' ? nw : bs;
      const r = timeBlock(side.cases[ci], REPS, k0);
      sink += r.sink;
      results[ci][which].push(r.us);
    }
  }
}
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const rows = results.map((r) => {
  const ratios = r.nw.map((x, i) => r.bs[i] / x);
  return { case: r.id, base_us: +med(r.bs).toFixed(2), new_us: +med(r.nw).toFixed(2), speedup: +med(ratios).toFixed(2), worst_pair: +Math.min(...ratios).toFixed(2), best_pair: +Math.max(...ratios).toFixed(2), equal: !invalid.has(r.id) };
});
if (JSON_OUT) console.log(JSON.stringify({ pairs: PAIRS, reps: REPS, base: baseDir, rows }, null, 2));
else {
  console.log(`pairs=${PAIRS} reps=${REPS} base=${baseDir ?? '(none: new vs new)'} sink=${sink}`);
  for (const r of rows) console.log(`${r.case.padEnd(58)} base ${String(r.base_us).padStart(8)} us  new ${String(r.new_us).padStart(8)} us  x${String(r.speedup).padStart(6)}  [${r.worst_pair}..${r.best_pair}]  ${r.equal ? 'equal' : 'INVALID: answers differ'}`);
}
if (invalid.size) process.exitCode = 1;
