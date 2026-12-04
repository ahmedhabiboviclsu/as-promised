// First-use benchmark of the public typed preparation: node typed/public-first-use-bench.mjs [--base <typed dir>] [--rounds 21] [--n 200] [--docs a,b] [--modes compile,prepare,probe]
//
// What a process pays the first time it sees a policy document, as opposed to the cost of using a policy it already holds.
// Every timed call gets a document object that has never been compiled: the documents of a round are parsed from the same
// JSON text beforehand (outside the timed loop), so no identity cache can answer and each call copies, validates and
// compiles its own. Both sides see the same text. With --base, another copy of the typed directory (for example a snapshot
// taken before a change) is loaded beside this one; the sides alternate in order each round after three warm-up rounds, and
// the median microseconds per call, the ratio new/base and the lower-quartile ratio are printed per document.
// Without --base the checkout is compared with itself (ratio ~1), which shows the noise of the machine.
//
//   compile   compilePublicTyped(doc)                                   the generic preparation
//   prepare   prepareExploreTyped(doc)                                  compile plus the explore program (consult, probe, what-if)
//   probe     probeChangesTyped(prepare(before), prepare(after), seed, { limit: 4 })   two documents and four tested edits
//
// The answers of the two sides are compared as JSON text for every document before any time is reported; a document whose
// answers differ is listed as INVALID and not timed.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); return i < 0 ? dflt : args[i + 1]; };
const here = path.dirname(fileURLToPath(import.meta.url));
const ROUNDS = Number(opt('--rounds', 21));
const N = Number(opt('--n', 200));
const MODES = opt('--modes', 'compile,prepare,probe').split(',');
const baseDir = opt('--base', null);

const loadSide = async (dir) => {
  const at = (f) => import(pathToFileURL(path.join(dir, f)).href);
  const [runtime, explore] = await Promise.all([at('public-runtime.mjs'), at('public-explore.mjs')]);
  return { compile: runtime.compilePublicTyped, prepare: explore.prepareExploreTyped, probe: explore.probeChangesTyped };
};
const sides = { new: await loadSide(here), base: baseDir ? await loadSide(path.resolve(baseDir)) : await loadSide(here) };

const { listPublicExamples, loadPublicExample } = await import('./examples-public/index.mjs');
const { loadArchivedPublicExample } = await import('./examples-public/archived.mjs');
const file = (name) => readFileSync(path.join(here, '..', 'calculation-policies', `${name}.json`), 'utf8');
const WORKLOADS = [];
for (const { name } of listPublicExamples()) {
  WORKLOADS.push({ name, before: JSON.stringify(loadArchivedPublicExample(name, 'before')), after: JSON.stringify(loadArchivedPublicExample(name, 'after')), seed: JSON.stringify(loadPublicExample(name).facts) });
}
for (const name of ['invoice-payment', 'library-lending']) WORKLOADS.push({ name: `file:${name}`, before: file(name), after: file(name), seed: null });
const tiny = JSON.stringify({ format: 'loom-typed-1', inputs: { a: { type: 'integer', min: 0, max: 100 }, b: { type: 'boolean' } }, steps: [{ id: 'S', source: 'sum', expr: { op: 'add', args: [{ ref: 'a' }, 1] } }], outputs: { s: 'S' } });
WORKLOADS.push({ name: 'tiny flat', before: tiny, after: tiny, seed: '{"a":3,"b":true}' });
const wanted = opt('--docs', null)?.split(',');

const ACTIONS = {
  compile: (s, w, docs) => s.compile(docs[0]),
  prepare: (s, w, docs) => s.prepare(docs[0]),
  probe: (s, w, docs) => s.probe(s.prepare(docs[0]), s.prepare(docs[1]), docs[2], { limit: 4 }),
};
const documents = (w) => [JSON.parse(w.before), JSON.parse(w.after), w.seed === null ? null : JSON.parse(w.seed)];
const answer = (mode, side, w) => {
  const r = ACTIONS[mode](side, w, documents(w));
  return JSON.stringify(mode === 'probe' ? r : mode === 'prepare' ? { book: r.book, outputs: r.outputs } : { book: r.book, types: [r.inputTypes, r.stepTypes, r.outputTypes] });
};
const median = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];
const lower = (a) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 4)];

console.log(`node ${process.version}, ${ROUNDS} rounds of ${N} calls per side and document, 3 warm-up rounds, order alternates${baseDir ? `, base ${baseDir}` : ', no base (self comparison)'}`);
for (const mode of MODES) {
  console.log(`\n${mode}`);
  for (const w of WORKLOADS) {
    if (wanted && !wanted.includes(w.name)) continue;
    if (mode === 'probe' && w.seed === null) continue;
    let same = true;
    try { same = answer(mode, sides.new, w) === answer(mode, sides.base, w); } catch { same = false; }
    if (!same) { console.log(`  ${w.name.padEnd(22)} INVALID: the two sides answer differently`); continue; }
    const t = { new: [], base: [] };
    for (let r = 0; r < ROUNDS + 3; r++) {
      for (const side of r % 2 ? ['new', 'base'] : ['base', 'new']) {
        const pool = Array.from({ length: N }, () => documents(w));
        const act = ACTIONS[mode], s = sides[side];
        const start = performance.now();
        for (let i = 0; i < N; i++) act(s, w, pool[i]);
        if (r >= 3) t[side].push((performance.now() - start) / N * 1000);
      }
    }
    console.log(`  ${w.name.padEnd(22)} base ${median(t.base).toFixed(1).padStart(7)} us   new ${median(t.new).toFixed(1).padStart(7)} us   new/base ${(median(t.new) / median(t.base)).toFixed(3)}  (lower quartile ${(lower(t.new) / lower(t.base)).toFixed(3)})`);
  }
}
