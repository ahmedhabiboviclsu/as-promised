// Real CLI runs of the draft workflow, in an owned temporary directory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { bin, example, node, readJson, tree, withTmp } from './helpers.mjs';
import { preparePolicy } from '../../src/audit.mjs';

const cli = (args, cwd) => node(bin('loom-policy.mjs'), args, { cwd });
const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');

function workspace(dir) {
  const policy = path.join(dir, 'policy.json');
  copyFileSync(example('policy.json'), policy);
  copyFileSync(example('change-safe.json'), path.join(dir, 'change-safe.json'));
  copyFileSync(example('change-unsafe.json'), path.join(dir, 'change-unsafe.json'));
  return policy;
}

test('draft, preview, promote: the documented example, end to end', async () => {
  await withTmp((dir) => {
    const policy = workspace(dir);
    const live = sha(policy);

    const d = cli(['draft', '--policy', 'policy.json', '--change', 'change-safe.json', '--out', 'draft.json'], dir);
    assert.equal(d.code, 0, d.err);
    const draft = readJson(path.join(dir, 'draft.json'));
    assert.equal(draft.status, 'draft');
    assert.ok(draft.proposedRules.every((r) => r.status === 'draft'));

    // Inert: the audit gives the same answers with the draft rule present.
    const prec = readJson(policy).book.precedents;
    const review = { candidate: { book: { precedents: [...prec, { id: 'probe', facts: { condition: 'unopened', window: 'outside' }, expected: 'no_refund' }] } } };
    const rows = preparePolicy(draft.document).audit(review).cases;
    assert.equal(rows.find((c) => c.id === 'probe').status, 'upheld', 'draft rule does not decide');

    const p = cli(['preview', '--policy', 'policy.json', '--draft', 'draft.json'], dir);
    assert.equal(p.code, 0, p.err);
    const preview = JSON.parse(p.out);
    assert.equal(preview.verdict, 'pass');
    assert.equal(preview.expectationsChecked, 3);
    assert.deepEqual(preview.unmetExpectations, []);
    assert.equal(preview.changedDecisions.length, 1);
    assert.match(preview.digest, /^[0-9a-f]{64}$/);

    const pr = cli(['promote', '--policy', 'policy.json', '--draft', 'draft.json', '--digest', preview.digest, '--reviewed-by', 'Test Owner', '--note', 'checked in test', '--out', 'policy.proposed.json'], dir);
    assert.equal(pr.code, 0, pr.err);
    const promoted = readJson(path.join(dir, 'policy.proposed.json'));
    assert.equal(promoted.book.rules.find((r) => r.id === 'R3').status, 'approved');
    assert.deepEqual(promoted.book.precedents, readJson(policy).book.precedents, 'expectations are carried over unchanged');
    const side = readJson(path.join(dir, 'policy.proposed.json.promotion.json'));
    assert.equal(side.reviewedBy, 'Test Owner');
    assert.deepEqual(side.attestation, { source: 'invoker', verified: false });
    assert.equal(side.promotedDigest, preview.digest);

    assert.equal(sha(policy), live, 'the live policy file is never modified');
  });
});

test('an unsafe draft previews as exit 1 and cannot be promoted', async () => {
  await withTmp((dir) => {
    const policy = workspace(dir);
    const live = sha(policy);
    assert.equal(cli(['draft', '--policy', 'policy.json', '--change', 'change-unsafe.json', '--out', 'draft.json'], dir).code, 0);
    const p = cli(['preview', '--policy', 'policy.json', '--draft', 'draft.json'], dir);
    assert.equal(p.code, 1);
    const out = JSON.parse(p.out);
    assert.equal(out.verdict, 'fail');
    assert.equal(out.unmetExpectations.length, 1);
    const [u] = out.unmetExpectations;
    assert.equal(u.id, 'opened-within');
    assert.equal(u.expected, 'store_credit');
    assert.equal(u.nowDecides, 'no_refund');
    assert.deepEqual(u.baseSource.map((c) => c.id), ['R2']);
    assert.deepEqual(u.laterSource.map((c) => c.id), ['R4']);
    const pr = cli(['promote', '--policy', 'policy.json', '--draft', 'draft.json', '--digest', out.digest, '--reviewed-by', 'Test Owner', '--out', 'x.json'], dir);
    assert.equal(pr.code, 1);
    assert.match(pr.err, /promotion refused/);
    assert.ok(!existsSync(path.join(dir, 'x.json')));
    assert.equal(sha(policy), live);
  });
});

test('promotion needs a named reviewer and the digest of the current preview', async () => {
  await withTmp((dir) => {
    workspace(dir);
    cli(['draft', '--policy', 'policy.json', '--change', 'change-safe.json', '--out', 'draft.json'], dir);
    const { digest } = JSON.parse(cli(['preview', '--policy', 'policy.json', '--draft', 'draft.json'], dir).out);
    const base = ['promote', '--policy', 'policy.json', '--draft', 'draft.json', '--out', 'out.json'];
    assert.equal(cli([...base, '--digest', digest], dir).code, 2, 'no reviewer');
    assert.equal(cli([...base, '--digest', digest, '--reviewed-by', '  '], dir).code, 2, 'blank reviewer');
    assert.equal(cli([...base, '--reviewed-by', 'A'], dir).code, 2, 'no digest');
    assert.equal(cli([...base, '--reviewed-by', 'A', '--digest', '0'.repeat(64)], dir).code, 2, 'wrong digest');
    assert.ok(!existsSync(path.join(dir, 'out.json')));
  });
});

test('stale or hand-edited drafts are rejected', async () => {
  await withTmp((dir) => {
    const policy = workspace(dir);
    cli(['draft', '--policy', 'policy.json', '--change', 'change-safe.json', '--out', 'draft.json'], dir);
    const draftFile = path.join(dir, 'draft.json');
    const original = readFileSync(draftFile, 'utf8');

    const d = JSON.parse(original);
    d.proposedRules[0].then.decide = 'refund';
    writeFileSync(draftFile, JSON.stringify(d));
    const edited = cli(['preview', '--policy', 'policy.json', '--draft', 'draft.json'], dir);
    assert.equal(edited.code, 2);
    assert.match(edited.err, /edited by hand/);

    const d2 = JSON.parse(original);
    d2.proposedRules[0].status = 'approved';
    writeFileSync(draftFile, JSON.stringify(d2));
    assert.match(cli(['preview', '--policy', 'policy.json', '--draft', 'draft.json'], dir).err, /status "draft"/);

    writeFileSync(draftFile, original);
    const live = readJson(policy);
    live.book.rules[0].source = live.book.rules[0].source.replace('listed', 'named');
    live.source = live.source.replace('listed', 'named');
    writeFileSync(policy, JSON.stringify(live));
    assert.match(cli(['preview', '--policy', 'policy.json', '--draft', 'draft.json'], dir).err, /live policy changed/);
  });
});

test('a change cannot alter existing rules, expectations or status, and files are never overwritten', async () => {
  await withTmp((dir) => {
    workspace(dir);
    const change = readJson(path.join(dir, 'change-safe.json'));
    const attempt = (mutate, pattern) => {
      const c = structuredClone(change);
      mutate(c);
      writeFileSync(path.join(dir, 'c.json'), JSON.stringify(c));
      const r = cli(['draft', '--policy', 'policy.json', '--change', 'c.json', '--out', 'd.json'], dir);
      assert.equal(r.code, 2, r.out);
      assert.match(r.err, pattern);
    };
    attempt((c) => { c.rules[0].id = 'R1'; }, /already exists/);
    attempt((c) => { c.rules[0].status = 'approved'; }, /unsupported field "status"/);
    attempt((c) => { c.rules[0].expected = 'refund'; }, /unsupported field "expected"/);
    attempt((c) => { c.schema = 'other'; }, /schema/);
    attempt((c) => { c.rules[0].when = { condition: 'nonsense' }; }, /invalid/);
    assert.ok(!existsSync(path.join(dir, 'd.json')));
    assert.equal(cli(['draft', '--policy', 'policy.json', '--change', 'change-safe.json', '--out', 'policy.json'], dir).code, 2, 'cannot target the live policy');
    assert.equal(cli(['draft', '--policy', 'policy.json', '--change', 'change-safe.json', '--out', 'd.json'], dir).code, 0);
    assert.equal(cli(['draft', '--policy', 'policy.json', '--change', 'change-safe.json', '--out', 'd.json'], dir).code, 2, 'existing output is not overwritten');
    assert.deepEqual(tree(dir).sort(), ['c.json', 'change-safe.json', 'change-unsafe.json', 'd.json', 'policy.json']);
  });
});
