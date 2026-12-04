import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashOf } from '../index.mjs';
import { OWNER } from './helpers.mjs';

const CLI = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const ROOT_BIN = join(dirname(CLI), '..', 'bin', 'as-promised.mjs');
const dir = mkdtempSync(join(tmpdir(), 'finite-cli-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const at = (n) => join(dir, n);
const write = (n, v) => { writeFileSync(at(n), typeof v === 'string' ? v : JSON.stringify(v)); return at(n); };
const read = (n) => JSON.parse(readFileSync(at(n), 'utf8'));
const reseal = (obj) => { const { hash, ...rest } = obj; return { ...rest, hash: hashOf(rest) }; };

function run(...args) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: dir });
  let json = null;
  let err = null;
  try { json = r.stdout.trim().startsWith('{') ? JSON.parse(r.stdout) : null; } catch { /* help text */ }
  try { err = r.stderr.trim() ? JSON.parse(r.stderr) : null; } catch { /* not JSON */ }
  return { code: r.status, out: r.stdout, json, err, stderr: r.stderr };
}
const FACTS = ['--set', 'service=priority', '--set', 'arrival=late', '--set', 'zone=remote'];

test('help is honest about commands, exit codes, limits and what is not implemented', () => {
  const none = run();
  assert.equal(none.code, 2, 'no command is a usage error');
  const h = run('help');
  assert.equal(h.code, 0);
  for (const w of ['inspect', 'analyze', 'decide', 'consult', 'teach', 'accept', 'verify', 'policy', 'Exit codes', '--limit', 'Not implemented', 'Node 22.12']) assert.ok(h.out.includes(w), w);
  assert.match(run('help', 'teach').out, /Nothing is chosen for the owner/);
  assert.equal(run('teach', '--help').code, 0);
  assert.equal(run('help', 'nope').code, 2);
  assert.match(run('--version').out, /^\d+\.\d+\.\d+/);
});

test('exhibits, inspect and analyze produce JSON', () => {
  const ex = run('exhibits');
  assert.equal(ex.code, 0);
  assert.deepEqual(ex.json.exhibits.map((e) => e.name), ['shipping', 'refund']);
  const i = run('inspect', 'exhibit:shipping');
  assert.equal(i.code, 0);
  assert.equal(i.json.combinations, 8);
  assert.deepEqual(i.json.rows.map((r) => r.id), ['S1', 'S2']);
  assert.match(i.json.policy.link, /^finite-policy:sha256:[0-9a-f]{64}$/);
  const a = run('analyze', 'exhibit:shipping');
  assert.equal(a.code, 0);
  assert.equal(a.json.total, 8);
  assert.equal(a.json.gaps.count, 0);
  assert.ok(a.json.uncovered.length > 0);
  assert.equal(a.json.sources.stale.length, 0);
  // A gappy table: --strict turns findings into exit 1, plain analyze reports them with exit 0.
  const t = JSON.parse(readFileSync(new URL('../exhibits/shipping.json', import.meta.url), 'utf8')).table;
  t.rows = t.rows.filter((r) => r.id === 'S2');
  t.rows[0].overrides = [];
  const gappy = write('gappy.json', t);
  assert.equal(run('analyze', gappy).code, 0);
  const strict = run('analyze', gappy, '--strict');
  assert.equal(strict.code, 1);
  assert.equal(strict.json.gaps.count, 6);
});

test('decide reports deciding rules and writes a sealed verdict that verifies from a separate policy file', () => {
  const d = run('decide', 'exhibit:shipping', ...FACTS, '--verdict-out', at('v.json'), '--by', 'reviewer-1');
  assert.equal(d.code, 0);
  assert.equal(d.json.outcome, 'service_credit');
  assert.deepEqual(d.json.deciding.map((x) => x.id), ['S2']);
  assert.equal(d.json.evaluators.agree, true);
  assert.ok(existsSync(at('v.json')));
  const p = run('policy', 'exhibit:shipping', '--out', at('policy.json'));
  assert.equal(p.code, 0);
  const v = run('verify', at('v.json'), '--policy', at('policy.json'));
  assert.equal(v.code, 0, v.out);
  assert.deepEqual(v.json.checks.map((c) => c.name), ['seal', 'policy', 'evaluators-agree', 'outcome', 'deciding-rows']);
  const again = run('decide', 'exhibit:shipping', ...FACTS, '--verdict-out', at('v.json'));
  assert.equal(again.code, 2);
  assert.equal(again.err.error.code, 'file-exists');
  assert.equal(run('decide', 'exhibit:shipping', ...FACTS, '--verdict-out', at('v.json'), '--force').code, 0);
});

test('an incorrect verdict fails verification, even when its hash was recomputed', () => {
  run('decide', 'exhibit:shipping', ...FACTS, '--verdict-out', at('good.json'));
  const good = read('good.json');
  const edited = { ...good, outcome: 'no_credit' };
  const bad = run('verify', write('edited.json', edited), '--policy', 'exhibit:shipping');
  assert.equal(bad.code, 1);
  assert.equal(bad.json.checks.find((c) => c.name === 'seal').ok, false);

  const rehashed = run('verify', write('rehashed.json', reseal(edited)), '--policy', 'exhibit:shipping');
  assert.equal(rehashed.code, 1);
  assert.equal(rehashed.json.checks.find((c) => c.name === 'seal').ok, true);
  const outcome = rehashed.json.checks.find((c) => c.name === 'outcome');
  assert.equal(outcome.ok, false);
  assert.match(outcome.detail, /Recorded no_credit; recalculated service_credit/);

  // Verified against a different version of the policy.
  const t = JSON.parse(readFileSync(new URL('../exhibits/shipping.json', import.meta.url), 'utf8')).table;
  t.rows[0].source = 'edited wording';
  const other = run('verify', at('good.json'), '--policy', write('other.json', t));
  assert.equal(other.code, 1);
  assert.equal(other.json.checks.find((c) => c.name === 'policy').ok, false);
});

test('consult asks for the next missing fact, saves a sealed case, and continues it', () => {
  const c1 = run('consult', 'exhibit:shipping', '--set', 'zone=local', '--save-case', at('case.json'), '--by', 'reviewer-1', '--note', 'call back');
  assert.equal(c1.code, 0);
  assert.equal(c1.json.status, 'needs-fact');
  assert.equal(c1.json.question.field, 'arrival');
  assert.equal(c1.json.question.prompt, 'Did the shipment arrive on time?');
  assert.deepEqual(c1.json.skipped, []);
  const c2 = run('consult', 'exhibit:shipping', '--case', at('case.json'), '--set', 'arrival=on_time', '--save-case', at('case2.json'));
  assert.equal(c2.code, 0);
  assert.equal(c2.json.status, 'decided');
  assert.equal(c2.json.outcome, 'no_credit');
  assert.equal(c2.json.basis, 'known-facts');
  assert.deepEqual(c2.json.known, { zone: 'local', arrival: 'on_time' });
  const c3 = run('consult', 'exhibit:shipping', '--set', 'service=standard', '--set', 'arrival=late');
  assert.equal(c3.json.status, 'decided');
  assert.equal(c3.json.basis, 'known-facts');
  const v = run('verify', at('case2.json'), '--policy', 'exhibit:shipping');
  assert.equal(v.code, 0);
  assert.equal(v.json.interview.status, 'decided');
  // An altered answer is detected, and the altered case is not used.
  const altered = read('case.json');
  altered.answers.zone = 'remote';
  const bad = run('consult', 'exhibit:shipping', '--case', write('altered-case.json', altered));
  assert.equal(bad.code, 1);
  assert.equal(bad.json.problems[0].code, 'case-altered');
  assert.equal(bad.json.status, undefined);
  // A stale policy is detected.
  const t = JSON.parse(readFileSync(new URL('../exhibits/shipping.json', import.meta.url), 'utf8')).table;
  t.rows[0].source = 'edited wording';
  const stale = run('verify', at('case.json'), '--policy', write('newer.json', t));
  assert.equal(stale.code, 1);
  assert.equal(stale.json.problems[0].code, 'stale-policy');
});

test('teach previews both answers, replays an owner answer, and accept writes files that verify separately', () => {
  const t0 = run('teach', 'exhibit:shipping', '--session-out', at('s0.json'));
  assert.equal(t0.code, 0);
  assert.equal(t0.json.status, 'ambiguous');
  assert.deepEqual(t0.json.question.facts, { service: 'standard', arrival: 'late', zone: 'remote' });
  assert.deepEqual(t0.json.question.options.map((o) => o.expected).sort(), ['no_credit', 'service_credit']);
  for (const o of t0.json.question.options) assert.equal(o.changeSet.addRows.length, 1);

  // The owner's answer, replayed from a recorded file, gives the same result as answering now.
  const answers = write('answers.json', [{ facts: t0.json.question.facts, expected: 'no_credit', approvedBy: OWNER }]);
  const replayed = run('teach', 'exhibit:shipping', '--session', at('s0.json'), '--answers', answers, '--session-out', at('s1.json'));
  const direct = run('teach', 'exhibit:shipping', '--expect', 'no_credit', '--by', OWNER);
  for (const r of [replayed, direct]) {
    assert.equal(r.code, 0);
    assert.equal(r.json.status, 'resolved');
    assert.deepEqual(r.json.candidates[0].conditions, { arrival: 'late', zone: 'local' });
    assert.equal(r.json.eliminated[0].by.kind, 'answer');
  }
  assert.equal(run('teach', 'exhibit:shipping', '--expect', 'no_credit').err.error.code, 'needs-approver');

  const needAll = (extra) => run('accept', 'exhibit:shipping', '--session', at('s1.json'), '--by', OWNER, '--source', 'Late local shipments earn a service credit.', ...extra);
  assert.equal(needAll([]).err.error.code, 'needs-priority-approval');
  const noStale = needAll(['--approve-overrides']);
  assert.equal(noStale.code, 2);
  assert.equal(noStale.err.error.code, 'stale-explanations');
  assert.equal(noStale.err.error.details.stale[0].id, 'S1');
  const acc = needAll(['--approve-overrides', '--stale', '{"S1":{"keep":true}}', '--policy-out', at('next.policy.json'), '--amendment-out', at('amend.json')]);
  assert.equal(acc.code, 0, acc.stderr);
  assert.equal(acc.json.changeSet.addRows[0].id, 'A1');

  // Replay the saved decision from separate files.
  const base = run('policy', 'exhibit:shipping', '--out', at('base.policy.json'));
  const rep = run('verify', at('amend.json'), '--policy', at('base.policy.json'));
  assert.equal(rep.code, 0, rep.out);
  assert.ok(rep.json.checks.every((c) => c.ok));
  assert.equal(rep.json.candidateId, run('policy', at('next.policy.json')).json.id);
  assert.equal(base.code, 0);

  // The new policy now decides the probe as the owner said.
  assert.equal(run('decide', at('next.policy.json'), '--set', 'service=standard', '--set', 'arrival=late', '--set', 'zone=remote').json.outcome, 'no_credit');
  assert.equal(run('decide', at('next.policy.json'), '--set', 'service=standard', '--set', 'arrival=late', '--set', 'zone=local').json.outcome, 'service_credit');

  // A later broad edit reverses both the owner answer and is rejected by review.
  const next = JSON.parse(readFileSync(at('next.policy.json'), 'utf8')).table;
  next.rows.push({ id: 'Exception', when: { arrival: 'late' }, effect: { decide: 'service_credit' }, source: 'Late shipments earn a credit.', overrides: [{ target: 'S1', approvedBy: OWNER }], status: 'approved', approvedBy: OWNER });
  const rev = run('review', at('next.policy.json'), write('broad.json', next));
  assert.equal(rev.code, 1);
  assert.equal(rev.json.accepted, false);
  assert.deepEqual(rev.json.reversed.map((r) => r.id), ['answer-1']);
  assert.equal(run('review', at('next.policy.json'), at('next.policy.json')).code, 0);

  // A tampered amendment record fails replay.
  const tampered = read('amend.json');
  tampered.approvedBy = 'someone-else';
  assert.equal(run('verify', write('amend-bad.json', tampered), '--policy', at('base.policy.json')).code, 1);
});

test('refund exhibit: accept requires the stale fare-terms statement to be rewritten', () => {
  const s = run('teach', 'exhibit:refund', '--expect', 'refund', '--by', OWNER, '--session-out', at('r1.json'));
  assert.equal(s.json.status, 'resolved');
  const args = ['accept', 'exhibit:refund', '--session', at('r1.json'), '--by', OWNER, '--source', 'A short delay is refunded.', '--approve-overrides'];
  const miss = run(...args);
  assert.equal(miss.err.error.code, 'stale-explanations');
  assert.match(miss.err.error.message, /Fare terms/);
  const ok = run(...args, '--stale', '{"R1":{"text":"Fare terms: refund after a short or long delay."}}');
  assert.equal(ok.code, 0);
  assert.equal(ok.json.amendment.format, 'finite-amendment/1');
  assert.equal(ok.json.policyFileContent.table.rows.find((r) => r.id === 'R1').source, 'Fare terms: refund after a short or long delay.');
});

test('policy file and link creation, link check and altered policy file', () => {
  const p = run('policy', 'exhibit:shipping', '--out', at('pf.json'));
  assert.equal(run('policy', at('pf.json'), '--link', p.json.link).code, 0);
  const wrong = run('policy', 'exhibit:refund', '--link', p.json.link);
  assert.equal(wrong.code, 1);
  assert.equal(wrong.json.linkMatches, false);
  assert.equal(run('verify', at('pf.json'), '--link', p.json.link).code, 0);
  const altered = read('pf.json');
  altered.table.rows[0].source = 'changed';
  const bad = run('verify', write('pf-bad.json', altered));
  assert.equal(bad.code, 1);
  assert.equal(bad.json.problems[0].code, 'policy-altered');
  const asPolicy = run('decide', at('pf-bad.json'), ...FACTS);
  assert.equal(asPolicy.code, 2);
  assert.equal(asPolicy.err.error.code, 'policy-altered');
});

test('alternatives lists minimal changes', () => {
  const r = run('alternatives', 'exhibit:shipping', '--set', 'service=priority', '--set', 'arrival=on_time', '--set', 'zone=local', '--target', 'service_credit');
  assert.equal(r.code, 0);
  assert.deepEqual(r.json.oneInput.map((x) => x.changes), [{ arrival: 'late' }]);
});

test('bad input exits 2 with an actionable JSON error on stderr and nothing on stdout', () => {
  const cases = [
    [['bogus'], 'usage', /Unknown command/],
    [['inspect'], 'usage', /Missing <policy>/],
    [['inspect', at('missing.json')], 'file-not-found', /no such file/],
    [['inspect', write('bad.json', '{ nope')], 'bad-json', /not valid JSON/],
    [['inspect', write('other-doc.json', '{"a":1}')], 'unrecognized-policy', /not a table/],
    [['inspect', 'exhibit:nope'], 'unknown-exhibit', /Available: shipping, refund/],
    [['decide', 'exhibit:shipping', '--set', 'zone=local'], 'incomplete-facts', /missing: service, arrival.*consult/],
    [['decide', 'exhibit:shipping', '--set', 'zone=moon'], 'value-out-of-domain', /Choose one of: local, remote/],
    [['decide', 'exhibit:shipping', '--set', 'colour=red'], 'unknown-field', /Fields: service, arrival, zone/],
    [['decide', 'exhibit:shipping', '--set', 'zone'], 'usage', /field=value/],
    [['decide', 'exhibit:shipping', '--facts', '{bad'], 'bad-json', /--facts/],
    [['decide', 'exhibit:shipping', '--nope'], 'usage', /Unknown option --nope/],
    [['decide', 'exhibit:shipping', '--facts'], 'usage', /needs a value/],
    [['analyze', 'exhibit:shipping', '--limit', 'abc'], 'usage', /positive whole number/],
    [['analyze', 'exhibit:shipping', '--limit', '3'], 'bound-exceeded', /8 combinations exceed the limit of 3/],
    [['consult', 'exhibit:shipping', '--limit', '3'], 'bound-exceeded', /Raise the limit/],
    [['teach', 'exhibit:shipping', '--limit', '3'], 'bound-exceeded', /limit/],
    [['teach', write('plain.json', JSON.parse(readFileSync(new URL('../exhibits/shipping.json', import.meta.url), 'utf8')).table)], 'usage', /--repair and --protect/],
    [['teach', 'exhibit:shipping', '--answers', '[{"facts":{"service":"standard","arrival":"late","zone":"remote"},"expected":"no_credit","approvedBy":"x"},{"facts":{"service":"standard","arrival":"late","zone":"remote"},"expected":"service_credit","approvedBy":"x"}]'], 'contradicts-promise', /already promises/],
    [['accept', 'exhibit:shipping'], 'usage', /--session/],
    [['verify'], 'usage', /needs a <file>/],
    [['verify', write('x.json', '{"format":"other"}')], 'unknown-file', /not a finite/],
    [['verify', at('good.json')], 'usage', /needs --policy/],
    [['review', 'exhibit:shipping'], 'usage', /Missing <candidate-policy>/],
  ];
  for (const [args, code, re] of cases) {
    const r = run(...args);
    assert.equal(r.code, 2, `${args.join(' ')} -> ${r.code}: ${r.stderr}`);
    assert.equal(r.out, '', `${args.join(' ')} wrote to stdout`);
    assert.equal(r.err.ok, false);
    assert.equal(r.err.error.code, code, args.join(' '));
    assert.match(r.err.error.message, re, args.join(' '));
  }
  // An invalid table names the diagnostic.
  const t = JSON.parse(readFileSync(new URL('../exhibits/shipping.json', import.meta.url), 'utf8')).table;
  t.rows[0].when = { zone: 'moon' };
  const inv = run('analyze', write('invalid.json', t));
  assert.equal(inv.code, 2);
  assert.equal(inv.err.error.code, 'invalid-table');
  assert.equal(inv.err.error.details.diagnostics[0].row, 'S1');
  assert.equal(run('inspect', at('invalid.json')).code, 1, 'inspect reports the diagnostics instead of failing');
});

test('works through the root dispatcher when present', { skip: !existsSync(ROOT_BIN) }, () => {
  const r = spawnSync(process.execPath, [ROOT_BIN, 'finite', 'decide', 'exhibit:shipping', ...FACTS], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).outcome, 'service_credit');
  const bad = spawnSync(process.execPath, [ROOT_BIN, 'finite', 'nope'], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
});
