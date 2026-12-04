// Benchmark and conformance driver for finite/scope-fast.mjs. Node-only, so it lives in finite/bench (the finite root stays browser-safe).
//
//   node finite/bench/scope-fast-bench.mjs [--domain bool|regular] [--fields 6] [--values 4] [--reps 15]
//                                    [--profile explicit|listed|public] [--reviewed markdown|clause] [--cold]
//
// For every non-empty conjunction of the fields (63 for six Booleans; 15 for four fields of four values)
// a fresh book is made. The owner's hidden rule is "the decision changes when every field in the conjunction
// has the fix case's value". The disputed case has every field at the fix value; the preserved case has every
// field at the base value. Questions are answered from the hidden rule.
//
// Profiles:
//   explicit  outcomes ['no','yes'] declared; default rule D decides no; expected yes (the original bench).
//   listed    outcomes ['ordinary','special'] declared; default R1 decides ordinary; expected special.
//   public    no outcomes list (the public checked format); default R1 decides ordinary, written as `then`;
//             expected special, a new outcome that only the new rule decides.
// Reviewed text: `markdown` supplies a document with the new paragraph; `clause` supplies one sentence.
//
// Timed (per interview): fresh preparation + every inspect + build, including the build's own verification.
// Not timed: the independent exhaustive re-check with finite/engine.mjs. `--cold` clears the caches first.

import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { importPolicyDocument, compile, evaluate } from '../index.mjs';
import { prepareScopeInterview, clearScopeCache } from '../scope-fast.mjs';

export const fieldNames = (n) => Array.from({ length: n }, (_, i) => `f${i + 1}`);
export const BOOL = [false, true];
export const REGULAR = ['a', 'b', 'c', 'd'];

export const PROFILES = {
  explicit: { outcomes: ['no', 'yes'], base: 'no', hi: 'yes', ruleId: 'D', style: 'effect' },
  listed: { outcomes: ['ordinary', 'special'], base: 'ordinary', hi: 'special', ruleId: 'R1', style: 'then' },
  public: { outcomes: null, base: 'ordinary', hi: 'special', ruleId: 'R1', style: 'then' },
};

/** A fresh book + source: `n` fields over `values`, default rule with the profile's base outcome. */
export function freshBook(n, values = BOOL, profile = 'explicit') {
  const p = PROFILES[profile];
  if (!p) throw new RangeError(`Unknown profile ${profile}.`);
  const rule = { id: p.ruleId, source: `By default the answer is ${p.base}.`, when: {}, overrides: [], status: 'approved' };
  rule[p.style] = p.style === 'then' ? { decide: p.base } : { decide: p.base };
  const book = {
    name: `scope-${n}x${values.length}-${profile}`,
    inputs: Object.fromEntries(fieldNames(n).map((f) => [f, [...values]])),
    derived: {},
    rules: [rule],
    precedents: [],
  };
  if (p.outcomes) book.outcomes = [...p.outcomes];
  return { book, source: `# ${book.name}\n\n${rule.id}. ${rule.source}\n` };
}

const fixValue = (values) => values[values.length - 1];
const baseValue = (values) => values[0];

export const casePair = (n, values, profile = 'explicit') => ({
  fix: Object.fromEntries(fieldNames(n).map((f) => [f, fixValue(values)])),
  preserve: Object.fromEntries(fieldNames(n).map((f) => [f, baseValue(values)])),
  expected: PROFILES[profile].hi,
});

export const targetFields = (mask, n) => fieldNames(n).filter((_, i) => mask & (1 << i));
export const intended = (fields, facts, values, profile = 'explicit') =>
  (fields.every((f) => facts[f] === fixValue(values)) ? PROFILES[profile].hi : PROFILES[profile].base);

export function* assignments(n, values) {
  const idx = Array(n).fill(0);
  for (;;) {
    yield Object.fromEntries(fieldNames(n).map((f, i) => [f, values[idx[i]]]));
    let i = n - 1;
    for (; i >= 0; i--) { if (++idx[i] < values.length) break; idx[i] = 0; }
    if (i < 0) return;
  }
}

/** One interview from scratch. Returns what the caller needs; does no independent checking. */
export function interview(n, values, fields, { cold = false, profile = 'explicit', reviewed = 'markdown' } = {}) {
  if (cold) clearScopeCache();
  const input = freshBook(n, values, profile);
  const pair = casePair(n, values, profile);
  const iv = prepareScopeInterview(input, pair, PROFILES[profile].ruleId);
  const answers = [];
  let s = iv.inspect(answers);
  while (s.question) {
    answers.push({ index: s.question.index, change: intended(fields, s.question.facts, values, profile) === PROFILES[profile].hi });
    s = iv.inspect(answers);
  }
  const rid = PROFILES[profile].ruleId;
  const text = reviewed === 'clause'
    ? `Apply the reviewed ${PROFILES[profile].hi} terms.`
    : `${input.source}\n${newId(input.book)}. When ${fields.join(' and ')} are at the disputed values, the answer is ${PROFILES[profile].hi}.\n`;
  const built = iv.build(answers, text);
  return { questions: answers.length, built, last: s };
}

/** The id the module gives the new rule when none is passed (first free `A<n>`). */
function newId(book) {
  const ids = new Set(book.rules.map((r) => r.id));
  for (let i = 1; ; i++) if (!ids.has(`A${i}`)) return `A${i}`;
}

/** Independent check with finite/engine.mjs (not part of the timed work). */
export function independentScore(built, n, values, fields, profile = 'explicit') {
  const c = compile(importPolicyDocument({ book: built.book }));
  let correct = 0;
  let total = 0;
  for (const facts of assignments(n, values)) {
    const r = evaluate(c, facts);
    total++;
    if (r.kind === 'decided' && r.outcome === intended(fields, facts, values, profile)) correct++;
  }
  return { correct, total };
}

const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
const median = (sorted) => { const m = sorted.length >> 1; return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2; };

export function runBenchmark({ domain = 'bool', fields: n = 6, values = null, reps = 15, cold = false, profile = 'explicit', reviewed = 'markdown' } = {}) {
  const vals = values ?? (domain === 'bool' ? BOOL : REGULAR);
  const masks = Array.from({ length: (1 << n) - 1 }, (_, i) => i + 1);
  const run = (fields, c) => interview(n, vals, fields, { cold: c, profile, reviewed });
  const questions = [];
  let correct = 0;
  let total = 0;
  for (const mask of masks) {
    const fields = targetFields(mask, n);
    const { questions: q, built } = run(fields, false);
    const s = independentScore(built, n, vals, fields, profile);
    questions.push(q);
    correct += s.correct;
    total += s.total;
  }
  // Timing: each rep runs every target once, after one unmeasured warm-up pass.
  for (const mask of masks) run(targetFields(mask, n), cold);
  const times = [];
  for (let r = 0; r < reps; r++) {
    for (const mask of masks) {
      const t0 = performance.now();
      run(targetFields(mask, n), cold);
      times.push(performance.now() - t0);
    }
  }
  times.sort((a, b) => a - b);
  const qs = [...questions].sort((a, b) => a - b);
  const hist = {};
  for (const q of qs) hist[q] = (hist[q] ?? 0) + 1;
  return {
    domain, profile, reviewed, fields: n, values: vals.length, assignments: vals.length ** n, targets: masks.length, correct, total,
    questions: { median: median(qs), p95: quantile(qs, 0.95), max: qs.at(-1), histogram: hist },
    ms: { median: +median(times).toFixed(4), p95: +quantile(times, 0.95).toFixed(4), min: +times[0].toFixed(4), samples: times.length },
    cold,
  };
}

function parse(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--cold') o.cold = true;
    else if (k === '--domain') o.domain = argv[++i];
    else if (k === '--fields') o.fields = Number(argv[++i]);
    else if (k === '--values') o.values = REGULAR.slice(0, Number(argv[++i]));
    else if (k === '--reps') o.reps = Number(argv[++i]);
    else if (k === '--profile') o.profile = argv[++i];
    else if (k === '--reviewed') o.reviewed = argv[++i];
    else throw new RangeError(`Unknown option ${k}`);
  }
  return o;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = runBenchmark(parse(process.argv.slice(2)));
  process.stdout.write(`${JSON.stringify(r)}\n`);
  process.exitCode = r.correct === r.total ? 0 : 1;
}
