// The /review/new approval gate, without a browser: a baseline is approved, saved, exported as approved and promoted
// only when every finite assignment has one unambiguous deciding row and every saved protected case holds.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as finite from '../../finite/index.mjs';
import { createBuilderSession, BUILDER_KEY, BUILDER_FORMAT } from '../public/js/features/review-workbench/builder-session.mjs';
import { gateTable } from '../public/js/features/review-workbench/builder-gate.mjs';
import { canonical } from '../public/js/features/review-workbench/book.mjs';
import { sha256Hex } from '../public/js/lib/sha256.mjs';

const memStore = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }; };
const session = (storage = memStore()) => ({ b: createBuilderSession({ eng: finite, storage, now: () => '2025-01-01T00:00:00.000Z' }), storage });
const codes = (g) => g.blockers.map((x) => x.code);
const messages = (g) => g.blockers.map((x) => x.message).join('\n');
/** The seal the builder writes: SHA-256 of the canonical record, without the seal itself. */
const sealed = (rec) => { const { seal, ...rest } = rec; return { ...rest, seal: sha256Hex(canonical(rest)) }; };

/** The repro: metal copper/tin, seal yes/no; always white (R1) and sealed violet (R2), with no priority between them. */
function metalSeal(b) {
  b.addField({ name: 'metal', kind: 'choices', values: 'copper, tin' });
  b.addField({ name: 'seal', kind: 'yesno' });
  b.addOutcome('white'); b.addOutcome('violet');
  b.addRule({ id: 'R1', when: {}, outcome: 'white', source: 'Always white.' });
  b.addRule({ id: 'R2', when: { seal: true }, outcome: 'violet', source: 'Sealed is violet.' });
  b.setApprover('Owner');
  b.approveRule('R1'); b.approveRule('R2');
}

test('repro: always-white plus sealed-violet without priority is two conflicts, and approval, saving and export are refused', () => {
  const { b, storage } = session();
  metalSeal(b);
  let g = b.gate();
  assert.equal(g.total, 4);
  assert.equal(g.conflict, 2);
  assert.equal(g.resolved, 2, 'the two unsealed combinations are decided by R1 alone');
  assert.equal(g.ok, false);
  assert.ok(g.blockers.some((x) => x.code === 'conflict' && /R1 \("Always white\."\) and R2 \("Sealed is violet\."\) disagree/.test(x.message)), messages(g));
  // The owner may still record the expectation, but it is not held yet: the case is in conflict.
  assert.equal(b.saveCase({ facts: { metal: 'copper', seal: true }, expected: 'violet' }).ok, true);
  g = b.gate();
  assert.ok(g.blockers.some((x) => x.code === 'protected-conflict' && /Protected case P1 \(metal is copper, seal is yes\) expects violet/.test(x.message)), messages(g));
  const before = JSON.stringify(b.state.table);
  const refused = b.approveBaseline();
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'gate-blocked');
  assert.equal(refused.rejected, true);
  assert.ok(refused.problems.length >= 2, 'every problem is listed: the conflict group and the protected case');
  assert.equal(JSON.stringify(b.state.table), before, 'the table is unchanged');
  assert.equal(storage.m.size, 0, 'nothing is persisted');
  assert.equal(b.state.baseline, null);
  assert.equal(b.exportPolicy().ok, false, 'an approved export needs an approved baseline');
  assert.equal(b.approval().status, 'none');
  assert.equal(b.approval().canApprove, false);
});

test('R2 over R1 resolves all four combinations, the promise holds, and approval is allowed and exported as approved', () => {
  const { b, storage } = session();
  metalSeal(b);
  b.saveCase({ facts: { metal: 'copper', seal: true }, expected: 'violet' });
  assert.equal(b.setPriority('R2', 'R1').ok, true);
  const g = b.gate();
  assert.deepEqual([g.total, g.resolved, g.ambiguous, g.conflict, g.undecided], [4, 4, 0, 0, 0]);
  assert.equal(g.ok, true, messages(g));
  assert.equal(g.cases[0].status, 'held');
  assert.equal(b.approval().canApprove, true);
  assert.equal(b.approveBaseline().ok, true);
  assert.equal(storage.m.size, 1);
  assert.equal(b.approval().status, 'current');
  const exported = b.exportPolicy();
  assert.equal(exported.ok, true);
  assert.deepEqual(exported.file.approval, { approvedBy: 'Owner', approvedAt: '2025-01-01T00:00:00.000Z', policyId: finite.policyId(b.state.table) });
});

test('two unoverridden rows that both say white still block approval: the trace cites one row and needs a priority', () => {
  const { b, storage } = session();
  b.addField({ name: 'metal', kind: 'choices', values: 'copper, tin' });
  b.addField({ name: 'seal', kind: 'yesno' });
  b.addOutcome('white');
  b.addRule({ id: 'R1', when: {}, outcome: 'white', source: 'Always white.' });
  b.addRule({ id: 'R2', when: { metal: 'copper' }, outcome: 'white', source: 'Copper is white.' });
  b.setApprover('Owner'); b.approveRule('R1'); b.approveRule('R2');
  const g = b.gate();
  assert.equal(g.ambiguous, 2);
  assert.equal(g.conflict, 0, 'the outcomes agree, so this is not a conflict');
  assert.equal(g.resolved, 2);
  const amb = g.blockers.find((x) => x.code === 'ambiguous');
  assert.ok(amb, messages(g));
  assert.match(amb.message, /R1 \("Always white\."\) and R2 \("Copper is white\."\) both decide 2 combinations/);
  assert.match(amb.message, /both give white/);
  assert.match(amb.message, /Record which rule takes priority/);
  assert.equal(b.approveBaseline().ok, false);
  assert.equal(storage.m.size, 0);
  b.setPriority('R2', 'R1');
  assert.equal(b.gate().ok, true, messages(b.gate()));
  assert.equal(b.approveBaseline().ok, true);
});

test('a protected case in a gap blocks approval; a default white that covers it but breaks the violet promise still blocks', () => {
  const { b, storage } = session();
  b.addField({ name: 'station', kind: 'choices', values: 'loft, quay' });
  b.addOutcome('white'); b.addOutcome('violet');
  b.setApprover('Owner');
  b.addRule({ id: 'R1', when: { station: 'loft' }, outcome: 'white', source: 'Loft is white.' });
  b.approveRule('R1');
  assert.equal(b.saveCase({ facts: { station: 'quay' }, expected: 'violet' }).ok, true);
  let g = b.gate();
  assert.ok(codes(g).includes('gap'), messages(g));
  assert.ok(g.blockers.some((x) => x.code === 'protected-undecided' && /Protected case P1 \(station is quay\) expects violet, but no approved rule decides it/.test(x.message)), messages(g));
  assert.equal(b.approveBaseline().ok, false, 'blocked while uncovered');

  // A default white covers quay. Loft now has two rows that say white, and quay violates the saved violet promise.
  b.addRule({ id: 'R2', when: {}, outcome: 'white', source: 'Everything else is white.' });
  b.approveRule('R2');
  g = b.gate();
  assert.ok(g.blockers.some((x) => x.code === 'protected-reversed' && /expects violet, but R2 \("Everything else is white\."\) gives white/.test(x.message)), messages(g));
  assert.ok(g.blockers.some((x) => x.code === 'ambiguous'), 'loft is decided by two white rows');
  assert.equal(g.ok, false);
  assert.equal(b.approveBaseline().ok, false, 'still blocked, and nothing was stored');
  assert.equal(storage.m.size, 0);

  // Fixing both with priorities and an approved violet rule for quay passes the gate.
  b.setPriority('R1', 'R2');
  b.addRule({ id: 'R3', when: { station: 'quay' }, outcome: 'violet', source: 'Quay is violet.' });
  b.approveRule('R3');
  b.setPriority('R3', 'R2');
  g = b.gate();
  assert.ok(g.blockers.some((x) => x.code === 'unreachable' && /Rule R2 .* never decides any combination/.test(x.message)), 'R2 is overridden everywhere');
  assert.equal(g.ok, false);
  // Removing the default leaves one deciding row per station: loft white, quay violet.
  b.clearPriority('R1', 'R2'); b.clearPriority('R3', 'R2');
  assert.equal(b.removeRule('R2').ok, true);
  g = b.gate();
  assert.equal(g.ok, true, messages(g));
  assert.equal(g.cases[0].status, 'held');
  assert.equal(b.approveBaseline().ok, true);
});

test('draft editing stays possible while approval is blocked', () => {
  const { b } = session();
  metalSeal(b);
  assert.equal(b.gate().ok, false);
  assert.equal(b.addRule({ id: 'R3', when: { metal: 'tin' }, outcome: 'white', source: 'Tin is white.' }).ok, true);
  assert.equal(b.state.table.rows.find((r) => r.id === 'R3').status, 'draft');
  assert.equal(b.updateRule('R3', { source: 'Tin is white for now.' }).ok, true);
  assert.equal(b.removeRule('R3').ok, true);
});

test('an approved baseline is recomputed on every edit: a changed table is not approved until it passes and is approved again', () => {
  const { b, storage } = session();
  metalSeal(b);
  b.saveCase({ facts: { metal: 'copper', seal: true }, expected: 'violet' });
  b.setPriority('R2', 'R1');
  assert.equal(b.approveBaseline().ok, true);
  const firstId = b.state.baseline.policyId;
  assert.equal(b.approval().status, 'current');
  // A draft rule changes the table but has no effect on any decision: the approval no longer describes the table.
  assert.equal(b.addRule({ id: 'R3', when: { metal: 'tin', seal: false }, outcome: 'white', source: 'Unsealed tin is white.' }).ok, true);
  assert.equal(b.approval().status, 'changed', 'the approval is not reused for the changed table');
  assert.equal(b.approval().canApprove, true);
  assert.equal(b.exportPolicy().ok, false, 'a changed table cannot be exported as approved');
  assert.equal(b.approveBaseline().ok, true);
  assert.notEqual(JSON.parse(storage.getItem(BUILDER_KEY)).policyId, firstId);
  assert.equal(b.approval().status, 'current');
});

test('a row edit that keeps the protected promise but opens a gap is accepted as a draft, and the approval is recomputed as refused', () => {
  const { b } = session();
  metalSeal(b);
  b.saveCase({ facts: { metal: 'copper', seal: true }, expected: 'violet' });
  b.setPriority('R2', 'R1');
  assert.equal(b.approveBaseline().ok, true);
  // R1 now only covers copper. The protected copper case still gets violet from R2, so the guard accepts the edit.
  assert.equal(b.updateRule('R1', { when: { metal: 'copper' } }).ok, true);
  assert.equal(b.state.table.rows.find((r) => r.id === 'R1').status, 'draft', 'a changed row is a draft again');
  const g = b.gate();
  assert.equal(b.approval().status, 'changed');
  assert.equal(b.approval().canApprove, false);
  assert.equal(b.approveBaseline().ok, false, 'the approval is refused for the open copper-unsealed case');
  assert.match(messages(g), /No approved rule decides/);
  assert.match(messages(g), /metal is copper, seal is no/);
});

test('a guarded edit that reverses or makes a protected case ambiguous is rejected and leaves the table unchanged', () => {
  const { b } = session();
  metalSeal(b);
  b.saveCase({ facts: { metal: 'copper', seal: true }, expected: 'violet' });
  b.setPriority('R2', 'R1');
  assert.equal(b.approveBaseline().ok, true);
  const before = JSON.stringify(b.state.table);
  const r = b.clearPriority('R2', 'R1');
  assert.equal(r.ok, false);
  assert.match(r.error, /Rejected/);
  assert.equal(JSON.stringify(b.state.table), before);
  assert.equal(b.approval().status, 'current');
});

test('reopening recomputes the gate: a sealed baseline that fails the checks is not restored', () => {
  const { b, storage } = session();
  metalSeal(b);
  b.saveCase({ facts: { metal: 'copper', seal: true }, expected: 'violet' });
  b.setPriority('R2', 'R1');
  assert.equal(b.approveBaseline().ok, true);
  // The stored baseline is restored when it still passes.
  assert.equal(session(storage).b.state.restored, true);

  // Same policy id and a correct seal, but without R1 the unsealed combinations have no deciding row: refused.
  const gapTable = structuredClone(b.state.table);
  gapTable.rows = gapTable.rows.filter((r) => r.id !== 'R1');
  for (const r of gapTable.rows) r.overrides = [];
  const record = { format: BUILDER_FORMAT, table: gapTable, policyId: finite.policyId(gapTable), approvedBy: 'Owner', approvedAt: '2025-01-01T00:00:00.000Z' };
  const reopened = memStore();
  reopened.setItem(BUILDER_KEY, JSON.stringify(sealed(record)));
  const again = createBuilderSession({ eng: finite, storage: reopened });
  assert.equal(again.state.restored, false);
  assert.match(again.state.error, /no longer passes the approval checks/);
  assert.equal(again.approval().status, 'none');
});

test('promotion is refused while another part of the table is open: the repair is not added and nothing changes', () => {
  const { b } = session();
  b.addField({ name: 'station', kind: 'choices', values: 'loft, quay' });
  b.addField({ name: 'zone', kind: 'choices', values: 'local, remote' });
  b.addOutcome('white'); b.addOutcome('violet');
  b.setApprover('Owner');
  b.addRule({ id: 'R1', when: { station: 'loft' }, outcome: 'white', source: 'Loft is white.' });
  b.approveRule('R1');
  b.addRule({ id: 'R2', when: { zone: 'remote' }, outcome: 'white', source: 'Remote is white.' });
  b.approveRule('R2');
  // The repair itself is right: quay and local become violet, and loft and local keep white.
  b.setCase('repair', { facts: { station: 'quay', zone: 'local' }, expected: 'violet' });
  b.setCase('protect', { facts: { station: 'loft', zone: 'local' }, expected: 'white' });
  b.chooseScope('zone', 'keep');
  const before = JSON.stringify(b.state.table);
  const refused = b.applyRepair();
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'promotion-blocked');
  assert.match(refused.error, /loft is white|Loft is white|R1 \("Loft is white\."\) and R2 \("Remote is white\."\) both decide/);
  assert.equal(JSON.stringify(b.state.table), before, 'nothing was promoted');
  assert.equal(b.state.table.rows.length, 2);
  // Priority over the overlap: the same repair now passes the gate and is promoted with both cases.
  assert.equal(b.setPriority('R1', 'R2').ok, true);
  const ok = b.applyRepair();
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(b.state.table.precedents.length, 2);
  assert.equal(b.gate().ok, true, messages(b.gate()));
});

test('a table above the checking limit is refused, never sampled', () => {
  const { b } = session();
  metalSeal(b);
  const g = gateTable(finite, b.state.table, { limit: 3 });
  assert.equal(g.ok, false);
  assert.equal(codes(g)[0], 'bound-exceeded');
  const full = gateTable(finite, b.state.table);
  assert.ok(!codes(full).includes('bound-exceeded'), 'the default limit covers this four-combination table');
  assert.equal(b.approveBaseline().ok, false, 'and its two conflicts still block approval');
});
