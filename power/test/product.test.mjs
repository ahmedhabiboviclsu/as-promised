// Protocol tests for the general-product tools. Every call goes to a real spawned server running
// from a RELOCATED copy of the plugin (a path with spaces, an unrelated working directory), and
// the policies under test are authored here, not the bundled ones, so passing proves the tools
// work on user-supplied data from an installed location.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { McpStdioClient } from '../scripts/mcp-client.mjs';
import { hashOf } from '../server/vendor/finite/index.mjs';

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(pluginRoot, '..');
const inRepo = existsSync(join(repoRoot, 'finite/index.mjs')) && existsSync(join(repoRoot, 'calculations/src/index.js'));
const OWNER = 'Test Owner (fixture, not a real approval)';

let tmp;
let copy;
let client;
let listingBefore;
const listing = () => readdirSync(copy, { recursive: true }).sort().join('\n');

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'loom-relocated-'));
  copy = join(tmp, 'installed plugin copy');
  cpSync(pluginRoot, copy, { recursive: true });
  listingBefore = listing();
  client = new McpStdioClient({ serverPath: join(copy, 'server/index.mjs'), cwd: tmp });
  await client.handshake();
});
after(async () => {
  await client.close();
  rmSync(tmp, { recursive: true, force: true });
});

const call = async (name, args) => (await client.callTool(name, args)).result;
const ok = async (name, args) => {
  const r = await call(name, args);
  assert.equal(r.isError, false, JSON.stringify(r.content));
  return r.structuredContent;
};
const errorOf = async (name, args) => {
  const r = await call(name, args);
  assert.equal(r.isError, true, `expected a tool error from ${name}`);
  return JSON.parse(r.content[0].text).error;
};

// ---- policies authored for these tests (none is bundled) ----

const row = (id, when, effect, source, overrides = [], status = 'approved') => ({
  id, when, effect, source, overrides: overrides.map((target) => ({ target, approvedBy: null })), status, approvedBy: null,
});

// Parking: a derived fact, an override chain and a draft rule with no authority.
const parking = {
  format: 'finite-table/1',
  name: 'campus-parking',
  fields: {
    vehicle: { values: ['car', 'truck'], prompt: 'What kind of vehicle is it?' },
    permit: { values: ['none', 'resident'], prompt: 'Which permit does it hold?' },
    day: { values: ['weekday', 'weekend'], prompt: 'Which day is it?' },
  },
  derived: { restricted: { values: [true, false] } },
  outcomes: ['allowed', 'fine'],
  rows: [
    row('P0', {}, { decide: 'fine' }, 'Parking without a permit is fined.'),
    row('P1', { permit: 'resident' }, { decide: 'allowed' }, 'Resident permit holders may park.', ['P0']),
    row('P2', { vehicle: 'truck' }, { set: 'restricted', value: true }, 'Trucks are restricted vehicles.'),
    row('P3', { restricted: true, permit: 'resident' }, { decide: 'fine' }, 'Restricted vehicles are fined even with a resident permit.', ['P1']),
    row('P4', { day: 'weekend' }, { decide: 'allowed' }, 'Draft: weekend parking is free.', ['P0'], 'draft'),
  ],
  precedents: [{ id: 'car-resident', facts: { vehicle: 'car', permit: 'resident', day: 'weekday' }, expected: 'allowed', approvedBy: null }],
};

// Fees: small enough to teach. Two plausible new rules fit the repair and protect cases.
const fees = {
  format: 'finite-table/1',
  name: 'late-fees',
  fields: {
    tier: { values: ['basic', 'premium'] },
    region: { values: ['home', 'abroad'] },
  },
  derived: {},
  outcomes: ['standard_fee', 'waived'],
  rows: [
    row('F0', {}, { decide: 'standard_fee' }, 'Late payments carry the standard fee.'),
    row('F1', { tier: 'premium', region: 'home' }, { decide: 'waived' }, 'Premium customers at home have the fee waived.', ['F0']),
  ],
  precedents: [{ id: 'premium-home', facts: { tier: 'premium', region: 'home' }, expected: 'waived', approvedBy: null }],
};
const feeCases = {
  repair: { facts: { tier: 'premium', region: 'abroad' }, expected: 'waived' },
  protect: { facts: { tier: 'basic', region: 'home' }, expected: 'standard_fee' },
};

const parkingCalc = (residentFee) => ({
  schema: 'calc-policy/1',
  name: 'parking-fee',
  facts: { minutes: { type: 'int', min: 0, domain: { min: 0, max: 240, step: 60 } }, resident: { type: 'bool' } },
  clauses: {
    'resident-flat': { source: 'Parking Rules R1', text: `Residents pay a flat ${residentFee}.` },
    hourly: { source: 'Parking Rules R2', text: 'Others pay 2.50 USD per started hour.' },
  },
  result: {
    op: 'cases',
    cases: [{ cite: 'resident-flat', when: { fact: 'resident' }, then: { money: residentFee } }],
    else: { cite: 'hourly', op: 'mul', args: [{ money: '2.50 USD' }, { op: 'intdiv', args: [{ op: 'add', args: [{ fact: 'minutes' }, 59] }, 60] }] },
  },
});

describe('relocated server: catalogue and protocol', () => {
  test('lists every tool with schemas and read-only annotations', async () => {
    const { result } = await client.listTools();
    const names = result.tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      'check_disputed_promise', 'check_promises', 'check_team_edits', 'compare_calculations', 'compare_reimbursements',
      'consult', 'consult_policy', 'decide', 'evaluate_calculation', 'explain', 'list_books', 'list_policies', 'preview_amendment',
      'preview_change', 'quote_reimbursement', 'replay_receipt', 'review_calculation', 'teach_exception',
    ]);
    for (const t of result.tools) {
      assert.equal(t.inputSchema.type, 'object', t.name);
      assert.equal(t.inputSchema.additionalProperties, false, t.name);
      assert.equal(t.outputSchema.type, 'object', t.name);
      assert.deepEqual(
        [t.annotations.readOnlyHint, t.annotations.destructiveHint, t.annotations.openWorldHint],
        [true, false, false],
        t.name,
      );
      assert.ok(t.description.length > 40);
    }
  });

  test('the original three tools still behave the same from the relocated copy', async () => {
    const r = await ok('check_disputed_promise', {});
    assert.equal(r.status, 'reversed');
    assert.deepEqual(r.winningSource, [{ id: 'S1', source: 'A shipment earns no service credit unless a listed exception applies.' }]);
    assert.deepEqual((await ok('check_promises', {})).summary, { total: 4, upheld: 3, reversed: 1, conflict: 0, undecided: 0, missingInput: 0 });
    assert.equal((await ok('check_team_edits', {})).results[1].decision, 'blocked');
  });

  test('list_policies names the fictional policies and returns one document on request', async () => {
    const all = await ok('list_policies', {});
    assert.equal(all.fictional, true);
    const byKind = (k) => all.policies.filter((p) => p.kind === k).map((p) => p.name);
    assert.ok(byKind('finite').includes('shipping') && byKind('finite').includes('refund'));
    assert.ok(byKind('calculation').includes('booking'));
    assert.deepEqual(byKind('review'), ['shipping-promise-review']);
    const shipping = all.policies.find((p) => p.name === 'shipping');
    assert.match(shipping.policy.id, /^[0-9a-f]{64}$/);
    const doc = await ok('list_policies', { kind: 'finite', name: 'shipping' });
    assert.equal(doc.document.table.name, 'shipping-credit');
    assert.equal((await ok('list_policies', { kind: 'calculation' })).policies.every((p) => p.kind === 'calculation'), true);
    const missing = await errorOf('list_policies', { name: 'nope' });
    assert.equal(missing.code, 'POLICY_NOT_FOUND');
    assert.ok(missing.details.available.finite.includes('shipping'));
    assert.equal((await errorOf('list_policies', { kind: 'bogus' })).code, 'INVALID_INPUT');
  });
});

describe('consult_policy on a user-supplied policy', () => {
  test('partial facts: one question, labelled as needing a second call, then a cited decision', async () => {
    const first = await ok('consult_policy', { policy: parking, facts: { permit: 'resident' } });
    assert.equal(first.status, 'needs-fact');
    assert.equal(first.requiresSecondCall, true);
    assert.equal(first.result.question.field, 'vehicle'); // day cannot change the outcome, so it is not asked
    assert.match(first.nextStep, /call consult_policy again/);
    assert.deepEqual(first.winningSource, []);

    const second = await ok('consult_policy', { policy: parking, facts: { permit: 'resident', vehicle: 'truck' } });
    assert.equal(second.status, 'decided');
    assert.equal(second.requiresSecondCall, false);
    assert.equal(second.result.outcome, 'fine');
    assert.equal(second.result.basis, 'known-facts'); // the known facts fire P3 directly; the unanswered day is irrelevant
    assert.deepEqual(second.winningSource, [{ id: 'P3', source: 'Restricted vehicles are fined even with a resident permit.' }]);
    const status = Object.fromEntries([...second.result.context].map((r) => [r.id, r.status]));
    assert.equal(status.P1, 'overridden');
    assert.equal(status.P4, 'draft');
  });

  test('evidence of a different policy: ids, sources and outcomes differ from the bundled exhibits', async () => {
    const mine = await ok('consult_policy', { policy: parking, facts: { vehicle: 'car', permit: 'resident', day: 'weekday' } });
    const bundled = await ok('consult_policy', { exhibit: 'shipping', facts: { service: 'standard', arrival: 'late', zone: 'local' } });
    assert.equal(mine.policy.name, 'campus-parking');
    assert.equal(mine.policy.source, 'supplied');
    assert.equal(bundled.policy.source, 'bundled-exhibit');
    assert.notEqual(mine.policy.id, bundled.policy.id);
    assert.match(mine.policy.id, /^[0-9a-f]{64}$/);
    assert.equal(mine.result.outcome, 'allowed');
    assert.deepEqual(mine.winningSource.map((s) => s.id), ['P1']);
    assert.ok(mine.winningSource.every((s) => !JSON.stringify(bundled).includes(s.source)));
    assert.equal(bundled.result.outcome, 'no_credit');
  });

  test('also accepts a { book } policy document and a finite-policy file', async () => {
    const book = JSON.parse(readFileSync(join(repoRoot, 'samples/later.policy.json'), 'utf8'));
    const r = await ok('consult_policy', { policy: JSON.stringify(book), facts: { service: 'standard', arrival: 'late', zone: 'remote' } });
    assert.equal(r.result.outcome, 'no_credit');
    assert.deepEqual(r.winningSource.map((s) => s.id), ['S1']);
    const { exportPolicyFile } = await import('../server/vendor/finite/index.mjs');
    const file = exportPolicyFile(parking);
    assert.equal((await ok('consult_policy', { policy: file, facts: { permit: 'none' } })).result.outcome, 'fine');
    const altered = structuredClone(file);
    altered.table.name = 'edited';
    assert.equal((await errorOf('consult_policy', { policy: altered })).code, 'INVALID_DOCUMENT');
  });

  test('one-input alternatives and a sealed verdict receipt', async () => {
    const facts = { vehicle: 'car', permit: 'none', day: 'weekday' };
    const r = await ok('consult_policy', { policy: parking, facts, alternatives: true, target: 'allowed', record: { by: OWNER, note: 'fixture' } });
    assert.deepEqual(r.alternatives.oneInput.map((a) => a.changes), [{ permit: 'resident' }]);
    assert.equal(r.receipt.format, 'finite-verdict/1');
    assert.equal(r.receipt.outcome, 'fine');
    const partial = await ok('consult_policy', { policy: parking, facts: { permit: 'resident' }, record: {} });
    assert.equal(partial.receipt, null);
    assert.match(partial.receiptNote, /No receipt/);
  });

  test('bad inputs return stable codes', async () => {
    assert.equal((await errorOf('consult_policy', {})).code, 'INVALID_INPUT');
    assert.equal((await errorOf('consult_policy', { exhibit: 'shipping', policy: parking })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('consult_policy', { exhibit: 'nope' })).code, 'POLICY_NOT_FOUND');
    assert.equal((await errorOf('consult_policy', { exhibit: 'shipping', facts: { colour: 'red' } })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('consult_policy', { exhibit: 'shipping', facts: { zone: 'orbit' } })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('consult_policy', { exhibit: 'shipping', surprise: 1 })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('consult_policy', { exhibit: 'shipping', target: 'x' })).code, 'INVALID_INPUT');
    const broken = structuredClone(parking);
    broken.rows[1].overrides = [{ target: 'P404', approvedBy: null }];
    const e = await errorOf('consult_policy', { policy: broken });
    assert.equal(e.code, 'INVALID_DOCUMENT');
    assert.ok(Array.isArray(e.details.diagnostics));
    assert.equal((await errorOf('consult_policy', { policy: '{nope' })).code, 'INVALID_DOCUMENT');
    assert.equal((await errorOf('consult_policy', { policy: { hello: 1 } })).code, 'INVALID_DOCUMENT');
  });

  test('bounded workloads are refused, never sampled', async () => {
    const wide = structuredClone(parking);
    wide.fields = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`f${i}`, { values: ['a', 'b'] }]));
    wide.rows = []; wide.precedents = []; wide.derived = {};
    assert.equal((await errorOf('consult_policy', { policy: wide })).code, 'LIMIT_EXCEEDED');
    const big = structuredClone(parking);
    big.fields = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`g${i}`, { values: Array.from({ length: 12 }, (_, v) => `v${v}`) }]));
    big.rows = []; big.precedents = []; big.derived = {};
    const e = await errorOf('consult_policy', { policy: big });
    assert.equal(e.code, 'LIMIT_EXCEEDED'); // 12^6 combinations exceed 50,000
    assert.equal(e.details.code, 'bound-exceeded');
    assert.equal((await errorOf('consult_policy', { exhibit: 'shipping', limit: 2 })).code, 'LIMIT_EXCEEDED');
    assert.equal((await errorOf('consult_policy', { exhibit: 'shipping', limit: 1e9 })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('consult_policy', { policy: ' '.repeat(500_001) })).code, 'LIMIT_EXCEEDED');
    const tooManyRows = structuredClone(parking);
    tooManyRows.rows = Array.from({ length: 301 }, (_, i) => row(`R${i}`, {}, { decide: 'fine' }, 'x', [], 'draft'));
    assert.equal((await errorOf('consult_policy', { policy: tooManyRows })).code, 'LIMIT_EXCEEDED');
  });
});

describe('teach, preview and replay on a user-supplied policy', () => {
  test('teach asks the owner, a second call with the answer resolves it, preview needs the owner to supply the rest', async () => {
    const first = await ok('teach_exception', { policy: fees, ...feeCases });
    assert.equal(first.status, 'ambiguous');
    assert.equal(first.requiresSecondCall, true);
    assert.ok(first.candidates.length >= 2);
    assert.match(first.question.prompt, /What outcome do you intend/);
    assert.match(first.nextStep, /Do not choose for them/);
    assert.equal(first.policy.source, 'supplied');

    // The test plays the owner: answers 'waived' for the question asked.
    const answer = { facts: first.question.facts, expected: 'waived', approvedBy: OWNER };
    const second = await ok('teach_exception', { policy: fees, ...feeCases, answers: [answer] });
    assert.ok(['resolved', 'ambiguous'].includes(second.status));
    assert.equal(second.answers[0].approvedBy, OWNER);
    assert.ok(second.eliminated.length >= 1);

    // Without every owner-supplied item the preview refuses and says what is missing.
    const teaching = { ...feeCases, answers: [answer] };
    const blocked = await ok('preview_change', { policy: fees, teaching: { ...teaching, accept: {} } });
    if (second.status === 'resolved') {
      assert.equal(blocked.ready, false);
      assert.equal(blocked.requiresSecondCall, true);
      assert.equal(blocked.blockedBy.code, 'needs-approver');
      assert.equal(blocked.applied, false);
    } else assert.equal(blocked.blockedBy.code, 'ambiguous');
  });

  test('full flow: accepted change shows the review, outcome changes and a receipt that replays', async () => {
    const answers = [];
    let session;
    for (let i = 0; i < 4; i++) {
      session = await ok('teach_exception', { policy: fees, ...feeCases, answers });
      if (session.status !== 'ambiguous') break;
      answers.push({ facts: session.question.facts, expected: session.question.options.at(-1).expected, approvedBy: OWNER });
    }
    assert.equal(session.status, 'resolved');

    const accept = { approvedBy: OWNER, source: 'Premium customers have the late fee waived in every region.' };
    let preview = await ok('preview_change', { policy: fees, teaching: { ...feeCases, answers, accept } });
    // The owner is asked for each remaining decision in turn (priority approval, stale explanations).
    for (let i = 0; i < 4 && !preview.ready; i++) {
      assert.equal(preview.requiresSecondCall, true);
      assert.equal(preview.applied, false);
      if (preview.blockedBy.code === 'needs-priority-approval') accept.approveOverrides = true;
      else if (preview.blockedBy.code === 'stale-explanations') {
        accept.staleResolutions = Object.fromEntries(preview.blockedBy.details.stale.map((s) => [s.id, { keep: true }]));
      } else assert.fail(`unexpected block ${preview.blockedBy.code}`);
      preview = await ok('preview_change', { policy: fees, teaching: { ...feeCases, answers, accept } });
    }
    assert.equal(preview.ready, true, JSON.stringify(preview.blockedBy));
    assert.equal(preview.applied, false);
    assert.equal(preview.review.accepted, true);
    assert.equal(preview.review.promisesChecked, 1);
    assert.deepEqual(preview.review.reversed, []);
    assert.ok(preview.outcomeChanges.changed >= 1);
    assert.ok(preview.outcomeChanges.examples.every((e) => e.before === 'standard_fee' && e.after === 'waived'));
    assert.equal(preview.candidate.table.rows.length, 3);
    assert.equal(fees.rows.length, 2, 'the supplied policy object is untouched');
    assert.equal(preview.selfReplay.ok, true);
    assert.match(preview.receiptNote, /cannot verify/);

    // Independent replay against the ORIGINAL policy, in a separate call.
    const replay = await ok('replay_receipt', { receipt: preview.receipt, policy: fees });
    assert.equal(replay.ok, true, replay.summary);
    assert.equal(replay.checks.find((c) => c.name === 'promises').ok, true);
    assert.match(replay.evaluators, /not a check from a separate installation/);

    // An edited record with its hash recomputed is still caught.
    const forged = structuredClone(preview.receipt);
    forged.changeSet.addRows[0].effect = { decide: 'standard_fee' };
    const { hash, ...rest } = forged;
    forged.hash = hashOf(rest);
    const caught = await ok('replay_receipt', { receipt: forged, policy: fees });
    assert.equal(caught.ok, false);
    assert.equal(caught.checks.find((c) => c.name === 'seal').ok, true, 'the recomputed hash is consistent');
    assert.notEqual(caught.checks.filter((c) => !c.ok).length, 0);

    // Replaying against a different policy fails the base-policy check.
    const other = await ok('replay_receipt', { receipt: preview.receipt, policy: parking });
    assert.equal(other.ok, false);
    assert.equal(other.checks.find((c) => c.name === 'base-policy').ok, false);
  });

  test('a change set that reverses a saved promise is reported with the clause, not applied', async () => {
    const r = await ok('preview_change', {
      policy: fees,
      changeSet: { addRows: [{ id: 'F2', when: { tier: 'premium' }, effect: { decide: 'standard_fee' }, source: 'Premium customers pay the standard fee.', overrides: ['F1'], status: 'approved' }] },
    });
    assert.equal(r.kind, 'change-set');
    assert.equal(r.applied, false);
    assert.equal(r.review.accepted, false);
    assert.equal(r.review.reversed[0].id, 'premium-home');
    assert.equal(r.review.reversed[0].expected, 'waived');
    assert.equal(r.review.reversed[0].actual, 'standard_fee');
    assert.deepEqual(r.review.reversed[0].deciding.map((d) => d.id), ['F2']);
    assert.ok(r.outcomeChanges.changed >= 1);
  });

  test('verdict receipts replay, and an edited outcome with a recomputed hash is caught', async () => {
    const facts = { vehicle: 'truck', permit: 'resident', day: 'weekday' };
    const { receipt } = await ok('consult_policy', { policy: parking, facts, record: { by: OWNER } });
    assert.equal(receipt.outcome, 'fine');
    assert.equal((await ok('replay_receipt', { receipt, policy: parking })).ok, true);
    const forged = { ...receipt, outcome: 'allowed' };
    delete forged.hash;
    forged.hash = hashOf(forged);
    const r = await ok('replay_receipt', { receipt: JSON.stringify(forged), policy: parking });
    assert.equal(r.ok, false);
    assert.equal(r.checks.find((c) => c.name === 'outcome').ok, false);
  });

  test('case files: intact ones continue, edited ones are refused', async () => {
    const { createCaseFile } = await import('../server/vendor/finite/index.mjs');
    const caseFile = createCaseFile(parking, { permit: 'resident' }, { note: 'unfinished' });
    const r = await ok('replay_receipt', { receipt: caseFile, policy: parking });
    assert.equal(r.ok, true);
    assert.equal(r.requiresSecondCall, true);
    assert.equal(r.next.question.field, 'vehicle');
    const edited = { ...caseFile, answers: { permit: 'none' } };
    assert.equal((await ok('replay_receipt', { receipt: edited, policy: parking })).ok, false);
  });

  test('input errors and bounds', async () => {
    assert.equal((await errorOf('teach_exception', { policy: fees })).code, 'INVALID_INPUT'); // no cases and no exhibit scenario
    assert.equal((await errorOf('teach_exception', { policy: fees, ...feeCases, answers: [{ facts: {}, expected: 'waived' }] })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('teach_exception', { policy: fees, ...feeCases, answers: [{ facts: { tier: 'basic', region: 'abroad' }, expected: 'waived', approvedBy: '' }] })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('teach_exception', { policy: fees, repair: { facts: { tier: 'gold', region: 'home' }, expected: 'waived' }, protect: feeCases.protect })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('teach_exception', { policy: fees, ...feeCases, limit: 5000 })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('teach_exception', { policy: fees, ...feeCases, answers: Array.from({ length: 21 }, () => ({ facts: feeCases.repair.facts, expected: 'waived', approvedBy: 'x' })) })).code, 'INVALID_INPUT');
    const wide = structuredClone(fees);
    wide.fields = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`f${i}`, { values: ['a', 'b'] }]));
    wide.rows = []; wide.precedents = [];
    assert.equal((await errorOf('teach_exception', { policy: wide, repair: { facts: {}, expected: 'waived' }, protect: { facts: {}, expected: 'waived' } })).code, 'LIMIT_EXCEEDED');
    assert.equal((await errorOf('preview_change', { policy: fees })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('preview_change', { policy: fees, changeSet: {}, teaching: {} })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('preview_change', { policy: fees, changeSet: { addRows: [{ id: 'F0', effect: { decide: 'waived' }, source: 'dup' }] } })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('preview_change', { policy: fees, changeSet: { addRows: Array.from({ length: 51 }, (_, i) => ({ id: `X${i}`, effect: { decide: 'waived' }, source: 's' })) } })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('replay_receipt', { policy: fees })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('replay_receipt', { receipt: { format: 'other/1' }, policy: fees })).code, 'INVALID_DOCUMENT');
  });
});

describe('calculations on user-authored policies', () => {
  test('run returns the result, deciding clauses, skipped-branch references and exact steps', async () => {
    const r = await ok('evaluate_calculation', { policy: parkingCalc('5.00 USD'), facts: { minutes: 90, resident: false } });
    assert.equal(r.policy.source, 'supplied');
    assert.equal(r.result.display, '5.00 USD');
    assert.deepEqual(r.result.deciding.map((c) => c.id), ['hourly']);
    assert.deepEqual(r.result.references.map((c) => c.id), ['resident-flat']);
    assert.ok(r.result.arithmetic.length > 0);
    const bundled = await ok('evaluate_calculation', { example: 'booking', facts: { price: '30.00 USD', hoursBooked: '3 h', hoursUnused: '2 h', community: false } });
    assert.equal(bundled.result.display, '20.00 USD');
    assert.equal(bundled.policy.bundledName, 'booking');
  });

  test('prove is bounded to declared domains and labelled; counterexamples find the completions', async () => {
    const p = await ok('evaluate_calculation', { policy: parkingCalc('5.00 USD'), mode: 'prove', facts: { resident: false } });
    assert.equal(p.result.status, 'depends');
    assert.equal(p.result.scope.kind, 'bounded-completions');
    assert.match(p.scopeNote, /declared domains/);
    const c = await ok('evaluate_calculation', { policy: parkingCalc('5.00 USD'), mode: 'counterexamples', facts: { resident: false }, expect: '5.00 USD' });
    assert.equal(c.result.complete, true);
    assert.ok(c.result.found.every((f) => f.outcome !== '5.00 USD'));
    assert.ok((await ok('evaluate_calculation', { policy: parkingCalc('5.00 USD'), mode: 'describe' })).policy.facts.some((f) => f.name === 'minutes'));
  });

  test('compare flags a broken protected case and an unchanged one, citing reached clauses', async () => {
    const r = await ok('compare_calculations', {
      before: { policy: parkingCalc('5.00 USD') },
      after: { policy: parkingCalc('4.00 USD') },
      cases: [
        { id: 'resident-short', facts: { minutes: 30, resident: true }, protected: true, expected: '5.00 USD' },
        { id: 'visitor', facts: { minutes: 90, resident: false }, protected: true },
        { id: 'resident-long', facts: { minutes: 200, resident: true } },
      ],
    });
    assert.equal(r.summary.verdict, 'protected-case-broken');
    assert.deepEqual(r.summary.protectedBroken, ['resident-short']);
    assert.equal(r.summary.changed, 2);
    const [short, visitor] = r.cases;
    assert.equal(short.before.display, '5.00 USD');
    assert.equal(short.after.display, '4.00 USD');
    assert.deepEqual(short.reachedClauses.after, ['resident-flat']);
    assert.equal(short.after.deciding[0].text, 'Residents pay a flat 4.00 USD.');
    assert.equal(visitor.expectedFrom, 'before-policy');
    assert.deepEqual(visitor.protectedHolds, { before: true, after: true });
    assert.match(r.note, /do not edit the expectation/);

    const same = await ok('compare_calculations', { before: { policy: parkingCalc('5.00 USD') }, after: { policy: parkingCalc('5.00 USD') }, cases: [{ facts: { minutes: 30, resident: true }, protected: true }] });
    assert.equal(same.summary.verdict, 'protected-cases-hold');
    assert.equal((await ok('compare_calculations', { before: { example: 'booking' }, after: { example: 'booking' }, cases: [{ facts: { price: '1.00 USD', hoursBooked: '1 h', hoursUnused: '0 h', community: false } }] })).summary.verdict, 'no-protected-cases');
  });

  test('a case that errors is reported inline; bad policies and facts return stable codes', async () => {
    const r = await ok('compare_calculations', {
      before: { example: 'booking' }, after: { example: 'booking' },
      cases: [{ id: 'zero', facts: { price: '30.00 USD', hoursBooked: '0 h', hoursUnused: '0 h', community: false }, protected: true, expected: '0.00 USD' }],
    });
    assert.equal(r.cases[0].before.status, 'error');
    assert.equal(r.cases[0].before.error.code, 'DIVIDE_BY_ZERO');
    assert.equal(r.summary.errors, 1);
    assert.equal(r.summary.verdict, 'protected-case-broken');

    assert.equal((await errorOf('evaluate_calculation', { example: 'booking', facts: {} })).details.code, 'MISSING_FACT');
    assert.equal((await errorOf('evaluate_calculation', { example: 'booking', facts: {} })).code, 'INVALID_INPUT');
    const zero = await errorOf('evaluate_calculation', { example: 'booking', facts: { price: '30.00 USD', hoursBooked: '0 h', hoursUnused: '1 h', community: false } });
    assert.equal(zero.code, 'CALCULATION_ERROR');
    assert.equal(zero.details.code, 'DIVIDE_BY_ZERO');
    assert.equal((await errorOf('evaluate_calculation', { policy: { schema: 'calc-policy/1', name: 'x' } })).code, 'INVALID_DOCUMENT');
    assert.equal((await errorOf('evaluate_calculation', { policy: '{nope' })).code, 'INVALID_DOCUMENT');
    assert.equal((await errorOf('evaluate_calculation', { example: 'booking', policy: {} })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('evaluate_calculation', { example: 'nope' })).code, 'POLICY_NOT_FOUND');
    assert.equal((await errorOf('evaluate_calculation', { example: 'booking', mode: 'counterexamples' })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('evaluate_calculation', { example: 'booking', expect: 'x' })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('compare_calculations', { before: { example: 'booking' }, after: { example: 'booking' }, cases: [] })).code, 'INVALID_INPUT');
  });

  test('bounds: nesting depth, case count, duplicate ids', async () => {
    let deep = { fact: 'minutes' };
    for (let i = 0; i < 60; i++) deep = { op: 'add', args: [deep, 1] };
    const bomb = { ...parkingCalc('5.00 USD'), result: deep };
    assert.equal((await errorOf('evaluate_calculation', { policy: bomb, mode: 'describe' })).code, 'LIMIT_EXCEEDED');
    const cases = Array.from({ length: 101 }, (_, i) => ({ id: `c${i}`, facts: { minutes: 1, resident: true } }));
    assert.equal((await errorOf('compare_calculations', { before: { policy: parkingCalc('5.00 USD') }, after: { policy: parkingCalc('5.00 USD') }, cases })).code, 'INVALID_INPUT');
    const dup = [{ id: 'a', facts: { minutes: 1, resident: true } }, { id: 'a', facts: { minutes: 1, resident: true } }];
    assert.equal((await errorOf('compare_calculations', { before: { policy: parkingCalc('5.00 USD') }, after: { policy: parkingCalc('5.00 USD') }, cases: dup })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('evaluate_calculation', { policy: parkingCalc('5.00 USD'), mode: 'prove', limit: 10 ** 6 })).code, 'INVALID_INPUT');
  });
});

describe('agreement with the repository APIs and read-only behaviour', () => {
  test('consult and calculation results equal the repository libraries called directly', { skip: !inRepo && 'not in the source repository' }, async () => {
    const finite = await import(pathToFileURL(join(repoRoot, 'finite/index.mjs')).href);
    const calc = await import(pathToFileURL(join(repoRoot, 'calculations/src/index.js')).href);
    const facts = { vehicle: 'truck', permit: 'resident' };
    const served = await ok('consult_policy', { policy: parking, facts });
    assert.deepEqual(served.result, finite.interview(parking, facts));
    assert.equal(served.policy.id, finite.policyId(parking));
    const cf = { minutes: 90, resident: false };
    const direct = calc.prepare(parkingCalc('5.00 USD')).run(cf);
    assert.deepEqual((await ok('evaluate_calculation', { policy: parkingCalc('5.00 USD'), facts: cf })).result, direct);
    const bookingDoc = JSON.parse(readFileSync(join(repoRoot, 'calculations/examples/booking.json'), 'utf8'));
    const bf = { price: '30.00 USD', hoursBooked: '3 h', hoursUnused: '2 h', community: true };
    assert.deepEqual((await ok('evaluate_calculation', { example: 'booking', facts: bf })).result, calc.prepare(bookingDoc).run(bf));
  });

  test('the bundle is current, self-verifies and the server never wrote anything', async () => {
    if (inRepo) execFileSync(process.execPath, [join(pluginRoot, 'scripts/build.mjs'), '--check'], { encoding: 'utf8' });
    const self = JSON.parse(execFileSync(process.execPath, [join(copy, 'server/index.mjs'), '--self-check'], { cwd: tmp, encoding: 'utf8' }));
    assert.equal(self.ok, true);
    assert.ok(Object.keys(self.files).some((f) => f.startsWith('vendor/finite/')));
    assert.ok(Object.keys(self.files).some((f) => f.startsWith('vendor/calculations/')));
    assert.equal(listing(), listingBefore);
    assert.ok(client.stdoutLines.every((l) => JSON.parse(l).jsonrpc === '2.0'));
  });

  test('vendored code imports only files inside the bundle', () => {
    const vendor = join(pluginRoot, 'server/vendor');
    for (const file of readdirSync(vendor, { recursive: true }).filter((f) => /\.(mjs|js)$/.test(f))) {
      const text = readFileSync(join(vendor, file), 'utf8');
      for (const m of text.matchAll(/^\s*(?:import|export)\s[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/gm)) {
        if (m[1].startsWith('node:')) continue; // Node built-ins belong to the runtime
        assert.ok(m[1].startsWith('.'), `${file} imports ${m[1]}`);
        assert.ok(existsSync(resolve(dirname(join(vendor, file)), m[1])), `${file} imports missing ${m[1]}`);
        assert.ok(resolve(dirname(join(vendor, file)), m[1]).startsWith(vendor), `${file} escapes the bundle via ${m[1]}`);
      }
    }
  });
});
