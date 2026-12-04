// Reproducible, capped, streaming benchmark of adaptive teaching.
//
// For every non-empty conjunction of N Boolean fields (63 for N = 6) a fresh policy is built. The
// owner's intent is a hidden rule "late when every field in the conjunction is true". The disputed
// case is all-true (expected yes) and the protected case is all-false (expected no). The benchmark
// drives the real startTeaching / answerTeaching / acceptCandidate (or, with --via cli, the real
// `finite teach` and `finite accept` commands), answers each question from the hidden rule, then
// compares the accepted policy's decision on every one of the 2^N assignments with the hidden rule.
//
//   node finite/bench/teaching-benchmark.mjs [--fields 6] [--seed 1] [--cap 63] [--via api|cli]
//                                            [--max-questions 12] [--max-ms N]
//
// One JSON line per target is written as it completes (nothing is kept but a histogram), then a
// summary line. Limits: --fields <= 8, --cap bounds the targets, --max-questions bounds one
// target, --max-ms stops early and says so. `digest` covers every deterministic field, so two
// runs with the same arguments print the same digest. Timings and evaluation counts are reported
// but excluded from it. Human questions (answers the owner must give) are counted separately from
// clicks (find rules + answers + approve in the web flow).

import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import {
  createBlankTable, edit, approveRow, startTeaching, answerTeaching, acceptCandidate, compile, evaluate,
  clearTeachingCache, teachingStats, resetTeachingStats, sha256, importPolicyDocument, openPolicyFile, POLICY_FILE,
} from '../index.mjs';

export const MAX_FIELDS = 8;
// Recorded on every row the benchmark makes. A label for automation, not a person's approval.
export const BENCH_APPROVER = 'benchmark-automation (not an owner approval)';
const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(HERE, '..', 'cli.mjs');

export const fieldNames = (n) => Array.from({ length: n }, (_, i) => `f${i + 1}`);

/** A fresh table every call: n Boolean fields, default "no", nothing else. */
export function freshPolicy(n) {
  let t = createBlankTable(`conjunctions-${n}`);
  for (const f of fieldNames(n)) t = edit(t, { type: 'addField', name: f, values: [false, true] });
  for (const o of ['no', 'yes']) t = edit(t, { type: 'addOutcome', outcome: o });
  t = edit(t, { type: 'addRow', row: { id: 'D', when: {}, effect: { decide: 'no' }, source: 'By default the answer is no.' } });
  return approveRow(t, 'D', { approvedBy: BENCH_APPROVER });
}

const allValue = (n, v) => Object.fromEntries(fieldNames(n).map((f) => [f, v]));
export const disputedCase = (n) => ({ facts: allValue(n, true), expected: 'yes' });
export const protectedCase = (n) => ({ facts: allValue(n, false), expected: 'no' });
export const targetFields = (mask, n) => fieldNames(n).filter((_, i) => mask & (1 << i));
const intended = (fields, facts) => (fields.every((f) => facts[f] === true) ? 'yes' : 'no');

/** Every assignment of n Booleans, in a fixed order. */
export function* assignments(n) {
  for (let m = 0; m < 1 << n; m++) yield Object.fromEntries(fieldNames(n).map((f, i) => [f, Boolean(m & (1 << i))]));
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Target masks in a seeded order (Fisher-Yates), so a capped run is a reproducible sample. */
export function targetOrder(n, seed) {
  const masks = Array.from({ length: (1 << n) - 1 }, (_, i) => i + 1);
  const rnd = mulberry32(seed);
  for (let i = masks.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [masks[i], masks[j]] = [masks[j], masks[i]];
  }
  return masks;
}

const score = (table, fields, n) => {
  const c = compile(table);
  let correct = 0;
  let total = 0;
  for (const facts of assignments(n)) {
    const r = evaluate(c, facts);
    total++;
    if (r.kind === 'decided' && r.outcome === intended(fields, facts)) correct++;
  }
  return { correct, total };
};

function runViaApi(n, fields, maxQuestions) {
  const table = freshPolicy(n);
  let session = startTeaching(table, { repair: disputedCase(n), protect: protectedCase(n) });
  let questions = 0;
  while (session.status === 'ambiguous') {
    if (questions >= maxQuestions) return { error: `more than ${maxQuestions} questions` };
    session = answerTeaching(table, session, { facts: session.question.facts, expected: intended(fields, session.question.facts), approvedBy: BENCH_APPROVER });
    questions++;
  }
  if (session.status !== 'resolved') return { error: `session ended as ${session.status}` };
  const done = acceptCandidate(table, session, { approvedBy: BENCH_APPROVER, source: 'Benchmark rule for the hidden conjunction.', approveOverrides: true });
  return { questions, final: done.table };
}

function runViaCli(n, fields, maxQuestions) {
  const dir = mkdtempSync(join(tmpdir(), 'finite-bench-'));
  try {
    const policy = join(dir, 'policy.json');
    const sessionFile = join(dir, 'session.json');
    writeFileSync(policy, JSON.stringify(freshPolicy(n)));
    const run = (...args) => {
      const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
      if (r.status !== 0 && r.status !== 1) throw new Error(`finite ${args[0]} exited ${r.status}: ${r.stderr}`);
      return JSON.parse(r.stdout);
    };
    let report = run('teach', policy, '--repair', JSON.stringify(disputedCase(n)), '--protect', JSON.stringify(protectedCase(n)), '--session-out', sessionFile, '--force');
    let questions = 0;
    while (report.status === 'ambiguous') {
      if (questions >= maxQuestions) return { error: `more than ${maxQuestions} questions` };
      report = run('teach', policy, '--session', sessionFile, '--expect', intended(fields, report.question.facts), '--by', BENCH_APPROVER, '--session-out', sessionFile, '--force');
      questions++;
    }
    if (report.status !== 'resolved') return { error: `session ended as ${report.status}` };
    const out = join(dir, 'next.json');
    run('accept', policy, '--session', sessionFile, '--by', BENCH_APPROVER, '--source', 'Benchmark rule for the hidden conjunction.', '--approve-overrides', '--policy-out', out);
    const doc = JSON.parse(readFileSync(out, 'utf8'));
    return { questions, final: doc.format === POLICY_FILE ? openPolicyFile(doc) : importPolicyDocument(doc) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const quantile = (sorted, q) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)] : null);
const median = (sorted) => {
  if (!sorted.length) return null;
  const m = sorted.length >> 1;
  return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
};

/**
 * Stream one result per target, then a summary. An async generator, so a caller can stop early
 * and nothing but the question histogram is retained.
 */
export async function* streamTeachingBenchmark({ fields: n = 6, seed = 1, cap = Infinity, via = 'api', maxQuestions = 2 * n + 2, maxMs = Infinity } = {}) {
  if (!Number.isInteger(n) || n < 1 || n > MAX_FIELDS) throw new RangeError(`fields must be a whole number from 1 to ${MAX_FIELDS}.`);
  if (!['api', 'cli'].includes(via)) throw new RangeError('via must be "api" or "cli".');
  const order = targetOrder(n, seed).slice(0, Math.max(0, cap));
  const started = Date.now();
  const hist = new Map();
  const lines = [];
  let correct = 0;
  let total = 0;
  let failures = 0;
  let evaluations = 0;
  let truncated = null;
  let done = 0;
  for (const mask of order) {
    if (Date.now() - started > maxMs) { truncated = 'max-ms'; break; }
    const fields = targetFields(mask, n);
    clearTeachingCache(); // every target is a fresh policy: nothing is reused from another target
    resetTeachingStats();
    const t0 = performance.now();
    const run = (via === 'cli' ? runViaCli : runViaApi)(n, fields, maxQuestions);
    const ms = Math.round((performance.now() - t0) * 100) / 100;
    const s = run.error ? { correct: 0, total: 1 << n } : score(run.final, fields, n);
    const line = {
      type: 'target', mask, fields, questions: run.error ? null : run.questions,
      clicks: run.error ? null : run.questions + 2, correct: s.correct, total: s.total, ...(run.error ? { error: run.error } : {}),
    };
    if (run.error) failures++; else hist.set(run.questions, (hist.get(run.questions) ?? 0) + 1);
    correct += s.correct;
    total += s.total;
    evaluations += via === 'api' ? teachingStats.evaluations : 0;
    lines.push(sha256(JSON.stringify(line)));
    done++;
    yield { ...line, ms, evaluations: via === 'api' ? teachingStats.evaluations : null };
  }
  const counts = [...hist].sort((a, b) => a[0] - b[0]);
  const sorted = counts.flatMap(([q, k]) => Array(k).fill(q));
  yield {
    type: 'summary', fields: n, seed, via, cap: Number.isFinite(cap) ? cap : null, maxQuestions,
    targets: done, planned: order.length, failures, truncated,
    correct, total,
    questions: { median: median(sorted), p95: quantile(sorted, 0.95), max: sorted.at(-1) ?? null, histogram: Object.fromEntries(counts) },
    digest: sha256(lines.join('\n')),
    ms: Date.now() - started, evaluations: via === 'api' ? evaluations : null,
  };
}

// ---- Command line ------------------------------------------------------------

function parse(argv) {
  const out = {};
  const num = (k, v) => { if (!/^\d+$/.test(v ?? '')) throw new RangeError(`--${k} needs a whole number.`); return Number(v); };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new RangeError(`Unexpected argument "${a}".`);
    const k = a.slice(2);
    if (k === 'fields') out.fields = num(k, argv[++i]);
    else if (k === 'seed') out.seed = num(k, argv[++i]);
    else if (k === 'cap') out.cap = num(k, argv[++i]);
    else if (k === 'max-questions') out.maxQuestions = num(k, argv[++i]);
    else if (k === 'max-ms') out.maxMs = num(k, argv[++i]);
    else if (k === 'via') out.via = argv[++i];
    else throw new RangeError(`Unknown option --${k}.`);
  }
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    let last;
    for await (const line of streamTeachingBenchmark(parse(process.argv.slice(2)))) {
      process.stdout.write(`${JSON.stringify(line)}\n`);
      last = line;
    }
    process.exitCode = last.failures === 0 && last.correct === last.total ? 0 : 1;
  } catch (e) {
    process.stderr.write(`${JSON.stringify({ ok: false, error: { message: e.message } })}\n`);
    process.exitCode = 2;
  }
}
