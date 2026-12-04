import test from 'node:test';
import assert from 'node:assert/strict';
import { interview, runInterview, findAlternatives, updateField, createBlankTable, edit, approveRow } from '../index.mjs';
import { shipping } from './helpers.mjs';

test('asks only for facts that can still change the outcome', () => {
  const t = shipping().table;
  const first = interview(t, {});
  assert.equal(first.status, 'needs-fact');
  assert.equal(first.question.field, 'arrival', 'on-time shipments are never credited, so arrival splits the outcomes first');
  assert.equal(first.question.prompt, 'Did the shipment arrive on time?');
  assert.equal(first.question.reason, 'Only a late shipment can earn a credit.');
  assert.equal(first.question.source, 'S1. A shipment earns no service credit unless a listed exception applies.');
  const onTime = interview(t, { arrival: 'on_time' });
  assert.equal(onTime.status, 'decided');
  assert.equal(onTime.outcome, 'no_credit');
  assert.equal(onTime.basis, 'known-facts');
  assert.deepEqual(onTime.deciding.map((d) => d.id), ['S1']);
  // service and zone were never asked: they cannot matter once the shipment is on time.
  const late = interview(t, { arrival: 'late' });
  assert.equal(late.question.field, 'service');
  assert.deepEqual(late.skipped, ['zone']);
});

test('separates deciding rules from contextual references in skipped branches', () => {
  const r = interview(shipping().table, { arrival: 'late', service: 'priority' });
  assert.equal(r.status, 'decided');
  assert.equal(r.outcome, 'service_credit');
  assert.deepEqual(r.deciding.map((d) => d.id), ['S2']);
  const s1 = r.context.find((c) => c.id === 'S1');
  assert.equal(s1.status, 'overridden');
  assert.deepEqual(s1.overriddenBy, ['S2']);
});

test('says whether an answer follows from known facts or from testing every completion', () => {
  let t = createBlankTable('cover');
  t = edit(t, { type: 'addField', name: 'side', values: ['left', 'right'] });
  for (const o of ['yes', 'no']) t = edit(t, { type: 'addOutcome', outcome: o });
  t = edit(t, { type: 'addRow', row: { id: 'D', when: {}, effect: { decide: 'no' }, source: 'default' } });
  t = edit(t, { type: 'addRow', row: { id: 'L', when: { side: 'left' }, effect: { decide: 'yes' }, source: 'left', overrides: ['D'] } });
  t = edit(t, { type: 'addRow', row: { id: 'R', when: { side: 'right' }, effect: { decide: 'yes' }, source: 'right', overrides: ['D'] } });
  for (const id of ['D', 'L', 'R']) t = approveRow(t, id, { approvedBy: 'test-owner' });
  const r = interview(t, {});
  assert.equal(r.status, 'decided');
  assert.equal(r.outcome, 'yes');
  assert.equal(r.basis, 'all-completions');
  assert.match(r.explanation, /all 2 completions/);
  assert.equal(interview(t, { side: 'left' }).basis, 'known-facts');
});

test('a run to completion asks the fewest questions and records a transcript', () => {
  const t = shipping().table;
  const out = runInterview(t, (q) => (q.field === 'arrival' ? 'late' : q.field === 'service' ? 'standard' : 'local'));
  assert.deepEqual(out.transcript.map((x) => x.field), ['arrival', 'service']);
  assert.equal(out.result.status, 'decided');
  assert.equal(out.result.outcome, 'no_credit');
});

test('reports unresolved facts as no-decision rather than guessing', () => {
  const t = shipping().table;
  t.rows = t.rows.filter((r) => r.id !== 'S1');
  t.rows[0].overrides = [];
  const r = interview(t, { arrival: 'on_time' });
  assert.equal(r.status, 'no-decision');
  assert.equal(r.kind, 'undecided');
});

test('rejects unknown facts and enforces the bound', () => {
  const t = shipping().table;
  assert.throws(() => interview(t, { colour: 'red' }), (e) => e.code === 'unknown-field');
  assert.throws(() => interview(t, { zone: 'moon' }), (e) => e.code === 'value-out-of-domain');
  assert.throws(() => interview(t, {}, { limit: 3 }), (e) => e.code === 'bound-exceeded');
});

test('finds one-input alternatives and two-input changes where neither input alone works', () => {
  const t = shipping().table;
  const alt = findAlternatives(t, { service: 'standard', arrival: 'on_time', zone: 'remote' }, { target: 'service_credit' });
  assert.equal(alt.baseline, 'no_credit');
  assert.deepEqual(alt.oneInput, []);
  assert.deepEqual(alt.twoInput.map((x) => x.changes), [{ service: 'priority', arrival: 'late' }]);
  assert.deepEqual(alt.twoInput[0].deciding.map((d) => d.id), ['S2']);
  const one = findAlternatives(t, { service: 'priority', arrival: 'on_time', zone: 'local' }, { target: 'service_credit' });
  assert.deepEqual(one.oneInput.map((x) => x.changes), [{ arrival: 'late' }]);
  assert.deepEqual(one.twoInput, [], 'pairs that contain a sufficient single change are not minimal');
  assert.throws(() => findAlternatives(t, { service: 'standard' }), (e) => e.code === 'incomplete-facts');
});

test('authored prompt, reason and source can be edited', () => {
  const t = updateField(shipping().table, 'service', { prompt: 'Service?', reason: 'because', source: 'S9' });
  const q = interview(t, { arrival: 'late' }).question;
  assert.deepEqual([q.field, q.prompt, q.reason, q.source], ['service', 'Service?', 'because', 'S9']);
});
