// A changed assignment in a domain the proposal does not extend, and a case the owner claims, are held to the same rule on every
// path that can approve, save or verify a review: the live desk, the sealed native receipt, the offline review-1 receipt (library,
// replay CLI and the public root `replay` command) and the public `preview` command.
//
//   claimed case    a precedent of the baseline or of the proposal must be met by the proposal before it can be approved or saved.
//   changed result  an assignment whose result differs (a new value, or a shared assignment the base decided differently) is
//                   adjudicated only by a case of the proposal that names exactly its facts and expects the result the proposal gives.
//   unchanged       an explanation-only change (another quoted sentence, the same outcomes) needs nothing.
//
// Five small owner products, each in both directions. The expected counts are written here by hand; the reference sealer of
// replay-compat/test/expanded-domain-fixtures.mjs shares no code with the product. Nothing is approved for a person: the reviewer
// name is a test value.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as audit from '../../src/audit.mjs';
import * as V from '../public/js/features/replay-compat-verify.mjs';
import { portableEngine } from '../public/js/features/replay-compat-engine.mjs';
import { createReviewSession } from '../public/js/features/review-workbench/session.mjs';
import { verifyReceipt } from '../public/js/features/review-workbench/receipt.mjs';
import { resealReview } from '../public/js/features/review-workbench/archive.mjs';
import { finiteEngines } from '../../replay-compat/src/engines.mjs';
import { replayDocument } from '../../replay-compat/src/replay.mjs';
import { amendmentReceipt, resealed, clone, assignments } from '../../replay-compat/test/expanded-domain-fixtures.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ENTRY = path.join(ROOT, 'bin', 'as-promised.mjs');
const made = [];
const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), 'same-domain-')); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

const REVIEWER = 'Test Owner';
const memStore = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const text = (v) => `${JSON.stringify(v, null, 2)}\n`;
const rule = (id, source, when, decide, overrides = []) => ({ id, source, when, then: { decide }, overrides, status: 'approved' });
const markdown = (book) => `# ${book.name}\n\n${book.rules.map((r) => `${r.id}. ${r.source}`).join('\n\n')}\n`;
const doc = (book) => ({ book, source: markdown(book) });

// ---- five owner products -------------------------------------------------------------------------------------------------

/** `change.rule` is the new rule, `change.cases` the case for every assignment it changes (hand-counted in `changed`). */
const PROFILES = [
  {
    name: 'warehouse-intake', inputs: { channel: ['walk-in', 'phone'] }, total: 2, changed: 1,
    rules: [rule('Normal', 'Every intake request is handled manually.', {}, 'manual')],
    precedents: [{ id: 'retain-walk-in', facts: { channel: 'walk-in' }, expected: 'manual' }],
    change: { rule: rule('Phone', 'A phone intake request is handled by express.', { channel: 'phone' }, 'express', ['Normal']), cases: [{ id: 'phone-express', facts: { channel: 'phone' }, expected: 'express' }] },
  },
  {
    name: 'loading-bay', inputs: { source: ['supplier', 'return', 'transfer'] }, total: 3, changed: 1,
    rules: [rule('Standard', 'A delivery is held for inspection.', {}, 'inspect')],
    precedents: [{ id: 'supplier-held', facts: { source: 'supplier' }, expected: 'inspect' }],
    change: { rule: rule('Return', 'A returned delivery goes to the hold shelf.', { source: 'return' }, 'hold', ['Standard']), cases: [{ id: 'return-hold', facts: { source: 'return' }, expected: 'hold' }] },
  },
  {
    name: 'help-desk', inputs: { tier: ['free', 'pro'], channel: ['chat', 'email'] }, total: 4, changed: 2,
    rules: [rule('Default', 'A ticket waits in the general queue.', {}, 'queue')],
    precedents: [{ id: 'free-chat', facts: { tier: 'free', channel: 'chat' }, expected: 'queue' }],
    change: {
      rule: rule('Pro', 'A pro ticket is answered first.', { tier: 'pro' }, 'priority', ['Default']),
      cases: [{ id: 'pro-chat', facts: { tier: 'pro', channel: 'chat' }, expected: 'priority' }, { id: 'pro-email', facts: { tier: 'pro', channel: 'email' }, expected: 'priority' }],
    },
  },
  {
    name: 'parcel-line', inputs: { urgent: [false, true], region: ['north', 'south'] }, total: 4, changed: 2,
    rules: [rule('Routine', 'A parcel ships on the weekly truck.', {}, 'weekly')],
    precedents: [{ id: 'calm-north', facts: { urgent: false, region: 'north' }, expected: 'weekly' }],
    change: {
      rule: rule('Rush', 'An urgent parcel goes by courier.', { urgent: true }, 'courier', ['Routine']),
      cases: [{ id: 'rush-north', facts: { urgent: true, region: 'north' }, expected: 'courier' }, { id: 'rush-south', facts: { urgent: true, region: 'south' }, expected: 'courier' }],
    },
  },
  {
    name: 'gate-pass', inputs: { zone: ['a', 'b', 'c'] }, total: 3, changed: 1,
    rules: [rule('Open', 'A visitor may enter.', {}, 'open')],
    precedents: [{ id: 'a-open', facts: { zone: 'a' }, expected: 'open' }],
    change: { rule: rule('Closed', 'Zone c is closed to visitors.', { zone: 'c' }, 'closed', ['Open']), cases: [{ id: 'c-closed', facts: { zone: 'c' }, expected: 'closed' }] },
  },
];

const mk = (p, { rules = p.rules, precedents = p.precedents } = {}) => doc({ name: p.name, inputs: p.inputs, derived: {}, rules, precedents });
const baseOf = (p) => mk(p);

/** Every variant of a product: the proposal document and whether the review must pass. */
function variants(p) {
  const out = [];
  const add = (name, candidate, pass, extra = {}) => out.push({ name, candidate, pass, ...extra });
  add('unchanged proposal', mk(p), true, { changed: 0, explanationOnly: 0 });
  const reworded = p.rules.map((r, i) => (i === 0 ? { ...r, source: `${r.source} Nothing else applies.` } : r));
  add('only the Normal quoted sentence changes', mk(p, { rules: reworded }), true, { changed: 0, explanationOnly: p.total });
  add('new rule with a case for every changed assignment', mk(p, { rules: [...p.rules, p.change.rule], precedents: [...p.precedents, ...p.change.cases] }), true, { changed: p.changed });
  add('new rule and no case', mk(p, { rules: [...p.rules, p.change.rule] }), false, { changed: p.changed, open: p.change.cases.map((c) => c.facts) });
  if (p.change.cases.length > 1) {
    add('new rule and a case for only one of the changed assignments', mk(p, { rules: [...p.rules, p.change.rule], precedents: [...p.precedents, p.change.cases[0]] }), false, { changed: p.changed, open: p.change.cases.slice(1).map((c) => c.facts) });
  }
  const wrong = p.change.cases.map((c, i) => (i === 0 ? { ...c, expected: p.rules[0].then.decide } : c));
  add('new rule and a case that names the facts but expects the old result', mk(p, { rules: [...p.rules, p.change.rule], precedents: [...p.precedents, ...wrong] }), false, { changed: p.changed, open: [p.change.cases[0].facts], failing: [wrong[0].id] });
  add('case claimed for the new result and the rules left unchanged', mk(p, { precedents: [...p.precedents, ...p.change.cases] }), false, { changed: 0, failing: p.change.cases.map((c) => c.id) });
  return out;
}

// ---- every path ----------------------------------------------------------------------------------------------------------

const desk = () => createReviewSession({ fetchJson: async () => { throw new Error('no network in this test'); }, checker: audit, storage: memStore(), now: () => '2026-01-01T00:00:00.000Z', engineSource: async () => '' });
function live(base, candidate) {
  const s = desk();
  assert.equal(s.importBaseline(text(base.book), `${base.book.name}.json`).ok, true);
  assert.equal(s.importBaselineSource(base.source).ok, true);
  assert.equal(s.importProposal(text(candidate.book)).ok, true);
  assert.equal(s.importProposalSource(candidate.source).ok, true);
  return s;
}
const run = (args, cwd) => {
  const r = spawnSync(process.execPath, [ENTRY, ...args], { cwd, encoding: 'utf8' });
  return { code: r.status, out: r.stdout ? JSON.parse(r.stdout) : null, err: r.stderr ? JSON.parse(r.stderr).error : null };
};
function preview(base, candidate) {
  const dir = tmp();
  writeFileSync(path.join(dir, 'old.json'), text(base.book));
  writeFileSync(path.join(dir, 'new.json'), text(candidate.book));
  writeFileSync(path.join(dir, 'new.md'), candidate.source);
  return run(['preview', path.join(dir, 'new.json'), path.join(dir, 'new.md'), path.join(dir, 'old.json')], dir);
}
const replayRoot = (receipt) => {
  const dir = tmp();
  const file = path.join(dir, 'receipt.json');
  writeFileSync(file, JSON.stringify(receipt));
  return run(['replay', file], dir);
};
const failedChecks = (r) => r.checks.filter((c) => !c.ok).map((c) => c.name);
const unadjudicatedFacts = (s) => (s.state.assessment.unadjudicated ?? []).map((r) => r.facts);

for (const p of PROFILES) {
  const base = baseOf(p);
  for (const v of variants(p)) {
    const where = `${p.name}: ${v.name}`;

    test(`${where}: the live desk, the saved receipt and the offline receipt agree (${v.pass ? 'passes' : 'fails'})`, async () => {
      // 1. the live desk: ready or blocked, and what Approve and Save do
      const s = live(base, v.candidate);
      const a = s.state.assessment;
      assert.equal(a.canSave, v.pass, `${where}: ${JSON.stringify(a.blockers.map((b) => [b.code, b.message]))}`);
      assert.equal(s.reviewState().state, v.pass ? 'ready' : 'blocked');
      assert.deepEqual([a.impacts.total, a.impacts.changed.length], [p.total, v.changed], where);
      if (v.explanationOnly !== undefined) assert.equal(a.impacts.explanationOnly.length, v.explanationOnly, where);
      if (v.open) assert.deepEqual(unadjudicatedFacts(s), v.open, `${where}: exactly the changed assignments nobody adjudicated`);
      else assert.deepEqual(unadjudicatedFacts(s), [], where);
      const codes = a.blockers.map((b) => b.code);
      if (v.open) assert.ok(codes.includes('unadjudicated-assignment'), codes.join());
      if (v.failing) assert.ok(codes.includes('promise-unmet') || codes.includes('promise-reversed'), codes.join());

      const approval = s.approve(REVIEWER);
      assert.equal(approval.ok, v.pass, `${where}: ${approval.error}`);
      if (!v.pass) assert.equal(approval.code, 'approval-not-ready');
      assert.equal(s.state.approval === null, !v.pass);
      const saved = s.save();
      assert.equal(saved.ok, v.pass, `${where}: ${saved.error}`);
      if (!v.pass) assert.equal(saved.code, 'blocked');
      assert.equal(s.state.saved === null, !v.pass);

      // 2. the file the desk hands over: a sealed result or a finding, and a recipient recalculates it to the same status
      const native = JSON.parse(s.files('receipt').text);
      assert.equal(native.status, v.pass ? 'saved' : 'blocked', where);
      assert.equal(native.approval.recorded, v.pass, where);
      const verified = verifyReceipt(native, { checker: audit });
      assert.equal(verified.ok, true, `${where}: ${JSON.stringify(verified.checks.filter((c) => !c.ok))}`);
      assert.equal(verified.approval.bound, v.pass, where);
      const forged = clone(native);
      forged.status = v.pass ? 'blocked' : 'saved';
      assert.equal(verifyReceipt(resealNative(forged), { checker: audit }).ok, false, `${where}: a receipt that states the opposite status is refused by recalculation`);

      // 3. the offline receipt of the same two documents, for the first and the last assignment
      const all = assignments(p.inputs);
      for (const selected of [all[0], all[all.length - 1]]) {
        const sealed = resealReview({ kind: 'amendment', base, candidate: v.candidate, selected });
        assert.deepEqual(sealed, amendmentReceipt(base, v.candidate, selected), `${where}: the product's sealer writes what the independent reference derives`);
        assert.equal(sealed.evidence.passed, v.pass, where);
        assert.deepEqual([sealed.evidence.total, sealed.evidence.changed], [p.total, v.changed], where);
        if (v.explanationOnly !== undefined) assert.equal(sealed.evidence.explanationOnly, v.explanationOnly, where);
        for (const engines of [[portableEngine], finiteEngines()]) {
          const r = V.rcVerifyReview(clone(sealed), { engines });
          assert.equal(r.ok, true, `${where}: ${JSON.stringify(r.checks.filter((c) => !c.ok))}`);
          assert.equal(r.denial === true, !v.pass, where);
          assert.equal(r.adoption.eligible, v.pass, where);
          assert.equal(r.approved, false, 'verification never approves');
          if (v.open) assert.deepEqual(r.unadjudicated.map((u) => u.facts), v.open, where);
        }
        const replay = await replayDocument(clone(sealed));
        assert.deepEqual([replay.ok, replay.denial === true, replay.adoption.eligible], [true, !v.pass, v.pass], where);
        const cli = replayRoot(sealed);
        assert.equal(cli.code, 0, `${where}: ${JSON.stringify(cli.err)}`);
        assert.equal(cli.out.denial === true, !v.pass, where);
        assert.equal(cli.out.adoption.eligible, v.pass, where);
        // a receipt that states the opposite passed value is a forgery even when it is sealed again
        const flipped = resealed(sealed, (r) => { r.evidence.passed = !v.pass; });
        const refusal = V.rcVerifyReview(clone(flipped), { engines: [portableEngine] });
        assert.deepEqual([refusal.ok, failedChecks(refusal)], [false, ['evidence']], where);
        assert.equal(replayRoot(flipped).code, 1, where);

        // 4. an authentic signed receipt of a failed review opens in the desk as a verified denial; a passing one is ready
        const opened = desk();
        assert.equal(opened.openReceipt(clone(sealed)).ok, true, where);
        assert.equal(opened.reviewState().state, v.pass ? 'ready' : 'denied', where);
        assert.equal(opened.approve(REVIEWER).ok, v.pass, where);
        if (!v.pass) {
          assert.equal(opened.approve(REVIEWER).code, 'denied-receipt');
          assert.equal(opened.save().code, 'denied-receipt');
          assert.ok(opened.state.denial.unadjudicated.length + opened.state.denial.failures.length > 0, 'the denial names what is open');
        }
      }

      // 5. the public preview command, which defines the contract
      const r = preview(base, v.candidate);
      assert.equal(r.code, v.pass ? 0 : 1, `${where}: ${JSON.stringify(r.err)}`);
      assert.equal(r.out.passed, v.pass, where);
      assert.deepEqual(r.out.changes.filter((c) => !c.expected).map((c) => c.facts), v.open ?? [], `${where}: preview names the same unadjudicated assignments`);
      assert.deepEqual(r.out.cases.map((c) => c.id), v.failing ?? [], where);
      if (v.explanationOnly !== undefined) assert.equal(r.out.explanationOnly, v.explanationOnly, where);
    });
  }

  test(`${p.name}: an authentic signed failed review is verified and denied, never wrongly recomputed as passed`, async () => {
    // The unadjudicated change is the whole finding: the case list is clean and nothing else is wrong.
    const bare = variants(p).find((v) => v.name === 'new rule and no case');
    const all = assignments(p.inputs);
    const signed = amendmentReceipt(base, bare.candidate, all[all.length - 1]);
    assert.equal(signed.evidence.passed, false);
    assert.deepEqual([signed.evidence.failures, signed.evidence.lost, signed.evidence.sources], [[], [], []], 'only the unadjudicated change fails it');
    const r = V.rcVerifyReview(clone(signed), { engines: finiteEngines() });
    assert.deepEqual([r.ok, r.denial, r.adoption.eligible], [true, true, false]);
    assert.match(r.adoption.blockers.join('\n'), /changed assignment .* is unadjudicated/);
    const s = desk();
    assert.equal(s.openReceipt(clone(signed)).ok, true);
    assert.equal(s.reviewState().state, 'denied');
    assert.match(s.state.denial.summary, /the changed assignment/);
  });
}

/** Seal a native receipt again after a test edit: SHA-256 over canonical JSON without `sha256`, the way the desk seals it. */
import { sha256Hex } from '../public/js/lib/sha256.mjs';
import { canonical } from '../public/js/features/review-workbench/book.mjs';
function resealNative(r) { const { sha256, ...rest } = r; return { ...rest, sha256: sha256Hex(canonical(rest)) }; }

// ---- the two reported defects, as reported -------------------------------------------------------------------------------------

test('(1) an owner case for phone=express with the rules unchanged: preview and replay fail, so Approve and Save are refused', async () => {
  const p = PROFILES[0];
  const base = baseOf(p);
  const candidate = mk(p, { precedents: [...p.precedents, p.change.cases[0]] });
  const s = live(base, candidate);
  assert.equal(s.state.assessment.canSave, false);
  const blocker = s.state.assessment.blockers.find((b) => b.code === 'promise-unmet');
  assert.match(blocker.message, /phone-express expects express, but the proposal gives manual/);
  assert.equal(s.approve(REVIEWER).code, 'approval-not-ready');
  assert.equal(s.save().code, 'blocked');
  assert.equal(preview(base, candidate).out.cases[0].actual, 'manual');
  // the finding may still be taken away, and says that it failed
  assert.equal(JSON.parse(s.files('receipt').text).status, 'blocked');
});

test('(2) a real Phone rule without a case for phone: blocked with the phone assignment named; with phone=express everything passes', async () => {
  const p = PROFILES[0];
  const base = baseOf(p);
  const bare = mk(p, { rules: [...p.rules, p.change.rule] });
  const s = live(base, bare);
  assert.equal(s.state.assessment.canSave, false);
  assert.deepEqual(unadjudicatedFacts(s), [{ channel: 'phone' }]);
  assert.match(s.state.assessment.blockers.find((b) => b.code === 'unadjudicated-assignment').message, /channel="phone" \(manual to express\)/);
  assert.equal(s.approve(REVIEWER).ok, false);
  assert.equal(s.save().ok, false);
  const offline = resealReview({ kind: 'amendment', base, candidate: bare, selected: { channel: 'phone' } });
  assert.equal(offline.evidence.passed, false, 'the offline review no longer says passed');
  // the owner's explicit decision for that assignment is the only thing that lifts it
  assert.equal(s.adjudicateChange({ channel: 'phone' }).ok, true);
  assert.equal(s.state.assessment.canSave, true, JSON.stringify(s.state.assessment.blockers));
  assert.deepEqual(s.state.assessment.impacts.changed.map((c) => c.facts), [{ channel: 'phone' }]);
  assert.equal(s.approve(REVIEWER).ok, true);
  assert.equal(s.save().ok, true);
  const receipt = JSON.parse(s.files('receipt').text);
  assert.equal(verifyReceipt(receipt, { checker: audit }).approval.bound, true);
  // the same pass through the supplied case
  const supplied = mk(p, { rules: [...p.rules, p.change.rule], precedents: [...p.precedents, p.change.cases[0]] });
  assert.equal(preview(base, supplied).code, 0);
  const sealed = resealReview({ kind: 'amendment', base, candidate: supplied, selected: { channel: 'phone' } });
  assert.equal(sealed.evidence.passed, true);
  assert.equal(replayRoot(sealed).out.adoption.eligible, true);
});

test('adjudicateChange records only what the owner names, never a result that is not decided, and never replaces a case', () => {
  const p = PROFILES[2];
  const base = baseOf(p);
  const s = live(base, mk(p, { rules: [...p.rules, p.change.rule] }));
  assert.equal(s.adjudicateChange({ tier: 'free', channel: 'chat' }).code, 'not-open', 'an assignment that did not change is not open');
  assert.equal(s.adjudicateChange({ tier: 'pro' }).code, 'not-open', 'incomplete facts are not an assignment');
  assert.equal(s.state.assessment.canSave, false);
  assert.equal(s.adjudicateChange({ tier: 'pro', channel: 'chat' }).ok, true);
  assert.deepEqual(unadjudicatedFacts(s), [{ tier: 'pro', channel: 'email' }], 'one of the two is still open');
  assert.equal(s.approve(REVIEWER).ok, false);
  // a case that names these facts with another result is kept, not replaced
  const clash = mk(p, { rules: [...p.rules, p.change.rule], precedents: [...p.precedents, { id: 'pro-email-old', facts: { tier: 'pro', channel: 'email' }, expected: 'queue' }] });
  const t = live(base, clash);
  assert.equal(t.adjudicateChange({ tier: 'pro', channel: 'email' }).code, 'case-contradicts');
  assert.equal(t.state.assessment.canSave, false);
  assert.equal(JSON.parse(t.state.proposalText).precedents.filter((c) => c.id === 'pro-email-old').length, 1);
});

test('an approval given before the owner adjudicates a change does not survive the edit', () => {
  const p = PROFILES[4];
  const base = baseOf(p);
  const s = live(base, mk(p, { rules: [...p.rules, p.change.rule], precedents: [...p.precedents, p.change.cases[0]] }));
  assert.equal(s.approve(REVIEWER).ok, true);
  // removing the case that adjudicates the change blocks the review and withdraws the approval
  const without = JSON.parse(s.state.proposalText);
  without.precedents = without.precedents.filter((c) => c.id !== 'c-closed');
  s.editProposal(text(without));
  assert.equal(s.state.assessment.canSave, false);
  assert.equal(s.state.approval, null);
  assert.equal(s.save().ok, false);
});
