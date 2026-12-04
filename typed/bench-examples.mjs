#!/usr/bin/env node
// Public example benchmark and review-file writer.
//
//   node typed/bench-examples.mjs [iterations]   time compilePublicTyped(...).evaluate over every example's named
//                                                cases (before and after, trace on and off) and one review each
//   node typed/bench-examples.mjs --write-reviews   regenerate calculation-policies/*.review.json
//   node typed/bench-examples.mjs --check-reviews   exit 1 when a review file differs from its definition
//
// Each timed evaluation gets fresh fact objects; nothing is cached between evaluations.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compilePublicTyped } from './public-runtime.mjs';
import {
  PUBLIC_EXAMPLE_NAMES, buildReviewDocument, formatReviewDocument, loadPublicExample, reviewDocumentPath, reviewPublicExample,
} from './examples-public/index.mjs';

const fresh = (v) => JSON.parse(JSON.stringify(v));

export function reviewFileStatus() {
  return PUBLIC_EXAMPLE_NAMES.filter((n) => reviewDocumentPath(n)).map((name) => {
    const file = reviewDocumentPath(name);
    const want = formatReviewDocument(buildReviewDocument(name));
    let have = null;
    try { have = readFileSync(file, 'utf8'); } catch { /* missing */ }
    return { name, file, want, current: have === want };
  });
}

export function benchExamples(iterations = 200, log = console.log) {
  const rows = [];
  for (const name of PUBLIC_EXAMPLE_NAMES) {
    const ex = loadPublicExample(name);
    const cases = ex.profile.cases.map((c) => c.facts);
    for (const variant of ['before', 'after']) {
      const t0 = performance.now();
      const compiled = compilePublicTyped(ex[variant]);
      const compileMs = performance.now() - t0;
      for (const trace of [true, false]) {
        let n = 0, checksum = 0;
        const s = performance.now();
        for (let i = 0; i < iterations; i++) {
          for (const f of cases) { const r = compiled.evaluate(fresh(f), { trace }); checksum += r.trace.length + Object.keys(r.outputs).length; n++; }
        }
        const ms = performance.now() - s;
        rows.push({ name, variant, trace, evaluations: n, usPerEval: (ms * 1000) / n, compileMs, checksum });
        log(`${name.padEnd(14)} ${variant.padEnd(6)} trace ${trace ? 'on ' : 'off'} ${String(n).padStart(7)} evals ${((ms * 1000) / n).toFixed(2).padStart(8)} us/eval  compile ${compileMs.toFixed(2)} ms`);
      }
    }
    const s = performance.now();
    const { report } = reviewPublicExample(name);
    log(`${name.padEnd(14)} review ${report.total} cases, ${report.changed} changed, ${report.explanationOnly} explanation only, passed ${report.passed} in ${(performance.now() - s).toFixed(1)} ms`);
  }
  return rows;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = process.argv[2];
  if (arg === '--write-reviews') {
    for (const r of reviewFileStatus()) { if (!r.current) writeFileSync(r.file, r.want); console.log(`${r.current ? 'unchanged' : 'wrote    '} ${r.file}`); }
  } else if (arg === '--check-reviews') {
    const stale = reviewFileStatus().filter((r) => !r.current);
    for (const r of stale) console.log(`stale ${r.file}`);
    process.exitCode = stale.length ? 1 : 0;
  } else {
    const n = arg === undefined ? 200 : Number(arg);
    if (!Number.isSafeInteger(n) || n < 1) { console.error('usage: bench-examples.mjs [iterations] | --write-reviews | --check-reviews'); process.exitCode = 2; }
    else benchExamples(n);
  }
}
