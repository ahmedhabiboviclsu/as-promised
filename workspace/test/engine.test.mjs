import test from 'node:test';
import assert from 'node:assert/strict';
import { compileBook, decide, consult, evalPrecedent, enumerateBook, factsAt, combinationCount } from '../src/engine.mjs';
import { preparePolicy } from '../../src/audit.mjs';
import { shipping, chained, clone } from './helpers.mjs';

const C = (b) => compileBook(b);

test('decision, trace order, overriddenBy and deciding ids', () => {
  const r = decide(C(shipping()), { service: 'priority', arrival: 'late', zone: 'remote' });
  assert.equal(r.kind, 'decision');
  assert.equal(r.outcome, 'service_credit');
  assert.deepEqual(r.deciding, ['S2']);
  assert.deepEqual(r.trace.map((t) => t.id), ['S1', 'S2']);
  assert.deepEqual(r.trace[0].overriddenBy, ['S2']);
  assert.deepEqual(r.trace[0].effect, { decide: 'no_credit' });
  assert.deepEqual(r.trace[1].matchedFacts, { service: 'priority', arrival: 'late' });
  assert.equal(r.trace[1].source, 'A late priority shipment earns a service credit in either zone.');
});

test('derived facts forward-chain: trace lists deriving rules before deciding rules', () => {
  const c = C(chained());
  const r = decide(c, { arrival: 'late', vip: true });
  assert.equal(r.outcome, 'full');
  assert.deepEqual(r.derived, { eligible: true, tier: 'gold' });
  assert.deepEqual(r.trace.map((t) => [t.id, t.round]), [['C0', 0], ['C1', 0], ['C2', 0], ['C3', 1], ['C4', 1]]);
  assert.deepEqual(r.trace.find((t) => t.id === 'C1').effect, { set: { eligible: true } });
  assert.deepEqual(r.trace.find((t) => t.id === 'C4').overriddenBy, ['C3']);
  assert.deepEqual(decide(c, { arrival: 'late', vip: false }).outcome, 'partial');
  assert.deepEqual(decide(c, { arrival: 'on_time', vip: true }).outcome, 'none');
});

test('drafts are inert', () => {
  const r = decide(C(chained()), { arrival: 'on_time', vip: false });
  assert.equal(r.outcome, 'none');
  assert.ok(!r.trace.some((t) => t.id === 'C5'));
});

test('explicit priority decides, row order does not', () => {
  const b = shipping();
  const rev = clone(b);
  rev.rules.reverse();
  const facts = { service: 'priority', arrival: 'late', zone: 'local' };
  assert.deepEqual(decide(C(b), facts).outcome, decide(C(rev), facts).outcome);
});

test('conflict when surviving rules disagree; gap when nothing decides', () => {
  const b = shipping();
  b.rules.push({ id: 'X', source: 'x', when: { service: 'priority', arrival: 'late' }, then: { decide: 'no_credit' }, overrides: ['S1'], status: 'approved' });
  const r = decide(C(b), { service: 'priority', arrival: 'late', zone: 'local' });
  assert.equal(r.kind, 'conflict');
  assert.equal(r.outcome, null);
  assert.deepEqual(r.deciding, ['S2', 'X']);
  const g = shipping();
  g.rules.shift();
  g.rules[0].overrides = [];
  const gap = decide(C(g), { service: 'standard', arrival: 'late', zone: 'local' });
  assert.equal(gap.kind, 'gap');
  assert.deepEqual(gap.deciding, []);
});

test('derived values that disagree are a conflict', () => {
  const b = chained();
  b.rules.push({ id: 'C6', source: 'Late is not eligible.', when: { arrival: 'late' }, then: { set: { eligible: false } }, overrides: [], status: 'approved' });
  assert.equal(decide(C(b), { arrival: 'late', vip: false }).kind, 'conflict');
});

test('facts are validated: missing, unknown, out of domain', () => {
  const c = C(shipping());
  assert.throws(() => decide(c, { service: 'priority' }), { code: 'missing-facts' });
  assert.throws(() => decide(c, { service: 'priority', arrival: 'late', zone: 'local', x: 1 }), { code: 'unknown-field' });
  assert.throws(() => decide(c, { service: 'priority', arrival: 'late', zone: 'moon' }), { code: 'value-out-of-domain' });
  assert.throws(() => decide(c, []), { code: 'bad-facts' });
});

test('boolean domains compare by type', () => {
  const c = C(chained());
  assert.throws(() => decide(c, { arrival: 'late', vip: 'true' }), { code: 'value-out-of-domain' });
});

test('precedent statuses: upheld, reversed, gap, conflict, missing-input', () => {
  const c = C(shipping());
  const f = { service: 'priority', arrival: 'late', zone: 'remote' };
  assert.equal(evalPrecedent(c, { id: 'a', facts: f, expected: 'service_credit' }).status, 'upheld');
  const rev = evalPrecedent(c, { id: 'a', facts: f, expected: 'no_credit' });
  assert.deepEqual([rev.status, rev.actual, rev.deciding], ['reversed', 'service_credit', [{ id: 'S2', source: c.ruleById.get('S2').source }]]);
  const miss = evalPrecedent(c, { id: 'a', facts: { service: 'priority' }, expected: 'x' });
  assert.deepEqual([miss.status, miss.missing], ['missing-input', ['arrival', 'zone']]);
  assert.equal(evalPrecedent(c, { id: 'a', facts: { ...f, zone: 'moon' }, expected: 'x' }).status, 'missing-input');
});

test('enumeration finds gaps, conflicts and unreachable rules', () => {
  const b = shipping();
  b.derived = { never_set: [true, false] };
  b.rules.push({ id: 'Hidden', source: 'hidden', when: { service: 'priority', arrival: 'late' }, then: { decide: 'service_credit' }, overrides: [], status: 'approved' });
  b.rules.push({ id: 'Never', source: 'never', when: { never_set: true }, then: { decide: 'no_credit' }, overrides: [], status: 'approved' });
  b.rules[1].overrides = ['S1', 'Hidden'];
  const e = enumerateBook(C(b));
  assert.equal(e.total, 8);
  assert.deepEqual(e.unreachable.map((u) => [u.rule, u.reason, u.overriddenBy]), [['Hidden', 'always-overridden', ['S2']], ['Never', 'never-matches', undefined]]);
  assert.equal(e.gaps.count, 0);
  assert.equal(e.conflicts.count, 0);
  const g = shipping();
  g.rules.shift();
  g.rules[0].overrides = [];
  const eg = enumerateBook(C(g));
  assert.equal(eg.gaps.count, 6);
  assert.equal(eg.gaps.examples.length, 5);
  assert.equal(eg.counts.gap, 6);
});
test('enumeration is bounded, never sampled', () => {
  const b = shipping();
  assert.throws(() => enumerateBook(C(b), { limit: 7 }), { code: 'bound-exceeded' });
  assert.equal(combinationCount(C(b)), 8);
  assert.deepEqual(factsAt(C(b), 0), { service: 'standard', arrival: 'on_time', zone: 'local' });
  assert.deepEqual(factsAt(C(b), 7), { service: 'priority', arrival: 'late', zone: 'remote' });
});

test('consult: decided from all completions, or the next question', () => {
  const c = C(shipping());
  const d = consult(c, { service: 'standard', arrival: 'on_time' });
  assert.deepEqual([d.status, d.outcome, d.basis, d.deciding], ['decided', 'no_credit', 'all-completions', ['S1']]);
  const q = consult(c, { service: 'priority' });
  assert.equal(q.status, 'needs-fact');
  assert.equal(q.question.field, 'arrival');
  assert.deepEqual(q.possibleOutcomes, { 'decision:no_credit': 2, 'decision:service_credit': 2 });
  assert.equal(consult(c, { service: 'priority', arrival: 'late', zone: 'local' }).basis, 'known-facts');
  const lab = consult(c, {});
  assert.equal(lab.status, 'needs-fact');
  assert.throws(() => consult(c, {}, { limit: 3 }), { code: 'bound-exceeded' });
});

test('consult asks a field that matters, using its label', () => {
  const b = shipping();
  b.rules.push({ id: 'Z', source: 'z', when: { service: 'standard', zone: 'remote' }, then: { decide: 'service_credit' }, overrides: ['S1'], status: 'approved' });
  const q = consult(C(b), { service: 'standard', arrival: 'on_time' });
  assert.equal(q.question.field, 'zone');
  assert.equal(q.question.label, 'Delivery zone');
});

// ---- Parity with the project's canonical promise checker (src/audit.mjs) ----

function everyFacts(book) {
  const names = Object.keys(book.inputs);
  let all = [{}];
  for (const n of names) all = all.flatMap((f) => book.inputs[n].map((v) => ({ ...f, [n]: v })));
  return all;
}

for (const [label, make] of [['shipping', shipping], ['chained', chained]]) {
  test(`parity with src/audit.mjs on every input combination: ${label}`, () => {
    const b = make();
    const combos = everyFacts(b);
    const audit = preparePolicy({ book: b }).audit({ candidate: { book: { precedents: combos.map((facts, i) => ({ id: `c${i}`, facts, expected: '\u0000probe' })) } } }).cases;
    const c = C(b);
    combos.forEach((facts, i) => {
      const mine = decide(c, facts);
      const theirs = audit[i];
      const kind = theirs.status === 'reversed' ? 'decision' : theirs.status === 'undecided' ? 'gap' : theirs.status;
      assert.equal(mine.kind, kind, JSON.stringify(facts));
      assert.equal(mine.outcome, theirs.actual, JSON.stringify(facts));
      if (kind === 'decision' || kind === 'conflict') assert.deepEqual(mine.deciding, theirs.deciding.map((d) => d.id).sort(), JSON.stringify(facts));
    });
  });
}
