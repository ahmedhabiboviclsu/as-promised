// Portfolio: every fixture policy is loaded unmodified and run against its executable cases,
// on the result-only, deciding and full evidence paths.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluate, evaluateResult, prepareTyped } from '../index.mjs';

const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const names = readdirSync(FIX).filter((f) => f.endsWith('.policy.json')).map((f) => f.replace('.policy.json', ''));

test('portfolio has at least three policies', () => assert.ok(names.length >= 3));

for (const name of names) {
  const policyText = readFileSync(join(FIX, `${name}.policy.json`), 'utf8');
  const cases = JSON.parse(readFileSync(join(FIX, `${name}.cases.json`), 'utf8'));
  const prepared = prepareTyped(policyText); // raw JSON text, unmodified
  for (const c of cases) {
    test(`${name}: ${c.id}`, () => {
      const full = evaluate(prepared, c.inputs);
      assert.deepEqual(full.outputs, c.expect.outputs);
      if (c.expect.deciding) assert.deepEqual(full.deciding, c.expect.deciding);
      // result-only and deciding paths agree with full and omit the heavier evidence
      const lean = evaluate(prepared, c.inputs, { evidence: 'result' });
      assert.deepEqual(lean.outputs, full.outputs);
      assert.equal('trace' in lean || 'deciding' in lean, false);
      assert.deepEqual(evaluateResult(prepared, c.inputs), full.outputs);
      const dec = evaluate(prepared, c.inputs, { evidence: 'deciding' });
      assert.deepEqual(dec.deciding, full.deciding);
      assert.equal('trace' in dec, false);
      // every trace entry carries id, source and value, and source matches the policy
      const sources = new Map(prepared.policy.steps.map((s) => [s.id, s.source]));
      for (const t of full.trace) {
        assert.equal(t.source, sources.get(t.id));
        assert.ok('value' in t);
      }
      // every output's own step is traced
      for (const [out, stepId] of Object.entries(prepared.policy.outputs)) {
        assert.ok(full.trace.some((t) => t.id === stepId), `${out} traced`);
      }
    });
  }
}

test('portfolio: trace carries resource and arithmetic evidence', () => {
  const p = prepareTyped(readFileSync(join(FIX, 'returns.policy.json'), 'utf8'));
  const c = JSON.parse(readFileSync(join(FIX, 'returns.cases.json'), 'utf8')).find((x) => x.id === 'newer-window-and-half-up-fee');
  const r = evaluate(p, c.inputs);
  const byId = Object.fromEntries(r.trace.map((t) => [t.id, t]));
  assert.deepEqual(byId.window.evidence[0], { kind: 'table', table: 'windowDays', version: 'w2', key: 'standard', date: '2024-07-01', row: { from: '2024-07-01', to: null }, value: 14 });
  assert.equal(byId.deadline.evidence[0].kind, 'calendar');
  assert.deepEqual(byId.restock.evidence[0], { kind: 'arithmetic', op: 'rateBps', exact: '29997/20', rounding: 'halfUp', increment: 1, result: { minor: 1500, currency: 'USD' } });
  const damaged = evaluate(p, JSON.parse(readFileSync(join(FIX, 'returns.cases.json'), 'utf8')).find((x) => x.id === 'damaged-skips-fee').inputs);
  const sum = damaged.trace.find((t) => t.id === 'damagedValue').evidence[0];
  assert.equal(sum.kind, 'items');
  assert.deepEqual(sum.items, [
    { index: 0, matched: true, value: { minor: 1000, currency: 'USD' } },
    { index: 1, matched: false },
  ]);
});
