// Typed cases (loom-typed-case-1, fingerprint form): seal, replay, tampering, current-policy comparison, and reading the
// prior `hash` form. Digests are checked against node:crypto, expected answers are written by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CASE_FORMAT, CASE_KEYS, LEGACY_CASE_KEYS, MAX_SIGNED_BYTES, replayTypedCase, sealTypedCase, typedCaseFingerprint, typedCaseHash } from '../public-case.mjs';
import { consultPreparedTyped, TypedError } from '../public-explore.mjs';

const policy = (name) => JSON.parse(readFileSync(fileURLToPath(new URL(`../../calculation-policies/${name}.json`, import.meta.url)), 'utf8'));
const library = () => policy('library-lending');
const clone = (v) => JSON.parse(JSON.stringify(v));
const sha = (text) => createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
const signed = (c) => JSON.stringify({ format: c.format, book: c.book, facts: c.facts, goal: c.goal, answer: c.answer });
const throwsCode = (fn, code) => assert.throws(fn, (e) => e instanceof TypedError && e.code === code, `expected ${code}`);
const refreshed = (c) => { const { fingerprint, ...body } = c; return { ...body, fingerprint: sha(signed(body)) }; };
const refused = (r) => r.checks.filter((c) => !c.ok).map((c) => c.name);

const TWO_DAYS = { kind: 'equipment', due: '2026-04-01', returned: '2026-04-03' };

test('seal: exactly format, book, facts, goal, answer, fingerprint; the fingerprint is SHA-256 of the compact UTF-8 JSON of the first five', () => {
  const c = sealTypedCase(library(), TWO_DAYS);
  assert.deepEqual(Object.keys(c), ['format', 'book', 'facts', 'goal', 'answer', 'fingerprint']);
  assert.deepEqual([...CASE_KEYS], Object.keys(c));
  assert.deepEqual([...LEGACY_CASE_KEYS].slice(0, 5), Object.keys(c).slice(0, 5));
  assert.equal(c.format, 'loom-typed-case-1');
  assert.equal(CASE_FORMAT, c.format);
  assert.equal(c.goal, null);
  assert.equal(Object.hasOwn(c, 'hash'), false, 'the property is called fingerprint, not hash');
  assert.match(c.fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(c.fingerprint, sha(signed(c)));
  assert.equal(typedCaseFingerprint(c), c.fingerprint);
  assert.equal(typedCaseHash(c), c.fingerprint);
  assert.equal(sealTypedCase(library(), TWO_DAYS, { goal: 'feeCents' }).goal, 'feeCents');
});

test('seal: the answer is the public consult answer with evidence true, whatever the facts', () => {
  const c = sealTypedCase(library(), { kind: 'book' });
  assert.deepEqual(c.answer, consultPreparedTyped(library(), { kind: 'book' }, { evidence: true }));
  assert.deepEqual(Object.keys(c.answer), ['outputs', 'deciding', 'needed', 'evidence', 'missing', 'nextQuestion', 'complete', 'scope', 'completions', 'possibilities']);
  assert.deepEqual(Object.keys(c.answer.evidence), ['trace', 'outputBasis']);
  assert.equal(Object.hasOwn(c.answer, 'format'), false);
  assert.deepEqual(c.answer.needed, { daysLate: 'returned', feeCents: 'returned' });
  const done = sealTypedCase(library(), TWO_DAYS);
  assert.deepEqual(done.answer.outputs, { daysLate: 2, feeCents: 300 });
  assert.deepEqual(done.answer.evidence.trace.map((t) => t.id), ['L1', 'L3', 'L4']);
});

test('seal keeps the policy key order and the facts as supplied, not re-sorted into input order', () => {
  const lib = library();
  const reordered = { outputs: lib.outputs, steps: lib.steps.map((s) => ({ expr: s.expr, source: s.source, id: s.id })), inputs: lib.inputs, name: 'library-lending', format: 'loom-typed-1' };
  const c = sealTypedCase(reordered, { returned: '2026-04-03', kind: 'equipment', due: '2026-04-01' });
  assert.deepEqual(Object.keys(c.book), ['outputs', 'steps', 'inputs', 'name', 'format']);
  assert.deepEqual(Object.keys(c.book.steps[0]), ['expr', 'source', 'id']);
  assert.deepEqual(Object.keys(c.facts), ['returned', 'kind', 'due'], 'insertion order of the supplied facts');
  assert.equal(c.fingerprint, sha(signed(c)));
  assert.equal(signed(c).includes('"facts":{"returned":"2026-04-03","kind":"equipment","due":"2026-04-01"}'), true);
  assert.equal(replayTypedCase(c).ok, true);
  const other = sealTypedCase(reordered, { kind: 'equipment', due: '2026-04-01', returned: '2026-04-03' });
  assert.notEqual(other.fingerprint, c.fingerprint, 'a different fact order is a different signed text');
});

test('seal: non-ASCII policy text is hashed as UTF-8 bytes', () => {
  const p = { format: 'loom-typed-1', name: 'Geb\u00fchr \u20ac', inputs: { n: { type: 'integer', min: 0, max: 3 } }, steps: [{ id: 'S', source: 'Geb\u00fchr f\u00fcr gro\u00dfe Posten \u2014 5 \u20ac', expr: { ref: 'n' } }], outputs: { s: 'S' } };
  const c = sealTypedCase(p, { n: 2 });
  assert.equal(c.fingerprint, sha(signed(c)));
  assert.equal(replayTypedCase(c).ok, true);
  assert.notEqual(c.fingerprint, createHash('sha256').update(Buffer.from(signed(c), 'latin1')).digest('hex'));
});

test('replay accepts a sealed case as an object or JSON text, with a goal or without, and says what it checked', () => {
  for (const [facts, goal] of [[TWO_DAYS, undefined], [{}, undefined], [{ kind: 'book' }, 'feeCents'], [{ returned: '2026-04-03' }, undefined]]) {
    const c = sealTypedCase(library(), facts, goal ? { goal } : {});
    for (const source of [c, JSON.stringify(c), JSON.stringify(c, null, 2)]) {
      const r = replayTypedCase(source);
      assert.equal(r.ok, true, JSON.stringify(r.checks));
      assert.deepEqual(r.checks.map((x) => x.name), ['shape', 'fingerprint', 'policy', 'goal', 'facts', 'answer']);
      assert.deepEqual(r.refused, []);
      assert.equal(r.subject.fingerprint, c.fingerprint, 'the recomputed fingerprint is reported');
      assert.deepEqual(r.recomputed, c.answer);
    }
  }
});

test('the envelope keys may come in any order; the verifier rebuilds the five signed fields in protocol order', () => {
  const c = sealTypedCase(library(), { returned: '2026-04-03', kind: 'equipment' });
  const shuffled = { fingerprint: c.fingerprint, answer: c.answer, goal: c.goal, facts: c.facts, book: c.book, format: c.format };
  assert.deepEqual(Object.keys(shuffled), ['fingerprint', 'answer', 'goal', 'facts', 'book', 'format']);
  const r = replayTypedCase(shuffled);
  assert.equal(r.ok, true, JSON.stringify(r.checks));
  assert.equal(replayTypedCase(JSON.stringify(shuffled)).ok, true);
  // nested order is part of the signed text: moving a nested property changes the digest
  const nested = clone(c);
  nested.facts = { kind: 'equipment', returned: '2026-04-03' };
  assert.deepEqual(refused(replayTypedCase(nested)), ['fingerprint'], 'same facts in another order: the digest differs, the answer still recomputes');
});

test('a changed answer, even with the fingerprint recomputed, is refused: replay re-evaluates', () => {
  const c = sealTypedCase(library(), TWO_DAYS);
  const edited = clone(c);
  edited.answer.outputs.feeCents = 1;
  const stale = replayTypedCase(edited);
  assert.deepEqual(refused(stale), ['fingerprint', 'answer']);
  const rehashed = replayTypedCase(refreshed(edited));
  assert.equal(rehashed.ok, false);
  assert.deepEqual(refused(rehashed), ['answer'], 'the cryptographic check passes, the recomputation does not');
  assert.match(rehashed.checks.find((x) => x.name === 'answer').detail, /answer\.outputs\.feeCents/);
  assert.notEqual(rehashed.subject.fingerprint, refreshed(edited).fingerprint, 'the recomputed fingerprint is the honest one');
  assert.equal(rehashed.subject.fingerprint, c.fingerprint);
  // the same refusal for every part of the answer
  for (const edit of [
    (x) => { x.answer.needed = { z: 'y' }; }, (x) => { x.answer.complete = false; }, (x) => { x.answer.scope = 'all completions'; },
    (x) => { x.answer.evidence.trace.pop(); }, (x) => { x.answer.possibilities = { feeCents: [300] }; }, (x) => { x.answer.deciding.feeCents = 'L2'; },
    (x) => { x.answer.nextQuestion = 'kind'; }, (x) => { x.answer.format = 'loom-typed-consult-1'; },
  ]) {
    const x = clone(c);
    edit(x);
    assert.deepEqual(refused(replayTypedCase(refreshed(x))), ['answer']);
  }
  // an answer with the right content in another key order is not the recomputed answer either
  const reordered = clone(c);
  reordered.answer = { deciding: c.answer.deciding, outputs: c.answer.outputs, ...c.answer };
  const r = replayTypedCase(refreshed(reordered));
  assert.deepEqual(refused(r), ['answer']);
  assert.match(r.checks.find((x) => x.name === 'answer').detail, /key order/);
});

test('replay catches changed facts, goal, book and format, each with a recomputed fingerprint', () => {
  const c = sealTypedCase(library(), TWO_DAYS, { goal: 'feeCents' });
  const facts = clone(c); facts.facts.returned = '2026-04-02';
  assert.deepEqual(refused(replayTypedCase(refreshed(facts))), ['answer']);
  const goal = clone(c); goal.goal = 'daysLate';
  assert.deepEqual(refused(replayTypedCase(refreshed(goal))), ['answer']);
  const book = clone(c); book.book.steps[2].expr.args[0].money = 1;
  assert.deepEqual(refused(replayTypedCase(refreshed(book))), ['answer']);
  const format = clone(c); format.format = 'loom-typed-case-2';
  assert.deepEqual(refused(replayTypedCase(refreshed(format))), ['shape']);
});

test('replay refuses malformed cases explicitly and never throws on them', () => {
  const c = sealTypedCase(library(), TWO_DAYS);
  const bad = [
    null, 42, 'not json', '[]', [], {}, { ...c, extra: 1 }, { format: c.format }, { ...c, book: [] }, { ...c, facts: null }, { ...c, goal: 7 },
    { ...c, answer: null }, { ...c, answer: [] }, { ...c, fingerprint: 5 },
    (() => { const x = { ...c, hash: c.fingerprint }; return x; })(), // both digest names
    (() => { const { fingerprint, ...rest } = c; return rest; })(), // neither
  ];
  for (const b of bad) {
    const r = replayTypedCase(b);
    assert.equal(r.ok, false, JSON.stringify(b)?.slice(0, 60));
    assert.deepEqual(refused(r), ['shape']);
  }
  const cyclic = { ...c }; cyclic.facts = {}; cyclic.facts.self = cyclic.facts;
  assert.deepEqual(refused(replayTypedCase(cyclic)), ['shape']);
  throwsCode(() => replayTypedCase(c, { color: 1 }), 'BAD_ARGUMENT');
});

test('replay reports an uncompilable policy, an unknown goal and invalid facts as their own checks', () => {
  const c = sealTypedCase(library(), TWO_DAYS);
  const policyBroken = clone(c); policyBroken.book.steps = [];
  assert.deepEqual(refused(replayTypedCase(refreshed(policyBroken))), ['policy']);
  const goalBroken = clone(c); goalBroken.goal = 'nope';
  assert.deepEqual(refused(replayTypedCase(refreshed(goalBroken))), ['goal']);
  const factsBroken = clone(c); factsBroken.facts.kind = 'plane';
  assert.deepEqual(refused(replayTypedCase(refreshed(factsBroken))), ['facts']);
});

test('a case whose supplied facts overflow cannot be sealed, and a replayed one reports it instead of throwing', () => {
  const p = { format: 'loom-typed-1', name: 'ovf', inputs: { m: { type: 'money', currency: 'USD' } }, steps: [{ id: 'T', source: 'total', expr: { op: 'add', args: [{ ref: 'm' }, { money: 1, currency: 'USD' }] } }], outputs: { t: 'T' } };
  throwsCode(() => sealTypedCase(p, { m: 9007199254740991 }), 'OVERFLOW');
  const ok = sealTypedCase(p, { m: 1 });
  const forged = clone(ok); forged.facts.m = 9007199254740991;
  const r = replayTypedCase(refreshed(forged));
  assert.deepEqual(refused(r), ['answer']);
  assert.match(r.checks.find((x) => x.name === 'answer').detail, /OVERFLOW/);
});

test('the signed text is at most 2,000,000 bytes', () => {
  assert.equal(MAX_SIGNED_BYTES, 2_000_000);
  // The step source is signed twice (in the book and in the trace of the answer). 400,000 euro signs are 1,200,000 bytes\n  // and 400,000 characters, so the policy itself is accepted but the signed text is 2,400,000 bytes.
  const p = { format: 'loom-typed-1', name: 'big', inputs: { n: { type: 'integer', min: 0, max: 1 } }, steps: [{ id: 'S', source: '\u20ac'.repeat(400000), expr: { ref: 'n' } }], outputs: { s: 'S' } };
  throwsCode(() => sealTypedCase(p, { n: 1 }), 'TOO_LARGE');
  const small = { ...p, steps: [{ id: 'S', source: '\u20ac'.repeat(300000), expr: { ref: 'n' } }] };
  const c = sealTypedCase(small, { n: 1 }); // 1,800,000 bytes
  assert.equal(replayTypedCase(c).ok, true);
  const big = clone(c); big.book.steps[0].source = '\u20ac'.repeat(400000);
  const r = replayTypedCase(refreshed(big));
  assert.deepEqual(refused(r), ['size']);
});

test('the prior hash form is still read: same signed fields, the digest named hash', () => {
  const c = sealTypedCase(library(), TWO_DAYS);
  const { fingerprint, ...body } = c;
  const prior = { ...body, hash: fingerprint };
  const r = replayTypedCase(prior);
  assert.equal(r.ok, true, JSON.stringify(r.checks));
  assert.deepEqual(r.checks.map((x) => x.name), ['shape', 'hash', 'policy', 'goal', 'facts', 'answer']);
  assert.deepEqual(refused(replayTypedCase({ ...prior, hash: '0'.repeat(64) })), ['hash']);
  const edited = clone(prior); edited.answer.outputs.feeCents = 1;
  assert.deepEqual(refused(replayTypedCase({ ...edited, hash: sha(signed(edited)) })), ['answer']);
  // the prior form may record no answer at all
  assert.equal(replayTypedCase({ ...body, answer: null, hash: sha(signed({ ...body, answer: null })) }).ok, true);
});

test('current policy: the same policy with its keys reordered is the same; a changed one is refused with the effect on the answer', () => {
  const c = sealTypedCase(library(), TWO_DAYS);
  const lib = library();
  const reordered = { outputs: lib.outputs, inputs: lib.inputs, steps: lib.steps, name: lib.name, format: lib.format, primaryGoal: lib.primaryGoal, precedents: lib.precedents };
  const same = replayTypedCase(c, { current: reordered });
  assert.equal(same.ok, true);
  assert.deepEqual(same.current, { policyId: same.subject.policyId, same: true, answerStillHolds: null });
  const changed = library(); changed.steps[2].expr.args[0].money = 100;
  const r = replayTypedCase(c, { current: changed });
  assert.equal(r.ok, false);
  assert.deepEqual(refused(r), ['current']);
  assert.equal(r.current.same, false);
  assert.equal(r.current.answerStillHolds, false);
  assert.match(r.checks.at(-1).detail, /no longer holds/);
  const textOnly = library(); textOnly.steps[0].source = 'Rewritten wording.';
  const t = replayTypedCase(c, { current: textOnly });
  assert.equal(t.ok, false);
  assert.equal(t.current.answerStillHolds, false, 'the trace carries the source text, so the recorded answer no longer holds');
  assert.deepEqual(refused(replayTypedCase(c, { current: { inputs: {}, steps: [], outputs: {} } })), ['current']);
});

test('seal validates like consult, and seal and replay are deterministic and isolated', () => {
  throwsCode(() => sealTypedCase(library(), { kind: 'plane' }), 'BAD_INPUT');
  throwsCode(() => sealTypedCase(library(), { kind: null }), 'BAD_INPUT');
  throwsCode(() => sealTypedCase(library(), TWO_DAYS, { goal: 'nope' }), 'BAD_ARGUMENT');
  throwsCode(() => sealTypedCase(library(), TWO_DAYS, { evidence: 'full' }), 'BAD_ARGUMENT');
  throwsCode(() => sealTypedCase(42, {}), 'BAD_ARGUMENT');
  const facts = { returned: '2026-04-03', kind: 'book' };
  const a = sealTypedCase(library(), facts);
  const b = sealTypedCase(JSON.stringify(library()), clone(facts));
  assert.deepEqual(a, b);
  assert.deepEqual(facts, { returned: '2026-04-03', kind: 'book' });
  a.facts.kind = 'x'; a.book.name = 'x'; a.answer.outputs.zzz = 1;
  assert.deepEqual(sealTypedCase(library(), facts), b);
});

test('fixture independence: the same behavior holds for other policies, with hand-written expectations', () => {
  const inv = policy('invoice-payment');
  const lines = [{ category: 'service', amount: 5000 }, { category: 'hardware', amount: 2000 }, { category: 'service', amount: 3000 }];
  const c = sealTypedCase(inv, { lines }, { goal: 'payableCents' });
  assert.deepEqual(c.answer.outputs, { payableCents: 8000 });
  assert.deepEqual(c.answer.deciding, { payableCents: 'I4' });
  assert.deepEqual(c.answer.evidence.trace.map((t) => t.id), ['I1', 'I4']);
  assert.equal(replayTypedCase(c).ok, true);
  const forged = clone(c); forged.answer.outputs.payableCents = 9999;
  assert.deepEqual(refused(replayTypedCase(refreshed(forged))), ['answer']);
  const travel = sealTypedCase(policy('travel-reimbursement'), { disruption: 'delay' });
  assert.deepEqual(travel.answer.needed, { payableCents: 'expenseType' });
  assert.deepEqual(travel.answer.outputs, { eligibility: 'eligible' });
  assert.equal(replayTypedCase(travel).ok, true);
  const calendar = sealTypedCase(policy('filing-deadlines'), {});
  assert.deepEqual(calendar.answer.possibilities, { dueOn: ['2026-12-24', '2026-12-25', '2026-12-28', '2026-12-29'] });
  assert.equal(replayTypedCase(calendar).ok, true);
});
