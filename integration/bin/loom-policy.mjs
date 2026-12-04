#!/usr/bin/env node
// Draft-only policy changes. Never edits the live policy file.
//   draft   --policy P --change C --out D
//   preview --policy P --draft D                  exit 0 pass, 1 expectation not honored
//   promote --policy P --draft D --digest H --reviewed-by NAME --out NEWPOLICY [--note TEXT]
// Exit 2 usage or unusable input.
import { parseArgs } from 'node:util';
import path from 'node:path';
import { DraftError, makeDraft, previewDraft, promoteDraft, readText, writeNew } from '../src/drafts.mjs';

const USAGE = `usage:
  loom-policy.mjs draft   --policy P --change C --out DRAFT
  loom-policy.mjs preview --policy P --draft DRAFT
  loom-policy.mjs promote --policy P --draft DRAFT --digest HEX --reviewed-by NAME --out NEWPOLICY [--note TEXT]

Files named by --out must not exist. The live policy is only read.`;

const fail = (msg, code = 2) => { process.stderr.write(`${msg}\n`); process.exit(code); };
const [cmd, ...rest] = process.argv.slice(2);
if (!['draft', 'preview', 'promote'].includes(cmd)) fail(`${cmd ? `unknown command ${cmd}\n` : ''}${USAGE}`);

let v;
try {
  ({ values: v } = parseArgs({
    args: rest, strict: true,
    options: { policy: { type: 'string' }, change: { type: 'string' }, draft: { type: 'string' }, out: { type: 'string' }, digest: { type: 'string' }, 'reviewed-by': { type: 'string' }, note: { type: 'string' } },
  }));
} catch (e) { fail(`${e.message}\n${USAGE}`); }

const need = (...names) => { for (const n of names) if (!v[n]) fail(`--${n} is required\n${USAGE}`); };
const json = (x) => process.stdout.write(`${JSON.stringify(x, null, 2)}\n`);

try {
  need('policy');
  const policyText = readText(v.policy);
  if (cmd === 'draft') {
    need('change', 'out');
    if (path.resolve(v.out) === path.resolve(v.policy)) fail('--out must not be the live policy file');
    const d = makeDraft({ policyText, changeText: readText(v.change) });
    writeNew(v.out, `${JSON.stringify(d, null, 2)}\n`);
    json({ wrote: v.out, status: 'draft', proposedRuleIds: d.proposedRules.map((r) => r.id), note: 'Draft rules are inert until promoted. Run preview next.' });
  } else if (cmd === 'preview') {
    need('draft');
    const p = previewDraft({ draftText: readText(v.draft), policyText });
    json({
      verdict: p.verdict,
      digest: p.digest,
      expectationsChecked: p.review.baselineExpectations.length,
      unmetExpectations: p.unmet,
      findings: p.review.findings,
      rules: p.review.rules,
      changedDecisions: p.review.decisionChanges,
      next: p.verdict === 'pass'
        ? 'A person reviews this output, then runs promote with this digest and their name. Nothing was written.'
        : 'Not promotable. Fix the draft; approved expectations are not edited here. Nothing was written.',
    });
    process.exitCode = p.verdict === 'pass' ? 0 : 1;
  } else {
    need('draft', 'digest', 'reviewed-by', 'out');
    for (const f of [v.policy, v.draft]) if (path.resolve(v.out) === path.resolve(f)) fail('--out must be a new file, not an input');
    const r = promoteDraft({ draftText: readText(v.draft), policyText, reviewedBy: v['reviewed-by'], digest: v.digest, reviewNote: v.note });
    writeNew(v.out, `${JSON.stringify(r.policy, null, 2)}\n`);
    const sidecar = `${v.out}.promotion.json`;
    writeNew(sidecar, `${JSON.stringify(r.promotion, null, 2)}\n`);
    json({ wrote: [v.out, sidecar], next: 'Open a pull request that replaces the live policy with the new file. The review check still runs on it.' });
  }
} catch (e) {
  if (e instanceof DraftError) fail(`error: ${e.message}`, e.message.startsWith('promotion refused') ? 1 : 2);
  if (e.code === 'ENOENT') fail(`error: ${e.message}`);
  throw e;
}
