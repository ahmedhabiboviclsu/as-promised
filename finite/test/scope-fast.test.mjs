// Focused tests for finite/scope-fast.mjs. Run: node --test finite/test/scope-fast.test.mjs
// Independent oracle: finite/engine.mjs (compile/evaluate) on tables imported from the books. Nothing is written to disk.

import test from 'node:test';
import assert from 'node:assert/strict';
import { importPolicyDocument, compile, evaluate, reviewEdit } from '../index.mjs';
import {
  prepareScopeInterview, clearScopeCache, scopeCacheSize, SCOPE_FAST_LIMITS, scopeCacheStats,
} from '../scope-fast.mjs';
import { runBenchmark, freshBook, casePair, BOOL, interview, targetFields, independentScore } from '../bench/scope-fast-bench.mjs';

const clone = (x) => JSON.parse(JSON.stringify(x));
const keyOf = (c, facts) => { const r = evaluate(c, facts); return r.kind === 'decided' ? `D:${r.outcome}` : r.kind === 'conflict' ? 'C' : 'U'; };
// The table engine reads native effects only (effect.set + alue), and only full-fact precedents.
const nativeRule = (r) => {
  if (!r.then || !r.then.set) return r;
  const [[f, v]] = Object.entries(r.then.set);
  const { then, ...rest } = r;
  return { ...rest, effect: { set: f, value: v } };
};
const engineOf = (book) => compile(importPolicyDocument({ book: { ...book, precedents: [], rules: book.rules.map(nativeRule) } }));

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

function* allFacts(book) {
  const names = Object.keys(book.inputs).sort();
  const idx = names.map(() => 0);
  for (;;) {
    yield Object.fromEntries(names.map((n, i) => [n, book.inputs[n][idx[i]]]));
    let i = names.length - 1;
    for (; i >= 0; i--) { if (++idx[i] < book.inputs[names[i]].length) break; idx[i] = 0; }
    if (i < 0) return;
  }
}

// ---- Required scale: 63 conjunctions x 64 assignments, human questions, bulk regular domain ----------

test('63 hidden conjunctions x 64 assignments: 4032/4032 and at most 6 questions', () => {
  const r = runBenchmark({ domain: 'bool', fields: 6, reps: 1 });
  assert.equal(r.targets, 63);
  assert.equal(r.correct, 4032);
  assert.equal(r.total, 4032);
  assert.ok(r.questions.median <= 6 && r.questions.p95 <= 6 && r.questions.max <= 6, JSON.stringify(r.questions));
});

test('regular multi-valued domain (4 fields x 4 values) is learned exactly', () => {
  const r = runBenchmark({ domain: 'regular', fields: 4, reps: 1 });
  assert.equal(r.targets, 15);
  assert.equal(r.correct, r.total);
  assert.equal(r.total, 15 * 256);
  assert.ok(r.questions.max <= 4, JSON.stringify(r.questions));
});

test('other field counts: 1..8 Booleans, all targets exact, question count never above the field count', () => {
  for (let n = 1; n <= 8; n++) {
    const r = runBenchmark({ domain: 'bool', fields: n, reps: 1 });
    assert.equal(r.correct, r.total, `n=${n}`);
    assert.ok(r.questions.max <= n, `n=${n} ${JSON.stringify(r.questions)}`);
  }
});

test('speed guard (generous, machine independent): a six-Boolean interview is far below the old 70 ms', () => {
  const r = runBenchmark({ domain: 'bool', fields: 6, reps: 3, cold: true });
  assert.ok(r.ms.median < 5, `median ${r.ms.median} ms`);
});

// ---- Random books against the independent engine ------------------------------------------------

function randomCase(rnd) {
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const pool = ['zeta', 'alpha', 'mid', 'beta', 'omega'];
  const nf = 2 + Math.floor(rnd() * 3);
  const names = [...pool].sort(() => rnd() - 0.5).slice(0, nf);
  const kinds = [[false, true], ['s', 'm', 'l'], [1, 2, 3], ['x', 'y']];
  const inputs = {};
  for (const n of names) inputs[n] = [...pick(kinds)].sort(() => rnd() - 0.5);
  const outcomes = ['x', 'y', 'z'];
  const useDerived = rnd() < 0.4;
  const rules = [];
  const nr = 2 + Math.floor(rnd() * 5);
  for (let i = 0; i < nr; i++) {
    const when = {};
    for (const n of names) if (rnd() < (i === 0 ? 0.0 : 0.4)) when[n] = pick(inputs[n]);
    const derive = useDerived && rnd() < 0.2;
    if (useDerived && !derive && i > 1 && rnd() < 0.3) when.dr = pick(['p', 'q']);
    const row = { id: `R${i + 1}`, source: `Statement ${i + 1}.`, when, status: rnd() < 0.88 ? 'approved' : 'draft' };
    row.effect = derive ? { set: 'dr', value: pick(['p', 'q']) } : { decide: pick(outcomes) };
    row.overrides = [];
    for (let j = 0; j < i; j++) if (rnd() < 0.25) row.overrides.push(`R${j + 1}`);
    rules.push(row);
  }
  const book = { name: 'random', inputs, derived: useDerived ? { dr: { values: ['p', 'q'] } } : {}, outcomes, rules, precedents: [] };
  const c0 = engineOf(book);
  const all = [...allFacts(book)];
  const keys = all.map((f) => keyOf(c0, f));
  const expected = pick(outcomes);
  const fixAt = all.findIndex((_, i) => keys[(i * 7 + 3) % all.length] !== `D:${expected}` && true) >= 0 ? null : null;
  const cands = all.map((_, i) => i).filter((i) => keys[i] !== `D:${expected}`);
  const decided = all.map((_, i) => i).filter((i) => keys[i].startsWith('D:'));
  if (!cands.length || decided.length < 2) return null;
  const fix = all[pick(cands)];
  const pres = all[pick(decided.filter((i) => all[i] !== fix))];
  if (pres === undefined || pres === fix) return null;
  const np = Math.floor(rnd() * 4);
  for (let p = 0; p < np; p++) {
    const i = Math.floor(rnd() * all.length);
    const partial = rnd() < 0.3;
    const facts = { ...all[i] };
    if (partial) for (const n of names) if (rnd() < 0.5) delete facts[n];
    const k = keyOf(c0, facts);
    let exp = k.startsWith('D:') ? k.slice(2) : null;
    if (exp === null || exp === expected || rnd() < 0.15) exp = pick(outcomes.filter((o) => o !== expected && `D:${o}` !== k));
    if (Object.keys(facts).length === 0) continue;
    book.precedents.push({ id: `P${p + 1}`, facts, expected: exp });
  }
  return { book, source: `# random\n\n${rules.map((r) => `${r.id}. ${r.source}`).join('\n\n')}\n`, pair: { fix, preserve: pres, expected }, names, all };
}

/** Brute force: every scope, every decision recomputed by the engine on a modified book. */
function oracle(spec) {
  const { book, pair, names, all } = spec;
  const c0 = engineOf(book);
  const base = all.map((f) => keyOf(c0, f));
  const N = names.length;
  const sortedNames = Object.keys(book.inputs).sort();
  const want = `D:${pair.expected}`;
  const resFix = evaluate(c0, pair.fix);
  const decisionRows = book.rules.filter((r) => r.status === 'approved' && 'decide' in r.effect && r.effect.decide !== pair.expected);
  const OV = decisionRows.filter((r) => resFix.matched.includes(r.id)).map((r) => r.id).sort();
  const Y = decisionRows.filter((r) => !resFix.matched.includes(r.id)).map((r) => r.id);
  const matchedAt = all.map((f) => evaluate(c0, f).matched);
  const promises = [...book.precedents.map((p) => ({ facts: p.facts, expected: p.expected })), { facts: pair.preserve, expected: base[all.indexOf(pair.preserve)].slice(2) }];
  const holdsBase = promises.map((p) => keyOf(c0, p.facts) === `D:${p.expected}`);
  const out = new Map();
  let validScopes = 0;
  for (let S = 1; S < 1 << N; S++) {
    const when = {};
    sortedNames.forEach((n, i) => { if (S & (1 << i)) when[n] = pair.fix[n]; });
    const region = all.map((f, a) => (Object.keys(when).every((k) => f[k] === when[k]) ? a : -1)).filter((a) => a >= 0);
    const b2 = clone(book);
    const reached = promises.filter((p) => Object.keys(when).every((k) => p.facts[k] === when[k])).map((p) => evaluate(c0, p.facts).matched);
    const yields = Y.filter((y) => region.some((a) => matchedAt[a].includes(y)) || reached.some((m) => m.includes(y)));
    for (const r of b2.rules) if (yields.includes(r.id)) r.overrides.push('NEW');
    b2.rules.push({ id: 'NEW', source: 'new', when, effect: { decide: pair.expected }, overrides: OV, status: 'approved' });
    let c2;
    try { c2 = engineOf(b2); } catch { continue; }
    const after = all.map((f) => keyOf(c2, f));
    let ok = after[all.indexOf(pair.fix)] === want;
    for (let a = 0; ok && a < all.length; a++) {
      if (after[a] === 'C' && base[a] !== 'C') ok = false;
      if (after[a] === 'U' && base[a].startsWith('D:')) ok = false;
    }
    promises.forEach((p, i) => { if (ok && holdsBase[i] && keyOf(c2, p.facts) !== `D:${p.expected}`) ok = false; });
    if (!ok) continue;
    validScopes++;
    const changed = all.map((_, a) => a).filter((a) => after[a] !== base[a]);
    out.set(changed.join(','), { S, after, when, changed });
  }
  return { behaviours: out, validScopes, base };
}

test('random books: every valid scope and behaviour matches a brute-force engine oracle', () => {
  let compared = 0;
  let withYield = 0;
  const seeds = Number(process.env.SCOPE_SEEDS ?? 400);
  for (let seed = 1; seed <= seeds; seed++) {
    const spec = randomCase(mulberry32(seed));
    if (!spec) continue;
    let iv;
    try { iv = prepareScopeInterview({ book: spec.book, source: spec.source }, spec.pair); } catch (e) {
      assert.ok(['preserve-undecided', 'same-facts'].includes(e.code), `seed ${seed}: ${e.code} ${e.message}`);
      continue;
    }
    const o = oracle(spec);
    const s = iv.inspect([], { detail: true });
    if (s.reason === 'satisfied') continue;
    const mine = new Map();
    for (const cnd of s.candidates ?? []) mine.set(cnd.impact.indices.join(','), cnd);
    assert.deepEqual([...mine.keys()].sort(), [...o.behaviours.keys()].sort(), `seed ${seed} behaviours`);
    assert.equal(s.scopeCount, o.validScopes, `seed ${seed} scope count`);
    assert.equal(s.viable, o.behaviours.size > 0, `seed ${seed} viable`);
    compared++;
    if (o.behaviours.size) {
      // drive the interview to a hidden behaviour chosen by the oracle, then compare the built book everywhere
      const picks = [...o.behaviours.values()];
      const hidden = picks[seed % picks.length];
      const answers = [];
      let st = iv.inspect(answers);
      for (let guard = 0; st.question && guard < 64; guard++) {
        answers.push({ index: st.question.index, change: hidden.after[st.question.index] !== o.base[st.question.index] });
        st = iv.inspect(answers);
      }
      assert.ok(st.resolved, `seed ${seed} did not resolve`);
      const reviewed = `${spec.source}\nA1. Reviewed statement of the new rule.\n`;
      const built = iv.build(answers, reviewed);
      const cb = engineOf(built.book);
      spec.all.forEach((f, a) => assert.equal(keyOf(cb, f), hidden.after[a], `seed ${seed} assignment ${a}`));
      if (built.report.yielded.length) withYield++;
      for (const p of built.book.precedents) assert.ok(!('approvedBy' in p), 'no approver is invented for a precedent');
      const row = built.book.rules.at(-1);
      assert.ok(!('approvedBy' in row));
    }
  }
  assert.ok(compared > 100, `only ${compared} cases compared`);
  assert.ok(withYield > 0, 'no random case exercised an existing narrower rule yielding');
});

// ---- Targeted behaviour ---------------------------------------------------------------------------

const shipping = () => ({
  book: {
    name: 'shipping',
    inputs: { delay: ['none', 'late'], tier: ['standard', 'premium'], zone: ['local', 'remote'] },
    derived: {},
    outcomes: ['no-credit', 'credit', 'manager'],
    rules: [
      { id: 'D', source: 'Without a rule, no credit.', when: {}, effect: { decide: 'no-credit' }, overrides: [], status: 'approved' },
      { id: 'L', source: 'Late orders get no credit.', when: { delay: 'late' }, effect: { decide: 'no-credit' }, overrides: [], status: 'approved' },
      { id: 'N', source: 'Late premium remote orders go to a manager.', when: { delay: 'late', tier: 'premium', zone: 'remote' }, effect: { decide: 'manager' }, overrides: ['D', 'L'], status: 'approved' },
      { id: 'Z', source: 'Draft: all remote get credit.', when: { zone: 'remote' }, effect: { decide: 'credit' }, overrides: [], status: 'draft' },
    ],
    precedents: [{ id: 'P1', facts: { delay: 'none', tier: 'premium', zone: 'local' }, expected: 'no-credit' }],
  },
  source: '# shipping\n\nD. Without a rule, no credit.\n\nL. Late orders get no credit.\n\nN. Late premium remote orders go to a manager.\n\nZ. Draft: all remote get credit.\n',
});
const shipPair = { fix: { delay: 'late', tier: 'standard', zone: 'remote' }, preserve: { delay: 'none', tier: 'standard', zone: 'remote' }, expected: 'credit' };

test('incumbent, overrides and the narrower existing rule keep their priority', () => {
  const input = shipping();
  const iv = prepareScopeInterview(input, shipPair, 'L');
  const s = iv.inspect([], { detail: true });
  assert.equal(s.viable, true);
  assert.deepEqual(s.proposal.incumbents, ['D', 'L']);
  assert.deepEqual(s.proposal.overrides, ['D', 'L']);
  const answers = [];
  let st = s;
  const hidden = (f) => (f.delay === 'late' && f.zone === 'remote' ? 'credit' : null); // intent: late + remote
  while (st.question) {
    const base = st.question.before;
    answers.push({ index: st.question.index, change: hidden(st.question.facts) === 'credit' && st.question.after === 'credit' && base !== 'credit' });
    st = iv.inspect(answers);
  }
  assert.equal(st.resolved, true);
  const before = clone(input);
  const built = iv.build(answers, `${input.source}\nA1. Late orders to remote zones get credit unless a narrower rule says otherwise.\n`);
  assert.deepEqual(input, before, 'inputs are never mutated');
  const rules = Object.fromEntries(built.book.rules.map((r) => [r.id, r]));
  assert.deepEqual(rules.A1.when, { delay: 'late', zone: 'remote' });
  assert.deepEqual(rules.A1.overrides, ['D', 'L']);
  assert.deepEqual(rules.N.overrides, ['D', 'L', 'A1'], 'the narrower rule keeps priority over the new row');
  assert.equal(rules.A1.status, 'approved');
  assert.ok(!('approvedBy' in rules.A1));
  assert.deepEqual(built.report.yielded, ['N']);
  const c = engineOf(built.book);
  assert.equal(keyOf(c, shipPair.fix), 'D:credit');
  assert.equal(keyOf(c, { delay: 'late', tier: 'premium', zone: 'remote' }), 'D:manager');
  assert.equal(keyOf(c, shipPair.preserve), 'D:no-credit');
  assert.equal(built.book.rules.find((r) => r.id === 'Z').status, 'draft');
  const ids = built.book.precedents.map((p) => p.id);
  assert.deepEqual(ids, ['P1', 'A1-fix', 'A1-keep']);
  assert.deepEqual(built.book.precedents[0], input.book.precedents[0]);
  // The edit gate in finite/changes.mjs accepts the result against the original promises.
  const review = reviewEdit(importPolicyDocument({ book: input.book }), importPolicyDocument({ book: built.book }));
  assert.equal(review.reversed.length, 0);
});

test('incumbent eligibility is checked, never assumed', () => {
  const input = shipping();
  const why = (inc) => assert.throws(() => prepareScopeInterview(input, shipPair, inc), (e) => e.code === 'ineligible-incumbent' && e.message.length > 20);
  why('Z'); // draft
  why('N'); // does not apply to the fix case
  assert.doesNotThrow(() => prepareScopeInterview(input, shipPair, 'D')); // D survives at the fix case alongside L
  assert.throws(() => prepareScopeInterview(input, { ...shipPair, fix: { delay: 'late', tier: 'premium', zone: 'remote' }, preserve: { delay: 'none', tier: 'premium', zone: 'remote' } }, 'L'), (e) => e.code === 'ineligible-incumbent' && /overridden/.test(e.message));
  why('nope');
  assert.doesNotThrow(() => prepareScopeInterview(input, shipPair, ['L']));
  assert.doesNotThrow(() => prepareScopeInterview(input, shipPair, { id: 'L' }));
  assert.doesNotThrow(() => prepareScopeInterview(input, shipPair));
});

test('bad inputs are refused with stable codes', () => {
  const input = shipping();
  const code = (pair, c) => assert.throws(() => prepareScopeInterview(input, pair), (e) => e.code === c, c);
  code({ ...shipPair, expected: 'refund' }, 'unknown-outcome');
  code({ ...shipPair, fix: { delay: 'late' } }, 'incomplete-facts');
  code({ ...shipPair, fix: { ...shipPair.fix, extra: 1 } }, 'unknown-field');
  code({ ...shipPair, fix: { ...shipPair.fix, tier: 'gold' } }, 'value-out-of-domain');
  code({ ...shipPair, preserve: shipPair.fix }, 'same-facts');
  assert.throws(() => prepareScopeInterview({ book: { inputs: [] } }, shipPair), (e) => e.code === 'invalid-book');
  assert.throws(() => prepareScopeInterview({ source: 'x' }, shipPair), (e) => e.code === 'bad-input');
  const gap = shipping();
  gap.book.rules = gap.book.rules.filter((r) => r.id !== 'D' && r.id !== 'L');
  gap.book.rules.find((r) => r.id === 'N').overrides = [];
  assert.throws(() => prepareScopeInterview(gap, shipPair), (e) => e.code === 'preserve-undecided');
  const cyc = shipping();
  cyc.book.rules[0].overrides = ['N'];
  assert.throws(() => prepareScopeInterview(cyc, shipPair), (e) => e.code === 'invalid-book' && /cycle/.test(e.message));
});

test('fix already satisfied, and impossible scopes, are reported not forced', () => {
  const input = shipping();
  const done = prepareScopeInterview(input, { ...shipPair, expected: 'no-credit' }).inspect([]);
  assert.equal(done.viable, false);
  assert.equal(done.reason, 'satisfied');
  assert.throws(() => prepareScopeInterview(input, { ...shipPair, expected: 'no-credit' }).build([], 'x'), (e) => e.code === 'satisfied');
  // The preserved case equals the disputed case in every field the rule could use: no scope separates them.
  const book = freshBook(2, BOOL);
  book.book.precedents.push({ id: 'Q', facts: { f1: false, f2: false }, expected: 'no' });
  const blocked = prepareScopeInterview(book, { fix: { f1: true, f2: true }, preserve: { f1: false, f2: false }, expected: 'yes' });
  assert.equal(blocked.inspect([]).viable, true);
  book.book.precedents.push({ id: 'R', facts: { f1: true, f2: true }, expected: 'no' });
  const none = prepareScopeInterview(book, { fix: { f1: true, f2: true }, preserve: { f1: false, f2: false }, expected: 'yes' });
  const r = none.inspect([]);
  assert.equal(r.viable, false);
  assert.equal(r.reason, 'no-valid-scope');
  assert.ok(r.blockers.some((b) => b.kind === 'reverses-promise' && b.promise === 'R'));
  assert.throws(() => none.build([], 'x'), (e) => e.code === 'not-viable');
});

test('arbitrary claims are accepted; contradictory or impossible claims reject, never guess', () => {
  const input = freshBook(4, BOOL);
  const pair = casePair(4, BOOL);
  const iv = prepareScopeInterview(input, pair, 'D');
  const first = iv.inspect([]);
  assert.equal(first.viable, true);
  assert.equal(first.candidateCount, 15);
  // claim about an assignment nobody asked about
  const claim = iv.inspect([{ index: 7, change: true }]);
  assert.equal(claim.viable, true);
  assert.ok(claim.candidateCount < 15);
  assert.equal(iv.inspect([{ index: 7, change: true }, { index: 7, change: true }]).candidateCount, claim.candidateCount);
  // contradictory claims, a claim against the fix case, a claim against the preserved case
  const contradictory = iv.inspect([{ index: 7, change: true }, { index: 7, change: false }]);
  assert.equal(contradictory.viable, false);
  assert.equal(contradictory.reason, 'answers-rule-out-every-scope');
  assert.equal(contradictory.question, null);
  assert.equal(iv.inspect([{ index: 15, change: false }]).viable, false);
  assert.equal(iv.inspect([{ index: 0, change: true }]).viable, false);
  // a claim that no conjunction of the fix values can express (only the extreme assignments change)
  const odd = iv.inspect([{ index: 15, change: true }, { index: 14, change: false }, { index: 13, change: false }, { index: 11, change: false }, { index: 7, change: false }]);
  assert.equal(odd.viable, true);
  assert.equal(odd.resolved, true);
  assert.deepEqual(odd.proposal.scope, { f1: true, f2: true, f3: true, f4: true });
  const impossible = iv.inspect([{ index: 15, change: true }, { index: 14, change: false }, { index: 12, change: true }]);
  assert.equal(impossible.viable, false);
  assert.throws(() => iv.build([{ index: 15, change: true }, { index: 14, change: false }, { index: 12, change: true }], 'x'), (e) => e.code === 'not-viable');
  // malformed answers are errors, not guesses
  for (const bad of [[{ index: -1, change: true }], [{ index: 99, change: true }], [{ index: 1.5, change: true }], [{ index: 1 }], [{ index: 1, change: 'yes' }], 'x', [null]]) {
    assert.throws(() => iv.inspect(bad), (e) => e.code === 'bad-answer' || e.code === 'bad-answers');
  }
});

test('build refuses without an owner-reviewed statement, and while the answer is ambiguous', () => {
  const input = freshBook(3, BOOL);
  const iv = prepareScopeInterview(input, casePair(3, BOOL), 'D');
  assert.throws(() => iv.build([], `${input.source}\nA1. x.\n`), (e) => e.code === 'ambiguous' && !!e.details.question);
  const answers = [];
  let s = iv.inspect(answers);
  while (s.question) { answers.push({ index: s.question.index, change: s.question.facts.f1 === true && s.question.facts.f2 === true }); s = iv.inspect(answers); }
  assert.equal(s.resolved, true);
  assert.throws(() => iv.build(answers), (e) => e.code === 'needs-reviewed-source');
  assert.throws(() => iv.build(answers, input.source), (e) => e.code === 'needs-reviewed-source', 'unchanged source has no statement');
  assert.throws(() => iv.build(answers, `${input.source}\nA1.   \n`), (e) => e.code === 'needs-reviewed-source');
  assert.throws(() => iv.build(answers, '# only a heading\n\nA1. A new statement.\n'), (e) => e.code === 'source-dropped-rule');
  assert.throws(() => iv.build(answers, 42), (e) => e.code === 'needs-reviewed-source');
  const ok = iv.build(answers, { source: `${input.source}\nA1. Both f1 and f2 true means yes.\n` });
  assert.equal(ok.book.rules.at(-1).source, 'Both f1 and f2 true means yes.');
  assert.deepEqual(Object.keys(ok), ['book', 'source']);
  assert.deepEqual(ok.book.rules.at(-1).when, { f1: true, f2: true });
});

test('explanations: rewritten statements are taken from the review; narrowed ones are reported, strict mode demands review', () => {
  const input = freshBook(2, BOOL);
  const iv = prepareScopeInterview(input, casePair(2, BOOL), 'D');
  const answers = [];
  let s = iv.inspect(answers);
  while (s.question) { answers.push({ index: s.question.index, change: s.question.facts.f1 === true }); s = iv.inspect(answers); }
  const plain = `${input.source}\nA1. f1 means yes.\n`;
  const out = iv.build(answers, plain);
  assert.deepEqual(out.report.review.map((r) => [r.id, r.status]), [['D', 'unreviewed']]);
  assert.throws(() => iv.build(answers, plain, { strict: true }), (e) => e.code === 'stale-explanations');
  assert.equal(iv.build(answers, plain, { strict: true, confirm: ['D'] }).report.review[0].status, 'confirmed');
  const rewritten = `# scope-2x2\n\nD. By default the answer is no, except when f1 is true.\n\nA1. f1 means yes.\n`;
  const r2 = iv.build(answers, rewritten, { strict: true });
  assert.equal(r2.book.rules[0].source, 'By default the answer is no, except when f1 is true.');
  assert.deepEqual(r2.report.rewritten, ['D']);
  assert.equal(r2.report.review[0].status, 'rewritten');
});

test('actual source is checked against the book', () => {
  const input = shipping();
  assert.equal(prepareScopeInterview(input, shipPair).inspect([]).source.ok, true);
  const skewed = { ...input, source: input.source.replace('no credit.', 'ten percent credit.') };
  const s = prepareScopeInterview(skewed, shipPair).inspect([]).source;
  assert.equal(s.ok, false);
  assert.deepEqual(s.problems.map((p) => [p.kind, p.id]), [['different-statement', 'D']]);
  assert.equal(prepareScopeInterview({ book: input.book }, shipPair).inspect([]).source.present, false);
  assert.throws(() => prepareScopeInterview({ book: input.book, source: 5 }, shipPair), (e) => e.code === 'bad-input');
});

test('saved cases: both adjudicated cases are saved once; answers only on request; promises preserved in order', () => {
  const input = freshBook(2, BOOL);
  input.book.precedents.push({ id: 'old', facts: { f1: false, f2: true }, expected: 'no', approvedBy: 'someone real', source: 'earlier review' });
  const iv = prepareScopeInterview(input, casePair(2, BOOL), 'D');
  const answers = [];
  let s = iv.inspect(answers);
  while (s.question) { answers.push({ index: s.question.index, change: s.question.facts.f1 && s.question.facts.f2 }); s = iv.inspect(answers); }
  const text = `${input.source}\nA1. Both.\n`;
  const a = iv.build(answers, text);
  assert.deepEqual(a.book.precedents.map((p) => p.id), ['old', 'A1-fix', 'A1-keep']);
  assert.deepEqual(a.book.precedents[0], input.book.precedents[0]);
  assert.deepEqual(a.book.precedents[1], { id: 'A1-fix', facts: { f1: true, f2: true }, expected: 'yes' });
  assert.deepEqual(a.book.precedents[2], { id: 'A1-keep', facts: { f1: false, f2: false }, expected: 'no' });
  const b = iv.build(answers, text, { saveAnswers: true });
  assert.ok(b.book.precedents.length > 3);
  // building twice from the same interview is repeatable and independent of earlier outputs
  a.book.rules.length = 0;
  assert.equal(iv.build(answers, text).book.rules.length, 2);
  // a case already saved with the same facts is not duplicated
  const dup = freshBook(2, BOOL);
  dup.book.precedents.push({ id: 'same', facts: { f1: true, f2: true }, expected: 'yes' });
  const d = prepareScopeInterview(dup, casePair(2, BOOL), 'D');
  const ans = [];
  let t = d.inspect(ans);
  while (t.question) { ans.push({ index: t.question.index, change: t.question.facts.f1 && t.question.facts.f2 }); t = d.inspect(ans); }
  // the saved promise already requires the change at the fix facts, so it counts as an owner answer
  assert.equal(d.build(ans, `${dup.source}\nA1. Both.\n`).book.precedents.filter((p) => p.facts.f1 && p.facts.f2).length, 1);
});

test('derived facts and mixed value types', () => {
  const book = {
    name: 'derived',
    inputs: { grade: [1, 2, 3], region: ['eu', 'us'], vip: [true, false] },
    derived: { risk: { values: ['low', 'high'] } },
    outcomes: ['standard', 'review', 'fast'],
    rules: [
      { id: 'D', source: 'Standard.', when: {}, effect: { decide: 'standard' }, overrides: [], status: 'approved' },
      { id: 'H', source: 'Grade 3 is high risk.', when: { grade: 3 }, effect: { set: 'risk', value: 'high' }, overrides: [], status: 'approved' },
      { id: 'V', source: 'High risk is reviewed.', when: { risk: 'high' }, effect: { decide: 'review' }, overrides: ['D'], status: 'approved' },
    ],
    precedents: [{ id: 'P', facts: { grade: 3, region: 'us', vip: false }, expected: 'review' }],
  };
  const pair = { fix: { grade: 3, region: 'eu', vip: true }, preserve: { grade: 1, region: 'us', vip: false }, expected: 'fast' };
  const iv = prepareScopeInterview({ book }, pair);
  const answers = [];
  let s = iv.inspect(answers);
  assert.equal(s.viable, true);
  assert.deepEqual(s.proposal.overrides, ['D', 'V']);
  const hidden = (f) => (f.vip === true && f.region === 'eu' ? 'fast' : null);
  while (s.question) { answers.push({ index: s.question.index, change: hidden(s.question.facts) === 'fast' }); s = iv.inspect(answers); }
  const built = iv.build(answers, '# derived\n\nA1. EU VIPs are fast.\n');
  const c = engineOf(built.book);
  const o = engineOf(book);
  for (const f of allFacts(book)) {
    const want = f.vip === true && f.region === 'eu' ? 'D:fast' : keyOf(o, f);
    const got = keyOf(c, f);
    if (want !== got) assert.fail(`${JSON.stringify(f)}: want ${want} got ${got}`);
  }
  // the old promise still holds
  assert.equal(keyOf(c, { grade: 3, region: 'us', vip: false }), 'D:review');
});

test('one fix reachable only by overriding every rule that matches it (override cycle excluded)', () => {
  const book = {
    name: 'cycle', inputs: { a: [false, true], b: [false, true] }, derived: {}, outcomes: ['n', 'y', 'm'],
    rules: [
      { id: 'D', source: 'd.', when: {}, effect: { decide: 'n' }, overrides: [], status: 'approved' },
      { id: 'Y1', source: 'Y1 yields only inside b.', when: { b: true }, effect: { decide: 'm' }, overrides: ['D'], status: 'approved' },
    ],
    precedents: [],
  };
  const pair = { fix: { a: true, b: false }, preserve: { a: false, b: false }, expected: 'y' };
  const s = prepareScopeInterview({ book }, pair).inspect([], { detail: true });
  assert.equal(s.viable, true);
  // scope {a}: region includes b=true where Y1 (m) keeps priority over the new row, so a=true,b=true stays m
  const r = s.candidates.find((c) => c.scope.a === true && !('b' in c.scope));
  assert.ok(r);
  const iv = prepareScopeInterview({ book }, pair);
  const built = iv.build([{ index: 3, change: false }], '# cycle\n\nA1. a means y.\n');
  const c = engineOf(built.book);
  assert.equal(keyOf(c, { a: true, b: true }), 'D:m');
  assert.equal(keyOf(c, { a: true, b: false }), 'D:y');
  // D overridden by Y1 and the new row is overridden by Y1 -> a cycle only if the new row overrides something above Y1
  const cyc = clone(book);
  cyc.rules[1].overrides = ['D'];
  cyc.rules.push({ id: 'U', source: 'u.', when: { a: true, b: false }, effect: { decide: 'm' }, overrides: [], status: 'approved' });
  cyc.rules[0].overrides = [];
  cyc.rules[2].overrides = ['Y1']; // U beats Y1, new row will override U (incumbent at fix) -> new row reaches Y1; Y1 yields to new -> cycle
  const iv2 = prepareScopeInterview({ book: cyc }, pair);
  const s2 = iv2.inspect([], { detail: true });
  // every scope that could touch b=true is excluded because it would close new -> U -> Y1 -> new
  for (const cnd of s2.candidates ?? []) assert.equal(cnd.scope.b, false, JSON.stringify(cnd.scope));
});

test('bounds: too many assignments and too many fields are reported as not modeled', () => {
  const big = freshBook(6, ['a', 'b', 'c', 'd', 'e', 'f', 'g']);
  const iv = prepareScopeInterview(big, { fix: Object.fromEntries(Object.keys(big.book.inputs).map((k) => [k, 'g'])), preserve: Object.fromEntries(Object.keys(big.book.inputs).map((k) => [k, 'a'])), expected: 'yes' });
  const s = iv.inspect([]);
  assert.equal(s.modeled, false);
  assert.equal(s.reason, 'bound-exceeded');
  assert.equal(s.viable, false);
  assert.throws(() => iv.build([], 'x'), (e) => e.code === 'unmodeled');
  const raised = prepareScopeInterview(freshBook(3, ['a', 'b', 'c']), { fix: { f1: 'c', f2: 'c', f3: 'c' }, preserve: { f1: 'a', f2: 'a', f3: 'a' }, expected: 'yes' }, undefined, { limit: 10 });
  assert.equal(raised.inspect([]).reason, 'bound-exceeded');
  const wide = freshBook(SCOPE_FAST_LIMITS.maxFields + 1, [false, true]);
  const w = prepareScopeInterview(wide, casePair(SCOPE_FAST_LIMITS.maxFields + 1, BOOL));
  assert.equal(w.inspect([]).modeled, false);
  assert.equal(w.inspect([]).reason, 'too-many-fields');
});

test('caches are content-keyed and bounded', () => {
  clearScopeCache();
  const input = freshBook(3, BOOL);
  const pair = casePair(3, BOOL);
  const before = { ...scopeCacheStats };
  prepareScopeInterview(input, pair, 'D');
  prepareScopeInterview(clone(input), pair, 'D');
  assert.equal(scopeCacheStats.baseMisses - before.baseMisses, 1);
  assert.equal(scopeCacheStats.baseHits - before.baseHits, 1);
  assert.equal(scopeCacheStats.sourceMisses - before.sourceMisses, 1);
  // a change in the book or the source misses the cache and changes the answer
  const edited = clone(input);
  edited.book.rules[0].effect.decide = 'yes';
  const e = prepareScopeInterview(edited, pair).inspect([]);
  assert.equal(e.reason, 'satisfied');
  const resourced = { ...input, source: input.source.replace('default', 'fallback') };
  assert.equal(prepareScopeInterview(resourced, pair).inspect([]).source.ok, false);
  // bounded growth
  for (let i = 0; i < 100; i++) {
    const b = freshBook(3, BOOL);
    b.book.name = `n${i}`;
    prepareScopeInterview({ book: b.book, source: `${b.source}\nNote ${i}. ${'x'.repeat(50000)}\n` }, pair, 'D');
  }
  const size = scopeCacheSize();
  assert.ok(size.bases <= SCOPE_FAST_LIMITS.baseCacheEntries);
  assert.ok(size.sources <= SCOPE_FAST_LIMITS.sourceCacheEntries);
  assert.ok(size.sourceChars <= SCOPE_FAST_LIMITS.sourceCacheChars);
  prepareScopeInterview({ book: input.book, source: `${input.source}\n${'y'.repeat(SCOPE_FAST_LIMITS.sourceCacheEntryChars + 1)}` }, pair, 'D');
  assert.ok(scopeCacheSize().sourceChars <= SCOPE_FAST_LIMITS.sourceCacheChars, 'oversized sources are parsed but not retained');
  // mutating a result never reaches the cache
  const iv = prepareScopeInterview(input, pair, 'D');
  const s = iv.inspect([]);
  s.proposal.overrides.push('tampered');
  s.source.problems.push({});
  assert.deepEqual(iv.inspect([]).proposal.overrides, ['D']);
  assert.equal(iv.inspect([]).source.problems.length, 0);
});

test('final semantics: the independent engine agrees on a built book with a cross-checked scope', () => {
  const { built } = interview(6, BOOL, ['f2', 'f5']);
  const s = independentScore(built, 6, BOOL, ['f2', 'f5']);
  assert.equal(s.correct, 64);
  const t = engineOf(built.book);
  assert.equal(keyOf(t, { f1: false, f2: true, f3: false, f4: false, f5: true, f6: false }), 'D:yes');
  assert.equal(keyOf(t, { f1: true, f2: true, f3: true, f4: true, f5: false, f6: true }), 'D:no');
  assert.equal(targetFields(0b100001, 6).join(), 'f1,f6');
});

// ---- Public format, new outcome, then.set derivations, field order, real exhibits -----------------

import { readFileSync } from 'node:fs';
import { exportPolicyDocument } from '../index.mjs';

const enumerateFacts = (book) => {
  const names = Object.keys(book.inputs).sort();
  const out = [];
  const idx = names.map(() => 0);
  for (;;) {
    out.push(Object.fromEntries(names.map((n, i) => [n, book.inputs[n][idx[i]]])));
    let i = names.length - 1;
    for (; i >= 0; i--) { if (++idx[i] < book.inputs[names[i]].length) break; idx[i] = 0; }
    if (i < 0) return out;
  }
};

/** Learn by answering from `intent(facts)` (true = the new decision applies there), then build with `text`. */
function learnFrom(input, pair, intent, text, incumbent) {
  const iv = prepareScopeInterview(input, pair, incumbent);
  const answers = [];
  let s = iv.inspect(answers);
  for (let guard = 0; s.question && guard < 64; guard++) {
    answers.push({ index: s.question.index, change: intent(s.question.facts) });
    s = iv.inspect(answers);
  }
  assert.equal(s.resolved, true, `not resolved: ${s.message ?? s.reason}`);
  return { iv, answers, built: iv.build(answers, text), inspected: s };
}

/** The built book must decide intent-true cases as the new outcome and every other case as before. */
function assertBehaviour(originalBook, built, intent, expected) {
  const before = engineOf(originalBook);
  const after = engineOf(built.book);
  for (const f of enumerateFacts(originalBook)) {
    const want = intent(f) ? `D:${expected}` : keyOf(before, f);
    assert.equal(keyOf(after, f), want, JSON.stringify(f));
  }
}

const laterPublic = () => ({
  book: {
    name: 'later',
    inputs: { service: ['standard', 'priority'], arrival: ['on_time', 'late'], zone: ['local', 'remote'] },
    derived: {},
    rules: [{ id: 'R1', source: 'By default the answer is ordinary.', when: {}, then: { decide: 'ordinary' }, overrides: [], status: 'approved' }],
    precedents: [{ id: 'keep-on-time', facts: { service: 'standard', arrival: 'on_time', zone: 'local' }, expected: 'ordinary' }],
  },
  source: '# later\n\nR1. By default the answer is ordinary.\n',
});
const laterPair = { fix: { service: 'priority', arrival: 'late', zone: 'remote' }, preserve: { service: 'standard', arrival: 'on_time', zone: 'local' }, expected: 'special' };

test('public format: no outcome list, default ordinary, new outcome special, clause text builds the source paragraph', () => {
  const input = laterPublic();
  const before = clone(input);
  const iv = prepareScopeInterview(input, laterPair, 'R1');
  const s0 = iv.inspect([]);
  assert.equal(s0.viable, true);
  assert.equal(s0.reason, null);
  assert.deepEqual(s0.proposal.incumbents, ['R1']);
  const intent = (f) => f.service === 'priority' && f.arrival === 'late' && f.zone === 'remote';
  const { answers, built } = learnFrom(input, laterPair, intent, 'Apply the reviewed special terms.', 'R1');
  assert.ok(answers.length <= 3);
  assert.deepEqual(input, before, 'input is not mutated');
  assert.equal(built.source, '# later\n\nR1. By default the answer is ordinary.\n\nA1. Apply the reviewed special terms.\n');
  assert.equal(built.book.outcomes, undefined, 'a book without a list keeps none');
  const a1 = built.book.rules.find((r) => r.id === 'A1');
  assert.deepEqual(a1, { id: 'A1', source: 'Apply the reviewed special terms.', when: { arrival: 'late', service: 'priority', zone: 'remote' }, then: { decide: 'special' }, overrides: ['R1'], status: 'approved' });
  // The preserved case is already saved as keep-on-time (same facts, same outcome), so it is not saved twice.\n  assert.deepEqual(built.book.precedents.map((p) => p.id), ['keep-on-time', 'A1-fix']);
  assert.deepEqual(built.book.precedents[0], input.book.precedents[0]);
  assert.deepEqual(built.book.precedents[1], { id: 'A1-fix', facts: laterPair.fix, expected: 'special' });
  assert.doesNotMatch(JSON.stringify(built), /approvedBy/, 'no approval is synthesized');
  assertBehaviour(input.book, built, intent, 'special');
});

test('public format: Markdown input with the same new paragraph still works, and a source-less book gets a generated document', () => {
  const input = laterPublic();
  const intent = (f) => f.service === 'priority' && f.arrival === 'late' && f.zone === 'remote';
  const md = learnFrom(input, laterPair, intent, `${input.source}\nA1. Priority late remote shipments get the special terms.\n`, 'R1').built;
  assert.equal(md.book.rules.at(-1).source, 'Priority late remote shipments get the special terms.');
  assert.equal(md.report.mode, 'markdown');
  const generated = learnFrom({ book: input.book }, laterPair, intent, 'Apply the reviewed special terms.', 'R1').built;
  assert.equal(generated.report.mode, 'clause');
  assert.equal(generated.source, '# later\n\nR1. By default the answer is ordinary.\n\nA1. Apply the reviewed special terms.\n');
});

test('clause text: stored source is preserved byte for byte; drifted stored source is refused; a clause is not a rule paragraph', () => {
  const input = laterPublic();
  const drifted = { book: input.book, source: '# later\n\nR1. A different statement.\n' };
  assert.throws(() => learnFrom(drifted, laterPair, () => false, 'Apply the reviewed special terms.', 'R1'), (e) => e.code === 'source-drift' && e.details.problems.length === 1);
  const stored = '# later  \n\nR1. By default the answer is ordinary.\n\n\n';
  const kept = learnFrom({ book: input.book, source: stored }, laterPair, (f) => f.zone === 'remote' && f.service === 'priority' && f.arrival === 'late', 'Apply the reviewed special terms.', 'R1').built;
  assert.equal(kept.source, '# later  \n\nR1. By default the answer is ordinary.\n\nA1. Apply the reviewed special terms.\n');
  const iv = prepareScopeInterview(input, laterPair, 'R1');
  assert.throws(() => iv.build([], 'Apply the reviewed special terms.'), (e) => e.code === 'ambiguous');
  for (const bad of ['A1.', 'R1. Some other statement.', '# heading', 'Line one.\nLine two.', '']) {
    assert.throws(() => learnFrom(input, laterPair, (f) => f.zone === 'remote' && f.service === 'priority' && f.arrival === 'late', bad, 'R1'), (e) => e.code === 'needs-reviewed-source', JSON.stringify(bad));
  }
});

test('explicit outcome list stays closed: an undeclared expected outcome is refused, a declared one is accepted', () => {
  const listed = { book: { ...laterPublic().book, outcomes: ['ordinary', 'special'] }, source: laterPublic().source };
  assert.equal(prepareScopeInterview(listed, laterPair, 'R1').inspect([]).viable, true);
  assert.throws(() => prepareScopeInterview(listed, { ...laterPair, expected: 'refund' }, 'R1'), (e) => e.code === 'unknown-outcome' && e.details.outcomes.join() === 'ordinary,special');
  assert.throws(() => prepareScopeInterview(laterPublic(), { ...laterPair, expected: '' }, 'R1'), (e) => e.code === 'unknown-outcome');
  assert.throws(() => prepareScopeInterview(laterPublic(), { ...laterPair, expected: 3 }, 'R1'), (e) => e.code === 'unknown-outcome');
});

test('pair projections: {facts} case objects and key order give the same interview as bare facts', () => {
  const input = laterPublic();
  const bare = prepareScopeInterview(input, laterPair, 'R1').inspect([], { detail: true });
  const wrapped = prepareScopeInterview(input, { ...laterPair, fix: { facts: laterPair.fix }, preserve: { facts: laterPair.preserve } }, 'R1').inspect([], { detail: true });
  assert.deepEqual(wrapped, bare);
  const reordered = { fix: { zone: 'remote', arrival: 'late', service: 'priority' }, preserve: { zone: 'local', service: 'standard', arrival: 'on_time' }, expected: 'special' };
  assert.deepEqual(prepareScopeInterview(input, reordered, 'R1').inspect([], { detail: true }).candidates, bare.candidates);
  assert.throws(() => prepareScopeInterview(input, { ...laterPair, fix: { facts: { service: 'priority' } } }, 'R1'), (e) => e.code === 'incomplete-facts');
});

test('then.set nested single-field derivation: derived facts drive decisions, and malformed derivations are refused', () => {
  const book = {
    name: 'derived-public',
    inputs: { grade: [1, 2, 3], region: ['eu', 'us'], vip: [true, false] },
    derived: { risk: { values: ['low', 'high'] } },
    rules: [
      { id: 'R1', source: 'By default the answer is ordinary.', when: {}, then: { decide: 'ordinary' }, overrides: [], status: 'approved' },
      { id: 'H', source: 'Grade 3 is high risk.', when: { grade: 3 }, then: { set: { risk: 'high' } }, overrides: [], status: 'approved' },
      { id: 'V', source: 'High risk is reviewed.', when: { risk: 'high' }, then: { decide: 'review' }, overrides: ['R1'], status: 'approved' },
    ],
    precedents: [{ id: 'P', facts: { grade: 3, region: 'us', vip: false }, expected: 'review' }],
  };
  const source = '# derived-public\n\nR1. By default the answer is ordinary.\n\nH. Grade 3 is high risk.\n\nV. High risk is reviewed.\n';
  const pair = { fix: { grade: 3, region: 'eu', vip: true }, preserve: { grade: 1, region: 'eu', vip: true }, expected: 'special' };
  // Scopes may only use the fix case's values (grade 3, eu, vip), so the intent is a conjunction of those.
  const intent = (f) => f.grade === 3 && f.vip === true && f.region === 'eu';
  const { built, inspected } = learnFrom({ book, source }, pair, intent, 'Apply the reviewed special terms for EU VIPs.', 'V');
  assert.deepEqual(inspected.proposal.overrides, ['R1', 'V']);
  assert.deepEqual(built.book.rules.find((r) => r.id === 'H').then, { set: { risk: 'high' } }, 'derivation kept as written');
  assertBehaviour(book, built, intent, 'special');
  assert.equal(keyOf(engineOf(built.book), { grade: 3, region: 'us', vip: false }), 'D:review');

  const bad = (rules, derived = book.derived) => ({ book: { ...book, derived, rules: rules(clone(book.rules)) }, source });
  const code = (input) => assert.throws(() => prepareScopeInterview(input, pair, 'R1'), (e) => e.code === 'invalid-book', input.book?.rules?.length);
  code(bad((rs) => { rs[1].then = { set: { risk: 'high', other: 'x' } }; return rs; }));
  code(bad((rs) => { rs[1].then = { set: { grade: 2 } }; return rs; }));
  code(bad((rs) => { rs[1].then = { set: { risk: 'medium' } }; return rs; }));
  code(bad((rs) => { rs[1].then = { set: { risk: 'high' } }; rs[1].when = { risk: 'high' }; return rs; }));
  code(bad((rs) => { rs.push({ id: 'X', source: 'x', when: { risk: 'low' }, then: { set: { other: 'high' } }, overrides: [], status: 'draft' }); rs[1].when = { other: 'high' }; return rs; }, { risk: { values: ['low', 'high'] }, other: { values: ['low', 'high'] } }));
});

test('field order and value order never change what is learned (arbitrary declared order, Boolean and regular values)', () => {
  const values = ['q', 'a', 'm'];
  const order = ['f3', 'f1', 'f2'];
  const names = ['f1', 'f2', 'f3'];
  const book = {
    name: 'reordered',
    inputs: Object.fromEntries(order.map((n) => [n, [...values]])),
    derived: {},
    rules: [{ id: 'R1', source: 'By default the answer is ordinary.', when: {}, then: { decide: 'ordinary' }, overrides: [], status: 'approved' }],
    precedents: [],
  };
  const source = '# reordered\n\nR1. By default the answer is ordinary.\n';
  const pair = { fix: { f1: 'm', f2: 'm', f3: 'm' }, preserve: { f1: 'q', f2: 'q', f3: 'q' }, expected: 'special' };
  for (let mask = 1; mask < 8; mask++) {
    const fields = names.filter((_, i) => mask & (1 << i));
    const intent = (f) => fields.every((k) => f[k] === 'm');
    const { answers, built } = learnFrom({ book, source }, pair, intent, 'Apply the reviewed special terms.', 'R1');
    assert.ok(answers.length <= 3, `mask ${mask} asked ${answers.length}`);
    assertBehaviour(book, built, intent, 'special');
  }
});

test('regular multi-valued public book (4 fields x 4 values, new outcome) is learned exactly', () => {
  const r = runBenchmark({ domain: 'regular', fields: 4, reps: 1, profile: 'public', reviewed: 'clause' });
  assert.equal(r.correct, r.total);
  assert.equal(r.total, 15 * 256);
  assert.ok(r.questions.max <= 4);
});

test('public and listed six-Boolean profiles: 4032/4032, at most six questions, clause text', () => {
  for (const profile of ['public', 'listed']) {
    const r = runBenchmark({ domain: 'bool', fields: 6, reps: 1, profile, reviewed: 'clause' });
    assert.equal(r.correct, 4032, profile);
    assert.equal(r.total, 4032, profile);
    assert.ok(r.questions.max <= 6 && r.questions.median <= 6 && r.questions.p95 <= 6, `${profile} ${JSON.stringify(r.questions)}`);
  }
});

// Real exhibits: the airline refund and the shipping credit tables, converted to the public document shape.
const exhibitBook = (name) => {
  const doc = JSON.parse(readFileSync(new URL(`../exhibits/${name}.json`, import.meta.url), 'utf8'));
  const { book, source } = exportPolicyDocument(doc.table);
  return { doc, input: { book: JSON.parse(JSON.stringify(book)), source } };
};

test('real airline refund exhibit: learn a short-delay refund for the disputed basic fare, keep the protected ticket', () => {
  const { doc, input } = exhibitBook('refund');
  const pair = { fix: doc.scenario.repair.facts, preserve: doc.scenario.protect.facts, expected: doc.scenario.repair.expected };
  const fullFix = { delay: 'short', fare: 'basic' };
  assert.deepEqual(pair.fix, fullFix);
  const intent = (f) => f.delay === 'short';
  const { built, inspected } = learnFrom(input, pair, intent, 'Short delays are refunded.', 'R1');
  assert.equal(inspected.protected.alreadyBroken.length, 0);
  assertBehaviour(input.book, built, intent, 'refund');
  const check = engineOf(built.book);
  assert.equal(keyOf(check, { delay: 'long', fare: 'basic' }), 'D:refund', 'the existing long-delay promise still holds');
  assert.equal(keyOf(check, { delay: 'on_time', fare: 'basic' }), 'D:no_refund', 'the protected ticket still holds');
});

test('real shipping exhibit: learn late local credit, keep the on-time protected case and the late priority exception', () => {
  const { doc, input } = exhibitBook('shipping');
  const pair = { fix: doc.scenario.repair.facts, preserve: doc.scenario.protect.facts, expected: doc.scenario.repair.expected };
  const intent = (f) => f.arrival === 'late' && f.zone === 'local';
  const { built } = learnFrom(input, pair, intent, 'Late local shipments earn a credit.', 'S1');
  assertBehaviour(input.book, built, intent, 'service_credit');
  const check = engineOf(built.book);
  assert.equal(keyOf(check, { service: 'priority', arrival: 'late', zone: 'remote' }), 'D:service_credit');
  assert.equal(keyOf(check, { service: 'standard', arrival: 'on_time', zone: 'local' }), 'D:no_credit');
});
