// Amendment receipts of a finite field whose domain the candidate extends. The owner adds a value to an input and a rule for it.
// The base edition never listed that value, so for a selection that names it the base has no decision to show: the receipt says
// "unavailable" rather than inventing one, and the review is adjudicated only when a candidate case names the new facts.
//
// Every receipt here is sealed from evidence a reference evaluator derived on its own (expanded-domain-fixtures.mjs), then read
// by each verifier the product ships: the library with both Node engines, the portable engine alone (the page), the replay
// evaluator with src/audit.mjs, the replay-compat CLI, and the public root `replay` command in a child process.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as V from '../../web/public/js/features/replay-compat-verify.mjs';
import * as M from '../../web/public/js/features/replay-compat-model.mjs';
import { portableEngine } from '../../web/public/js/features/replay-compat-engine.mjs';
import { resealReview } from '../../web/public/js/features/review-workbench/archive.mjs';
import { createReviewSession } from '../../web/public/js/features/review-workbench/session.mjs';
import { finiteEngines } from '../src/engines.mjs';
import { replayDocument } from '../src/replay.mjs';
import { renderResult } from '../src/readable.mjs';
import {
  PRODUCTS, warehouseIntake, loadingBay, dockGrid, withoutCase, clone, assignments, referenceEvidence, receiptEvidence, amendmentReceipt, legacyAmendmentReceipt, resealed, versionId,
} from './expanded-domain-fixtures.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const ENTRY = join(ROOT, 'bin', 'as-promised.mjs');
const REPLAY = join(ROOT, 'replay-compat', 'bin', 'replay.mjs');
let dir;
before(() => { dir = mkdtempSync(join(tmpdir(), 'expanded-domain-')); });
after(() => { rmSync(dir, { recursive: true, force: true }); });
let n = 0;
const file = (value, ext = 'json') => { const p = join(dir, `f${n++}.${ext}`); writeFileSync(p, typeof value === 'string' ? value : JSON.stringify(value)); return p; };
const root = (args) => { const r = spawnSync(process.execPath, [ENTRY, ...args], { encoding: 'utf8', cwd: dir }); return { code: r.status, out: r.stdout ? JSON.parse(r.stdout) : null, err: r.stderr ? JSON.parse(r.stderr).error : null }; };
const replayCli = (args) => { const r = spawnSync(process.execPath, [REPLAY, ...args], { encoding: 'utf8', cwd: dir }); return { code: r.status, text: r.stdout, json: args.includes('--json') && r.stdout ? JSON.parse(r.stdout) : null }; };

const failed = (r) => r.checks.filter((c) => !c.ok).map((c) => c.name);
/** Every in-process verifier, as {ok, denial, eligible, approved, refused}. */
async function verifyEverywhere(receipt, { current, currentAgainst } = {}) {
  const lib = V.rcVerifyReview(clone(receipt), { engines: finiteEngines(), current: current && clone(current), currentAgainst });
  const portable = V.rcVerifyReview(clone(receipt), { engines: [portableEngine], current: current && clone(current), currentAgainst });
  const page = M.rcVerifyV1Receipt(clone(receipt), { current: current && clone(current), currentAgainst });
  const replay = await replayDocument(clone(receipt), { currentPolicy: current && clone(current), currentAgainst });
  return Object.entries({ lib, portable, page, replay }).map(([name, r]) => ({ name, ok: r.ok, denial: r.denial === true, eligible: r.adoption?.eligible ?? null, approved: r.approved, refused: r.refused, failed: failed(r), evidence: r.recomputed?.evidence ?? null, result: r }));
}

const selections = (product) => assignments(product.candidate.book.inputs);
const isNew = (product, facts) => facts[product.added.input] === product.added.value;
const approvedAndDenied = (product) => [
  { verdict: 'approved', product },
  ...product.adjudicators.map((id) => ({ verdict: 'denied', product: withoutCase(product, id), omitted: id })),
];

// ---- the reference itself --------------------------------------------------------------------------------------------------

test('the reference states the owner products in plain numbers: total 3, one change, before unavailable, the walk-in promise kept', () => {
  const p = warehouseIntake();
  assert.deepEqual(p.candidate.source.split('\n\n'), ['# warehouse-intake', 'Normal. Every intake request is handled manually.', 'Online. An online intake request is handled by express.\n']);
  const online = referenceEvidence(p.base, p.candidate, { channel: 'online' });
  assert.equal(online.total, 3);
  assert.equal(online.changed, 1);
  assert.equal(online.explanationOnly, 0);
  assert.equal(online.before, null, 'the base decided nothing for online: the canonical before is null');
  assert.deepEqual([online.after.kind, online.after.outcome, online.after.deciding], ['decision', 'express', ['Online']]);
  assert.equal(online.passed, true);
  for (const channel of ['walk-in', 'phone']) {
    const e = referenceEvidence(p.base, p.candidate, { channel });
    assert.deepEqual([e.before.outcome, e.after.outcome, e.before.deciding, e.after.deciding], ['manual', 'manual', ['Normal'], ['Normal']]);
    assert.equal(e.changed, 1, 'the one changed assignment is online whichever assignment is selected');
  }
  const omitted = referenceEvidence(p.base, withoutCase(p, 'online-express').candidate, { channel: 'online' });
  assert.equal(omitted.passed, false);
  assert.equal(omitted.unadjudicated, 1);
  assert.deepEqual([omitted.failures, omitted.lost], [[], []]);
});

// ---- positive integrity: both selections, both business verdicts, every verifier --------------------------------------------

for (const [name, make] of Object.entries(PRODUCTS)) {
  test(`${name}: every assignment, as a sealed receipt, verifies on every verifier; the verdict is approved or denied by the new case alone`, async () => {
    const product = make();
    let receipts = 0;
    for (const { verdict, product: variant, omitted } of approvedAndDenied(product)) {
      const adjudicated = verdict === 'approved';
      for (const selected of selections(product)) {
        const receipt = amendmentReceipt(variant.base, variant.candidate, selected);
        const where = `${name} ${verdict}${omitted ? ` (without ${omitted})` : ''} ${JSON.stringify(selected)}`;
        assert.equal(receipt.evidence.passed, adjudicated, where);
        for (const v of await verifyEverywhere(receipt)) {
          assert.equal(v.ok, true, `${where} on ${v.name}: ${JSON.stringify(v.result.checks.filter((c) => !c.ok))}`);
          assert.deepEqual(v.failed, [], where);
          assert.equal(v.denial, !adjudicated, `${where} on ${v.name}`);
          assert.equal(v.eligible, adjudicated, `${where} on ${v.name}`);
          assert.equal(v.approved, false, 'verification never records an approval');
          assert.deepEqual(v.evidence, receipt.evidence, `${where} on ${v.name}: the recomputed evidence is the reference evidence`);
          if (!adjudicated) assert.ok(v.result.adoption.blockers.some((b) => /unadjudicated/.test(b)), `${where}: ${v.result.adoption.blockers}`);
        }
        // the genuine sealer of the workbench writes the very same receipt
        assert.deepEqual(resealReview({ kind: 'amendment', base: variant.base, candidate: variant.candidate, selected }), receipt, `${where}: sealed by the product`);
        receipts++;
      }
    }
    assert.ok(receipts >= selections(product).length * 2);
  });
}

test('a candidate-only selection records the base as unavailable, and a shared selection records the base decision', () => {
  const p = warehouseIntake();
  const online = amendmentReceipt(p.base, p.candidate, { channel: 'online' });
  assert.equal(online.evidence.before, null, 'canonical null, not the legacy object');
  assert.equal(online.evidence.after.outcome, 'express');
  assert.deepEqual(Object.keys(online.evidence), [...V.RC_AMENDMENT_EVIDENCE_KEYS]);
  const walkIn = amendmentReceipt(p.base, p.candidate, { channel: 'walk-in' });
  assert.deepEqual([walkIn.evidence.before.outcome, walkIn.evidence.before.deciding], ['manual', ['Normal']]);
  // the change counts are the same for any selection: the totals describe the two editions, not the choice
  assert.deepEqual([walkIn.evidence.total, walkIn.evidence.changed], [online.evidence.total, online.evidence.changed]);
  assert.equal(online.evidence.before, null);
  assert.notEqual(walkIn.evidence.before, null);
  assert.deepEqual(V.rcComputeEvidence(portableEngine, p.base, p.candidate, { channel: 'online' }), online.evidence);
  assert.deepEqual(V.rcComputeEvidence(finiteEngines()[0], p.base, p.candidate, { channel: 'online' }), online.evidence);
});

test('a selection that is outside the candidate itself is still refused as selected, not described as unavailable', () => {
  const p = warehouseIntake();
  for (const selected of [{ channel: 'kiosk' }, {}, { channel: 'online', extra: 1 }]) {
    const receipt = amendmentReceipt(p.base, p.candidate, { channel: 'online' });
    const forged = resealed(receipt, (r) => { r.selected = selected; });
    const v = V.rcVerifyReview(forged, { engines: finiteEngines() });
    assert.equal(v.ok, false, JSON.stringify(selected));
    assert.deepEqual(failed(v), ['selected'], JSON.stringify(selected));
  }
});

test('the readable report names the unavailable base and the unadjudicated blocker', async () => {
  const p = warehouseIntake();
  const denied = withoutCase(p, 'online-express');
  const receipt = amendmentReceipt(denied.base, denied.candidate, { channel: 'online' });
  const text = renderResult(await replayDocument(clone(receipt)));
  assert.match(text, /^VERIFIED DENIAL/);
  assert.match(text, /before: unavailable \(outside previous domain\)/);
  assert.match(text, /after: decision express by Online/);
  assert.match(text, /Adoption: BLOCKED/);
  assert.match(text, /channel="online" \(outside the previous domain\) is unadjudicated/);
  assert.match(replayCli([file(receipt)]).text, /before: unavailable/);
});

// ---- the public entry points ----------------------------------------------------------------------------------------------

test('the public root `replay` command and the replay-compat CLI read all four receipts of each owner product', () => {
  for (const [name, make] of Object.entries(PRODUCTS)) {
    const product = make();
    const novel = selections(product).find((f) => isNew(product, f));
    const shared = selections(product).find((f) => !isNew(product, f));
    for (const { verdict, product: variant } of approvedAndDenied(product).slice(0, 2)) {
      for (const selected of [shared, novel]) {
        const receipt = amendmentReceipt(variant.base, variant.candidate, selected);
        const path = file(receipt);
        const where = `${name} ${verdict} ${JSON.stringify(selected)}`;
        const r = root(['replay', path]);
        assert.equal(r.code, 0, `${where}: ${JSON.stringify(r.err)}`);
        assert.equal(r.out.verified, true, where);
        assert.deepEqual(r.out.selected, selected, where);
        assert.deepEqual(r.out.evidence, receipt.evidence, where);
        assert.equal(r.out.fingerprint, receipt.fingerprint, where);
        assert.equal(r.out.denial === true, verdict === 'denied', where);
        assert.equal(r.out.approved ?? false, false, where);
        assert.equal(r.out.adoption.eligible, verdict === 'approved', where);
        assert.ok(r.out.checks.every((c) => c.ok), where);
        assert.ok(r.out.engines.includes('src/audit.mjs'), 'the public checker is the third opinion');
        const c = replayCli([path, '--json']);
        assert.equal(c.code, 0, where);
        assert.equal(c.json.denial === true, verdict === 'denied', where);
        assert.deepEqual(c.json.recomputed.evidence, receipt.evidence, where);
      }
    }
  }
});

// ---- tampering: changed or rehashed evidence is refused -------------------------------------------------------------------

const FOUR = () => {
  const p = warehouseIntake();
  const denied = withoutCase(p, 'online-express');
  return [
    ['approved/walk-in', amendmentReceipt(p.base, p.candidate, { channel: 'walk-in' })],
    ['approved/online', amendmentReceipt(p.base, p.candidate, { channel: 'online' })],
    ['denied/walk-in', amendmentReceipt(denied.base, denied.candidate, { channel: 'walk-in' })],
    ['denied/online', amendmentReceipt(denied.base, denied.candidate, { channel: 'online' })],
  ];
};
const refusedBy = async (receipt, ...names) => {
  for (const v of await verifyEverywhere(receipt)) {
    assert.equal(v.ok, false, `${v.name} must refuse`);
    assert.equal(v.denial, false, `${v.name}: a refused receipt is not a verified denial`);
    assert.notEqual(v.eligible, true, `${v.name}: a refused receipt is never eligible`);
    for (const want of names) assert.ok(v.refused.includes(want), `${v.name}: ${v.refused} should include ${want}`);
  }
};

test('rehashed false evidence is refused for each of the four receipts', async () => {
  for (const [name, receipt] of FOUR()) {
    const lies = {
      'verdict flipped': (r) => { r.evidence.passed = !r.evidence.passed; },
      'change count zeroed': (r) => { r.evidence.changed = 0; },
      'total reduced to the old domain': (r) => { r.evidence.total = 2; },
      'a base decision invented for the new value': (r) => { r.evidence.before = { kind: 'decision', outcome: 'manual', deciding: ['Normal'], trace: [] }; },
      'unavailable claimed for a shared value': (r) => { if (r.selected.channel !== 'online') r.evidence.before = { kind: 'unavailable', reason: 'outside previous domain' }; },
      'null claimed for a shared value': (r) => { if (r.selected.channel !== 'online') r.evidence.before = null; },
      'reason reworded': (r) => { r.evidence.before = { kind: 'unavailable', reason: 'not in the base' }; },
      'after altered': (r) => { r.evidence.after.outcome = 'manual'; },
      'an invented failure': (r) => { r.evidence.failures = [{ id: 'online-express', expected: 'express', actual: 'manual' }]; },
      'an invented lost promise': (r) => { r.evidence.lost = ['retain-walk-in']; },
      'an extra field': (r) => { r.evidence.unadjudicated = 0; },
    };
    for (const [lie, edit] of Object.entries(lies)) {
      const forged = resealed(receipt, edit);
      const same = JSON.stringify(forged.evidence) === JSON.stringify(receipt.evidence);
      if (same) continue; // the edit happened to restate the true evidence (for example `before` of a candidate-only receipt)
      await refusedBy(forged, 'evidence');
    }
  }
});

test('a changed fingerprint, changed selection, edited candidate or edited base is refused without rehashing', async () => {
  for (const [name, receipt] of FOUR()) {
    const flip = clone(receipt);
    flip.fingerprint = `${receipt.fingerprint.slice(0, 63)}${receipt.fingerprint.endsWith('0') ? '1' : '0'}`;
    await refusedBy(flip, 'fingerprint');
    const moved = clone(receipt);
    moved.selected = { channel: receipt.selected.channel === 'online' ? 'phone' : 'online' };
    await refusedBy(moved, 'fingerprint');
    const edited = clone(receipt);
    edited.candidate.book.rules[0].source = 'Every intake request is handled by hand.';
    await refusedBy(edited, 'candidate-id', 'fingerprint');
    const baseEdited = clone(receipt);
    baseEdited.base.book.precedents[0].expected = 'express';
    await refusedBy(baseEdited, 'base-id', 'fingerprint');
  }
});

test('an old receipt that calls the unadjudicated review green is a forgery now: refused by evidence, selected walk-in or online', async () => {
  const p = warehouseIntake();
  const denied = withoutCase(p, 'online-express');
  for (const channel of ['walk-in', 'phone', 'online']) {
    const honest = amendmentReceipt(denied.base, denied.candidate, { channel });
    assert.equal(honest.evidence.passed, false);
    const green = resealed(honest, (r) => { r.evidence.passed = true; });
    await refusedBy(green, 'evidence');
    // the same proposal with its new case put back is green for real
    const approved = amendmentReceipt(p.base, p.candidate, { channel });
    assert.equal(approved.evidence.passed, true);
    for (const v of await verifyEverywhere(approved)) assert.equal(v.ok && !v.denial, true, v.name);
  }
});

test('the case that adjudicates a new assignment must name exactly those facts: another case does not carry the new change', async () => {
  const p = dockGrid();
  const partial = withoutCase(p, 'east-parcel');
  const e = referenceEvidence(partial.base, partial.candidate, { dock: 'east', cargo: 'pallet' });
  assert.deepEqual([e.passed, e.unadjudicated, e.total, e.changed], [false, 1, 6, 2]);
  const receipt = amendmentReceipt(partial.base, partial.candidate, { dock: 'east', cargo: 'pallet' });
  for (const v of await verifyEverywhere(receipt)) {
    assert.equal(v.ok, true, v.name);
    assert.equal(v.denial, true, v.name);
    assert.match(v.result.adoption.blockers.join('\n'), /dock="east", cargo="parcel"/);
    assert.doesNotMatch(v.result.adoption.blockers.join('\n'), /dock="east", cargo="pallet"/, 'the adjudicated assignment is not blamed');
  }
  // a case for the new facts that expects the wrong result is a failure of the case, not an unadjudicated change
  const wrong = clone(p.candidate);
  wrong.book.precedents.find((q) => q.id === 'east-parcel').expected = 'scan';
  const bad = amendmentReceipt(p.base, wrong, { dock: 'east', cargo: 'parcel' });
  assert.deepEqual(bad.evidence.failures, [{ id: 'east-parcel', expected: 'scan', actual: 'bypass' }]);
  for (const v of await verifyEverywhere(bad)) assert.deepEqual([v.ok, v.denial], [true, true], v.name);
});

// ---- the canonical null and the checked legacy reader ----------------------------------------------------------------------

test('an export that carried the unavailable object is accepted only where the base cannot decide, and is reported as legacy', async () => {
  const p = warehouseIntake();
  const denied = withoutCase(p, 'online-express');
  for (const [label, base, candidate] of [['approved', p.base, p.candidate], ['denied', denied.base, denied.candidate]]) {
    const legacy = legacyAmendmentReceipt(base, candidate, { channel: 'online' });
    const canonical = amendmentReceipt(base, candidate, { channel: 'online' });
    assert.deepEqual(legacy.evidence.before, V.RC_LEGACY_UNAVAILABLE_BEFORE);
    assert.equal(canonical.evidence.before, null);
    assert.notEqual(legacy.fingerprint, canonical.fingerprint, 'the two exports are different files');
    for (const v of await verifyEverywhere(legacy)) {
      assert.equal(v.ok, true, `${label} legacy on ${v.name}: ${JSON.stringify(v.result.checks.filter((c) => !c.ok))}`);
      assert.equal(v.denial, label === 'denied', `${label} legacy on ${v.name}`);
      assert.ok(v.result.checks.some((c) => c.name === 'legacy-before' && c.ok), `${label} legacy on ${v.name} is named as legacy`);
      assert.equal(v.evidence.before, null, `${label} legacy on ${v.name}: the recomputation is canonical`);
    }
    for (const v of await verifyEverywhere(canonical)) {
      assert.equal(v.result.checks.some((c) => c.name === 'legacy-before'), false, `${label} canonical on ${v.name}`);
    }
    const r = root(['replay', file(legacy)]);
    assert.equal(r.code, 0, `${label}: ${JSON.stringify(r.err)}`);
    assert.equal(r.out.denial === true, label === 'denied', label);
    assert.ok(r.out.checks.some((c) => c.name === 'legacy-before' && c.ok), label);
    assert.match(replayCli([file(legacy)]).text, /before: unavailable \(outside previous domain\)/, label);
  }
});

test('the legacy object is refused where the base can decide the selection, and where its reason or fields differ', async () => {
  const p = warehouseIntake();
  const walk = amendmentReceipt(p.base, p.candidate, { channel: 'walk-in' });
  await refusedBy(resealed(walk, (r) => { r.evidence.before = V.RC_LEGACY_UNAVAILABLE_BEFORE; }), 'evidence');
  const legacy = legacyAmendmentReceipt(p.base, p.candidate, { channel: 'online' });
  for (const bad of [{ kind: 'unavailable' }, { kind: 'unavailable', reason: 'outside previous domain', note: 'x' }]) {
    await refusedBy(resealed(legacy, (r) => { r.evidence.before = bad; }), 'evidence');
  }
});

test('re-sealing a legacy export with the canonical null gives a different genuine file with the same review', async () => {
  const p = warehouseIntake();
  const legacy = legacyAmendmentReceipt(p.base, p.candidate, { channel: 'online' });
  const moved = resealed(legacy, (r) => { r.evidence.before = null; });
  assert.deepEqual(moved.evidence, amendmentReceipt(p.base, p.candidate, { channel: 'online' }).evidence);
  for (const v of await verifyEverywhere(moved)) assert.equal(v.ok, true, v.name);
});

test('the product sealer writes the canonical null into the exported receipt of a selection the base cannot decide', () => {
  const p = warehouseIntake();
  const online = resealReview({ kind: 'amendment', base: p.base, candidate: p.candidate, selected: { channel: 'online' } });
  assert.equal(online.evidence.before, null);
  assert.equal(online.evidence.after.outcome, 'express');
  const walk = resealReview({ kind: 'amendment', base: p.base, candidate: p.candidate, selected: { channel: 'walk-in' } });
  assert.equal(walk.evidence.before.outcome, 'manual');
});

// ---- structure: a baseline value or field must survive ----------------------------------------------------------------

test('deleting a baseline value is refused for any selection, even when the candidate still adds a value', async () => {
  for (const [name, make] of Object.entries(PRODUCTS)) {
    const p = make();
    const input = p.added.input;
    const gone = p.base.book.inputs[input][1]; // drop the second baseline value
    const candidate = clone(p.candidate);
    candidate.book.inputs[input] = candidate.book.inputs[input].filter((v) => v !== gone);
    candidate.book.precedents = candidate.book.precedents.filter((q) => q.facts[input] !== gone);
    for (const selected of assignments(candidate.book.inputs)) {
      const receipt = amendmentReceipt(p.base, candidate, selected, V.rcComputeEvidence(portableEngine, p.base, candidate, selected));
      await refusedBy(receipt, 'coverage');
      const out = await replayDocument(clone(receipt));
      assert.match(out.checks.find((c) => c.name === 'coverage').detail, new RegExp(`input "${input}" lost value\\(s\\) "${gone}"`), `${name}`);
    }
    const dropped = amendmentReceipt(p.base, candidate, assignments(p.base.book.inputs).find((f) => f[input] === gone) ?? { ...assignments(candidate.book.inputs)[0], [input]: gone });
    assert.equal(dropped.selected[input], gone);
    assert.equal(V.rcVerifyReview(dropped, { engines: finiteEngines() }).ok, false, `${name}: selecting the deleted value`);
  }
});

test('renaming a baseline field is refused, whatever is selected', async () => {
  for (const [name, make] of Object.entries(PRODUCTS)) {
    const p = make();
    const from = p.added.input;
    const to = `${from}_kind`;
    const rename = (d) => {
      const c = clone(d);
      c.book.inputs = Object.fromEntries(Object.entries(c.book.inputs).map(([k, v]) => [k === from ? to : k, v]));
      for (const r of c.book.rules) r.when = Object.fromEntries(Object.entries(r.when).map(([k, v]) => [k === from ? to : k, v]));
      for (const q of c.book.precedents) q.facts = Object.fromEntries(Object.entries(q.facts).map(([k, v]) => [k === from ? to : k, v]));
      return c;
    };
    const candidate = rename(p.candidate);
    for (const selected of assignments(candidate.book.inputs)) {
      const receipt = amendmentReceipt(p.base, candidate, selected, V.rcComputeEvidence(portableEngine, p.base, candidate, selected));
      assert.equal(receipt.evidence.before, null, `${name}: the base has no such field`);
      await refusedBy(receipt, 'coverage');
      for (const v of await verifyEverywhere(receipt)) assert.match(v.result.checks.find((c) => c.name === 'coverage').detail, new RegExp(`input "${from}" is gone`), `${name} ${v.name}`);
      assert.equal(root(['replay', file(receipt)]).code, 1, name);
    }
  }
});

// ---- the baseline and the source the receipt is bound to ------------------------------------------------------------------

test('--current: the active baseline and its Markdown are what the receipt binds to; the proposal, other wording and other books are refused', async () => {
  const p = warehouseIntake();
  const crlf = (d) => ({ book: d.book, source: d.source.replace(/\n/g, '\r\n') });
  for (const [name, receipt] of FOUR()) {
    const proposal = receipt.candidate;
    for (const [label, current, ok] of [
      ['the baseline', p.base, true],
      ['the baseline with CRLF Markdown', crlf(p.base), true],
      ['the proposal', proposal, false],
      ['the baseline with other wording', { book: p.base.book, source: p.base.source.replace('handled manually', 'handled by hand') }, false],
      ['a baseline whose promise changed', { book: { ...p.base.book, precedents: [{ ...p.base.book.precedents[0], expected: 'express' }] }, source: p.base.source }, false],
      ['a baseline with another value', { book: { ...p.base.book, inputs: { channel: ['walk-in'] } }, source: p.base.source }, false],
    ]) {
      for (const v of await verifyEverywhere(receipt, { current })) {
        assert.equal(v.ok, ok, `${name}: ${label} on ${v.name}`);
        if (!ok) assert.deepEqual(v.failed, ['current'], `${name}: ${label} on ${v.name}`);
        else assert.equal(v.denial, name.startsWith('denied'), `${name}: ${label}: the binding does not change the verdict`);
      }
    }
    for (const v of await verifyEverywhere(receipt, { current: proposal, currentAgainst: 'candidate' })) assert.equal(v.ok, true, `${name}: the explicit proposal on ${v.name}`);
    for (const v of await verifyEverywhere(receipt, { current: p.base, currentAgainst: 'candidate' })) assert.deepEqual(v.failed, ['current'], `${name}: the baseline is not the proposal on ${v.name}`);
  }
});

test('root `replay <receipt> <book> <source>`: the active baseline authenticates, the proposal and a source that drifted do not', () => {
  const p = warehouseIntake();
  for (const [name, receipt] of FOUR()) {
    const receiptPath = file(receipt);
    const book = (d) => file({ book: d.book });
    const md = (text) => file(text, 'md');
    const ok = root(['replay', receiptPath, book(p.base), md(p.base.source)]);
    assert.equal(ok.code, 0, `${name}: ${JSON.stringify(ok.err)}`);
    assert.equal(ok.out.current, true, name);
    assert.equal(ok.out.denial === true, name.startsWith('denied'), name);
    assert.equal(root(['replay', receiptPath, book(p.base), md(p.base.source.replace(/\n/g, '\r\n'))]).code, 0, `${name}: CRLF is the same Markdown`);
    const proposal = root(['replay', receiptPath, book(p.candidate), md(p.candidate.source)]);
    assert.equal(proposal.code, 1, name);
    assert.ok(proposal.err.details.refused.includes('current'), name);
    const drift = root(['replay', receiptPath, book(p.base), md(`${p.base.source}\nIntake. An added paragraph.\n`)]);
    assert.equal(drift.code, 1, name);
    assert.ok(drift.err.details.refused.includes('current'), name);
  }
});

// ---- the browser model: an uploaded receipt that selects a candidate-only value ----------------------------------------------

const session = () => createReviewSession({ fetchJson: async () => { throw new Error('no network'); }, checker: null, storage: null, now: () => '2026-01-01T00:00:00.000Z' });

test('the page verifies each receipt and the review session reopens a candidate-only selection without error', () => {
  for (const [name, receipt] of FOUR()) {
    const denied = name.startsWith('denied');
    const a = M.rcAnalyze(JSON.stringify(receipt));
    assert.equal(a.ok, true, name);
    assert.equal(a.status, 'verified', name);
    assert.equal(a.denial, denied, name);
    assert.equal(a.adoption.eligible, !denied, name);
    assert.deepEqual(a.evidence, receipt.evidence, name);

    const s = session();
    const opened = s.openReceipt(JSON.stringify(receipt));
    assert.equal(opened.ok, true, `${name}: ${opened.error}`);
    assert.equal(opened.verification.denial === true, denied, name);
    assert.deepEqual(s.state.facts, receipt.selected, 'the selection is the receipt\'s, even when only the proposal has it');
    assert.equal(s.state.approval, null, 'reopening records no approval');
    assert.equal(s.state.mode, 'amendment');
    assert.equal(s.state.denial !== null, denied, name);
    const ruling = s.explainFacts(receipt.selected);
    if (receipt.selected.channel === 'online') {
      assert.equal(ruling.before.unavailable, true, 'the baseline is described as having no decision here');
      assert.equal(ruling.before.label, 'outside previous domain');
      assert.deepEqual(ruling.before.winning, []);
      assert.equal(ruling.after.label, 'express');
    } else {
      assert.equal(ruling.before.label, 'manual');
      assert.equal(ruling.before.unavailable, undefined);
    }
    // the verdict desk can show the receipt's facts without throwing
    s.setMode('verdict');
    const shown = s.verdictFor(s.state.facts);
    assert.equal(shown.label, receipt.selected.channel === 'online' ? 'outside previous domain' : 'manual', name);
    if (denied) {
      assert.match(s.state.denial.summary, /channel=.* \(outside the previous domain\) has no case that adjudicates it/);
      assert.equal(s.state.denial.unadjudicated.length, 1);
      assert.equal(s.save().code, 'denied-receipt', 'a denied proposal cannot be saved as it stands');
    } else assert.equal(s.state.denial, null);
  }
});

test('the page refuses forged receipts and keeps the file it was given untouched', () => {
  for (const [name, receipt] of FOUR()) {
    const forged = resealed(receipt, (r) => { r.evidence.passed = !r.evidence.passed; });
    const a = M.rcAnalyze(JSON.stringify(forged));
    assert.equal(a.ok, false, name);
    assert.match(a.headline, /^Refused: .*evidence/);
    const s = session();
    const opened = s.openReceipt(JSON.stringify(forged));
    assert.equal(opened.ok, false, name);
    assert.equal(opened.code, 'receipt-invalid');
    assert.equal(s.state.baseline ?? null, null, 'nothing is restored from a receipt that does not recalculate');
  }
});

test('a fresh owner product in the page: the loading-bay receipt names a different added value and behaves the same', () => {
  const p = loadingBay();
  const approved = amendmentReceipt(p.base, p.candidate, { source: 'transfer' });
  const denied = (() => { const d = withoutCase(p, 'transfer-fast'); return amendmentReceipt(d.base, d.candidate, { source: 'transfer' }); })();
  assert.equal(M.rcAnalyze(JSON.stringify(approved)).denial, false);
  assert.equal(M.rcAnalyze(JSON.stringify(denied)).denial, true);
  assert.equal(approved.evidence.before, null);
  assert.equal(approved.evidence.after.outcome, 'fast-lane');
  assert.equal(versionId(p.base), approved.baseId);
});
