// Regression: a derived fact may be produced by `then.set` (fact -> typed value),
// as well as by the original `then.derive` form.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { preparePolicy, AuditInputError } from '../src/audit.mjs';
import { rule, later, review, facts, SHIP_INPUTS } from './helpers.mjs';

const setRule = (id, when, set, overrides = [], status = 'approved') => ({
  id, source: `Source of ${id}.`, when, then: { set }, overrides, status,
});
const P = (id, f, expected) => ({ id, facts: f, expected });
const audit = (rules, precedents, derived = {}) =>
  preparePolicy(later(rules, SHIP_INPUTS, derived)).audit(review(precedents)).cases;

// Consumer is listed before producer: ordering must follow dependencies, not rows.
const rules = () => [
  rule('Credit', { urgent: true }, 'service_credit', ['Base']),
  rule('Base', {}, 'no_credit'),
  setRule('MarkUrgent', { arrival: 'late' }, { urgent: true }),
];

test('then.set produces a typed derived fact (boolean) that later rules consume', () => {
  const [late, ontime] = audit(rules(), [
    P('a', facts('standard', 'late', 'remote'), 'service_credit'),
    P('b', facts('standard', 'on_time', 'remote'), 'no_credit'),
  ], { urgent: { type: 'boolean' } });
  assert.equal(late.status, 'upheld');
  assert.deepEqual(late.deciding, [{ id: 'Credit', source: 'Source of Credit.' }]); // terminal winner only
  assert.equal(ontime.status, 'upheld');
  assert.deepEqual(ontime.deciding.map((d) => d.id), ['Base']);
});

test('then.set and then.derive behave the same, and can be mixed across rules', () => {
  const viaDerive = rules();
  viaDerive[2] = { ...viaDerive[2], then: { derive: { urgent: true } } };
  const prev = [P('a', facts('standard', 'late', 'remote'), 'service_credit')];
  assert.deepEqual(audit(viaDerive, prev), audit(rules(), prev));
});

test('derived domain declarations: array, values object and boolean accepted', () => {
  const r = [setRule('M', {}, { lvl: 'hi' }), rule('C', { lvl: 'hi' }, 'x')];
  for (const decl of [['hi', 'lo'], { values: ['hi', 'lo'] }]) {
    assert.equal(audit(r, [P('a', facts('standard', 'late', 'local'), 'x')], { lvl: decl })[0].status, 'upheld');
  }
});

test('a set value outside the declared derived domain is rejected', () => {
  assert.throws(
    () => preparePolicy(later([setRule('M', {}, { lvl: 'mid' })], SHIP_INPUTS, { lvl: ['hi', 'lo'] })),
    (e) => e instanceof AuditInputError && /outside its declared domain/.test(e.message),
  );
});

test('unproduced set fact (draft producer) does not fire consumers and is not missing', () => {
  const r = [setRule('M', {}, { urgent: true }, [], 'draft'), rule('C', { urgent: true }, 'a'), rule('B', {}, 'b')];
  const [c] = audit(r, [P('a', facts('standard', 'late', 'local'), 'a')]);
  assert.equal(c.status, 'reversed');
  assert.deepEqual(c.missing, []);
  assert.deepEqual(c.deciding.map((d) => d.id), ['B']);
});

test('set derivation cycles, mixed effects and empty maps are rejected', () => {
  const bad = (rs, re) => assert.throws(() => preparePolicy(later(rs, SHIP_INPUTS)), (e) => e instanceof AuditInputError && re.test(e.message));
  bad([setRule('A', { b: true }, { a: true }), setRule('B', { a: true }, { b: true })], /derived-fact cycle/);
  bad([{ ...setRule('A', {}, { a: true }), then: { set: { a: true }, derive: { a: true } } }], /both/);
  bad([setRule('A', {}, {})], /non-empty object/);
  bad([{ ...setRule('A', {}, { a: true }), then: { set: { a: true }, decide: 'x' } }], /exactly one/);
});

test('CLI accepts a later export using then.set', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pa-set-'));
  try {
    writeFileSync(join(dir, 'later.json'), JSON.stringify(later(rules(), SHIP_INPUTS, { urgent: { type: 'boolean' } })));
    writeFileSync(join(dir, 'prev.json'), JSON.stringify(review([P('a', facts('standard', 'late', 'remote'), 'service_credit')])));
    const cli = fileURLToPath(new URL('../bin/promise-audit.mjs', import.meta.url));
    const r = spawnSync(process.execPath, [cli, join(dir, 'prev.json'), join(dir, 'later.json')], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).cases[0].status, 'upheld');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
