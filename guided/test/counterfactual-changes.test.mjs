// decision.counterfactual.changes: the mapping from each changed fact name to its alternative value.
// It is derived from the computed nearest result (never written per booking) and appears in the desk view, the form
// chat answer and the chat answer given with a controlled provider.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { buildDesk, nearestChange } from '../desk.mjs';
import { answerChat } from '../chat.mjs';
import { createSource } from '../source.mjs';
import { REFS, ROOT, closeAll, fakeProvider, outbound, startHandler } from './helpers.mjs';

const servers = [];
after(async () => {
  await closeAll(servers);
  assert.deepEqual(outbound.blocked, []);
});
const model = await createSource({ root: ROOT, allowFallback: false }).get();

/** Independent of the implementation's `changes`: the one fact that differs between the booking and its nearest result. */
const fromDiagnostic = (cf) => ({ [cf.change.field]: cf.change.to });
const MAPS = {
  'LA-204': { disruption: 'none' },
  'LA-317': { cancelled_within_24h: true },
  'LA-482': { fare: 'basic' },
  'LA-516': { fare: 'basic' },
  'LA-629': { disruption: 'none' },
};

test('every historic booking carries changes beside the field/from/to diagnostic', () => {
  for (const ref of REFS) {
    const cf = buildDesk(model, ref).decision.counterfactual;
    assert.deepEqual(cf.changes, MAPS[ref], ref);
    assert.deepEqual(cf.changes, fromDiagnostic(cf), ref);
    assert.equal(cf.status, 'found');
    assert.equal(typeof cf.change.from, typeof buildDesk(model, ref).facts[cf.change.field]);
  }
});

test('LA-317 maps cancelled_within_24h to the boolean true', () => {
  const cf = buildDesk(model, 'LA-317').decision.counterfactual;
  assert.deepEqual(cf.changes, { cancelled_within_24h: true });
  assert.equal(cf.changes.cancelled_within_24h, true);
  assert.equal(cf.outcome, 'full_refund');
});

test('false, zero and empty alternatives are preserved; no alternative gives null', () => {
  const fake = (inputs, decide) => ({ inputs, evaluate: (_k, f) => decide(f) });
  const flag = fake({ a: [true, false] }, (f) => (f.a ? { kind: 'decision', outcome: 'x', deciding: [] } : { kind: 'decision', outcome: 'y', deciding: [] }));
  assert.deepEqual(nearestChange(flag, { a: true }, { kind: 'decision', outcome: 'x' }).changes, { a: false });
  const zero = fake({ n: [1, 0] }, (f) => ({ kind: 'decision', outcome: f.n ? 'x' : 'y', deciding: [] }));
  assert.deepEqual(nearestChange(zero, { n: 1 }, { kind: 'decision', outcome: 'x' }).changes, { n: 0 });
  const empty = fake({ s: ['a', ''] }, (f) => ({ kind: 'decision', outcome: f.s ? 'x' : 'y', deciding: [] }));
  assert.deepEqual(nearestChange(empty, { s: 'a' }, { kind: 'decision', outcome: 'x' }).changes, { s: '' });
  const none = fake({ a: [true, false] }, () => ({ kind: 'decision', outcome: 'x', deciding: [] }));
  const r = nearestChange(none, { a: true }, { kind: 'decision', outcome: 'x' });
  assert.equal(r.status, 'none');
  assert.equal(r.changes, null);
});

test('the form chat answer and the controlled-provider answer carry the same map and verified target', async () => {
  for (const ref of REFS) {
    const form = (await answerChat({ body: { booking: ref, message: 'why?' }, model })).public;
    const live = (await answerChat({ body: { booking: ref, message: 'why?' }, model, provider: fakeProvider(() => ({ intent: 'reason' })) })).public;
    assert.equal(form.mode, 'form');
    assert.equal(live.mode, 'live');
    for (const r of [form, live]) {
      assert.deepEqual(r.decision.counterfactual.changes, MAPS[ref], ref);
      assert.equal(r.decision.counterfactual.outcome, buildDesk(model, ref).decision.counterfactual.outcome);
      assert.ok(r.decision.winners.length > 0);
    }
    assert.deepEqual(live.decision, form.decision);
  }
});

test('over HTTP the desk and /api/chat both include the map, with and without a provider', async () => {
  for (const provider of [null, fakeProvider(() => ({ intent: 'eligibility' }))]) {
    const { post, base } = await startHandler({ provider }, servers);
    for (const ref of REFS) {
      const chat = await (await post({ booking: ref, message: 'refund?' })).json();
      assert.deepEqual(chat.decision.counterfactual.changes, MAPS[ref], ref);
      const desk = await (await fetch(`${base}/api/guided/desk?booking=${ref}`)).json();
      assert.deepEqual(desk.decision.counterfactual.changes, MAPS[ref], ref);
    }
  }
});
