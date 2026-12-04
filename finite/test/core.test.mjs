import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import {
  sha256, canonical, createBlankTable, edit, validateTable, compile, evaluate, analyze, policyId,
  importPolicyDocument, exportPolicyDocument, FiniteError, enumerate, savePrecedent, updateRow, approveRow,
  setPriority, reorderRows, evaluateThreeWays, prepareAudit,
} from '../index.mjs';
import { shipping, rng, OWNER } from './helpers.mjs';

test('sha256 matches node:crypto, including unicode and block boundaries', () => {
  for (const s of ['', 'abc', 'é☃𝄞', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'long '.repeat(1000)]) {
    assert.equal(sha256(s), createHash('sha256').update(s).digest('hex'));
  }
});

test('canonical JSON ignores key order', () => {
  assert.equal(canonical({ b: 1, a: { d: 1, c: 2 } }), canonical({ a: { c: 2, d: 1 }, b: 1 }));
});

test('library files (everything except the cli.mjs adapter) use no Node built-ins, so they run in a browser', () => {
  const dir = new URL('../', import.meta.url);
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.mjs') && n !== 'cli.mjs')) {
    const text = readFileSync(new URL(f, dir), 'utf8');
    assert.doesNotMatch(text, /from ['"]node:|require\(|\bprocess\.|\bBuffer\b/, f);
  }
});

function authorShipping() {
  let t = createBlankTable('shipping-credit');
  const ops = [
    { type: 'addField', name: 'arrival', values: ['on_time', 'late'], prompt: 'Did it arrive on time?' },
    { type: 'addField', name: 'zone', values: ['local', 'remote'] },
    { type: 'addOutcome', outcome: 'no_credit' },
    { type: 'addOutcome', outcome: 'service_credit' },
    { type: 'addRow', row: { id: 'S1', when: {}, effect: { decide: 'no_credit' }, source: 'No credit unless an exception applies.' } },
    { type: 'addRow', row: { id: 'L1', when: { arrival: 'late', zone: 'local' }, effect: { decide: 'service_credit' }, source: 'Late local shipments earn a credit.' } },
  ];
  for (const op of ops) t = edit(t, op);
  return t;
}

test('a blank table can be authored into a working policy; drafts have no authority until approved', () => {
  let t = createBlankTable('x');
  assert.ok(validateTable(t).some((d) => d.code === 'blank'));
  t = authorShipping();
  const lateLocal = { arrival: 'late', zone: 'local' };
  assert.equal(evaluate(compile(t), lateLocal).kind, 'undecided', 'drafts are ignored');
  t = approveRow(approveRow(t, 'S1', { approvedBy: OWNER }), 'L1', { approvedBy: OWNER });
  assert.equal(evaluate(compile(t), lateLocal).kind, 'conflict', 'two approved rows disagree, never resolved silently');
  t = setPriority(t, 'L1', 'S1', { approvedBy: OWNER });
  const r = evaluate(compile(t), lateLocal);
  assert.deepEqual([r.kind, r.outcome, r.deciding], ['decided', 'service_credit', ['L1']]);
  // Editing the logic of an approved row returns it to draft.
  const edited = updateRow(t, 'L1', { when: { arrival: 'late' } });
  assert.equal(edited.rows.find((x) => x.id === 'L1').status, 'draft');
  assert.throws(() => approveRow(t, 'L1', {}), (e) => e.code === 'needs-approver');
  assert.throws(() => setPriority(t, 'S1', 'L1', { approvedBy: OWNER }), (e) => e.code === 'override-cycle');
});

test('diagnostics name the row, path and source', () => {
  const t = authorShipping();
  const bad = structuredClone(t);
  bad.rows[1].when.zone = 'orbit';
  bad.rows[1].when.colour = 'red';
  bad.rows[0].effect = { decide: 'refund' };
  bad.rows.push({ id: 'S1', when: {}, effect: { decide: 'no_credit' }, source: '', status: 'approved', overrides: ['ghost'] });
  bad.rows.push({ id: 'Z', when: {}, effect: { set: 'arrival', value: 'late' }, source: 'z', status: 'draft' });
  const codes = validateTable(bad).map((d) => d.code);
  for (const c of ['value-out-of-domain', 'unknown-field', 'unknown-outcome', 'duplicate-row', 'unknown-override', 'set-input-field']) {
    assert.ok(codes.includes(c), c);
  }
  const d = validateTable(bad).find((x) => x.code === 'value-out-of-domain');
  assert.equal(d.row, 'L1');
  assert.equal(d.path, 'rows[1].when.zone');
  assert.equal(d.source, 'Late local shipments earn a credit.');
  assert.throws(() => compile(bad), (e) => e instanceof FiniteError && e.code === 'invalid-table');
});

test('override cycles are rejected', () => {
  const t = authorShipping();
  t.rows[0].overrides = ['L1'];
  t.rows[1].overrides = ['S1'];
  assert.ok(validateTable(t).some((d) => d.code === 'override-cycle'));
});

test('analysis reports gaps, conflicts, overlaps, unreachable rows and uncovered assumptions', () => {
  const t = approveAll(authorShipping());
  const a = analyze(t);
  assert.equal(a.total, 4);
  assert.equal(a.conflicts.count, 1);
  assert.deepEqual(a.conflicts.examples[0].facts, { arrival: 'late', zone: 'local' });
  assert.deepEqual(a.conflicts.examples[0].rows.map((r) => r.id), ['L1', 'S1']);
  assert.ok(a.overlaps.some((o) => o.kind === 'conflicting' && o.rows.join() === 'L1,S1' && o.sources.length === 2));

  const gap = approveAll(authorShipping());
  gap.rows = gap.rows.filter((r) => r.id !== 'S1');
  const g = analyze(gap);
  assert.equal(g.gaps.count, 3);
  assert.equal(g.gaps.byValue.arrival.on_time, 2);
  assert.ok(g.uncovered.some((u) => u.kind === 'outcome-unproduced' && u.value === 'no_credit'));

  const dead = approveAll(authorShipping());
  dead.rows.push({ id: 'D', when: { arrival: 'late', zone: 'local' }, effect: { decide: 'service_credit' }, source: 'Never wins.', status: 'approved', overrides: [] });
  dead.rows.find((r) => r.id === 'L1').overrides = ['D', 'S1'];
  const dd = analyze(dead);
  const u = dd.unreachable.find((x) => x.row === 'D');
  assert.equal(u.reason, 'always-overridden');
  assert.deepEqual(u.overriddenBy, ['L1']);
  assert.ok(dd.overlaps.some((o) => o.kind === 'resolved-by-priority'));
  assert.ok(analyze(shipping().table).uncovered.some((x) => x.kind === 'value-untested' && x.value === 'standard'));
});

function approveAll(t) {
  const c = structuredClone(t);
  for (const r of c.rows) { r.status = 'approved'; r.approvedBy = OWNER; }
  return c;
}

test('bounded enumeration refuses to sample silently', () => {
  const t = shipping().table;
  assert.throws(() => enumerate(compile(t), { limit: 7 }), (e) => e.code === 'bound-exceeded' && e.details.count === 8);
  assert.equal(enumerate(compile(t)).length, 8);
});

test('explicit priority is stable under row reordering', () => {
  const t = shipping().table;
  const reversed = reorderRows(t, ['S2', 'S1']);
  assert.equal(policyId(t), policyId(reversed));
  const strip = ({ diagnostics, ...rest }) => rest;
  assert.deepEqual(strip(analyze(t)), strip(analyze(reversed)));
  const a = enumerate(compile(t)).map((e) => e.key);
  assert.deepEqual(a, enumerate(compile(reversed)).map((e) => e.key));
});

test('set effects derive facts, and a derived fact can feed a decision', () => {
  let t = createBlankTable('derive');
  t = edit(t, { type: 'addField', name: 'weight', values: ['light', 'heavy'] });
  t = edit(t, { type: 'addDerived', name: 'band', values: ['small', 'large'] });
  for (const o of ['cheap', 'dear']) t = edit(t, { type: 'addOutcome', outcome: o });
  t = edit(t, { type: 'addRow', row: { id: 'B1', when: { weight: 'heavy' }, effect: { set: 'band', value: 'large' }, source: 'Heavy parcels are large.' } });
  t = edit(t, { type: 'addRow', row: { id: 'F1', when: { band: 'large' }, effect: { decide: 'dear' }, source: 'Large parcels cost more.' } });
  t = edit(t, { type: 'addRow', row: { id: 'F0', when: {}, effect: { decide: 'cheap' }, source: 'Otherwise cheap.', overrides: [] } });
  t = approveAll(t);
  t.rows.find((r) => r.id === 'F1').overrides = [{ target: 'F0', approvedBy: OWNER }];
  const r = evaluate(compile(t), { weight: 'heavy' });
  assert.deepEqual([r.outcome, r.deciding, r.known.band], ['dear', ['F1'], 'large']);
  assert.equal(evaluate(compile(t), { weight: 'light' }).outcome, 'cheap');
  assert.equal(evaluateThreeWays(t, { weight: 'heavy' }).agree, true);
  const doc = exportPolicyDocument(t);
  assert.deepEqual(doc.book.rules.find((x) => x.id === 'B1').effect, { set: 'band', value: 'large' });
  assert.deepEqual(exportPolicyDocument(importPolicyDocument(doc)).book.rules, doc.book.rules);
  // A derived fact that depends on itself is rejected.
  const loop = structuredClone(t);
  loop.rows.push({ id: 'B2', when: { band: 'large' }, effect: { set: 'band', value: 'small' }, source: 'x', status: 'draft', overrides: [] });
  assert.ok(validateTable(loop).some((d) => d.code === 'derived-cycle'));
});

test('precedents need an owner-supplied expectation and approver', () => {
  const t = shipping().table;
  const f = { service: 'priority', arrival: 'on_time', zone: 'local' };
  assert.throws(() => savePrecedent(t, { facts: f, approvedBy: OWNER }), (e) => e.code === 'needs-expected');
  assert.throws(() => savePrecedent(t, { facts: f, expected: 'no_credit' }), (e) => e.code === 'needs-approver');
  const t2 = savePrecedent(t, { facts: f, expected: 'no_credit', approvedBy: OWNER });
  assert.equal(t2.precedents.length, 3);
  assert.throws(() => savePrecedent(t2, { facts: f, expected: 'service_credit', approvedBy: OWNER }), (e) => e.code === 'precedent-conflict');
});

// Random tables: three independent evaluators must agree, and row order must not matter.
test('property: engine, src/audit.mjs evaluator and reference agree on random tables (seeded)', () => {
  const rand = rng(20240229);
  const pick = (a) => a[Math.floor(rand() * a.length)];
  let cases = 0;
  const kinds = new Set();
  for (let n = 0; n < 60; n++) {
    let t = createBlankTable(`r${n}`);
    t = edit(t, { type: 'addField', name: 'a', values: ['x', 'y', 'z'] });
    t = edit(t, { type: 'addField', name: 'b', values: [true, false] });
    t = edit(t, { type: 'addField', name: 'c', values: ['p', 'q'] });
    t = edit(t, { type: 'addDerived', name: 'd', values: ['lo', 'hi'] });
    for (const o of ['A', 'B', 'C']) t = edit(t, { type: 'addOutcome', outcome: o });
    const rows = [];
    const nrows = 2 + Math.floor(rand() * 6);
    for (let i = 0; i < nrows; i++) {
      const when = {};
      for (const [f, vs] of [['a', ['x', 'y', 'z']], ['b', [true, false]], ['c', ['p', 'q']], ['d', ['lo', 'hi']]]) if (rand() < 0.35) when[f] = pick(vs);
      const effect = rand() < 0.3 && !('d' in when) ? { set: 'd', value: pick(['lo', 'hi']) } : { decide: pick(['A', 'B', 'C']) };
      const overrides = rows.filter(() => rand() < 0.25).map((r) => r.id);
      rows.push({ id: `r${i}`, when, effect, source: `s${i}`, overrides, status: rand() < 0.15 ? 'draft' : 'approved' });
    }
    t.rows = rows;
    const shuffled = structuredClone(t);
    shuffled.rows.reverse();
    assert.equal(policyId(t), policyId(shuffled));
    const audit = prepareAudit(t);
    for (const e of enumerate(compile(t))) {
      const w = evaluateThreeWays(t, e.facts, audit);
      assert.ok(w.agree, JSON.stringify({ facts: e.facts, w, rows }));
      const s = evaluate(compile(shuffled), e.facts);
      assert.equal(s.kind + (s.outcome ?? ''), e.kind + (e.outcome ?? ''));
      kinds.add(e.kind);
      cases++;
    }
  }
  assert.ok(cases >= 720);
  assert.deepEqual([...kinds].sort(), ['conflict', 'decided', 'undecided']);
});
