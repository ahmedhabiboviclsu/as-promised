// CPU and interaction benchmarks for the review workbench, kept apart from the correctness tests.
//
//   LOOM_BENCH=1 node --test web/test/review-workbench-bench.browser.test.mjs
//
// Without LOOM_BENCH the file is skipped, so ordinary runs stay fast and are not made flaky by machine load. With it,
// each measurement is printed and checked against a deliberately generous budget (about ten times what a current
// laptop needs), so only a real regression, such as an accidentally quadratic loop, fails.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findBrowser, launch } from './cdp.mjs';
import { startHarness } from './review-workbench-harness.mjs';
import { prepare, decideAll, compareAll } from '../public/js/features/review-workbench/engine.mjs';
import { planRepair, newScopeState, choose, summarize } from '../public/js/features/review-workbench/scope.mjs';
import { assess } from '../public/js/features/review-workbench/amend.mjs';
import { renderSource } from '../public/js/features/review-workbench/book.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const bench = process.env.LOOM_BENCH === '1';
const skipAll = bench ? false : 'set LOOM_BENCH=1 to run the benchmarks';
const skipBrowser = skipAll || (exe ? false : 'no Chromium-family browser found');

/** 6 inputs of 6 values = 46,656 assignments (under the 50,000 limit), 9 rules with priorities. */
function bigBook() {
  const vals = ['v0', 'v1', 'v2', 'v3', 'v4', 'v5'];
  const inputs = Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f'].map((n) => [n, vals]));
  const rules = [{ id: 'R1', source: 'By default nothing is granted.', when: {}, then: { decide: 'none' }, overrides: [], status: 'approved' }];
  for (let i = 0; i < 8; i++) {
    const n = ['a', 'b', 'c', 'd', 'e', 'f'][i % 6];
    rules.push({ id: `R${i + 2}`, source: `Rule ${i + 2} grants when ${n} is v${i % 6}.`, when: { [n]: `v${i % 6}`, ...(i > 5 ? { f: 'v1' } : {}) }, then: { decide: i % 2 ? 'grant' : 'partial' }, overrides: i === 7 ? ['R1', 'R2'] : ['R1'], status: 'approved' });
  }
  return { name: 'big', inputs, derived: {}, rules, precedents: [] };
}
/** A repair case whose result differs from what it should be, and a protected case that keeps its current result. */
function scenario(p) {
  const at = (v) => ({ a: v, b: v, c: v, d: v, e: v, f: v });
  const now = (v) => decideAll(p).find((r) => Object.values(r.facts).every((x) => x === v)).outcome;
  const repairFacts = at('v3');
  const wanted = ['grant', 'partial', 'none'].find((o) => o !== now('v3'));
  return { repair: { facts: repairFacts, expected: wanted }, protect: { id: 'protect', facts: at('v4'), expected: now('v4') } };
}
const time = (fn) => { const t = performance.now(); const r = fn(); return { ms: performance.now() - t, r }; };
const report = (name, ms, budget) => { console.log(`  bench ${name}: ${ms.toFixed(1)} ms (budget ${budget} ms)`); assert.ok(ms < budget, `${name} took ${ms.toFixed(0)} ms, budget ${budget} ms`); };

test('engine CPU: validate and compile, decide every assignment, compare two books', { skip: skipAll }, () => {
  const book = bigBook();
  const t1 = time(() => prepare(book));
  assert.ok(t1.r.ok, JSON.stringify(t1.r.errors));
  report('prepare', t1.ms, 500);
  const t2 = time(() => decideAll(t1.r));
  assert.equal(t2.r.length, 46656);
  report('decide 46,656 assignments', t2.ms, 8000);
  const next = structuredClone(book); next.rules.push({ id: 'R10', source: 'Extra.', when: { a: 'v0', b: 'v0' }, then: { decide: 'grant' }, overrides: ['R1', 'R2'], status: 'approved' });
  const p2 = prepare(next);
  const t3 = time(() => compareAll(t1.r, p2));
  assert.ok(t3.r.changed.length > 0);
  report('compare 46,656 assignments', t3.ms, 15000);
});

test('scope planning CPU: every candidate scope of a six-field book', { skip: skipAll }, () => {
  const p = prepare(bigBook());
  const cases = scenario(p);
  const { repair } = cases; const protect = [cases.protect];
  const t = time(() => planRepair(p, { repair, protect }));
  console.log(`  ${t.r.scopes.length} scopes, ${t.r.scopes.filter((s) => s.plausible).length} plausible`);
  assert.equal(t.r.scopes.length, 64);
  report('plan 64 scopes over 46,656 assignments', t.ms, 20000);
  const t2 = time(() => { let st = newScopeState(); for (const f of ['a', 'b', 'c']) st = choose(st, f, 'keep'); return summarize(t.r, st); });
  report('narrow by owner choices', t2.ms, 50);
});

let h; let browser; let tmp;
before(async () => {
  if (skipBrowser) return;
  h = await startHarness();
  browser = await launch(exe);
  tmp = mkdtempSync(join(tmpdir(), 'loom-rw-bench-'));
});
after(async () => {
  if (skipBrowser) return;
  await release(
    () => browser?.close(),
    () => closeServer(h?.server),
    () => tmp && rmSync(tmp, { recursive: true, force: true }),
  );
});

const J = JSON.stringify;
test('browser CPU: mount, import a 46,656-assignment book, edit the proposal, narrow a scope', { skip: skipBrowser }, async () => {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  const t0 = Date.now();
  await p.goto(`${h.url}/review`);
  await p.waitFor(`document.getElementById('main').dataset.reviewReady === 'true'`);
  report('mount to ready (wall clock, includes module loading)', Date.now() - t0, 8000);

  const book = bigBook();
  writeFileSync(join(tmp, 'big.json'), JSON.stringify(book));
  writeFileSync(join(tmp, 'big.md'), renderSource(book));
  const t1 = Date.now();
  await p.setFiles('[data-testid=baseline-json]', [join(tmp, 'big.json')]);
  await p.waitFor(`document.querySelector('[data-testid=baseline-info]')`, 'imported', 20000);
  report('import and read the baseline', Date.now() - t1, 8000);

  // Choose the cases: the repair case and a protected case, then time the scope listing.
  const sc = scenario(prepare(book));
  await p.eval(`(() => { const s = window.__ctx.session; s.setCase('repair', { facts: ${J(sc.repair.facts)}, expected: ${J(sc.repair.expected)} }); })()`);
  const t2 = await p.eval(`(() => { const s = window.__ctx.session; const t = performance.now(); s.setCase('protect', { expected: ${J(sc.protect.expected)}, facts: ${J(sc.protect.facts)} }); return performance.now() - t; })()`);
  await p.waitFor(`document.querySelector('[data-testid=scope-keep-a]')`, 'scopes listed');
  report('plan scopes in the page (64 candidates over 46,656 assignments)', t2, 30000);

  // Edit the proposal JSON: assessment runs every assignment on both books.
  const next = structuredClone(book); next.rules.push({ id: 'R10', source: 'Extra.', when: { a: 'v0', b: 'v0' }, then: { decide: 'grant' }, overrides: ['R1', 'R2'], status: 'approved' });
  const t3 = await p.eval(`(() => { const s = window.__ctx.session; const t = performance.now(); s.editProposal(${J(JSON.stringify(next))}); s.editSource(${J(renderSource(next))}); return performance.now() - t; })()`);
  report('assess an edited proposal (both books, every assignment)', t3, 30000);
  const t4 = Date.now();
  await p.waitFor(`/modeled decisions change/.test(document.querySelector('[data-testid=impact-summary]')?.innerText ?? '')`, 'impact shown', 20000);
  report('paint the impact table after an edit', Date.now() - t4, 5000);

  // Interaction cost: choosing a scope field repaints only the scope panel.
  const t5 = await p.eval(`(async () => { const b = document.querySelector('[data-testid=scope-keep-a]'); const t = performance.now(); b.click(); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); return performance.now() - t; })()`);
  report('click Keep on a scope field to next frame', t5, 1500);
  assert.deepEqual(p.errors, []);
  await p.close();
});
