// Synthetic cross-format cases. Deterministic: a seeded generator, no files outside this checkout.
import { readFileSync } from 'node:fs';
import { rcRenderSource } from '../../web/public/js/features/replay-compat-engine.mjs';

const here = new URL('../', import.meta.url);
export const readExample = (name) => JSON.parse(readFileSync(new URL(`examples/${name}`, here), 'utf8'));

export const shippingPolicy = () => readExample('shipping.policy.json');
export const expensePolicy = () => readExample('expense.typed.policy.json');

/** Facts in the public typed form: money in minor units, quantity in 1/scale units (typed/public-runtime). */
export const expenseFacts = () => ({
  amount: 7000,
  category: 'meals',
  hasReceipt: true,
  spent: '2025-03-01',
  nights: -3,
  weight: 150,
  tips: [{ cents: 1 }, { cents: 2 }],
});

/** mulberry32 */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A small random finite book. Priorities only point at earlier rules and derived facts only depend on
 * inputs or earlier derived facts, so the book is acyclic. Some books still conflict or leave gaps, on purpose.
 */
export function randomBook(seed) {
  const r = rng(seed);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const nIn = 2 + Math.floor(r() * 3);
  const inputs = {};
  for (let i = 0; i < nIn; i++) {
    const kind = r();
    inputs[`in${i}`] = kind < 0.2 ? [true, false] : Array.from({ length: 2 + Math.floor(r() * 2) }, (_, j) => `v${i}${j}`);
  }
  const names = Object.keys(inputs);
  const derived = {};
  const nDer = Math.floor(r() * 3);
  for (let d = 0; d < nDer; d++) derived[`d${d}`] = ['yes', 'no'];
  const outcomes = ['pay', 'deny', 'review'];
  const rules = [];
  const nRules = 3 + Math.floor(r() * 6);
  for (let i = 0; i < nRules; i++) {
    const when = {};
    for (const n of names) if (r() < 0.4) when[n] = pick(inputs[n]);
    const derivedBefore = Object.keys(derived).filter((d) => rules.some((x) => x.then.set && d in x.then.set));
    for (const d of derivedBefore) if (r() < 0.3) when[d] = pick(['yes', 'no']);
    const then = r() < 0.25 && nDer ? { set: { [`d${Math.floor(r() * nDer)}`]: pick(['yes', 'no']) } } : { decide: pick(outcomes) };
    const overrides = rules.filter(() => r() < 0.25).map((x) => x.id);
    rules.push({ id: `R${i + 1}`, source: `Clause ${i + 1} says ${JSON.stringify(when)} then ${JSON.stringify(then)}.`, when, then, overrides, status: r() < 0.85 ? 'approved' : 'draft' });
  }
  const book = { name: `fuzz-${seed}`, inputs, derived, rules, precedents: [] };
  // A few precedents with arbitrary expectations: some will hold, some will not.
  for (let i = 0; i < 3; i++) {
    const facts = Object.fromEntries(names.map((n) => [n, pick(inputs[n])]));
    book.precedents.push({ id: `P${i + 1}`, facts, expected: pick(outcomes) });
  }
  return { book, source: rcRenderSource(book) };
}

export const clone = (v) => JSON.parse(JSON.stringify(v));
