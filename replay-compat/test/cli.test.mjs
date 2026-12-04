import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../src/cli.mjs';
import * as C from '../../web/public/js/features/replay-compat-codec.mjs';
import * as V from '../../web/public/js/features/replay-compat-verify.mjs';
import * as T from '../src/typed.mjs';
import { shippingPolicy, expensePolicy, expenseFacts, clone } from './synthetic.mjs';

const BIN = new URL('../bin/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
let dir;
before(() => { dir = mkdtempSync(join(tmpdir(), 'replay-compat-')); });
after(() => { rmSync(dir, { recursive: true, force: true }); });

const file = (name, value) => { const p = join(dir, name); writeFileSync(p, typeof value === 'string' ? value : JSON.stringify(value)); return p; };
const run = (bin, args, input) => {
  const r = spawnSync(process.execPath, [join(BIN, `${bin}.mjs`), ...args], { encoding: 'utf8', input });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const HISTORIC = new URL('../../samples/previous.review.json', import.meta.url);
const historicPath = HISTORIC.pathname.replace(/^\/([A-Za-z]:)/, '$1');

test('case-reference then open-reference round trips a finite case, and --json is machine readable', () => {
  const policy = file('ship.json', shippingPolicy());
  const ref = run('case-reference', ['--policy', policy, '--set', 'service=standard', '--set', 'arrival=late']);
  assert.equal(ref.code, 0);
  const code = ref.out.trim();
  assert.match(code, /^[A-Za-z0-9_-]+$/);
  assert.equal(code, C.rcEncodeCase('finite-v1', shippingPolicy(), { facts: { service: 'standard', arrival: 'late' } }));
  const j = JSON.parse(run('case-reference', ['--policy', policy, '--set', 'service=standard', '--json']).out);
  assert.deepEqual(Object.keys(j), ['code', 'kind', 'policyHash', 'goal', 'answered']);
  const open = run('open-reference', [code, '--policy', policy, '--evaluate', '--json']);
  assert.equal(open.code, 0);
  const o = JSON.parse(open.out);
  assert.deepEqual(o.facts, { service: 'standard', arrival: 'late' });
  assert.equal(o.decision.status, 'decided');
  assert.equal(o.decision.outcome, 'service_credit');
  assert.deepEqual(o.decision.engines, ['workspace/src', 'replay-compat/portable']);
  assert.equal(o.decision.deciding.join(), 'Exception');
});

test('open-reference refuses a tampered or foreign reference with exit 1', () => {
  const policy = file('ship2.json', shippingPolicy());
  const code = run('case-reference', ['--policy', policy, '--set', 'service=standard']).out.trim();
  const flipped = `${code.slice(0, -1)}${code.endsWith('A') ? 'B' : 'A'}`;
  const r = run('open-reference', [flipped, '--policy', policy]);
  assert.equal(r.code, 1);
  assert.match(r.out, /REFUSED/);
  const other = file('exp.json', expensePolicy());
  const r2 = run('open-reference', [code, '--policy', other, '--json']);
  assert.equal(r2.code, 1);
  assert.equal(JSON.parse(r2.out).refused[0], 'tag-mismatch');
});

test('typed case: reference with a goal, then open and evaluate', () => {
  const policy = file('exp2.json', expensePolicy());
  const facts = file('exp-facts.json', expenseFacts());
  const code = run('case-reference', ['--policy', policy, '--facts', facts, '--goal', 'reimbursable']).out.trim();
  const r = run('open-reference', [code, '--policy', policy, '--evaluate', '--json']);
  assert.equal(r.code, 0);
  const o = JSON.parse(r.out);
  assert.equal(o.goal, 'reimbursable');
  assert.equal(o.decision.result.outputs.reimbursable, 7000, 'typed/public-explore answers in minor units');
  assert.deepEqual(o.decision.engines, ['typed/public-explore']);
});

test('usage errors exit 2 and name the problem', () => {
  assert.equal(run('case-reference', []).code, 2);
  assert.match(run('case-reference', []).err, /--policy is required/);
  assert.equal(run('case-reference', ['--bogus']).code, 2);
  assert.equal(run('open-reference', ['x']).code, 2);
  assert.equal(run('case-package', ['frobnicate']).code, 2);
  assert.equal(run('replay', [join(dir, 'missing.json')]).code, 2);
  const junk = file('junk.json', '{not json');
  assert.equal(run('replay', [junk]).code, 2);
  assert.match(run('replay', [junk]).err, /not valid JSON/);
  const unknown = file('unknown.json', { hello: 1 });
  assert.equal(run('replay', [unknown]).code, 2);
  assert.match(run('replay', [unknown]).err, /Not a replayable file/);
  const policy = file('ship3.json', shippingPolicy());
  assert.equal(run('case-reference', ['--policy', policy, '--set', 'service=gold']).code, 2, 'a value outside the domain is an input error');
  assert.equal(run('case-reference', ['--policy', policy, '--goal', 'x']).code, 2);
  assert.equal(run('case-reference', ['--help']).code, 0);
  const shell = file('bad-policy.json', { something: 'else' });
  assert.equal(run('case-reference', ['--policy', shell]).code, 2);
});

test('case-package: create, open, link, html and replay across both formats', () => {
  for (const [name, policy, sets, extra] of [
    ['finite', shippingPolicy(), ['service=priority', 'arrival=late', 'zone=remote'], []],
    ['typed', expensePolicy(), [], ['--facts', file('t-facts.json', expenseFacts()), '--goal', 'needsApproval']],
  ]) {
    const pol = file(`${name}-policy.json`, policy);
    const pkgPath = join(dir, `${name}-package.json`);
    const make = run('case-package', ['create', '--policy', pol, ...sets.flatMap((s) => ['--set', s]), ...extra, '--out', pkgPath]);
    assert.equal(make.code, 0, make.err);
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    assert.deepEqual(Object.keys(pkg), ['format', 'policy', 'code']);
    assert.equal(run('case-package', ['open', pkgPath, '--evaluate']).code, 0);
    const link = run('case-package', ['link', pkgPath, '--origin', 'https://loom.example', '--route', 'expenses']).out.trim();
    assert.match(link, /^https:\/\/loom\.example\/expenses#loom-case\/v1\//);
    // links work everywhere a package works
    const viaLink = run('case-package', ['open', link, '--json']);
    assert.equal(viaLink.code, 0);
    assert.equal(JSON.parse(viaLink.out).kind, pkg.policy[0]);
    const rep = run('replay', [link, '--json']);
    assert.equal(rep.code, 0, rep.out);
    assert.equal(JSON.parse(rep.out).ok, true);
    const outPolicy = join(dir, `${name}-expanded.json`);
    assert.equal(run('case-package', ['open', pkgPath, '--policy-out', outPolicy]).code, 0);
    const expanded = JSON.parse(readFileSync(outPolicy, 'utf8'));
    assert.equal(C.rcPolicyHash(pkg.policy[0], expanded), C.rcPolicyHash(pkg.policy[0], policy));
    const htmlPath = join(dir, `${name}.html`);
    assert.equal(run('case-package', ['html', pkgPath, '--out', htmlPath]).code, 0);
    assert.match(readFileSync(htmlPath, 'utf8'), /<!doctype html>/);
    // a tampered package is refused by every command
    const bad = clone(pkg);
    bad.code = bad.code.slice(0, -2) + (bad.code.endsWith('AA') ? 'BB' : 'AA');
    const badPath = file(`${name}-bad.json`, bad);
    assert.equal(run('case-package', ['open', badPath]).code, 1);
    assert.equal(run('case-package', ['link', badPath]).code, 1);
    assert.equal(run('case-package', ['html', badPath]).code, 1);
    assert.equal(run('replay', [badPath]).code, 1);
  }
});

test('replay: the historic receipt verifies; edits are refused with exit 1; --current detects a changed policy', () => {
  const ok = run('replay', [historicPath]);
  assert.equal(ok.code, 0);
  assert.match(ok.out, /^VERIFIED {2}precedent-loom\/review-1 \(amendment\)/);
  const receipt = JSON.parse(readFileSync(historicPath, 'utf8'));
  receipt.evidence.after.outcome = 'no_credit';
  const { fingerprint, ...rest } = receipt;
  const forged = file('forged.json', V.rcSealReview(rest));
  const bad = run('replay', [forged, '--json']);
  assert.equal(bad.code, 1);
  const j = JSON.parse(bad.out);
  assert.equal(j.ok, false);
  assert.ok(j.refused.includes('evidence'));
  assert.equal(j.checks.find((c) => c.name === 'fingerprint').ok, true, 'the forged receipt is internally consistent');
  const cur = file('current.json', receipt.candidate);
  const older = file('older.json', receipt.base);
  // the default contract binds --current to the baseline; the proposal is only compared when asked for
  assert.equal(run('replay', [historicPath, '--current', older]).code, 0);
  const mism = run('replay', [historicPath, '--current', cur]);
  assert.equal(mism.code, 1);
  assert.match(mism.out, /\[FAIL\] current/);
  assert.match(mism.out, /This is the proposal, not the baseline/);
  assert.equal(run('replay', [historicPath, '--current', cur, '--current-against', 'candidate']).code, 0);
  assert.equal(run('replay', [historicPath, '--current', older, '--current-against', 'candidate']).code, 1);
  assert.equal(run('replay', [historicPath, '--current', older, '--current-against', 'nope']).code, 2);
  assert.equal(run('replay', [historicPath, '--current-against', 'candidate']).code, 2);
  assert.equal(run('replay', [historicPath, '--limit', '4']).code, 1, 'a limit below the combination count is refused, not sampled');
  assert.equal(run('replay', ['-'], JSON.stringify(JSON.parse(readFileSync(historicPath, 'utf8')))).code, 0);
});

test('replay: typed case files and typed reviews', () => {
  const book = expensePolicy();
  const facts = expenseFacts();
  const open = T.sealNativeTypedCase({ book, facts, goal: 'needsApproval', answer: null });
  assert.equal(run('replay', [file('typed-open.json', open)]).code, 0);
  const lying = T.sealNativeTypedCase({ book, facts, goal: 'needsApproval', answer: { name: 'expense-claim', outputs: { needsApproval: false } } });
  const r = run('replay', [file('typed-lie.json', lying), '--json']);
  assert.equal(r.code, 1);
  assert.deepEqual(JSON.parse(r.out).refused, ['answer']);
  // a typed review whose adapter module is supplied by path
  const adapter = file('adapter.mjs', 'export async function recomputeReview({ kind, candidate, selected }) { return { kind, hasCandidate: candidate !== null, keys: Object.keys(selected).length }; }\n');
  const body = { format: T.TYPED_RECEIPT_FORMAT, verifier: T.TYPED_REVIEW_VERIFIER, kind: 'verdict', base: book, baseId: T.typedPolicyId(book), selected: facts, evidence: { kind: 'verdict', hasCandidate: false, keys: Object.keys(facts).length } };
  const receipt = T.sealTypedReceipt(body);
  const rp = file('typed-receipt.json', receipt);
  const good = run('replay', [rp, '--typed-workflows', adapter, '--json']);
  assert.equal(good.code, 0, good.out);
  assert.deepEqual(JSON.parse(good.out).engines, ['typed/', 'typed-workflows/']);
  const forged = T.sealTypedReceipt({ ...body, evidence: { kind: 'verdict', hasCandidate: false, keys: 1 } });
  assert.equal(run('replay', [file('typed-receipt-forged.json', forged), '--typed-workflows', adapter]).code, 1);
  const none = run('replay', [rp, '--typed-workflows', join(dir, 'nope.mjs'), '--json']);
  assert.equal(none.code, 1);
  assert.ok(JSON.parse(none.out).refused.includes('evidence'));
});
test('replay: a public typed case is verified by the shared public verifier; a re-fingerprinted forgery exits 1', () => {
  const book = expensePolicy();
  const sealed = T.sealTypedCase(book, expenseFacts(), { goal: 'reimbursable' });
  const ok = run('replay', [file('typed-public.json', sealed), '--json']);
  assert.equal(ok.code, 0, ok.out);
  assert.deepEqual(JSON.parse(ok.out).engines, ['typed/public-runtime', 'typed/public-explore']);
  const forged = JSON.parse(JSON.stringify(sealed));
  forged.answer.outputs.reimbursable = 1;
  const { fingerprint, ...body } = forged;
  const rehashed = { ...body, fingerprint: createHash('sha256').update(JSON.stringify({ format: body.format, book: body.book, facts: body.facts, goal: body.goal, answer: body.answer }), 'utf8').digest('hex') };
  const bad = run('replay', [file('typed-public-forged.json', rehashed), '--json']);
  assert.equal(bad.code, 1);
  assert.deepEqual(JSON.parse(bad.out).refused, ['answer']);
  const changedPolicy = JSON.parse(JSON.stringify(book)); changedPolicy.steps[1].expr.args[1].money = 9000;
  const cur = run('replay', [file('typed-public.json', sealed), '--current', file('typed-current.json', changedPolicy), '--json']);
  assert.equal(cur.code, 1);
  assert.deepEqual(JSON.parse(cur.out).refused, ['current']);
});
test('runCli captures output for embedding and rejects unknown commands', async () => {
  const lines = [];
  const code = await runCli('case-reference', ['--policy', file('ship4.json', shippingPolicy()), '--set', 'zone=local'], { out: (s) => lines.push(s), err: (s) => lines.push(s) });
  assert.equal(code, 0);
  assert.match(lines.join(''), /^[A-Za-z0-9_-]+\n$/);
  assert.equal(await runCli('nope', [], { out() {}, err() {} }), 2);
});

test('shipped examples verify', () => {
  const ex = (n) => new URL(`../examples/${n}`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  const code = run('case-reference', ['--policy', ex('shipping.policy.json'), '--set', 'arrival=late']).out.trim();
  assert.equal(run('open-reference', [code, '--policy', ex('shipping.policy.json')]).code, 0);
  assert.equal(run('open-reference', [code, '--policy', ex('expense.typed.policy.json')]).code, 1);
});
