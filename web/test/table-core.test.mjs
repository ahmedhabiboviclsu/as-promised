// Isolated tests for the table panel's pure modules, run against the real finite/ engine.
// No DOM, no mocks: every outcome asserted here is computed by finite/.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { loadEngine } from '../public/js/features/table-engine.mjs';
import * as core from '../public/js/features/table-core.mjs';
import { inspectFiles, fileName, slug } from '../public/js/features/table-files.mjs';

const FINITE = new URL('../../finite/', import.meta.url);
const { api: eng } = await loadEngine(FINITE.href);
const exhibit = (n) => JSON.parse(readFileSync(new URL(`exhibits/${n}.json`, FINITE), 'utf8'));
const wsOf = (n) => core.workspaceFromExhibit(eng, exhibit(n));
const outcomesOf = (table) => eng.enumerate(eng.compile(table)).map((e) => `${JSON.stringify(e.facts)}=${e.key}`);

test('the engine loads from a file URL and exposes the public API', () => {
  for (const name of ['createBlankTable', 'addField', 'analyze', 'interview', 'startTeaching', 'acceptCandidate', 'createCaseFile', 'openCaseFile', 'verifyVerdict', 'replayAmendment']) {
    assert.equal(typeof eng[name], 'function', name);
  }
});

test('choices are typed as plain text: lines, commas or semicolons, exact and unique', () => {
  assert.deepEqual(core.splitChoices('on time, late\nlate;  very late '), ['on time', 'late', 'very late']);
  assert.deepEqual(core.splitChoices('  \n,'), []);
  assert.equal(core.say('no_credit'), 'no credit');
});

test('a blank workspace is blank, and an owner can author a working table with only the plain operations', () => {
  const ws = core.blankWorkspace(eng);
  assert.equal(core.isBlank(ws.table), true);
  assert.equal(core.safeAnalyze(eng, ws.table).ok, false);
  let t = eng.addField(ws.table, 'arrival', core.splitChoices('on time, late'), { prompt: 'Did it arrive on time?' });
  t = eng.addField(t, 'zone', core.splitChoices('local, remote'));
  t = eng.addOutcome(t, 'credit');
  t = eng.addOutcome(t, 'no credit');
  t = eng.addRow(t, { when: {}, effect: { decide: 'no credit' }, source: 'No credit unless an exception applies.' });
  t = eng.addRow(t, { when: { arrival: 'late' }, effect: { decide: 'credit' }, source: 'Late shipments get a credit.' });
  // Drafts have no authority: the table has gaps everywhere until a named person approves.
  let r = core.safeAnalyze(eng, t);
  assert.equal(r.ok, true);
  assert.equal(r.analysis.counts.undecided, 4);
  assert.throws(() => eng.approveRow(t, 'R1', { approvedBy: '' }), /name of the person/);
  t = eng.approveRow(t, 'R1', { approvedBy: 'Owner' });
  t = eng.approveRow(t, 'R2', { approvedBy: 'Owner' });
  t = eng.setPriority(t, 'R2', 'R1', { approvedBy: 'Owner' });
  r = core.safeAnalyze(eng, t);
  assert.equal(r.analysis.counts.undecided, 0);
  assert.equal(r.analysis.counts.conflict, 0);
  assert.equal(core.resultOf(eng, t, { arrival: 'late', zone: 'remote' }).outcome, 'credit');
  assert.equal(core.rowBadge(t.rows[0]).text, 'Approved by Owner');
  assert.equal(core.whenText(t, {}), 'always (a default for every case)');
  // Without the priority the two approved rows disagree for late shipments: the engine reports a conflict.
  const noPriority = eng.clearPriority(t, 'R2', 'R1');
  assert.equal(core.safeAnalyze(eng, noPriority).analysis.counts.conflict, 2);
});

test('the shipping example: fix a late local case, protect an on-time case, one distinguishing remote question', () => {
  const ws = wsOf('shipping');
  assert.equal(core.resultText(core.resultOf(eng, ws.table, ws.fix.facts)), 'no credit');
  const s = core.startRepair(eng, ws);
  const remoteQuestion = s.question.facts;
  assert.equal(s.status, 'ambiguous');
  assert.equal(s.candidates.length, 2);
  assert.equal(s.question.facts.zone, 'remote');
  assert.deepEqual(s.question.options.map((o) => o.expected).sort(), ['no_credit', 'service_credit']);
  assert.ok(s.excluded.count >= 1, 'broader rules are ruled out for reversing the protected case');
  assert.ok(s.candidates.every((c) => c.changed.count > 0 && c.changeSet.addRows.length === 1));

  // The owner's answer comes from the owner. Without a name, the engine refuses to record it.
  assert.throws(() => eng.answerTeaching(ws.table, s, { facts: s.question.facts, expected: 'no_credit', approvedBy: '' }), /Name the person/);
  const answered = eng.answerTeaching(ws.table, s, { facts: s.question.facts, expected: 'no_credit', approvedBy: 'Ahmed' });
  assert.equal(answered.status, 'resolved');
  assert.deepEqual(answered.candidates[0].conditions, { arrival: 'late', zone: 'local' });
  assert.equal(answered.eliminated.length, 1);

  ws.session = answered;
  // No name: nothing is approved.
  assert.throws(() => core.acceptRepair(eng, ws, { source: 'Late local shipments earn a credit.', approveOverrides: true, choices: {}, at: '2026-01-01T00:00:00Z' }), /Type your name/);
  ws.approver = 'Ahmed';
  const before = outcomesOf(ws.table);
  // Priority and stale explanations need explicit owner choices.
  assert.throws(() => core.acceptRepair(eng, ws, { source: '', approveOverrides: true, choices: {} }), /statement/);
  assert.throws(() => core.acceptRepair(eng, ws, { source: 'Late local shipments earn a credit.', approveOverrides: false, choices: { S1: { mode: 'keep' } } }), /priority/i);
  const stale = answered.candidates[0].staleIfAccepted;
  assert.ok(stale.length >= 1);
  assert.throws(() => core.acceptRepair(eng, ws, { source: 'Late local shipments earn a credit.', approveOverrides: true, choices: {} }), /rewrite it or say it still holds/);
  assert.deepEqual(outcomesOf(ws.table), before, 'refused attempts changed nothing');

  const done = core.acceptRepair(eng, ws, {
    source: 'Late local shipments earn a credit.', approveOverrides: true,
    choices: Object.fromEntries(stale.map((x) => [x.id, { mode: 'text', text: 'Without a listed exception, no credit.' }])), at: '2026-01-01T00:00:00Z',
  });
  const row = done.table.rows.find((r) => r.id === done.rowId);
  assert.equal(row.status, 'approved');
  assert.equal(row.approvedBy, 'Ahmed');
  assert.ok(row.overrides.every((o) => o.approvedBy === 'Ahmed'));
  assert.equal(core.resultOf(eng, done.table, ws.fix.facts).outcome, 'service_credit');
  assert.equal(core.resultOf(eng, done.table, ws.protect.facts).outcome, 'no_credit');
  assert.equal(core.resultOf(eng, done.table, remoteQuestion).outcome, 'no_credit');
  // Original promises are untouched and still held.
  for (const p of ws.table.precedents) assert.deepEqual(done.table.precedents.find((x) => x.id === p.id), p);
  assert.equal(eng.reviewEdit(done.table, done.table).accepted, true);
  // The change record replays on the policy from before the change.
  const replay = eng.replayAmendment(done.record, done.before);
  assert.equal(replay.ok, true, JSON.stringify(replay.checks.filter((c) => !c.ok)));
  assert.equal(core.safeAnalyze(eng, done.table).analysis.counts.conflict, 0);
});

test('the airline short-delay example is a real, separate table', () => {
  const ws = wsOf('refund');
  assert.equal(ws.table.name, 'short-delay-refund');
  assert.deepEqual(Object.keys(ws.table.fields), ['delay', 'fare']);
  const s = core.startRepair(eng, ws);
  assert.equal(s.status, 'ambiguous');
  assert.deepEqual(s.question.facts, { delay: 'short', fare: 'flexible' });
  // Setting a candidate aside needs a named person.
  assert.throws(() => eng.rejectCandidate(ws.table, s, s.candidates[0].id, { by: '' }), /Name the person/);
  const one = eng.rejectCandidate(ws.table, s, s.candidates[0].id, { by: 'Ahmed', reason: 'too broad' });
  assert.equal(one.status, 'resolved');
  assert.equal(one.eliminated[0].by.reason, 'too broad');
});

test('a case that already gets its expected outcome is reported as nothing to change', () => {
  const ws = wsOf('shipping');
  ws.fix = { facts: { service: 'priority', arrival: 'late', zone: 'remote' }, expected: 'service_credit' };
  assert.equal(core.startRepair(eng, ws).status, 'satisfied');
  assert.throws(() => core.startRepair(eng, { ...ws, fix: { facts: {}, expected: '' } }), /case to fix/);
});

test('partial consultation asks only what can change the outcome and says how it knows', () => {
  const ws = wsOf('shipping');
  const first = core.consult(eng, ws.table, {});
  assert.equal(first.result.status, 'needs-fact');
  const settled = core.consult(eng, ws.table, { arrival: 'on_time' });
  assert.equal(settled.result.status, 'decided');
  assert.equal(settled.result.outcome, 'no_credit');
  assert.equal(settled.result.basis, 'known-facts');
  assert.equal(settled.result.completions.total, 4, 'the engine also checked all 4 completions of the unanswered facts');
  const direct = core.consult(eng, ws.table, { service: 'priority', arrival: 'late' });
  assert.equal(direct.result.outcome, 'service_credit');
  assert.equal(direct.result.basis, 'known-facts');
  // A value outside the choices is ignored, never guessed.
  assert.deepEqual(core.consult(eng, ws.table, { arrival: 'sideways' }).given, {});
});

test('case, policy, verdict and amendment files round trip and every tamper is caught', () => {
  const ws = wsOf('shipping');
  const policy = eng.exportPolicyFile(ws.table);
  const kase = eng.createCaseFile(ws.table, { arrival: 'late' }, { note: 'please finish', createdBy: 'Sam' });
  const verdict = eng.recordVerdict(ws.table, { service: 'priority', arrival: 'late', zone: 'remote' }, { by: 'Ahmed' });
  const files = (...xs) => xs.map(([name, v]) => ({ name, text: JSON.stringify(v) }));

  let r = inspectFiles(eng, files(['a.case.json', kase], ['a.policy.json', policy], ['a.verdict.json', verdict]), core.blankWorkspace(eng).table);
  assert.deepEqual(r.map((x) => x.kind), ['policy', 'case', 'verdict']);
  assert.ok(r.every((x) => x.ok), JSON.stringify(r));
  assert.deepEqual(r[1].answers, { arrival: 'late' });
  assert.equal(r[1].note, 'please finish');

  // A case without its policy is refused and says what to open.
  r = inspectFiles(eng, files(['a.case.json', kase]), core.blankWorkspace(eng).table);
  assert.equal(r[0].ok, false);
  assert.match(r[0].details.map((d) => d.text).join(' '), /policy/i);

  // An altered answer.
  const altered = structuredClone(kase); altered.answers.arrival = 'on_time';
  r = inspectFiles(eng, files(['x.case.json', altered], ['x.policy.json', policy]), ws.table);
  assert.equal(r.find((x) => x.kind === 'case').ok, false);
  assert.match(r.find((x) => x.kind === 'case').details.map((d) => d.text).join(' '), /changed after it was saved/);

  // A stale policy: the case was saved against another version.
  const other = structuredClone(ws.table); other.rows[0].source = 'A different statement.';
  r = inspectFiles(eng, files(['y.case.json', kase], ['y.policy.json', eng.exportPolicyFile(other)]), ws.table);
  assert.equal(r.find((x) => x.kind === 'case').ok, false);
  assert.match(r.find((x) => x.kind === 'case').details.map((d) => d.text).join(' '), /not the version/);

  // A wrong verdict with a recomputed fingerprint is still caught by recalculation.
  const forged = structuredClone(verdict); forged.outcome = 'no_credit';
  const { hash, ...rest } = forged; forged.hash = eng.hashOf(rest);
  r = inspectFiles(eng, files(['z.verdict.json', forged]), ws.table);
  assert.equal(r[0].ok, false);
  assert.ok(r[0].details.find((d) => /^outcome/.test(d.text) && !d.ok));
  assert.ok(r[0].details.find((d) => /^seal/.test(d.text) && d.ok), 'the fingerprint alone was fine');

  // A policy file whose content was edited.
  const edited = structuredClone(policy); edited.table.rows[0].source = 'sneaky';
  r = inspectFiles(eng, files(['e.policy.json', edited]), ws.table);
  assert.equal(r[0].ok, false);

  // Unreadable and unknown files.
  r = inspectFiles(eng, [{ name: 'n.json', text: '{nope' }, { name: 'u.json', text: '{"format":"other"}' }], ws.table);
  assert.deepEqual(r.map((x) => x.kind).sort(), ['unknown', 'unreadable']);
  assert.ok(r.every((x) => !x.ok));
  assert.equal(slug('Shipping Credit!'), 'shipping-credit');
  assert.equal(fileName(ws.table, 'case'), 'shipping-credit.case.json');
});

test('draft persistence round trips and refuses a damaged draft', () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) };
  const ws = wsOf('refund');
  ws.approver = 'Ahmed';
  ws.known = { delay: 'short' };
  core.saveDraft(storage, ws);
  const back = core.loadDraft(eng, storage);
  assert.equal(back.table.name, 'short-delay-refund');
  assert.equal(back.approver, 'Ahmed');
  assert.deepEqual(back.known, { delay: 'short' });
  mem.set(core.STORE_KEY, JSON.stringify({ table: { format: 'finite-table/1', fields: 3 } }));
  assert.equal(core.loadDraft(eng, storage), null);
  mem.set(core.STORE_KEY, '{broken');
  assert.equal(core.loadDraft(eng, storage), null);
  assert.equal(core.loadDraft(eng, null), null);
});

test('the panel files use no Node built-ins and do not write or send data anywhere but through the engine', () => {
  const dir = new URL('../public/js/features/', import.meta.url);
  for (const f of ['table-panel', 'table-core', 'table-define', 'table-review', 'table-repair', 'table-consult', 'table-save', 'table-files', 'table-ui', 'table-engine']) {
    const text = readFileSync(new URL(`${f}.mjs`, dir), 'utf8');
    assert.doesNotMatch(text, /from ['"]node:|require\(|process\.|innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/, f);
    assert.doesNotMatch(text, /XMLHttpRequest|WebSocket|sendBeacon/, f);
  }
  assert.ok(pathToFileURL('/').href);
});
