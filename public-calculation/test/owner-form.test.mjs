// The owner form adapter: labelled answers become a pair of general public policies with the same declared inputs, the review
// profile of the owner's cases, and the files the other desks and the command line already read. Nothing is built in: every
// name, wording, amount and unit below is typed by the test as an owner would.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { compilePublicTyped } from '../../typed/public-runtime.mjs';
import { authorInput, authorWorkspaceDetailed, sealWorkspace } from '../../typed/public-author.mjs';
import { replayTypedReceipt } from '../../typed/public-review.mjs';
import { handlers } from '../../typed/public-author-cli.mjs';
import { buildOfflineHtml, offlineRuntimeSource } from '../bundle.mjs';
import { blankOwnerForm, buildOwnerWorkspace, caseId, compareFacts, describeOwnerWorkspace, fieldIds, formFromWorkspace, identifierOf, ownerFormProblems, parseOptions, readCase, tryValues } from '../owner-form.mjs';
import { fingerprintOf } from '../policy-info.mjs';

const KILN = () => ({
  ...blankOwnerForm(),
  policyName: 'Kiln member return', outputName: 'Return', moneyName: 'Fee paid', currency: 'USD', rounding: 'half_up',
  categoryName: 'Client', options: ['Member', 'Visitor'], partName: 'Unused hours', wholeName: 'Booked hours', unit: 'hours',
  currentSource: 'Kiln Terms 4.2: a cancelled booking is returned for its unused hours, pro rata.',
  proposedSource: 'Kiln Terms 4.3: a member is returned the whole fee paid.',
  scopeAll: false, scope: 'Member',
  cases: [
    { kind: 'changed', name: '', category: 'Member', money: '19.20', part: '5', whole: '8', expected: '19.20' },
    { kind: 'protected', name: '', category: 'Visitor', money: '19.20', part: '5', whole: '8', expected: '12.00' },
  ],
});
const review = (form) => { const { workspace } = buildOwnerWorkspace(form); return { workspace, ...authorWorkspaceDetailed(workspace) }; };
const codes = (r) => r.report.failures.map((f) => `${f.code}:${f.id}`);

test('the blank form builds nothing: every wording, name, amount and expectation is the owner\'s', () => {
  const blank = blankOwnerForm();
  assert.equal(blank.policyName, '');
  assert.equal(blank.currentSource, '');
  assert.deepEqual(blank.options, []);
  assert.deepEqual(blank.cases.map((c) => [c.kind, c.expected, c.money]), [['changed', '', ''], ['protected', '', '']]);
  const problems = ownerFormProblems(blank);
  assert.ok(problems.some((p) => p.field === 'policyName'));
  assert.ok(problems.some((p) => p.field === 'cases.0.expected' && /never filled in for you/.test(p.message)));
  assert.throws(() => buildOwnerWorkspace(blank), (e) => e.code === 'BAD_FORM' && Array.isArray(e.detail.problems));
});

test('the kiln owner journey: narrow scope passes, broad scope fails the protected case, and the policies declare the same inputs', () => {
  const narrow = review(KILN());
  assert.equal(narrow.report.passed, true);
  assert.equal(narrow.report.total, 2);
  assert.deepEqual(narrow.workspace.before.inputs, narrow.workspace.after.inputs);
  assert.deepEqual(Object.keys(narrow.workspace.before.inputs), ['Client', 'Fee_paid', 'Unused_hours', 'Booked_hours']);
  assert.deepEqual(Object.keys(narrow.workspace), ['title', 'before', 'after', 'profile', 'facts']);
  const d = describeOwnerWorkspace(narrow.workspace, narrow.report);
  assert.deepEqual(d.cases.map((c) => [c.id, c.kind, c.before.display, c.after.display, c.after.clause, c.passed]), [
    ['Changed Member', 'changed', '12.00 USD', '19.20 USD', 'Full_amount', true],
    ['Protected Visitor', 'protected', '12.00 USD', '12.00 USD', 'Proportion', true],
  ]);
  assert.equal(d.cases[0].after.source, KILN().proposedSource);
  assert.equal(d.cases[1].after.source, KILN().currentSource);

  const broad = review({ ...KILN(), scopeAll: true });
  assert.equal(broad.report.passed, false);
  assert.ok(codes(broad).includes('PROMISE_BROKEN:Protected Visitor'), codes(broad).join());
  const db = describeOwnerWorkspace(broad.workspace, broad.report);
  assert.equal(db.verdict.passed, false);
  assert.equal(db.cases[1].passed, false);
  assert.equal(db.cases[1].after.display, '19.20 USD');
  assert.equal(db.cases[1].expectedDisplay, '12.00 USD');
});

test('the same facts reach both policies, and a wrong expectation is a finding that is never corrected for the owner', () => {
  const wrong = KILN();
  wrong.cases[0].expected = '15.00';
  const r = review(wrong);
  assert.equal(r.report.passed, false);
  assert.ok(codes(r).some((c) => c.startsWith('EXPECTATION_FAILED:Changed Member')), codes(r).join());
  assert.equal(r.workspace.profile.cases[0].expected.Return, 1500, 'the typed expectation is kept as typed');
  const c = compareFacts(r.workspace, r.workspace.profile.cases[0].facts);
  assert.deepEqual([c.before.value, c.after.value, c.changed], [1200, 1920, true]);
});

test('new money 4.28 with the same proportions: member 4.28, visitor 2.68, each cited with the owner\'s own sentence', () => {
  const { workspace } = review(KILN());
  const run = (client) => compilePublicTyped(workspace.after).evaluate({ Client: client, Fee_paid: 428, Unused_hours: 5, Booked_hours: 8 }, { trace: true });
  const member = run('Member'), visitor = run('Visitor');
  assert.deepEqual([member.outputs.Return, visitor.outputs.Return], [428, 268]);
  const cite = (r) => r.trace.find((t) => t.id === r.deciding.Return).source;
  assert.equal(cite(member), KILN().proposedSource);
  assert.equal(cite(visitor), KILN().currentSource);
  const t = tryValues(KILN(), workspace, { category: 'Visitor', money: '4.28', part: '5', whole: '8' });
  assert.deepEqual([t.before.display, t.after.display, t.changed], ['2.68 USD', '2.68 USD', false]);
  assert.deepEqual(tryValues(KILN(), workspace, { category: 'Visitor', money: '4.28', part: '9', whole: '8' }).problems.map((p) => p.field), ['part']);
});

test('another owner-named category, unit, currency and rounding build the same way', () => {
  const form = {
    ...blankOwnerForm(),
    policyName: 'Studio seat credit', outputName: 'Credit', moneyName: 'Seat price', currency: 'JPY', rounding: 'floor',
    categoryName: 'Seat class', options: ['Economy', 'Business', 'First'], partName: 'Minutes unused', wholeName: 'Minutes booked', unit: 'minutes',
    currentSource: 'Studio Rules 7: credit in proportion to the minutes unused.', proposedSource: 'Studio Rules 7a: first class is credited in full.',
    scopeAll: false, scope: 'First',
    cases: [
      { kind: 'changed', name: 'First class full credit', category: 'First', money: '12000', part: '30', whole: '90', expected: '12000' },
      { kind: 'protected', name: 'Economy stays prorated', category: 'Economy', money: '10000', part: '25', whole: '90', expected: '2777' },
    ],
  };
  const r = review(form);
  assert.equal(r.report.passed, true, JSON.stringify(r.report.failures));
  assert.deepEqual(Object.keys(r.workspace.before.inputs), ['Seat_class', 'Seat_price', 'Minutes_unused', 'Minutes_booked']);
  assert.equal(r.workspace.before.inputs.Seat_price.currency, 'JPY');
  assert.equal(r.workspace.before.inputs.Minutes_unused.unit, 'minutes');
  assert.equal(r.workspace.before.fieldLabels.Seat_class, 'Seat class');
  const d = describeOwnerWorkspace(r.workspace, r.report);
  assert.deepEqual(d.cases.map((c) => c.after.display), ['12000 JPY', '2777 JPY']);
  // floor, not half up: 10000 x 25 / 90 = 2777.77...
  assert.equal(compareFacts(r.workspace, r.workspace.profile.cases[1].facts).after.value, 2777);
  // a three-decimal currency and a scope over every option
  const kwd = review({ ...form, currency: 'KWD', rounding: 'half_even', scopeAll: true, cases: [{ kind: 'changed', name: '', category: 'First', money: '1.003', part: '1', whole: '2', expected: '1.003' }] });
  assert.equal(kwd.report.passed, true, JSON.stringify(kwd.report.failures));
  assert.equal(compareFacts(kwd.workspace, kwd.workspace.profile.cases[0].facts).before.display, '0.502 KWD'); // 1003/2 = 501.5, half even
});

test('a name the runtime cannot hold becomes a plain identifier, accents are dropped, clashes are numbered, and the owner\'s wording is kept as the label', () => {
  assert.equal(identifierOf('Fee paid'), 'Fee_paid');
  assert.equal(identifierOf('Client'), 'Client');
  assert.equal(identifierOf('Étudiant ticket'), 'Etudiant_ticket');
  assert.equal(identifierOf('3 days'), 'field_3_days');
  assert.equal(identifierOf('???'), 'field');
  assert.equal(identifierOf('Fee paid', new Set(['Fee_paid'])), 'Fee_paid_2');
  const form = { ...KILN(), moneyName: 'Prix payé (€)', categoryName: 'Catégorie', options: ['Étudiant', 'Adulte'], scope: 'Étudiant',
    cases: [{ kind: 'changed', name: '', category: 'Étudiant', money: '10.00', part: '1', whole: '2', expected: '10.00' }, { kind: 'protected', name: '', category: 'Adulte', money: '10.00', part: '1', whole: '2', expected: '5.00' }] };
  const r = review(form);
  assert.equal(r.report.passed, true, JSON.stringify(r.report.failures));
  assert.deepEqual(Object.keys(r.workspace.before.inputs), ['Categorie', 'Prix_paye', 'Unused_hours', 'Booked_hours']);
  assert.equal(r.workspace.before.fieldLabels.Prix_paye, 'Prix payé (€)');
  assert.deepEqual(r.workspace.before.inputs.Categorie.values, ['Étudiant', 'Adulte']);
  assert.deepEqual(fieldIds(form).output, 'Return');
});

test('invalid answers are refused with the control they belong to', () => {
  const at = (mutate) => { const f = KILN(); mutate(f); return ownerFormProblems(f); };
  const fields = (list) => list.map((p) => p.field);
  assert.deepEqual(ownerFormProblems(KILN()), []);
  assert.deepEqual(fields(at((f) => { f.options = ['Member']; })), ['options', 'cases.1.category']);
  assert.ok(fields(at((f) => { f.options = ['Member', 'member', 'Member']; })).includes('options'));
  assert.ok(fields(at((f) => { f.scope = 'Guest'; })).includes('scope'));
  assert.ok(fields(at((f) => { f.cases[0].category = 'Guest'; })).includes('cases.0.category'));
  assert.ok(fields(at((f) => { f.cases[0].money = '19.205'; })).includes('cases.0.money'));
  assert.ok(!fields(at((f) => { f.cases[0].money = '-1'; })).includes('cases.0.money'), 'fresh authoring accepts negative money');
  assert.ok(fields(at((f) => { f.moneyDomain = 'nonnegative'; f.cases[0].money = '-1'; })).includes('cases.0.money'), 'an older declared domain refuses it');
  assert.ok(fields(at((f) => { f.cases[0].part = '9'; })).includes('cases.0.part'));
  assert.ok(fields(at((f) => { f.cases[0].part = '2.5'; })).includes('cases.0.part'));
  assert.ok(fields(at((f) => { f.cases[0].whole = '0'; })).includes('cases.0.whole'));
  assert.ok(fields(at((f) => { f.cases[1].expected = ''; })).includes('cases.1.expected'));
  assert.ok(fields(at((f) => { f.cases[1].name = 'Changed Member'; })).includes('cases.1.name'));
  assert.ok(fields(at((f) => { f.currency = 'usd1'; })).includes('currency'));
  assert.ok(fields(at((f) => { f.rounding = 'up'; })).includes('rounding'));
  assert.ok(fields(at((f) => { f.moneyName = 'client'; })).includes('categoryName'));
  assert.ok(fields(at((f) => { f.currentSource = '  '; })).includes('currentSource'));
  assert.ok(fields(at((f) => { f.cases = []; })).includes('cases'));
  // a JPY amount has no decimals
  assert.ok(fields(at((f) => { f.currency = 'JPY'; f.cases[0].money = '19.50'; })).includes('cases.0.money'));
  assert.deepEqual(parseOptions('Member, Visitor\nGuest;  Member '), ['Member', 'Visitor', 'Guest']);
  assert.equal(caseId(KILN(), { kind: 'protected', name: '', category: 'Visitor' }), 'Protected Visitor');
  assert.equal(readCase(KILN(), { category: 'Member', money: '1.00', part: '1', whole: '2' }, { needExpected: false }).facts.Fee_paid, 100);
});

test('the workspace is the ordinary typed workspace: typed-author, typed-init and typed-replay read it, and the form is recovered from it', async () => {
  const { workspace } = review(KILN());
  const dir = mkdtempSync(path.join(tmpdir(), 'owner-form-'));
  try {
    const file = path.join(dir, 'kiln.workspace.json');
    const text = `${JSON.stringify(workspace, null, 2)}\n`;
    writeFileSync(file, text);
    const read = authorInput(text);
    assert.equal(read.kind, 'workspace');
    assert.equal(`${JSON.stringify(read.workspace, null, 2)}\n`, text);
    const authored = await handlers['typed-author']({ cwd: dir }, [file]);
    assert.equal(authored.exit, 0, authored.stderr);
    assert.deepEqual(JSON.parse(authored.stdout), workspace);
    const init = await handlers['typed-init']({ cwd: dir }, [file, 'site']);
    assert.equal(init.exit, 0, init.stderr);
    const summary = JSON.parse(init.stdout);
    assert.equal(summary.passed, true);
    assert.equal(summary.cases, 2);
    assert.equal(summary.fingerprint, sealWorkspace(workspace).fingerprint);
    const receipt = JSON.parse(readFileSync(path.join(dir, 'site', 'review.receipt.json'), 'utf8'));
    assert.equal(replayTypedReceipt(receipt).ok, true);
    assert.deepEqual(receipt.before, workspace.before);
    // the broad scope: the workspace is still written, the finding is in the receipt and the command exits 1
    const broad = review({ ...KILN(), scopeAll: true }).workspace;
    const bfile = path.join(dir, 'broad.workspace.json');
    writeFileSync(bfile, JSON.stringify(broad));
    const bad = await handlers['typed-init']({ cwd: dir }, [bfile, 'broad']);
    assert.equal(bad.exit, 1);
    assert.equal(JSON.parse(bad.stdout).passed, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }

  // formFromWorkspace: exactly the form that was typed (a blank name stays blank), and null for anything else
  const form = KILN();
  assert.deepEqual(formFromWorkspace(workspace), form);
  const edited = JSON.parse(JSON.stringify(workspace));
  edited.after.steps[2].expr.branches[0].clause = 'Proportion';
  assert.equal(formFromWorkspace(edited), null, 'a structure the form does not write is not read as a form');
  const reworded = JSON.parse(JSON.stringify(workspace));
  reworded.after.steps[1].source = 'Reworded by hand.';
  assert.equal(formFromWorkspace(reworded).proposedSource, 'Reworded by hand.', 'wording is the owner\'s and is read back as typed');
  assert.equal(formFromWorkspace({ title: 'x' }), null);
  assert.equal(formFromWorkspace(null), null);
  assert.deepEqual(formFromWorkspace(review({ ...KILN(), description: 'Why this changes.', scopeAll: true }).workspace).scopeAll, true);
  assert.equal(buildOwnerWorkspace({ ...KILN(), description: 'Why this changes.' }).workspace.description, 'Why this changes.');
});

test('the policy that is exported as one HTML page carries the proposed policy and its citations, and the fingerprint matches', async () => {
  const { workspace } = review(KILN());
  const runtime = await offlineRuntimeSource(async (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8'));
  const html = buildOfflineHtml({ title: workspace.title, policy: workspace.after }, runtime);
  assert.match(html, /default-src 'none'/);
  assert.ok(html.includes(fingerprintOf(workspace.after)));
  assert.ok(html.includes('Kiln Terms 4.3: a member is returned the whole fee paid.'));
  assert.ok(html.includes('Kiln Terms 4.2: a cancelled booking is returned for its unused hours, pro rata.'));
});

test('USD and KWD paired forms issue valid policies on both sides: captions in fieldLabels, measured part and whole, sealed and replayed', () => {
  for (const cur of ['USD', 'KWD']) {
    const money = (v) => (cur === 'KWD' ? v.replace('19.20', '19.200').replace('12.00', '12.000') : v);
    const form = { ...KILN(), currency: cur, cases: KILN().cases.map((c) => ({ ...c, money: money(c.money), expected: money(c.expected) })) };
    const { workspace } = buildOwnerWorkspace(form);
    for (const side of ['before', 'after']) {
      const inputs = workspace[side].inputs;
      assert.deepEqual(Object.keys(inputs), ['Client', 'Fee_paid', 'Unused_hours', 'Booked_hours'], cur);
      for (const spec of Object.values(inputs)) assert.equal(Object.hasOwn(spec, 'label'), false, `${cur} ${side}: ${JSON.stringify(spec)}`);
      assert.equal(Object.hasOwn(inputs.Fee_paid, 'unit'), false, cur);
      assert.deepEqual(inputs.Unused_hours, { type: 'quantity', unit: 'hours', dimension: 'hours', scale: 1, min: 0 }, cur);
      assert.deepEqual(inputs.Booked_hours, { type: 'quantity', unit: 'hours', dimension: 'hours', scale: 1, min: 1 }, cur);
      assert.deepEqual(workspace[side].fieldLabels, { Client: 'Client', Fee_paid: 'Fee paid', Unused_hours: 'Unused hours', Booked_hours: 'Booked hours', Return: 'Return' }, cur);
    }
    assert.equal(workspace.before.inputs.Fee_paid.currency, cur);
    const sealed = sealWorkspace(workspace);
    const rep = replayTypedReceipt(sealed);
    assert.equal(rep.ok, true, cur);
    assert.equal(rep.fingerprintValid, true, cur);
    assert.equal(rep.passed, true, cur);
    assert.match(sealed.fingerprint ?? '', /^[0-9a-f]{64}$/, cur);
    const tampered = JSON.parse(JSON.stringify(sealed));
    tampered.after.steps[0].source = 'Edited after signing.';
    assert.equal(replayTypedReceipt(tampered).ok, false, cur);
  }
});
