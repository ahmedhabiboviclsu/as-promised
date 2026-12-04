// The guard's standalone engine must agree with the canonical audit on the
// subset of policies it accepts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepare, enumerateFacts, validate } from '../../interchange/src/index.js';
import { decide, checkPolicy, PolicyError } from '../runtime/decide.mjs';
import { example, readJson, template } from './helpers.mjs';

function agree(doc) {
  const engine = prepare(doc);
  const facts = enumerateFacts(doc.book);
  assert.ok(facts.length > 0);
  for (const f of facts) {
    const want = engine.evaluate(f);
    const got = decide(doc, f);
    assert.equal(got.outcome, want.outcome, JSON.stringify(f));
    assert.equal(got.decision, want.outcome === 'decision' ? want.decision : null, JSON.stringify(f));
    assert.deepEqual(got.citations.map((c) => c.id), want.citations.map((c) => c.id), JSON.stringify(f));
  }
}

test('guard template policy: no validation errors and every saved expectation holds', () => {
  const doc = readJson(template('guard.policy.json'));
  assert.deepEqual(validate(doc).filter((d) => d.level === 'error'), []);
  for (const p of doc.book.precedents) assert.equal(decide(doc, p.facts).decision, p.expected, p.id);
  agree(doc);
});

test('example policy agrees with the audit on every fact combination', () => {
  agree(readJson(example('policy.json')));
});

const book = (rules, inputs = { a: ['x', 'y'], b: ['p', 'q'] }) => ({
  book: { name: 'n', inputs, derived: {}, rules, precedents: [] },
  source: `# n\n\n${rules.map((r) => `${r.id}. ${r.source}`).join('\n\n')}\n`,
});
const rule = (id, when, decision, overrides = [], status = 'approved') => ({ id, source: `Rule ${id} text.`, when, then: { decide: decision }, overrides, status });

test('override semantics: a suppressed rule still suppresses its targets', () => {
  agree(book([rule('R0', {}, 'no'), rule('R1', { a: 'x' }, 'yes', ['R0']), rule('R2', { a: 'x', b: 'p' }, 'maybe', ['R1'])]));
});

test('conflicts, gaps and agreeing decisions agree with the audit', () => {
  agree(book([rule('R1', { a: 'x' }, 'yes'), rule('R2', { b: 'p' }, 'no')]));
  agree(book([rule('R1', { a: 'x' }, 'yes'), rule('R2', { b: 'p' }, 'yes')]));
});

test('draft rules never decide and their overrides are ignored', () => {
  agree(book([rule('R0', {}, 'no'), rule('R1', { a: 'x' }, 'yes', ['R0'], 'draft')]));
});

test('unsupported or malformed policies are rejected instead of guessed', () => {
  const ok = book([rule('R0', {}, 'no')]);
  const set = structuredClone(ok); set.book.rules[0].then = { set: { z: 1 } };
  assert.throws(() => checkPolicy(set), PolicyError);
  const unknown = structuredClone(ok); unknown.book.rules[0].when = { nope: 'x' };
  assert.throws(() => checkPolicy(unknown), PolicyError);
  const dup = book([rule('R0', {}, 'no'), rule('R0', {}, 'yes')]);
  assert.throws(() => checkPolicy(dup), PolicyError);
  const status = structuredClone(ok); status.book.rules[0].status = 'pending';
  assert.throws(() => checkPolicy(status), PolicyError);
  assert.equal(decide(ok, { a: 'zzz', b: 'p' }).outcome, 'missing-input');
});
