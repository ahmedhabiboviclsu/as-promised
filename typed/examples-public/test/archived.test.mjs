// Archived editions of the seven public examples: exact digests (recomputed with node:crypto, never read from a file),
// the shared evaluator, and the shared replay-compat codec reopening known and newly seeded case codes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadArchivedPublicExample, ARCHIVED_PUBLIC_EXAMPLE_NAMES, ARCHIVED_POLICY_NAMES } from '../archived.mjs';
import { loadPublicExample, PUBLIC_EXAMPLE_NAMES } from '../index.mjs';
import { compilePublicTyped } from '../../public-runtime.mjs';
import { reviewPublicTypedDetailed } from '../../public-review.mjs';
import * as C from '../../../web/public/js/features/replay-compat-codec.mjs';
import { evaluateCase } from '../../../replay-compat/src/evaluate.mjs';

const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const digest = (policy) => sha(JSON.stringify(policy));

// Owner-supplied SHA-256 of each archived policy's compact UTF-8 document.
const ENERGY = '85728c310f0f9f5d56eba0384a943a7fa401084c47fe3ebd0b34183e335403c1';
const FREIGHT = 'bef04df84eb64090c4b350f7375728f5043fd5cfa72cd3abe068276cfbf0a7bb';
const DIGESTS = {
  library: {
    before: '6918ea4020f5eb2351a315db376aded724d41cb5730a2d60632d2b438edbee6f',
    after: 'f61bc852d0b6a13932bd1685055697e53dec2c30c08ead374bb82f9d9bb404b0',
    broad: 'd22c0c93df94a7b0047391dc198a88ad441da9b772c583ccf0d3c69c95c011dc',
  },
  reimbursement: {
    before: 'ceeab30f5cd1062b34b729db2f77ad695246e3f8c19a9d028c1b7cca202423dd',
    after: '8d31ed5e0e0154a4c7cd6383f2c77c9b95c6295f5cb83ec66ce1494042a57f06',
  },
  invoice: {
    before: 'b234d88e67303db0ed19e8022d0e9c23328c08572e21609f92b0bf04f668323e',
    after: 'd2ab1d0f1a382fda6049299a11c81c8608f03c6e5c1844b72d0e16810636c282',
  },
  rounding: {
    before: 'abe5fa67442f052d67d8204211ca44262f2eef16e6ce0d4b898cb8050962125b',
    after: 'cd1abf95f6abf82c708d6abb6ac51c3a7305b70a38b31391260baf86b553918c',
  },
  calendar: {
    before: 'dc973d7a0b9e49b986ae4721d5a70bb3d5cb7592eac8e274d6669821e9e7c174',
    after: '47e56e419842da1c54c7ecefcb0c3797407921a91882967b8cdb5c4f8de2aefd',
  },
  energy: { before: ENERGY, after: ENERGY },
  freight: { before: FREIGHT, after: FREIGHT },
};
const ALL = Object.entries(DIGESTS).flatMap(([name, v]) => Object.entries(v).map(([section, want]) => ({ name, section, want })));

test('there are exactly 15 archived policies over the 7 public examples', () => {
  assert.deepEqual(ARCHIVED_PUBLIC_EXAMPLE_NAMES, PUBLIC_EXAMPLE_NAMES);
  assert.equal(ALL.length, 15);
  assert.deepEqual(ARCHIVED_POLICY_NAMES, {
    library: 'library-lending', reimbursement: 'travel-reimbursement', invoice: 'invoice-payment', rounding: 'travel-reimbursement',
    calendar: 'permit-deadlines', energy: 'electricity-tariff', freight: 'freight-tariff',
  });
});

for (const { name, section, want } of ALL) {
  test(`${name}/${section}: compact document hashes to the owner's SHA-256`, () => {
    const policy = loadArchivedPublicExample(name, section);
    assert.equal(digest(policy), want);
    assert.equal(policy.name, ARCHIVED_POLICY_NAMES[name]);
    assert.equal(policy.format, 'loom-typed-1');
    assert.ok(!('primaryGoal' in policy), 'native default primaryGoal is omitted on the wire');
    const keys = Object.keys(policy);
    assert.deepEqual(keys, name === 'calendar'
      ? ['format', 'name', 'inputs', 'calendars', 'steps', 'outputs', 'precedents']
      : ['format', 'name', 'inputs', 'steps', 'outputs', 'precedents']);
  });
}

test('the digest test recomputes: any edit of wording, domain or order changes it', () => {
  const policy = loadArchivedPublicExample('library', 'before');
  const edited = structuredClone(policy);
  edited.steps[1].source = edited.steps[1].source.replace('1.50', '1.5');
  assert.notEqual(digest(edited), DIGESTS.library.before);
  const widened = structuredClone(policy);
  widened.inputs.due = { type: 'date', min: '2026-04-01', max: '2026-04-01' };
  assert.notEqual(digest(widened), DIGESTS.library.before);
  const reordered = structuredClone(policy);
  reordered.steps[0] = { id: 'L1', expr: reordered.steps[0].expr, source: reordered.steps[0].source };
  assert.notEqual(digest(reordered), DIGESTS.library.before);
  assert.equal(digest(structuredClone(policy)), DIGESTS.library.before);
});

test('serialization details the owner fixed', () => {
  const lib = loadArchivedPublicExample('library', 'before');
  assert.deepEqual(lib.inputs.due, { type: 'date', values: ['2026-04-01'] });
  assert.deepEqual(lib.inputs.returned, { type: 'date', values: ['2026-04-01', '2026-04-02', '2026-04-03', '2026-04-04'] });
  assert.deepEqual(Object.keys(loadArchivedPublicExample('invoice', 'before').inputs.lines.items.amount), ['type', 'currency', 'min', 'max']);
  assert.equal(loadArchivedPublicExample('invoice', 'before').inputs.lines.items.amount.max, 1000000);
  assert.deepEqual(loadArchivedPublicExample('calendar', 'before').inputs.filed.values, ['2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25']);
  for (const n of ['reimbursement', 'rounding']) {
    const w8 = loadArchivedPublicExample(n, 'before').steps.find((s) => s.id === 'W8').expr;
    assert.deepEqual(w8.args[0], { money: 0, currency: 'USD' });
    assert.deepEqual(w8.args[1].op, 'sub');
  }
  for (const n of ['energy', 'freight']) {
    for (const spec of Object.values(loadArchivedPublicExample(n, 'before').inputs)) assert.deepEqual(Object.keys(spec), ['type', 'dimension', 'unit', 'scale', 'min']);
    const tier = loadArchivedPublicExample(n, 'before').steps.at(-1).expr;
    assert.deepEqual(Object.keys(tier), ['op', 'arg', 'basis', 'currency', 'tiers', 'rounding']);
  }
  const cal = loadArchivedPublicExample('calendar', 'after').calendars;
  assert.deepEqual(cal.north.holidays, ['2026-12-25']);
  assert.deepEqual(cal.south.holidays, []);
});

test('precedents hold only the stated assertions; variants inherit from before unless they list their own', () => {
  const ids = (n, v) => loadArchivedPublicExample(n, v).precedents.map((p) => p.id);
  assert.deepEqual(ids('library', 'before'), ['equipment-two-days']);
  assert.deepEqual(ids('library', 'after'), ['equipment-two-days', 'book-two-days']);
  assert.deepEqual(ids('library', 'broad'), ['equipment-two-days']);
  assert.deepEqual(loadArchivedPublicExample('library', 'before').precedents[0], {
    id: 'equipment-two-days', facts: { kind: 'equipment', due: '2026-04-01', returned: '2026-04-03' }, expected: { feeCents: 300 }, deciding: { feeCents: 'L3' },
  });
  assert.deepEqual(ids('reimbursement', 'after'), ['on-time-voucher']);
  assert.deepEqual(ids('invoice', 'after'), ['empty-invoice']);
  assert.deepEqual(ids('rounding', 'after'), ['on-time-voucher']);
  assert.deepEqual(ids('calendar', 'after'), ['southern-office']);
  assert.deepEqual(ids('energy', 'after'), ['no-use', 'first-boundary', 'second-boundary', 'three-bands', 'half-cent-even']);
  assert.deepEqual(ids('freight', 'after'), ['zero', 'threshold', 'one-gram-over', 'partial-kilo']);
});

// ---- the shared evaluator --------------------------------------------------------------------------------------------

for (const { name, section } of ALL) {
  test(`${name}/${section}: compiles in the shared evaluator and every protected example passes`, () => {
    const policy = loadArchivedPublicExample(name, section);
    const rt = compilePublicTyped(policy);
    const broken = name === 'library' && section === 'broad';
    for (const p of policy.precedents) {
      const r = rt.evaluate(p.facts);
      if (broken) { assert.equal(r.outputs.feeCents, 0, 'the broad edition gives equipment free days'); continue; }
      for (const [k, v] of Object.entries(p.expected)) assert.deepEqual(r.outputs[k], v, `${p.id}.${k}`);
      for (const [k, v] of Object.entries(p.deciding ?? {})) assert.equal(r.deciding[k], v, `${p.id} deciding ${k}`);
    }
    const sample = loadArchivedPublicExample(name, 'facts');
    assert.ok(Object.keys(rt.evaluate(sample).outputs).length > 0);
  });
}

test('archived library after and broad are reviewed against archived before by the shared review: after passes, broad breaks the equipment promise', () => {
  const before = loadArchivedPublicExample('library', 'before');
  const profile = loadPublicExample('library', 'profile'); // the owner's named cases; the archived before still decides them the same way
  const after = reviewPublicTypedDetailed(before, loadArchivedPublicExample('library', 'after'), profile);
  const broad = reviewPublicTypedDetailed(before, loadArchivedPublicExample('library', 'broad'), profile);
  assert.equal(after.report.passed, true);
  assert.equal(broad.report.passed, false);
  assert.ok(JSON.stringify(broad.report).includes('equipment-two-days'));
});

test('the archived exhibits keep native choices separate: native policies are unchanged', () => {
  const native = loadPublicExample('library', 'before');
  const archived = loadArchivedPublicExample('library', 'before');
  assert.equal(native.name, 'library-lending');
  assert.equal(native.primaryGoal, 'feeCents');
  assert.notEqual(digest(native), digest(archived));
  assert.deepEqual(native.inputs.due, { type: 'date', min: '2026-04-01', max: '2026-04-01' });
  assert.equal(native.steps[0].source, 'Count the whole days a loan is returned after its due date. A return on or before the due date is zero days late.');
  const a = loadArchivedPublicExample('library', 'before');
  a.steps[0].source = 'mutated';
  assert.equal(loadArchivedPublicExample('library', 'before').steps[0].source, 'Count overdue calendar days, with zero days charged for early returns.');
  assert.equal(loadPublicExample('library', 'before').steps[0].source.startsWith('Count the whole days'), true);
});

test('errors: unknown example, unknown section, broad where there is none; title/description/facts come from the native registry', () => {
  assert.throws(() => loadArchivedPublicExample('nope', 'before'), { code: 'UNKNOWN_EXAMPLE' });
  assert.throws(() => loadArchivedPublicExample('library', 'nope'), { code: 'UNKNOWN_SECTION' });
  assert.equal(loadArchivedPublicExample('library', 'profile').mode, 'exhaustive');
  assert.throws(() => loadArchivedPublicExample('invoice', 'broad'), { code: 'NO_SUCH_SECTION' });
  assert.throws(() => loadArchivedPublicExample('constructor', 'before'), { code: 'UNKNOWN_EXAMPLE' });
  assert.equal(loadArchivedPublicExample('freight', 'title'), loadPublicExample('freight', 'title'));
  assert.deepEqual(loadArchivedPublicExample('freight', 'facts'), loadPublicExample('freight', 'facts'));
  const whole = loadArchivedPublicExample('library');
  assert.deepEqual(Object.keys(whole), ['name', 'archivedName', 'before', 'after', 'broad']);
  assert.equal(digest(whole.broad), DIGESTS.library.broad);
  assert.equal('broad' in loadArchivedPublicExample('energy'), false);
});

// ---- the shared codec ------------------------------------------------------------------------------------------------

/** Literal reference construction from the written case-reference format, with node:crypto only. */
const b64 = (buf) => Buffer.from(buf).toString('base64url');
function literalReference(policy, payload) {
  const tag = createHash('sha256').update(`loom-case-reference/1 ${sha(JSON.stringify(policy))} ${b64(payload)}`, 'utf8').digest().subarray(0, 16);
  return b64(Buffer.concat([tag, Buffer.from(payload)]));
}

test('known receiver codes: library and calendar codes built from the written format reopen against the archived policies', () => {
  // library: goal feeCents = sorted index 1 -> 0x11 0x01; kind equipment digit 2 (radix 3), due digit 1 (radix 2),
  // returned 04-03 digit 3 (radix 5): mask = 2 + 1*3 + 3*6 = 23. All values are categorical, so no value bytes follow.
  const facts = { kind: 'equipment', due: '2026-04-01', returned: '2026-04-03' };
  for (const section of ['before', 'after', 'broad']) {
    const lib = loadArchivedPublicExample('library', section);
    const code = literalReference(lib, [0x11, 0x01, 23]);
    assert.equal(code.length, 26);
    const back = C.rcDecodeCase('typed-v1', lib, code);
    assert.deepEqual([back.goal, back.facts], ['feeCents', facts]);
    assert.equal(C.rcEncodeCase('typed-v1', lib, { facts, goal: 'feeCents' }), code);
    const r = evaluateCase('typed-v1', lib, back);
    assert.equal(r.status, 'evaluated');
    assert.equal(r.result.outputs.feeCents, section === 'broad' ? 0 : 300);
  }
  // calendar: goal dueOn = index 0 -> 0x11 0x00; office south digit 2 (radix 3), filed 12-23 digit 2 (radix 5): mask 2 + 2*3 = 8.
  for (const section of ['before', 'after']) {
    const cal = loadArchivedPublicExample('calendar', section);
    const code = literalReference(cal, [0x11, 0x00, 8]);
    const back = C.rcDecodeCase('typed-v1', cal, code);
    assert.deepEqual([back.goal, back.facts], ['dueOn', { office: 'south', filed: '2026-12-23' }]);
    assert.equal(evaluateCase('typed-v1', cal, back).result.outputs.dueOn, '2026-12-25');
  }
});

// Deterministic seed: a 32-bit LCG, so "newly seeded" cases are reproducible.
function seeded(seed) { let s = seed >>> 0; return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32; }
const dayNumber = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86400000;
const dayText = (n) => new Date(n * 86400000).toISOString().slice(0, 10);

function randomValue(spec, rnd) {
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  if (spec.type === 'enum') return pick(spec.values);
  if (spec.values) return pick(spec.values);
  if (spec.type === 'date') return dayText(dayNumber(spec.min) + Math.floor(rnd() * (dayNumber(spec.max) - dayNumber(spec.min) + 1)));
  if (spec.type === 'list') {
    const n = Math.floor(rnd() * 5);
    return Array.from({ length: n }, () => Object.fromEntries(Object.entries(spec.items).map(([k, s]) => [k, randomValue(s, rnd)])));
  }
  const lo = spec.min ?? 0;
  const hi = Math.min(spec.max ?? lo + 500000, lo + 500000);
  return lo + Math.floor(rnd() * (hi - lo + 1));
}

test('newly seeded receiver codes: every archived policy encodes and reopens random partial facts and goals, and evaluates', () => {
  const rnd = seeded(20260401);
  let opened = 0;
  for (const { name, section } of ALL) {
    const policy = loadArchivedPublicExample(name, section);
    const inputs = Object.entries(policy.inputs);
    const outputs = Object.keys(policy.outputs);
    for (let i = 0; i < 12; i++) {
      const facts = Object.fromEntries(inputs.filter(() => rnd() < 0.7).map(([k, s]) => [k, randomValue(s, rnd)]));
      const goal = rnd() < 0.2 ? null : outputs[Math.floor(rnd() * outputs.length)];
      const code = C.rcEncodeCase('typed-v1', policy, { facts, goal });
      const back = C.rcDecodeCase('typed-v1', policy, code);
      assert.deepEqual({ goal: back.goal, facts: back.facts }, { goal, facts }, `${name}/${section} #${i}`);
      assert.notEqual(evaluateCase('typed-v1', policy, back).status, undefined);
      opened++;
    }
    // a complete case evaluates to the shared evaluator's answer
    const full = Object.fromEntries(inputs.map(([k, s]) => [k, randomValue(s, rnd)]));
    // a lower energy reading is BAD_QUANTITY by design, so the seeded full case orders the readings
    if (name === 'energy' && full.currentReading < full.previousReading) [full.previousReading, full.currentReading] = [full.currentReading, full.previousReading];
    const back = C.rcDecodeCase('typed-v1', policy, C.rcEncodeCase('typed-v1', policy, { facts: full, goal: outputs[0] }));
    assert.deepEqual(back.facts, full);
    const r = evaluateCase('typed-v1', policy, back);
    assert.equal(r.status, 'evaluated', `${name}/${section}: ${JSON.stringify(r).slice(0, 200)}`);
    const want = compilePublicTyped(policy).evaluate(full).outputs;
    assert.deepEqual(r.result.outputs, { [outputs[0]]: want[outputs[0]] }, 'a goal limits the outputs to that goal');
  }
  assert.equal(opened, 15 * 12);
});

test('the hash check is not weakened: another variant, the native policy or any wording edit refuses an archived code', () => {
  for (const { name, section } of ALL) {
    const policy = loadArchivedPublicExample(name, section);
    const facts = loadArchivedPublicExample(name, 'facts');
    const code = C.rcEncodeCase('typed-v1', policy, { facts, goal: Object.keys(policy.outputs)[0] });
    assert.deepEqual(C.rcDecodeCase('typed-v1', policy, code).facts, facts);
    const refuse = (other, label) => assert.throws(() => C.rcDecodeCase('typed-v1', other, code), (e) => e.code === 'tag-mismatch', `${name}/${section} ${label}`);
    refuse(loadPublicExample(name, section), 'native edition');
    const edited = structuredClone(policy);
    edited.steps[0].source += ' ';
    refuse(edited, 'edited wording');
    const renamed = structuredClone(policy);
    renamed.name = `${policy.name}-x`;
    refuse(renamed, 'renamed');
    const flipped = code.slice(0, -1) + (code.endsWith('A') ? 'B' : 'A');
    assert.throws(() => C.rcDecodeCase('typed-v1', policy, flipped));
  }
  // a variant with different text is a different policy: library before/after/broad codes are not interchangeable
  const [b, a, br] = ['before', 'after', 'broad'].map((s) => loadArchivedPublicExample('library', s));
  const code = C.rcEncodeCase('typed-v1', b, { facts: { kind: 'book' }, goal: 'feeCents' });
  for (const other of [a, br]) assert.throws(() => C.rcDecodeCase('typed-v1', other, code), { code: 'tag-mismatch' });
});
