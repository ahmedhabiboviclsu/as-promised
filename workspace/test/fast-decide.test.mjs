// Differential and safety tests for the prepared fast decision path (src/fast-decide.mjs, engine.decide).
// Self-contained: bundled books are optional extras, synthetic books always run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileBook as compileRaw, decide, decideReference, decideShared, decideJson, prepareDecider, fastStats, clearFastCaches, factsAt, combinationCount, classifyRules } from '../src/engine.mjs';
import { FastDecider, deciderFor, registryInfo, contentFingerprint, FAST_DEFAULTS } from '../src/fast-decide.mjs';
import { readBookText, validateBook, errorsOf, effectOf, derivedDomains } from '../src/book.mjs';
import { liteDecide } from '../src/fast-lite.mjs';
import { workloads, overlapProgram } from '../src/fast-fresh-bench.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
// Prepare eagerly so every decide() below runs the fast path (a book's first decide() call is the one-shot reference path).
const compileBook = (b) => { const c = compileRaw(b); prepareDecider(c); return c; };

const prng = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Random valid book: inputs, derived facts, acyclic overrides, drafts, conflicts and gaps all occur. */
function randomBook(seed) {
  const rnd = prng(seed);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const nIn = 1 + Math.floor(rnd() * 4);
  const inputs = {};
  for (let i = 0; i < nIn; i++) inputs[`in${i}`] = Array.from({ length: 2 + Math.floor(rnd() * 3) }, (_, k) => `v${k}`);
  inputs.flag = [true, false];
  const nDer = Math.floor(rnd() * 3);
  const derived = {};
  for (let d = 0; d < nDer; d++) derived[`d${d}`] = ['p', 'q'];
  const outcomes = ['allow', 'deny', 'review'];
  const nRules = 3 + Math.floor(rnd() * 8);
  const rules = [];
  for (let i = 0; i < nRules; i++) {
    const when = {};
    const fields = [...Object.keys(inputs), ...Object.keys(derived).filter((k) => Number(k.slice(1)) < 0)];
    for (const f of fields) if (rnd() < 0.45) when[f] = pick(inputs[f]);
    const rule = { id: `R${String(i).padStart(2, '0')}`, source: `Sentence ${i}.`, when, status: rnd() < 0.15 ? 'draft' : 'approved', overrides: [] };
    // Derived facts only depend on inputs so the derived graph stays acyclic; decisions may test derived facts.
    const makesSet = nDer > 0 && rnd() < 0.3;
    if (makesSet) rule.then = { set: { [`d${Math.floor(rnd() * nDer)}`]: pick(['p', 'q']) } };
    else {
      if (nDer > 0 && rnd() < 0.4) when[`d${Math.floor(rnd() * nDer)}`] = pick(['p', 'q']);
      rule.then = { decide: pick(outcomes) };
    }
    for (let j = 0; j < i; j++) if (rnd() < 0.15) rule.overrides.push(`R${String(j).padStart(2, '0')}`);
    rules.push(rule);
  }
  return { name: `rand-${seed}`, inputs, derived, rules, precedents: [] };
}

function compiled(book) {
  assert.deepEqual(errorsOf(validateBook(book)), [], 'test book must be valid');
  return compileBook(book);
}

const allCombos = (c, cap = 5000) => {
  const total = combinationCount(c);
  const step = Math.max(1, Math.floor(total / cap));
  const out = [];
  for (let i = 0; i < total; i += step) out.push(factsAt(c, i));
  return out;
};

test('random books: decide equals the reference on every combination, cold and warm', () => {
  let kinds = new Set();
  let derivedSeen = 0;
  let overridden = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const book = randomBook(seed);
    if (errorsOf(validateBook(book)).length) continue;
    const c = compileBook(book);
    const combos = allCombos(c, 300);
    for (let pass = 0; pass < 2; pass++) {
      for (const f of combos) {
        const want = decideReference(c, f);
        const got = decide(c, f);
        assert.deepEqual(got, want, `seed ${seed} pass ${pass}`);
        assert.equal(JSON.stringify(got), JSON.stringify(want), 'same JSON text including key order');
        kinds.add(want.kind);
        if (Object.keys(want.derived).length) derivedSeen++;
        if (want.trace.some((t) => !t.survives)) overridden++;
      }
    }
  }
  assert.deepEqual([...kinds].sort(), ['conflict', 'decision', 'gap'], 'the generator must exercise every outcome kind');
  assert.ok(derivedSeen > 50 && overridden > 50, `generator coverage: derived ${derivedSeen}, overridden ${overridden}`);
});

test('one-shot path (liteDecide) equals the reference on every combination of random books', () => {
  let n = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const book = randomBook(seed);
    if (errorsOf(validateBook(book)).length) continue;
    const c = compileRaw(book);
    for (const f of allCombos(c, 300)) {
      const want = decideReference(c, f);
      const got = liteDecide(c, f);
      if (want.unstable) { assert.equal(got, undefined); continue; }
      assert.deepEqual(got, want, `seed ${seed}`);
      assert.equal(JSON.stringify(got), JSON.stringify(want));
      n++;
    }
  }
  assert.ok(n > 5000);
});

test('one-shot path declines invalid facts and unusual books; engine.decide then matches the reference', () => {
  const c = compileRaw({ name: 't', inputs: { a: ['x', 'y'], b: [true, false] }, derived: {}, rules: [
    { id: 'A', source: 's', when: { a: 'x' }, then: { decide: 'yes' }, overrides: [], status: 'approved' },
  ], precedents: [] });
  for (const f of [null, 1, {}, { a: 'x' }, { a: 'x', b: 'true' }, { a: 'x', b: true, z: 1 }, Object.create({ a: 'x', b: true }), { a: 'z', b: true }]) {
    assert.equal(liteDecide(c, f), undefined);
    const fresh = compileRaw({ name: 't', inputs: { a: ['x', 'y'], b: [true, false] }, derived: {}, rules: c.rules.map((r) => ({ id: r.id, source: r.source, when: Object.fromEntries(r.when), then: { decide: r.decide }, overrides: [], status: 'approved' })), precedents: [] });
    assert.deepEqual(messageOf(() => decide(fresh, f)), messageOf(() => decideReference(fresh, f)));
  }
  const sym = Symbol('s');
  const withSym = { a: 'x', b: true, [sym]: 1 };
  assert.deepEqual(liteDecide(c, withSym), decideReference(c, withSym));
  const proto = JSON.parse('{"name":"p","inputs":{"__proto__":["x","y"],"k":["a"]},"derived":{},"rules":[{"id":"P","source":"s","when":{"__proto__":"x"},"then":{"decide":"yes"},"overrides":[],"status":"approved"}],"precedents":[]}');
  const pc = compileRaw(proto);
  const pf = JSON.parse('{"__proto__":"x","k":"a"}');
  assert.equal(liteDecide(pc, pf), undefined, 'a __proto__ field is left to the reference');
  for (let i = 0; i < 8; i++) assert.deepEqual(decide(pc, pf), decideReference(pc, pf));
});

test('engine.decide: first lookups use the one-shot path, later ones the prepared path, all equal', () => {
  clearFastCaches();
  const book = randomBook(9);
  const c = compileRaw(book);
  const combos = allCombos(c, 64);
  for (let i = 0; i < 64; i++) { const f = combos[i % combos.length]; assert.deepEqual(decide(c, f), decideReference(c, f)); }
  const info = registryInfo();
  assert.equal(info.lite, FAST_DEFAULTS.liteLookups);
  assert.equal(info.builds, 1);
});

test('one-pass compile matches book.effectOf and book.derivedDomains', () => {
  for (let seed = 1; seed <= 200; seed++) {
    const book = randomBook(seed);
    if (seed % 3 === 0) book.derived = Object.keys(book.derived); // array form
    if (seed % 5 === 0) for (const r of book.rules) if (r.then.set) r.then = { derive: r.then.set };
    const c = compileRaw(book);
    assert.deepEqual(c.derivedNames, [...derivedDomains(book).keys()].sort());
    book.rules.forEach((r, i) => {
      const eff = effectOf(r);
      const got = c.rules[i];
      assert.equal(got.isDecision, 'decide' in eff);
      assert.equal(got.decide, eff.decide);
      assert.deepEqual(got.set, 'set' in eff ? Object.entries(eff.set) : []);
      assert.deepEqual(got.when, Object.entries(r.when ?? {}));
    });
  }
});

test('decideShared equals the reference (input-ordered facts) and is deeply frozen', () => {
  let unstable = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const book = randomBook(seed);
    if (errorsOf(validateBook(book)).length) continue;
    const c = compileBook(book);
    for (const f of allCombos(c, 100)) {
      const want = decideReference(c, f);
      const got = decideShared(c, f);
      assert.deepEqual(got, want);
      if (!want.unstable) assert.equal(decideShared(c, f), got, 'same object on repeat'); // unstable books are never cached
      else unstable++;
      assert.ok(Object.isFrozen(got) && Object.isFrozen(got.trace) && Object.isFrozen(got.facts) && Object.isFrozen(got.derived) && Object.isFrozen(got.deciding));
      for (const t of got.trace) assert.ok(Object.isFrozen(t) && Object.isFrozen(t.matchedFacts) && Object.isFrozen(t.effect) && Object.isFrozen(t.overriddenBy));
    }
  }
  assert.ok(unstable > 0, 'random books include non-settling rule sets');
});

test('bundled catalog books agree on every combination (when present)', () => {
  const dir = path.resolve(here, '../../catalog/rulebooks');
  if (!existsSync(dir)) return;
  let checked = 0;
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const { book } = readBookText(readFileSync(path.join(dir, file), 'utf8'), file);
    if (errorsOf(validateBook(book)).length) continue;
    const c = compileBook(book);
    for (const f of allCombos(c, 2000)) { assert.deepEqual(decide(c, f), decideReference(c, f), file); checked++; }
  }
  assert.ok(checked > 0, 'catalog books were checked');
});

test('results are never aliased: mutating one result cannot change another', () => {
  const book = randomBook(7);
  const c = compileBook(book);
  const f = factsAt(c, 3);
  const want = decideReference(c, f);
  const a = decide(c, f);
  a.outcome = 'POISON';
  a.deciding.push('POISON');
  a.derived.POISON = 1;
  a.facts.POISON = 1;
  for (const t of a.trace) { t.id = 'POISON'; t.matchedFacts.POISON = 1; t.effect.POISON = 1; t.overriddenBy.push('POISON'); t.survives = null; }
  a.trace.push({ POISON: true });
  assert.deepEqual(decide(c, f), want);
  // Mutating the caller's facts after the call or before the next call changes only the copy they own.
  const mine = { ...f };
  const r = decide(c, mine);
  mine[Object.keys(mine)[0]] = 'changed';
  assert.deepEqual(r.facts, f);
  assert.notEqual(decide(c, f).trace, decide(c, f).trace);
  // Frozen shared results reject writes (ESM code is strict).
  const s = decideShared(c, f);
  assert.throws(() => { s.outcome = 'POISON'; }, TypeError);
  assert.throws(() => { s.trace.push({}); }, TypeError);
  assert.deepEqual(decide(c, f), want);
});

test('compiled books: frozen object, nothing aliases the book, prepared state is a private snapshot', () => {
  const book = randomBook(11);
  const c = compileRaw(book);
  assert.ok(Object.isFrozen(c));
  // Arrays and rule objects stay unfrozen on purpose (V8 Array builtins are several times slower on frozen arrays).
  assert.ok(!Object.isFrozen(c.approved));
  book.inputs.in0.push('late');
  book.rules[0].when.late = 'x';
  if (book.rules[0].overrides) book.rules[0].overrides.push('late');
  assert.ok(!c.domains.get('in0').includes('late'), 'domains are copied');
  assert.ok(!c.rules[0].when.some(([k]) => k === 'late'), 'conditions are copied');
  assert.ok(!c.rules[0].overrides.includes('late'), 'overrides are copied');
  // Once prepared, edits to the compiled arrays do not reach cached or new fast results.
  const c2 = compileRaw(randomBook(12));
  const combos = allCombos(c2, 200);
  const before = combos.map((f) => decideReference(c2, f));
  combos.forEach((f) => decide(c2, f));
  for (const r of c2.approved) { r.when.length = 0; r.when.push(['in0', 'nope']); r.overrides.length = 0; }
  c2.domains.get('in0').push('nope');
  combos.forEach((f, i) => assert.deepEqual(decide(c2, f), before[i]));
});
const messageOf = (fn) => { try { fn(); return null; } catch (e) { return { name: e.name, code: e.code, message: e.message, details: e.details }; } };

test('invalid facts raise exactly the reference errors, and later decisions are unaffected', () => {
  const book = { name: 'typed', inputs: { kind: ['a', 'b'], paid: [true, false], tier: ['1', '2'] }, derived: {}, rules: [
    { id: 'T1', source: 'A paid item is allowed.', when: { kind: 'a', paid: true }, then: { decide: 'allow' }, overrides: [], status: 'approved' },
    { id: 'T2', source: 'Tier 2 is denied.', when: { tier: '2' }, then: { decide: 'deny' }, overrides: [], status: 'approved' },
  ], precedents: [] };
  const c = compileBook(book);
  const ok = { kind: 'a', paid: true, tier: '1' };
  const bad = [
    null, undefined, 5, 'str', [], [ok],
    {}, { kind: 'a' }, { ...ok, paid: undefined }, { ...ok, paid: null },
    { ...ok, extra: 1 }, { ...ok, extra: undefined }, { ...ok, extra: null },
    { ...ok, paid: 'true' }, { ...ok, paid: 1 }, { ...ok, tier: 1 }, { ...ok, tier: 2 }, { ...ok, kind: 'c' },
    { ...ok, kind: true }, { ...ok, kind: ['a'] }, { ...ok, kind: { toString() { return 'a'; } } }, { ...ok, tier: new String('1') },
    { ...ok, kind: NaN }, { ...ok, kind: 'A' },
  ];
  const want0 = decideReference(c, ok);
  for (const f of bad) {
    const a = messageOf(() => decideReference(c, f));
    const b = messageOf(() => decide(c, f));
    assert.ok(a, `reference should reject ${JSON.stringify(f)}`);
    assert.deepEqual(b, a, `error for ${JSON.stringify(f)}`);
    const s = messageOf(() => decideShared(c, f));
    assert.deepEqual(s, a);
    assert.deepEqual(decide(c, ok), want0);
  }
  // Inherited values and key order variants are still answered like the reference.
  const proto = Object.create(ok);
  assert.deepEqual(messageOf(() => decide(c, proto)), messageOf(() => decideReference(c, proto)));
  const mixedOwn = Object.assign(Object.create({ kind: 'a' }), { paid: true, tier: '1', extra: 'x' });
  assert.deepEqual(messageOf(() => decide(c, mixedOwn)), messageOf(() => decideReference(c, mixedOwn)));
  const hidden = Object.defineProperty({ paid: true, tier: '1', other: 'x' }, 'kind', { value: 'a', enumerable: false });
  assert.deepEqual(messageOf(() => decide(c, hidden)), messageOf(() => decideReference(c, hidden)));
  assert.ok(messageOf(() => decide(c, hidden)), 'a non-enumerable fact does not count');
  const sym = { ...ok, [Symbol('s')]: 1 };
  assert.deepEqual(decide(c, sym), decideReference(c, sym));
  const reordered = { tier: '1', paid: true, kind: 'a' };
  assert.deepEqual(decide(c, reordered), decideReference(c, reordered));
  assert.deepEqual(Object.keys(decide(c, reordered).facts), ['tier', 'paid', 'kind']);
});

test('policy edits invalidate prepared state; identical content shares it; draft edits are inert', () => {
  clearFastCaches();
  const base = randomBook(21);
  const c1 = compileBook(base);
  const f = factsAt(c1, 0);
  decide(c1, f);
  const before = registryInfo();

  const same = compileBook(structuredClone(base));
  assert.equal(deciderFor(same, decideReference), deciderFor(c1, decideReference), 'identical content shares one decider');
  assert.equal(registryInfo().builds, before.builds + 1, 'the twin built a cheap decider, then adopted the shared one');
  assert.equal(contentFingerprint(same), contentFingerprint(c1));

  // Edit an approved rule's decision, its source sentence, a condition and a domain: each must show up at once.
  const approvedIdx = base.rules.findIndex((r) => r.status === 'approved' && r.then.decide);
  const edits = [
    (b) => { b.rules[approvedIdx].then.decide = 'edited-outcome'; },
    (b) => { b.rules[approvedIdx].source = 'Edited source sentence.'; },
    (b) => { b.inputs.flag = [false, true]; },
    (b) => { b.rules[approvedIdx].when = {}; },
    (b) => { b.rules.push({ id: 'R99', source: 'New rule.', when: {}, then: { decide: 'late' }, overrides: [], status: 'approved' }); },
  ];
  for (const edit of edits) {
    const b = structuredClone(base);
    edit(b);
    assert.deepEqual(errorsOf(validateBook(b)), []);
    const c = compileBook(b);
    assert.notEqual(contentFingerprint(c), contentFingerprint(c1));
    for (const x of allCombos(c, 200)) assert.deepEqual(decide(c, x), decideReference(c, x));
  }
  // The original still answers from its own state.
  for (const x of allCombos(c1, 200)) assert.deepEqual(decide(c1, x), decideReference(c1, x));

  // A draft rule has no authority, so changing it keeps the same prepared decider.
  const withDraft = structuredClone(base);
  withDraft.rules.push({ id: 'Z1', source: 'Draft.', when: {}, then: { decide: 'x' }, overrides: [], status: 'draft' });
  const withDraft2 = structuredClone(withDraft);
  withDraft2.rules.at(-1).then.decide = 'y';
  assert.equal(contentFingerprint(compileBook(withDraft)), contentFingerprint(compileBook(withDraft2)));
});

test('unfrozen hand-built compiled books are rebuilt when their structure changes', () => {
  const c = { ...compileBook(randomBook(5)) }; // spread copy is not frozen
  assert.ok(!Object.isFrozen(c));
  const f = factsAt(c, 0);
  assert.deepEqual(decide(c, f), decideReference(c, f));
  const d1 = deciderFor(c, decideReference);
  c.approved = c.approved.slice(1);
  assert.deepEqual(decide(c, f), decideReference(c, f));
  assert.notEqual(deciderFor(c, decideReference), d1);
});

test('memory is bounded for unseen inputs and answers stay right', () => {
  const inputs = {};
  for (let i = 0; i < 6; i++) inputs[`f${i}`] = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const rules = [];
  for (let i = 0; i < 12; i++) rules.push({ id: `B${String(i).padStart(2, '0')}`, source: `Rule ${i}.`, when: { [`f${i % 6}`]: 'abcdefgh'[i % 8] }, then: { decide: i % 2 ? 'allow' : 'deny' }, overrides: i > 2 ? [`B${String(i - 3).padStart(2, '0')}`] : [], status: 'approved' });
  const c = compiled({ name: 'big', inputs, derived: {}, rules, precedents: [] });
  const d = new FastDecider(c, decideReference, { maxEntries: 64, maxBytes: 16 * 1024 });
  const total = combinationCount(c);
  assert.equal(total, 8 ** 6);
  const rnd = prng(99);
  let peak = 0;
  let peakBytes = 0;
  for (let i = 0; i < 20000; i++) {
    const f = factsAt(c, Math.floor(rnd() * total));
    assert.deepEqual(d.decide(f), decideReference(c, f));
    const st = d.stats();
    peak = Math.max(peak, st.entries);
    peakBytes = Math.max(peakBytes, st.estimatedBytes);
  }
  assert.ok(peak <= 64, `entries ${peak}`);
  assert.ok(peakBytes <= 16 * 1024, `bytes ${peakBytes}`);
  assert.ok(d.stats().rotations > 10);
  assert.throws(() => new FastDecider(c, decideReference, { maxEntries: 1 }), RangeError);
});

test('hot inputs survive a flood of unseen ones (two-generation cache)', () => {
  const c = compileBook(randomBook(3));
  const d = new FastDecider(c, decideReference, { maxEntries: 8, maxBytes: 1024 * 1024 });
  const total = combinationCount(c);
  const hot = factsAt(c, 0);
  d.decide(hot);
  let hits = 0;
  for (let i = 0; i < 200; i++) {
    d.decide(factsAt(c, i % total));
    const before = d.stats().hits;
    d.decide(hot);
    hits += d.stats().hits - before;
  }
  assert.ok(hits >= 150, `hot input hit ${hits}/200 times`);
});

test('very large input spaces use string keys and still agree', () => {
  const inputs = {};
  for (let i = 0; i < 12; i++) inputs[`x${i}`] = Array.from({ length: 200 }, (_, k) => `v${k}`);
  const c = compiled({ name: 'huge', inputs, derived: {}, rules: [
    { id: 'H1', source: 'One.', when: { x0: 'v1' }, then: { decide: 'allow' }, overrides: [], status: 'approved' },
    { id: 'H2', source: 'Two.', when: { x11: 'v199' }, then: { decide: 'deny' }, overrides: [], status: 'approved' },
  ], precedents: [] });
  const d = new FastDecider(c, decideReference);
  assert.equal(d.stats().numericKeys, false);
  const rnd = prng(5);
  for (let i = 0; i < 300; i++) {
    const f = {};
    for (let k = 0; k < 12; k++) f[`x${k}`] = `v${rnd() < 0.3 ? (k === 0 ? 1 : 199) : Math.floor(rnd() * 200)}`;
    assert.deepEqual(d.decide(f), decideReference(c, f));
    assert.deepEqual(d.decide(f), decideReference(c, f));
  }
});

test('derived chains, override-of-derived and conflicts match the reference', () => {
  const c = compiled({ name: 'chain', inputs: { who: ['staff', 'guest'], age: ['adult', 'minor'] }, derived: { trusted: [true, false], level: ['hi', 'lo'] }, rules: [
    { id: 'C1', source: 'Staff are trusted.', when: { who: 'staff' }, then: { set: { trusted: true } }, overrides: [], status: 'approved' },
    { id: 'C2', source: 'Minors are not trusted.', when: { age: 'minor' }, then: { set: { trusted: false } }, overrides: [], status: 'approved' },
    { id: 'C3', source: 'Trusted people have the high level.', when: { trusted: true }, then: { set: { level: 'hi' } }, overrides: [], status: 'approved' },
    { id: 'C4', source: 'Guests have the low level.', when: { who: 'guest' }, then: { set: { level: 'lo' } }, overrides: [], status: 'approved' },
    { id: 'C5', source: 'High level may enter.', when: { level: 'hi' }, then: { decide: 'enter' }, overrides: [], status: 'approved' },
    { id: 'C6', source: 'Low level may not enter.', when: { level: 'lo' }, then: { decide: 'stay' }, overrides: [], status: 'approved' },
    { id: 'C7', source: 'Minors always stay.', when: { age: 'minor' }, then: { decide: 'stay' }, overrides: ['C5'], status: 'approved' },
    { id: 'C8', source: 'A draft that must be ignored.', when: {}, then: { decide: 'ignored' }, overrides: ['C7'], status: 'draft' },
  ], precedents: [] });
  const seen = new Set();
  for (const f of allCombos(c)) {
    const want = decideReference(c, f);
    assert.deepEqual(decide(c, f), want);
    assert.deepEqual(classifyRules(c, f), classifyRules(c, f, want));
    seen.add(want.kind + JSON.stringify(want.derived));
  }
  assert.ok(seen.size >= 3);
});

test('rounds that never settle fall back to the reference result', () => {
  const c = compileBook({ name: 'osc', inputs: { i: ['a'] }, derived: { d: ['x', 'y'] }, rules: [
    { id: 'O1', source: 's', when: { i: 'a', d: 'x' }, then: { set: { d: 'y' } }, overrides: [], status: 'approved' },
    { id: 'O2', source: 's', when: { i: 'a', d: 'y' }, then: { set: { d: 'x' } }, overrides: [], status: 'approved' },
    { id: 'O0', source: 's', when: { i: 'a' }, then: { set: { d: 'x' } }, overrides: ['O2'], status: 'approved' },
  ], precedents: [] }); // invalid by validation (derived cycle); compile does not check
  const f = { i: 'a' };
  const want = decideReference(c, f);
  assert.deepEqual(decide(c, f), want);
  assert.deepEqual(decide(c, f), want);
});

test('identical content shares a result cache once hot; one-shot books never pay for a content key', () => {
  clearFastCaches();
  const book = randomBook(4);
  const c = compileRaw(book);
  const combos = allCombos(c, 1000);
  const f = combos[0];
  const want = decideReference(c, f);
  assert.deepEqual(decide(c, f), want);
  assert.equal(registryInfo().keyed, 0, 'no content key for a single use');
  for (let i = 0; i < 40; i++) decide(c, combos[i % combos.length]);
  assert.equal(registryInfo().keyed, 1, 'a hot book computes its content key once');
  const twin = compileRaw(structuredClone(book));
  const shared = deciderFor(c, decideReference);
  for (let i = 0; i < 40; i++) assert.deepEqual(decide(twin, combos[i % combos.length]), decideReference(twin, combos[i % combos.length]));
  assert.equal(deciderFor(twin, decideReference), shared, 'hot twin adopts the shared decider');
  assert.equal(registryInfo().contentShares, 1);
});
test('decideJson is the cached compact JSON of the shared result and cannot be altered by callers', () => {
  const c = compileBook(randomBook(8));
  for (const f of allCombos(c, 50)) {
    const want = decideReference(c, f);
    if (want.unstable) continue;
    const text = decideJson(c, f);
    assert.equal(typeof text, 'string');
    assert.equal(text, JSON.stringify(decideShared(c, f)));
    assert.deepEqual(JSON.parse(text), JSON.parse(JSON.stringify(want)));
    assert.equal(decideJson(c, f), text);
  }
  assert.throws(() => decideJson(c, { nope: 1 }), (e) => e.code === 'unknown-field');
});

test('fresh-compilation workloads: eight unseen 61-rule programs, all 2048 complete decisions, plus overlap and mixed', () => {
  const programs = Array.from({ length: 8 }, (_, i) => overlapProgram(9000 + i));
  const all = [...programs, ...workloads(3).flatMap((w) => w.books)];
  let checked = 0;
  const kinds = new Set();
  for (const book of all) {
    assert.deepEqual(errorsOf(validateBook(book)), [], book.name);
    const ref = compileRaw(book);
    const combos = allCombos(ref, 2000);
    // One fresh clone per decision count, as a short-lived caller would: 1 (one-shot path), 16 and all.
    for (const n of [1, 16, combos.length]) {
      const c = compileRaw(structuredClone(book));
      for (let i = 0; i < n; i++) {
        const f = combos[(i * 37) % combos.length];
        const want = decideReference(ref, f);
        assert.deepEqual(decide(c, f), want, ` n=${n}`);
        kinds.add(want.kind);
        checked++;
      }
    }
  }
  assert.ok(kinds.has('conflict') && kinds.has('decision'), [...kinds].join()); // gaps: see the random-book tests
  assert.ok(checked >= 8 * 256);
});

test('a fact getter that re-enters the engine cannot corrupt the outer decision', () => {
  const c = compileBook(overlapProgram(77));
  const other = compileBook(overlapProgram(78));
  const base = factsAt(c, 200);
  const want = decideReference(c, base);
  const tricky = {};
  for (const k of Object.keys(base)) {
    Object.defineProperty(tricky, k, { enumerable: true, get() { for (let i = 0; i < 4; i++) decide(other, factsAt(other, i * 50 + 3)); decide(c, factsAt(c, 7)); return base[k]; } });
  }
  const got = decide(c, tricky);
  assert.deepEqual(got, { ...want, facts: got.facts });
  assert.deepEqual(got.facts, base);
  assert.deepEqual(decide(c, base), want);
});

test('stats report hits, misses and registry activity', () => {
  clearFastCaches();
  const c = compileBook(randomBook(2));
  const f = factsAt(c, 0);
  decide(c, f); decide(c, f); decide(c, f);
  const s = fastStats(c);
  assert.equal(s.misses, 1);
  assert.equal(s.hits, 2);
  assert.equal(s.entries, 1);
  assert.equal(s.registry.deciders, 1);
});
