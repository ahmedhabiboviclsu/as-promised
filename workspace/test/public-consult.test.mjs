// Scoped tests for src/public-consult.mjs. They use only workspace/src, workspace/test and the
// checkout's catalog directory; temporary directories are created through withTmp and removed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { preparePublicConsult, main, DETAILS, STRATEGY_EXACT, STRATEGY_GREEDY } from '../src/public-consult.mjs';
import { compileBook, decide, consult as engineConsult } from '../src/engine.mjs';
import { readBookText, sealBook } from '../src/book.mjs';
import { withTmp, write, PKG } from './helpers.mjs';

const SRC = path.join(PKG, 'src', 'public-consult.mjs');
const KEYS = ['book', 'detail', 'compatible', 'total', 'complete', 'next', 'outcomes', 'winningRules', 'trace', 'citations', 'strategy'];
const collator = new Intl.Collator('en');

const rule = (id, when, then, extra = {}) => ({ id, source: `${id} source.`, when, then, overrides: [], status: 'approved', ...extra });
const book = (name, inputs, rules, derived = {}) => ({ name, inputs, derived, rules, precedents: [] });

// ---- independent oracle -----------------------------------------------------

/** Every complete assignment with its three evidence keys, computed straight from engine.decide. */
function oracleTable(b) {
  const c = compileBook(b);
  const names = c.inputNames;
  const rows = [];
  const walk = (i, facts) => {
    if (i === names.length) {
      const r = decide(c, facts);
      const winners = [...r.deciding].sort((x, y) => collator.compare(x, y));
      const trace = [...r.trace].sort((x, y) => collator.compare(x.id, y.id)).map((t) => ({ id: t.id, matched: t.matchedFacts, effect: t.effect, overriddenBy: [...t.overriddenBy].sort((x, y) => collator.compare(x, y)) }));
      rows.push({ facts: { ...facts }, kind: r.kind, outcome: r.outcome, winners, trace,
        k0: JSON.stringify([r.kind, r.outcome]), k1: JSON.stringify([r.kind, r.outcome, winners]), k2: JSON.stringify([r.kind, r.outcome, winners, trace.map((t) => [t.id, t.overriddenBy])]) });
      return;
    }
    for (const v of b.inputs[names[i]]) walk(i + 1, { ...facts, [names[i]]: v });
  };
  walk(0, {});
  return { names, rows };
}

const gcd = (a, b) => (b === 0n ? a : gcd(b, a % b));
const frac = (n, d) => { const g = gcd(n < 0n ? -n : n, d) || 1n; return { n: n / g, d: d / g }; };
const fadd = (x, y) => frac(x.n * y.d + y.n * x.d, x.d * y.d);
const flt = (x, y) => x.n * y.d < y.n * x.d;

/** Exact expected remaining questions by plain recursion over fixed-fact objects. */
function oracleNext(b, table, facts, level) {
  const kk = ['k0', 'k1', 'k2'][level];
  const memo = new Map();
  const names = table.names;
  const E = (fixed) => {
    const mk = JSON.stringify(names.map((n) => (n in fixed ? [fixed[n]] : null)));
    if (memo.has(mk)) return memo.get(mk);
    const comp = table.rows.filter((r) => Object.entries(fixed).every(([k, v]) => r.facts[k] === v));
    let out;
    if (new Set(comp.map((r) => r[kk])).size <= 1) out = { e: frac(0n, 1n), choice: null };
    else {
      let best = null;
      let choice = null;
      for (const k of names.filter((n) => !(n in fixed)).sort((p, q) => collator.compare(p, q))) {
        const dom = b.inputs[k];
        let sum = frac(0n, 1n);
        for (const v of dom) sum = fadd(sum, E({ ...fixed, [k]: v }).e);
        const val = fadd(frac(1n, 1n), frac(sum.n, sum.d * BigInt(dom.length)));
        if (best === null || flt(val, best)) { best = val; choice = k; }
      }
      out = { e: best, choice };
    }
    memo.set(mk, out);
    return out;
  };
  return E(facts).choice;
}

function* partialStates(b) {
  const names = Object.keys(b.inputs);
  const walk = function* (i, facts) {
    if (i === names.length) { yield { ...facts }; return; }
    yield* walk(i + 1, facts);
    for (const v of b.inputs[names[i]]) yield* walk(i + 1, { ...facts, [names[i]]: v });
  };
  yield* walk(0, {});
}

function oracleReport(table, facts, level) {
  const comp = table.rows.filter((r) => Object.entries(facts).every(([k, v]) => r.facts[k] === v));
  const kk = ['k0', 'k1', 'k2'][level];
  const outcomes = [];
  for (const r of comp) {
    let o = outcomes.find((x) => x.kind === r.kind && x.outcome === r.outcome);
    if (!o) outcomes.push((o = { kind: r.kind, outcome: r.outcome, cases: 0 }));
    o.cases++;
  }
  const cites = new Map();
  for (const r of comp) {
    for (const t of r.trace) { const e = cites.get(t.id) ?? { id: t.id, matched: 0, winning: 0 }; e.matched++; cites.set(t.id, e); }
    for (const w of r.winners) cites.get(w).winning++;
  }
  return { comp, outcomes, cites, unanimous: new Set(comp.map((r) => r[kk])).size <= 1 };
}

const catalogDir = [path.join(PKG, 'catalog', 'rulebooks'), path.join(PKG, '..', 'catalog', 'rulebooks')]
  .find((d) => existsSync(d) && readdirSync(d).some((f) => f.endsWith('.json')));
const catalogBooks = catalogDir
  ? readdirSync(catalogDir).filter((f) => f.endsWith('.json')).sort().map((f) => ({ id: f.replace(/\.json$/, ''), book: readBookText(readFileSync(path.join(catalogDir, f), 'utf8'), f).book }))
  : [];

// ---- equality with the engine and an independent oracle ---------------------

test('default catalog: every partial state at every detail level matches the oracle', { skip: !catalogDir && 'no default catalog books found' }, () => {
  let cases = 0;
  for (const { id, book: b } of catalogBooks) {
    const pc = preparePublicConsult(b);
    const table = oracleTable(b);
    const compiled = compileBook(b);
    assert.equal(pc.total, table.rows.length, id);
    for (const facts of partialStates(b)) {
      for (let level = 0; level < 3; level++) {
        cases++;
        const r = pc.consult(facts, DETAILS[level]);
        const o = oracleReport(table, facts, level);
        const label = `${id} ${JSON.stringify(facts)} ${DETAILS[level]}`;
        assert.deepEqual(Object.keys(r), KEYS, label);
        assert.equal(r.book, b.name);
        assert.equal(r.detail, DETAILS[level]);
        assert.equal(r.total, table.rows.length, label);
        assert.equal(r.compatible, o.comp.length, label);
        assert.equal(r.complete, r.next === null, label);
        assert.equal(r.next === null, o.unanimous, label);
        assert.deepEqual(r.citations.map(({ id: i, matched, winning }) => ({ id: i, matched, winning })).sort((x, y) => collator.compare(x.id, y.id)),
          [...o.cites.values()].sort((x, y) => collator.compare(x.id, y.id)), label);
        for (let i = 1; i < r.citations.length; i++) {
          const [p, q] = [r.citations[i - 1], r.citations[i]];
          assert.ok(p.winning > q.winning || (p.winning === q.winning && (p.matched > q.matched || (p.matched === q.matched && collator.compare(p.id, q.id) < 0))), `${label} citation order`);
        }
        for (const ct of r.citations) assert.equal(ct.source, b.rules.find((x) => x.id === ct.id).source);
        // same answer as the engine's own consult on outcomes
        const e = engineConsult(compiled, facts);
        if (level === 0) {
          assert.equal(r.next === null, e.status === 'decided', label);
          if (e.status === 'decided') assert.equal(r.outcomes[0].outcome, e.outcome, label);
          else assert.deepEqual(Object.fromEntries(r.outcomes.map((x) => [x.kind === 'decision' ? `decision:${x.outcome}` : x.kind, x.cases])), e.possibleOutcomes, label);
        }
        assert.equal(r.next === null, o.unanimous, label);
        assert.equal(r.strategy, STRATEGY_EXACT);
        if (r.next) {
          assert.equal(r.next.key, oracleNext(b, table, facts, level), label);
          assert.deepEqual(r.next.values, b.inputs[r.next.key], label);
          assert.ok(!(r.next.key in facts), label);
        }
        const wk = new Set(o.comp.map((x) => x.k1));
        if (wk.size === 1) assert.deepEqual(r.winningRules, o.comp[0].winners, label);
        else assert.equal(r.winningRules, null, label);
        const tk = new Set(o.comp.map((x) => x.k2));
        if (tk.size === 1) {
          assert.deepEqual(r.trace.map((t) => t.id), o.comp[0].trace.map((t) => t.id), label);
          for (const t of r.trace) assert.deepEqual(Object.keys(t), ['id', 'source', 'matched', 'effect', 'overriddenBy']);
        } else assert.equal(r.trace, null, label);
      }
    }
  }
  const expected = catalogBooks.reduce((n, { book: b }) => n + [...partialStates(b)].length * 3, 0);
  assert.equal(cases, expected);
  console.log('catalog cases:', cases, catalogBooks.map((b) => b.id).join());
  if (catalogBooks.map((b) => b.id).join() === 'airline-refunds,engineering,kiro-workspace-demo,kiroween-prizes,png-1997') assert.equal(cases, 1176);
});

// ---- evidence semantics -----------------------------------------------------

test('same outcome with different reasons is a counterexample at winners level', () => {
  const b = book('reasons', { a: ['1', '2'] }, [rule('R1', { a: '1' }, { decide: 'yes' }), rule('R2', { a: '2' }, { decide: 'yes' })]);
  const pc = preparePublicConsult(b);
  const o = pc.consult({}, 'outcome');
  assert.equal(o.next, null);
  assert.deepEqual(o.outcomes, [{ kind: 'decision', outcome: 'yes', cases: 2 }]);
  assert.equal(o.winningRules, null);
  assert.equal(o.trace, null);
  assert.deepEqual(o.citations.map((c) => [c.id, c.matched, c.winning]), [['R1', 1, 1], ['R2', 1, 1]]);
  const w = pc.consult({}, 'winners');
  assert.deepEqual(w.next, { key: 'a', values: ['1', '2'] });
  assert.equal(pc.consult({ a: '1' }, 'winners').next, null);
  assert.deepEqual(pc.consult({ a: '2' }, 'outcome').winningRules, ['R2']);
});

test('different losers under the same winner are distinct evidence', () => {
  const b = book('losers', { a: ['1', '2'] }, [
    rule('W', {}, { decide: 'yes' }, { overrides: ['L1', 'L2'] }),
    rule('L1', { a: '1' }, { decide: 'no' }),
    rule('L2', { a: '2' }, { decide: 'no' }),
  ]);
  const pc = preparePublicConsult(b);
  assert.equal(pc.consult({}, 'winners').next, null);
  assert.deepEqual(pc.consult({}, 'winners').winningRules, ['W']);
  assert.equal(pc.consult({}, 'winners').trace, null);
  const t = pc.consult({}, 'trace');
  assert.deepEqual(t.next, { key: 'a', values: ['1', '2'] });
  const one = pc.consult({ a: '1' }, 'trace');
  assert.equal(one.next, null);
  assert.deepEqual(one.trace.map((x) => [x.id, x.overriddenBy]), [['L1', ['W']], ['W', []]]);
  assert.equal(pc.stats().evidence, 2);
  assert.equal(pc.stats().winnerSets, 1);
  assert.equal(pc.stats().outcomes, 1);
});

test('outcome detail still reports winners and trace when evidence is unanimous; set rules and conflicts are kept', () => {
  const b = book('derive', { vip: [true, false], late: [true, false] }, [
    rule('D0', {}, { decide: 'none' }, { overrides: [] }),
    rule('D1', { late: true }, { set: { eligible: true } }),
    rule('D2', { eligible: true }, { decide: 'refund' }, { overrides: ['D0'] }),
    rule('D3', { vip: true, late: true }, { decide: 'bonus' }),
    rule('Dx', {}, { decide: 'never' }, { status: 'draft' }),
  ], { eligible: [true, false] });
  const pc = preparePublicConsult(b);
  const r = pc.consult({ late: true, vip: false }, 'outcome');
  assert.equal(r.next, null);
  assert.deepEqual(r.winningRules, ['D2']);
  assert.deepEqual(r.trace.map((x) => x.id), ['D0', 'D1', 'D2']);
  assert.deepEqual(r.trace[1].effect, { set: { eligible: true } });
  assert.deepEqual(r.trace[0].overriddenBy, ['D2']);
  assert.ok(!r.citations.some((c) => c.id === 'Dx'));
  const c = pc.consult({ late: true, vip: true }, 'trace');
  assert.deepEqual(c.outcomes, [{ kind: 'conflict', outcome: null, cases: 1 }]);
  assert.deepEqual(c.winningRules, ['D2', 'D3']);
  const g = pc.consult({ late: false }, 'trace');
  assert.deepEqual(g.outcomes.map((o) => o.outcome), ['none']);
});

// ---- inputs -----------------------------------------------------------------

test('validates partial facts and treats false and 0-like values genuinely', () => {
  const b = book('vals', { vip: [true, false], tier: ['0', '1'], n: ['a'] }, [
    rule('V0', {}, { decide: 'base' }),
    rule('V1', { vip: false }, { decide: 'plain' }, { overrides: ['V0'] }),
    rule('V2', { tier: '0' }, { decide: 'zero' }, { overrides: ['V0'] }),
  ]);
  const pc = preparePublicConsult(b);
  assert.equal(pc.total, 4);
  assert.equal(pc.consult({ vip: false }).compatible, 2);
  assert.equal(pc.consult({ vip: false, tier: '0' }).compatible, 1);
  assert.equal(pc.consult({ vip: true }).compatible, 2);
  assert.equal(pc.consult({ vip: undefined, tier: null }).compatible, 4);
  assert.equal(pc.consult({ vip: false }).citations.find((c) => c.id === 'V1').matched, 2);
  const bad = (f, code) => assert.throws(() => pc.consult(f), (e) => e.code === code, JSON.stringify(f));
  bad({ vip: 0 }, 'value-out-of-domain');
  bad({ vip: 'false' }, 'value-out-of-domain');
  bad({ tier: 0 }, 'value-out-of-domain');
  bad({ tier: false }, 'value-out-of-domain');
  bad({ tier: '' }, 'value-out-of-domain');
  bad({ nope: 'x' }, 'unknown-field');
  bad(JSON.parse('{"__proto__":"x"}'), 'unknown-field');
  bad({ toString: 'x' }, 'unknown-field');
  bad([], 'bad-facts');
  bad('vip', 'bad-facts');
  bad(new Map(), 'bad-facts');
  assert.throws(() => pc.consult({}, 'everything'), (e) => e.code === 'bad-detail');
  assert.equal(pc.consult().detail, 'outcome');
  assert.equal(pc.consult(null).compatible, 4);
});

test('rejects invalid books and bad option values; accepts envelopes', () => {
  assert.throws(() => preparePublicConsult(null), (e) => e.code === 'not-a-book');
  assert.throws(() => preparePublicConsult({ name: 'x', inputs: { a: [] }, rules: [] }), (e) => e.code === 'invalid-book');
  assert.throws(() => preparePublicConsult(book('o', { a: ['1'] }, []), { limit: 0 }), (e) => e.code === 'bad-option');
  const b = book('env', { a: ['1', '2'] }, [rule('E1', {}, { decide: 'x' })]);
  assert.equal(preparePublicConsult(sealBook(b)).consult().outcomes[0].cases, 2);
  assert.equal(preparePublicConsult({ book: b, source: '# env' }).total, 2);
  assert.equal(preparePublicConsult(JSON.stringify(b)).total, 2);
  assert.throws(() => preparePublicConsult({ ...sealBook(b), sha256: '0'.repeat(64) }), (e) => e.code === 'checksum-mismatch');
  const small = preparePublicConsult(book('lim', { a: ['1', '2', '3'], b: ['1', '2', '3'] }, [rule('L', {}, { decide: 'x' })]), { limit: 4 });
  assert.throws(() => small.consult({}), (e) => e.code === 'bound-exceeded');
  assert.equal(small.consult({ a: '1' }).compatible, 3);
});

test('later edits to the book, the facts or a result do not change answers', () => {
  const b = book('mut', { a: ['1', '2'] }, [rule('M1', { a: '1' }, { decide: 'x' }), rule('M2', { a: '2' }, { decide: 'y' })]);
  const pc = preparePublicConsult(b);
  const before = JSON.stringify(pc.consult({}, 'trace'));
  b.rules[0].then.decide = 'changed';
  b.inputs.a.push('3');
  b.rules.pop();
  const facts = { a: '1' };
  const r1 = pc.consult(facts, 'trace');
  facts.a = '2';
  r1.trace[0].id = 'tampered';
  r1.trace[0].matched.a = 'zzz';
  r1.outcomes.length = 0;
  r1.citations[0].source = 'bad';
  r1.next = 'bad';
  assert.equal(JSON.stringify(pc.consult({}, 'trace')), before);
  assert.equal(pc.consult({ a: '1' }, 'trace').trace[0].id, 'M1');
  assert.equal(pc.consult({ a: '1' }, 'trace').trace[0].matched.a, '1');
  assert.deepEqual(pc.inputs.a, ['1', '2']);
  assert.throws(() => { pc.inputs.a.push('9'); });
});

// ---- strategy ---------------------------------------------------------------

test('exact strategy: expected questions are minimized and ties go to the alphabetically first key', () => {
  // tie: outcome is decided by a alone or by b alone (two identical single-key splits)
  const tie = book('tie', { b: ['x', 'y'], a: ['x', 'y'] }, [
    rule('T0', {}, { decide: 'n' }),
    rule('T1', { a: 'x', b: 'x' }, { decide: 'y' }, { overrides: ['T0'] }),
  ]);
  const pt = preparePublicConsult(tie);
  assert.equal(pt.consult({}).next.key, 'a');
  assert.equal(pt.consult({}).strategy, STRATEGY_EXACT);
  // a single question resolves everything only through the cheap key, so z (relevant) beats a (irrelevant)
  const dec = book('dec', { a: ['p', 'q'], z: ['p', 'q', 'r'] }, [rule('Z1', { z: 'p' }, { decide: 'x' }), rule('Z2', { z: 'q' }, { decide: 'y' }), rule('Z3', { z: 'r' }, { decide: 'z' })]);
  assert.equal(preparePublicConsult(dec).consult({}).next.key, 'z');
  // exact differs from "most distinct outcomes first": a splits 3 ways but needs a follow-up in 2 of 3 branches
  const hard = book('hard', { a: ['1', '2', '3'], b: ['1', '2'], c: ['1', '2'] }, [
    rule('H0', {}, { decide: 'n' }),
    rule('H1', { b: '1', c: '1' }, { decide: 'y' }, { overrides: ['H0'] }),
    rule('H2', { a: '1' }, { decide: 'y' }, { overrides: ['H0'] }),
  ]);
  const table = oracleTable(hard);
  const ph = preparePublicConsult(hard);
  for (const facts of partialStates(hard)) for (let lv = 0; lv < 3; lv++) {
    const r = ph.consult(facts, DETAILS[lv]);
    if (r.next) assert.equal(r.next.key, oracleNext(hard, table, facts, lv), `${JSON.stringify(facts)} ${DETAILS[lv]}`);
  }
});

test('books with more than 4096 (domain size + 1) product use greedy-partition for every request', () => {
  const inputs = Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((n) => [n, ['1', '2', '3']]));
  const b = book('big', inputs, [rule('G0', {}, { decide: 'n' }), rule('G1', { g: '1' }, { decide: 'y' }, { overrides: ['G0'] })]);
  const pc = preparePublicConsult(b);
  const r = pc.consult({});
  assert.equal(r.strategy, STRATEGY_GREEDY);
  assert.equal(r.next.key, 'g');
  assert.equal(r.compatible, 2187);
  // 4^7 for the whole book: the facts supplied do not switch the strategy
  assert.equal(pc.consult({ a: '1' }).strategy, STRATEGY_GREEDY);
  assert.equal(pc.consult({ a: '1', b: '1', c: '1', d: '1', e: '1', f: '1' }).strategy, STRATEGY_GREEDY);
  // 6 inputs with 3 values: 4^6 = 4096 is the limit itself, so every request is exact
  const six = book('six', Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f'].map((n) => [n, ['1', '2', '3']])), [
    rule('G0', {}, { decide: 'n' }),
    rule('G1', { f: '1' }, { decide: 'y' }, { overrides: ['G0'] }),
  ]);
  const ps = preparePublicConsult(six);
  assert.equal(ps.consult({}).strategy, STRATEGY_EXACT);
  assert.equal(ps.consult({ a: '1' }).strategy, STRATEGY_EXACT);
  assert.equal(ps.consult({}).next.key, 'f');
  // Ties break alphabetically: symmetric roles
  const sym = book('sym', Object.fromEntries(['m', 'k', 'x1', 'x2', 'x3', 'x4', 'x5'].map((n) => [n, ['1', '2', '3']])), [
    rule('S0', {}, { decide: 'n' }),
    rule('S1', { k: '1', m: '1' }, { decide: 'y' }, { overrides: ['S0'] }),
  ]);
  assert.equal(preparePublicConsult(sym).consult({}).strategy, STRATEGY_GREEDY);
  assert.equal(preparePublicConsult(sym).consult({}).next.key, 'k');
  // exactLimit forces the greedy path on a small book
  assert.equal(preparePublicConsult(tieBook(), { exactLimit: 2 }).consult({}).strategy, STRATEGY_GREEDY);
  // greedy matches an explicit Gini computation
  const gini = (facts, key) => {
    const rows = oracleTable(b).rows.filter((r) => Object.entries(facts).every(([k, v]) => r.facts[k] === v));
    let s = 0;
    for (const v of b.inputs[key]) {
      const br = rows.filter((r) => r.facts[key] === v);
      const cnt = {};
      br.forEach((r) => { cnt[r.k0] = (cnt[r.k0] ?? 0) + 1; });
      s += (br.length / rows.length) * (1 - Object.values(cnt).reduce((t, x) => t + (x / br.length) ** 2, 0));
    }
    return s;
  };
  const scores = Object.keys(inputs).map((k) => [k, gini({}, k)]);
  assert.equal(r.next.key, scores.sort((x, y) => x[1] - y[1])[0][0]);
});
function tieBook() {
  return book('tie2', { b: ['x', 'y'], a: ['x', 'y'] }, [rule('T0', {}, { decide: 'n' }), rule('T1', { a: 'x', b: 'x' }, { decide: 'y' }, { overrides: ['T0'] })]);
}

// ---- contract ordering and wire format ---------------------------------------

test('trace, overriddenBy and winningRules follow English lexical order of rule IDs', () => {
  // Declared out of order on purpose. Lexical order is R1, R11, R5 (not numeric 1, 5, 11).
  const b = book('lex', { plan: ['basic', 'pro'], window: ['24h', '72h'] }, [
    rule('R5', { plan: 'basic' }, { decide: 'yes' }, { overrides: ['R1', 'R11'] }),
    rule('R11', { window: '24h' }, { decide: 'maybe' }),
    rule('R1', { plan: 'basic' }, { decide: 'no' }),
    rule('R2', { plan: 'pro' }, { decide: 'yes' }),
  ]);
  const pc = preparePublicConsult(b);
  const r = pc.consult({ plan: 'basic', window: '24h' }, 'trace');
  assert.equal(r.complete, true);
  assert.equal(r.next, null);
  assert.deepEqual(r.trace.map((t) => t.id), ['R1', 'R11', 'R5']);
  assert.deepEqual(r.trace.map((t) => t.overriddenBy), [['R5'], ['R5'], []]);
  assert.deepEqual(r.winningRules, ['R5']);
  // Multiple overriders are sorted as strings: "R10" before "R5".
  const more = preparePublicConsult(book('lex2', { window: ['24h', '72h'] }, [
    rule('R5', {}, { decide: 'yes' }, { overrides: ['R1'] }),
    rule('R10', { window: '24h' }, { decide: 'yes' }, { overrides: ['R1'] }),
    rule('R1', {}, { decide: 'no' }),
  ]));
  const m = more.consult({ window: '24h' }, 'trace');
  assert.deepEqual(m.trace.map((t) => t.id), ['R1', 'R10', 'R5']);
  assert.deepEqual(m.trace[0].overriddenBy, ['R10', 'R5']);
  assert.deepEqual(m.winningRules, ['R10', 'R5']);
  // Mixed case: "aRule" sorts before "BRule" under English collation, the reverse of code-point order.
  const mixed = preparePublicConsult(book('case', { x: ['1'] }, [rule('BRule', {}, { decide: 'yes' }), rule('aRule', {}, { decide: 'yes' })]));
  assert.deepEqual(mixed.consult({}, 'winners').winningRules, ['aRule', 'BRule']);
  assert.deepEqual(mixed.consult({}, 'trace').trace.map((t) => t.id), ['aRule', 'BRule']);
});

test('the exact strategy name is minimum-mean-questions', () => {
  assert.equal(STRATEGY_EXACT, 'minimum-mean-questions');
  assert.equal(STRATEGY_GREEDY, 'greedy-partition');
});

test('CLI --json writes the exact UTF-8 bytes of the public result, with no escapes or BOM', async () => {
  const b = book('wire', { vip: [true, false] }, [rule('W1', { vip: false }, { decide: 'plain' })]);
  b.rules[0].source = 'Café “quoted” — 😀 Ω';
  await withTmp((dir) => {
    write(path.join(dir, 'wire.json'), JSON.stringify(b));
    const spawned = spawnSync(process.execPath, [SRC, 'wire.json', '--facts', '{"vip":false}', '--detail', 'trace', '--json'], { cwd: dir });
    assert.equal(spawned.status, 0, String(spawned.stderr));
    const expected = Buffer.from(`${JSON.stringify(preparePublicConsult(b).consult({ vip: false }, 'trace'), null, 2)}\n`, 'utf8');
    assert.ok(Buffer.isBuffer(spawned.stdout));
    assert.ok(spawned.stdout.equals(expected), 'stdout bytes differ from the in-process payload');
    assert.ok(spawned.stdout.includes(Buffer.from('Café “quoted” — 😀 Ω', 'utf8')));
    assert.equal(spawned.stdout.toString('utf8').includes('\\u'), false);
    assert.notDeepEqual([...spawned.stdout.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    assert.equal(spawned.stdout[spawned.stdout.length - 1], 0x0a);
  });
});

// ---- reuse and speed --------------------------------------------------------

test('compile once: prepare evaluates every state, warm queries reuse it and never serialize traces', () => {
  const b = catalogBooks.find((x) => x.id === 'airline-refunds')?.book
    ?? book('fallback', { a: ['1', '2', '3'], b: ['x', 'y'] }, [rule('F1', { a: '1' }, { decide: 'p' }), rule('F2', { b: 'x' }, { decide: 'q' })]);
  const t0 = performance.now();
  const pc = preparePublicConsult(b);
  const prepareMs = performance.now() - t0;
  const evals = pc.stats().evaluations;
  assert.equal(evals, pc.total);
  const spy = JSON.stringify;
  let calls = 0;
  JSON.stringify = (...a) => { calls++; return spy(...a); };
  const t1 = performance.now();
  try {
    for (let i = 0; i < 300; i++) for (const lv of DETAILS) pc.consult(i % 2 ? {} : { [Object.keys(b.inputs)[0]]: b.inputs[Object.keys(b.inputs)[0]][0] }, lv);
  } finally { JSON.stringify = spy; }
  const warmMs = (performance.now() - t1) / 900;
  assert.equal(calls, 0, 'no serialization on the request path');
  assert.equal(pc.stats().evaluations, evals, 'no engine evaluation after prepare');
  assert.ok(pc.stats().memoHits > 0);
  assert.ok(warmMs < 25, `warm query ${warmMs.toFixed(3)} ms`);
  assert.ok(prepareMs < 10_000, `prepare ${prepareMs.toFixed(1)} ms`);
});

test('books above the eager threshold evaluate lazily and still reuse evaluated states', () => {
  const inputs = Object.fromEntries(['a', 'b', 'c', 'd'].map((n) => [n, ['1', '2', '3', '4']]));
  const b = book('lazy', inputs, [rule('Y0', {}, { decide: 'n' }), rule('Y1', { d: '2' }, { decide: 'y' }, { overrides: ['Y0'] })]);
  const pc = preparePublicConsult(b, { eagerLimit: 10 });
  assert.equal(pc.stats().evaluations, 0);
  const r1 = pc.consult({ a: '1', b: '1' });
  const n = pc.stats().evaluations;
  assert.equal(n, 16);
  assert.deepEqual(pc.consult({ a: '1', b: '1' }), r1);
  assert.equal(pc.stats().evaluations, n);
  assert.equal(r1.next.key, 'd');
});

// ---- CLI --------------------------------------------------------------------

const capture = () => { const s = { out: '', err: '' }; return { s, io: { stdout: { write: (t) => { s.out += t; } }, stderr: { write: (t) => { s.err += t; } } } }; };

test('CLI adapter: files, catalog ids, facts, detail, errors and exit codes', async () => {
  const b = book('cli', { vip: [true, false], tier: ['0', '1'] }, [
    rule('C0', {}, { decide: 'base' }),
    rule('C1', { vip: false }, { decide: 'plain' }, { overrides: ['C0'] }),
  ]);
  await withTmp((dir) => {
    write(path.join(dir, 'book.json'), JSON.stringify(sealBook(b)));
    write(path.join(dir, 'cat', 'rulebooks', 'cli-book.json'), JSON.stringify({ book: b }));
    const run = (args) => { const c = capture(); const code = main(args, { ...c.io, cwd: dir }); return { code, ...c.s }; };
    let r = run(['book.json', '--fact', 'vip=false', '--json']);
    assert.equal(r.code, 0);
    const j = JSON.parse(r.out);
    assert.deepEqual(Object.keys(j), KEYS);
    assert.equal(j.compatible, 2);
    assert.equal(j.next, null);
    assert.deepEqual(j.winningRules, ['C1']);
    assert.equal(j.complete, true);
    r = run(['cli-book', '--catalog', 'cat', '--facts', '{"vip":true}', '--fact', 'tier=0', '--detail', 'trace']);
    assert.equal(r.code, 0);
    assert.match(r.out, /Next question|No further question/);
    assert.match(r.out, /trace C0/);
    assert.equal(run(['book.json', '--fact', 'vip=maybe']).code, 2);
    assert.match(run(['book.json', '--fact', 'vip=maybe']).err, /value-out-of-domain/);
    const e = run(['book.json', '--fact', 'nope=1', '--json']);
    assert.equal(e.code, 2);
    assert.equal(JSON.parse(e.err).error.code, 'unknown-field');
    assert.equal(run(['book.json', '--fact', 'vip=true', '--fact', 'vip=false']).code, 2);
    assert.equal(run(['book.json', '--facts', '[1]']).code, 2);
    assert.equal(run(['book.json', '--detail', 'x']).code, 2);
    assert.equal(run(['missing']).code, 2);
    assert.equal(run(['../etc/passwd']).code, 2);
    assert.equal(run([]).code, 2);
    assert.equal(run(['--help']).code, 0);
    const spawned = spawnSync(process.execPath, [SRC, 'book.json', '--fact', 'vip=true', '--json'], { cwd: dir, encoding: 'utf8' });
    assert.equal(spawned.status, 0, spawned.stderr);
    assert.equal(JSON.parse(spawned.stdout).compatible, 2);
  });
});

test('module stays offline and inside the checkout', () => {
  const text = readFileSync(SRC, 'utf8');
  const imports = [...text.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]);
  assert.deepEqual(imports.filter((i) => !i.startsWith('./')).sort(), ['node:fs', 'node:path', 'node:url']);
  assert.ok(imports.filter((i) => i.startsWith('./')).every((i) => ['./errors.mjs', './book.mjs', './prepare.mjs', './engine.mjs', './json.mjs'].includes(i)));
  assert.doesNotMatch(text, /fetch\(|child_process|node:(http|https|net|dgram|dns)|process\.env|writeFile|rmSync/);
});
