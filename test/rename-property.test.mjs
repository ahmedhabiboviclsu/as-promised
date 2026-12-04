// Property experiment: consistently renaming rules (and every override reference),
// and reordering rows, must not change any outcome, status or cited source text.
// Seeded and deterministic. Override SEED / RUNS with env vars to explore.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { preparePolicy } from '../src/audit.mjs';

const SEED = Number(process.env.PROPERTY_SEED ?? 20250601);
const RUNS = Number(process.env.PROPERTY_RUNS ?? 500);

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const INPUTS = { a: ['x', 'y', 'z'], b: ['p', 'q'], c: ['m', 'n'] };

function generate(rnd) {
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  const rules = [];
  const n = 2 + Math.floor(rnd() * 6);
  for (let i = 0; i < n; i++) {
    const when = {};
    for (const k of Object.keys(INPUTS)) if (rnd() < 0.4) when[k] = pick(INPUTS[k]);
    if (rnd() < 0.3) when.d = 'on';
    const earlier = rules.map((r) => r.id).filter(() => rnd() < 0.35); // earlier only: acyclic
    const base = {
      id: `r${i}`,
      source: `Clause ${i}.`,
      when,
      overrides: earlier,
      status: rnd() < 0.8 ? 'approved' : 'draft',
    };
    if (rnd() < 0.25 && !('d' in when)) base.then = { derive: { d: 'on' } };
    else base.then = { decide: pick(['credit', 'none']) };
    rules.push(base);
  }
  const cases = [];
  for (const a of INPUTS.a) for (const b of INPUTS.b) for (const c of INPUTS.c) {
    cases.push({ id: `${a}${b}${c}`, facts: { a, b, c }, expected: pick(['credit', 'none']) });
  }
  return { rules, cases };
}

function shuffle(arr, rnd) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const policy = (rules) => ({ book: { inputs: INPUTS, derived: { d: ['on'] }, rules, precedents: [] } });
const review = (cases) => ({ candidate: { book: { precedents: cases } } });
const norm = (report, map = (x) => x) =>
  report.cases
    .map((c) => JSON.stringify([c.id, c.status, c.actual, c.deciding.map((d) => [map(d.id), d.source]).sort(), c.missing]))
    .sort();

test(`rename and reorder preserve results (seed ${SEED}, ${RUNS} policies)`, () => {
  const rnd = mulberry32(SEED);
  for (let run = 0; run < RUNS; run++) {
    const { rules, cases } = generate(rnd);
    const names = new Map(rules.map((r, i) => [r.id, `Renamed_${run}_${(i * 7919) % 101}_${i}`]));
    const renamed = shuffle(
      rules.map((r) => ({ ...r, id: names.get(r.id), overrides: r.overrides.map((o) => names.get(o)) })),
      rnd,
    );
    const inverse = new Map([...names].map(([o, nw]) => [nw, o]));
    let original, after;
    try {
      original = preparePolicy(policy(rules)).audit(review(cases));
      after = preparePolicy(policy(renamed)).audit(review(shuffle(cases, rnd)));
    } catch (e) {
      assert.fail(`run ${run} threw: ${e.message}\n${JSON.stringify({ rules })}`);
    }
    assert.deepEqual(
      norm(after, (id) => inverse.get(id)),
      norm(original),
      `run ${run} differs; reproducer: ${JSON.stringify({ seed: SEED, run, rules })}`,
    );
  }
});
