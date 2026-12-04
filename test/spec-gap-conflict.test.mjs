// Task 1.5 (as-promised spec): the fields that separate reversed, conflict,
// undecided and missing-input, observed only through the public CLI.
// Requirements 4.3-4.9 (and the draft-inert part of 6.1-6.3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(root, 'bin', 'promise-audit.mjs');
const readSample = (name) => JSON.parse(readFileSync(join(root, 'samples', name), 'utf8'));
const clone = (v) => structuredClone(v);

const tmp = mkdtempSync(join(tmpdir(), 'spec-gap-'));
let n = 0;
process.on('exit', () => rmSync(tmp, { recursive: true, force: true }));

// Run the public CLI on in-memory documents written to temp files.
function run(previous, later) {
  const p = join(tmp, `previous-${++n}.json`);
  const l = join(tmp, `later-${n}.json`);
  writeFileSync(p, JSON.stringify(previous));
  writeFileSync(l, JSON.stringify(later));
  const r = spawnSync(process.execPath, [cli, p, l], { encoding: 'utf8' });
  assert.equal(r.status, 0, `CLI exit code (stderr: ${r.stderr})`);
  assert.equal(r.stderr, '');
  const report = JSON.parse(r.stdout);
  return Object.fromEntries(report.cases.map((c) => [c.id, c]));
}

const previous = () => clone(readSample('previous.review.json'));
const later = () => clone(readSample('later.policy.json'));
const ruleOf = (doc, id) => doc.book.rules.find((r) => r.id === id);
const S1_SOURCE = 'A shipment earns no service credit unless a listed exception applies.';

test('sample: scope-1 is reversed and cites S1 with its exact source sentence', () => {
  const laterDoc = later();
  const rows = run(previous(), laterDoc);
  const r = rows['scope-1'];
  assert.equal(r.status, 'reversed');
  assert.equal(r.expected, 'service_credit');
  assert.equal(r.actual, 'no_credit');
  assert.deepEqual(r.deciding, [{ id: 'S1', source: S1_SOURCE }]);
  assert.equal(r.deciding[0].source, ruleOf(laterDoc, 'S1').source);
  assert.deepEqual(r.missing, []);
});

test('sample: upheld rows cite the later rule source exactly', () => {
  const laterDoc = later();
  const rows = run(previous(), laterDoc);
  for (const [id, ruleId] of [
    ['repair', 'RegionalCredit'],
    ['late-priority-remote', 'S2'],
    ['on-time-standard-local', 'S1'],
  ]) {
    const r = rows[id];
    assert.equal(r.status, 'upheld', id);
    assert.equal(r.actual, r.expected, id);
    assert.deepEqual(r.deciding, [{ id: ruleId, source: ruleOf(laterDoc, ruleId).source }], id);
    assert.deepEqual(r.missing, [], id);
  }
});

test('undecided (coverage gap): no S1 default, so no terminal decision applies', () => {
  const doc = later();
  doc.book.rules = doc.book.rules.filter((r) => r.id !== 'S1');
  for (const r of doc.book.rules) r.overrides = [];
  const rows = run(previous(), doc);
  // standard/late/remote and standard/on_time/local match no rule.
  for (const id of ['scope-1', 'on-time-standard-local']) {
    assert.equal(rows[id].status, 'undecided', id);
    assert.equal(rows[id].actual, null, id);
    assert.deepEqual(rows[id].deciding, [], id);
    assert.deepEqual(rows[id].missing, [], id);
  }
  // Rows that still match an approved rule are unaffected.
  assert.equal(rows['repair'].status, 'upheld');
  assert.equal(rows['late-priority-remote'].status, 'upheld');
});

test('undecided and draft-inert: a draft S1 cannot decide, and its matching row is undecided', () => {
  const doc = later();
  ruleOf(doc, 'S1').status = 'draft';
  const rows = run(previous(), doc);
  for (const id of ['scope-1', 'on-time-standard-local']) {
    assert.equal(rows[id].status, 'undecided', id);
    assert.equal(rows[id].actual, null, id);
    assert.deepEqual(rows[id].deciding, [], id);
    assert.deepEqual(rows[id].missing, [], id);
  }
});

test('draft-inert: a draft rule that matches everything and overrides S2 changes nothing', () => {
  const doc = later();
  doc.book.rules.push({
    id: 'DraftAll',
    source: 'Draft: every shipment gets manual review.',
    when: {},
    then: { decide: 'manual_review' },
    overrides: ['S2', 'S1', 'RegionalCredit'],
    status: 'draft',
  });
  const baseline = run(previous(), later());
  const rows = run(previous(), doc);
  assert.deepEqual(rows, baseline);
});

test('conflict: two approved winners disagree and neither overrides the other', () => {
  const doc = later();
  const c1 = {
    id: 'C1',
    source: 'Late remote shipments go to manual review.',
    when: { arrival: 'late', zone: 'remote' },
    then: { decide: 'manual_review' },
    overrides: ['S1'],
    status: 'approved',
  };
  doc.book.rules.push(c1);
  const rows = run(previous(), doc);
  // priority/late/remote: S2 (service_credit) and C1 (manual_review) both beat S1.
  const r = rows['late-priority-remote'];
  assert.equal(r.status, 'conflict');
  assert.equal(r.actual, null);
  assert.deepEqual(r.missing, []);
  assert.deepEqual(
    [...r.deciding].sort((a, b) => a.id.localeCompare(b.id)),
    [
      { id: 'C1', source: c1.source },
      { id: 'S2', source: ruleOf(doc, 'S2').source },
    ],
  );
  // standard/late/remote: only C1 beats S1, so it is a plain reversal, not a conflict.
  assert.equal(rows['scope-1'].status, 'reversed');
  assert.equal(rows['scope-1'].actual, 'manual_review');
  assert.deepEqual(rows['scope-1'].deciding, [{ id: 'C1', source: c1.source }]);
});

test('no conflict when one winner overrides the other', () => {
  const doc = later();
  doc.book.rules.push({
    id: 'C1',
    source: 'Late remote shipments go to manual review.',
    when: { arrival: 'late', zone: 'remote' },
    then: { decide: 'manual_review' },
    overrides: ['S1', 'S2'],
    status: 'approved',
  });
  const rows = run(previous(), doc);
  assert.equal(rows['late-priority-remote'].status, 'reversed');
  assert.equal(rows['late-priority-remote'].actual, 'manual_review');
  assert.deepEqual(rows['late-priority-remote'].deciding.map((d) => d.id), ['C1']);
});

test('missing-input (eager): a declared later input absent from every original case', () => {
  const doc = later();
  doc.book.inputs.tier = ['gold', 'basic'];
  doc.book.inputs.carrier = ['a', 'b'];
  // No rule even uses the new inputs; the brief requires an eager report anyway.
  const rows = run(previous(), doc);
  assert.equal(Object.keys(rows).length, 4);
  for (const r of Object.values(rows)) {
    assert.equal(r.status, 'missing-input', r.id);
    assert.equal(r.actual, null, r.id);
    assert.deepEqual(r.deciding, [], r.id);
    assert.deepEqual(r.missing, ['carrier', 'tier'], r.id);
  }
});

test('missing-input: one absent original key is listed, the others are not', () => {
  const prev = previous();
  const scope = prev.candidate.book.precedents.find((p) => p.id === 'scope-1');
  delete scope.facts.zone;
  const rows = run(prev, later());
  assert.equal(rows['scope-1'].status, 'missing-input');
  assert.equal(rows['scope-1'].actual, null);
  assert.deepEqual(rows['scope-1'].missing, ['zone']);
  assert.deepEqual(rows['scope-1'].deciding, []);
  assert.equal(rows['repair'].status, 'upheld');
});

test('out-of-domain value: observed report (status, missing, explanation)', () => {
  const prev = previous();
  const scope = prev.candidate.book.precedents.find((p) => p.id === 'scope-1');
  scope.facts.zone = 'mars';
  const rows = run(prev, later());
  const r = rows['scope-1'];
  // Observed: no distinct "incompatible" status. It is `missing-input`, the key is in
  // `missing`, and the checker adds an `explanation` string (not in Requirement 9.2's field list).
  assert.equal(r.status, 'missing-input');
  assert.equal(r.actual, null);
  assert.deepEqual(r.deciding, []);
  assert.deepEqual(r.missing, ['zone']);
  assert.equal(
    r.explanation,
    'Incompatible value: input "zone" value "mars" is not in the later domain ["local","remote"]',
  );
  assert.deepEqual(r.facts, { service: 'standard', arrival: 'late', zone: 'mars' });
  // Rows with in-domain facts are unaffected and carry no explanation.
  assert.equal(rows['repair'].status, 'upheld');
  assert.equal('explanation' in rows['repair'], false);
});

test('field signature: reversed has deciding, missing-input has none, all exit 0', () => {
  // One report holding reversed, upheld, conflict-free rows plus a missing-input row.
  const prev = previous();
  const rep = prev.candidate.book.precedents.find((p) => p.id === 'repair');
  delete rep.facts.arrival;
  const rows = run(prev, later()); // run() asserts exit 0 and empty stderr
  const by = (s) => Object.values(rows).filter((r) => r.status === s);
  assert.ok(by('reversed').length >= 1);
  assert.ok(by('missing-input').length >= 1);
  for (const r of by('reversed')) {
    assert.notEqual(r.actual, null);
    assert.ok(r.deciding.length > 0);
    assert.deepEqual(r.missing, []);
  }
  for (const r of by('missing-input')) {
    assert.equal(r.actual, null);
    assert.deepEqual(r.deciding, []);
    assert.ok(r.missing.length > 0);
  }
});
