#!/usr/bin/env node
// node cli.js <command> ... ; see README.md. Errors: JSON on stderr, exit 2.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { prepare, CalcError } from './src/engine.js';
import { rateSheetToPolicy } from './src/authoring.js';
import { consult, whatIf, draftCase, saveCase } from './src/consult.js';
import { compareRevisions } from './src/amend.js';
import { policyFingerprint, caseLink, openCaseLink, makeReceipt, verifyReceipt } from './src/share.js';
import { createArtifact } from './src/artifact.js';
import { loadRuntimeSource } from './src/node.js';

const load = (p) => {
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch (e) { throw new CalcError('BAD_FILE', `cannot read JSON from ${p}: ${e.message}`); }
};
const usage = (m) => { throw new CalcError('USAGE', m); };
const pos = [], opt = {};
let parseError = null;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith('--')) {
    if (i + 1 >= argv.length) { parseError = `${argv[i]} needs a value`; break; }
    (opt[argv[i].slice(2)] ||= []).push(argv[i + 1]); i++;
  } else pos.push(argv[i]);
}
const one = (k) => (opt[k] ? opt[k][opt[k].length - 1] : undefined);
const num = (k) => { const v = one(k); if (v === undefined) return undefined; if (!/^\d+$/.test(v)) usage(`--${k} must be a whole number`); return Number(v); };
const out = (o) => console.log(JSON.stringify(o, null, 2));
const need = (n, msg) => { if (pos.length < n) usage(msg); };
const [cmd, a, b, c] = pos;

function knownFrom(file) {
  const k = file ? load(file) : {};
  for (const s of opt.set || []) {
    const i = s.indexOf('=');
    if (i < 1) usage('--set needs fact=value');
    const raw = s.slice(i + 1);
    let v = raw; try { v = JSON.parse(raw); } catch { /* plain text */ }
    k[s.slice(0, i)] = v;
  }
  return k;
}

try {
  if (parseError) usage(parseError);
  if (!cmd) usage('commands: run prove counter check facts sheet fingerprint consult whatif draft-case save-case compare link open-link receipt verify artifact');
  const limit = num('limit');
  switch (cmd) {
    case 'sheet': need(2, 'sheet <ratesheet.json>'); out(rateSheetToPolicy(load(a))); break;
    case 'compare': need(4, 'compare <old.json> <new.json> <cases.json>'); { const cf = load(c); out(compareRevisions(load(a), load(b), Array.isArray(cf) ? cf : cf.cases)); } break;
    case 'fingerprint': need(2, 'fingerprint <policy.json>'); out({ policyFingerprint: policyFingerprint(load(a)), authenticated: false }); break;
    case 'open-link': need(3, 'open-link <policy.json> <link>'); out(openCaseLink(b, load(a))); break;
    case 'verify': { need(3, 'verify <policy.json> <receipt.json>'); const r = verifyReceipt(load(b), load(a)); out(r); if (!r.ok) process.exitCode = 3; break; }
    default: {
      need(2, `${cmd} <policy.json> ...`);
      const policy = load(a), p = prepare(policy);
      switch (cmd) {
        case 'check': out({ ok: true, name: p.name, policyFingerprint: policyFingerprint(policy) }); break;
        case 'facts': out(p.describeFacts()); break;
        case 'run': out(p.run(knownFrom(b))); break;
        case 'prove': out(p.prove(knownFrom(b), limit ? { limit } : {})); break;
        case 'counter': if (one('expect') === undefined) usage('counter needs --expect'); out(p.counterexamples(knownFrom(b), one('expect'), limit ? { limit } : {})); break;
        case 'consult': {
          const k = knownFrom(b);
          out(consult(p, k, { target: one('target'), ...(limit ? { limit } : {}) }));
          break;
        }
        case 'whatif': {
          out(whatIf(p, knownFrom(b), { target: one('target'), maxInputs: num('max-inputs') ?? 2, ...(limit ? { limit } : {}), candidates: one('candidates') ? load(one('candidates')) : {} }));
          break;
        }
        case 'draft-case': out(draftCase(p, knownFrom(b), { id: one('id'), fingerprint: policyFingerprint(policy) })); break;
        case 'save-case': {
          const draft = draftCase(p, knownFrom(b), { id: one('id'), fingerprint: policyFingerprint(policy) });
          const file = one('cases') && existsSync(one('cases')) ? load(one('cases')) : null;
          const saved = saveCase(file, draft, { expected: one('expected'), kind: one('kind'), chosenBy: one('chosen-by') });
          if (!one('out')) usage('save-case needs --out <cases.json>');
          writeFileSync(one('out'), JSON.stringify(saved, null, 2) + '\n');
          out({ saved: draft.id, file: one('out'), cases: saved.cases.length });
          break;
        }
        case 'link': out({ link: caseLink(policy, knownFrom(b)), authenticated: false }); break;
        case 'receipt': out(makeReceipt(policy, knownFrom(b))); break;
        case 'artifact': {
          if (!one('out')) usage('artifact needs --out <file.html>');
          const html = createArtifact({ policy, runtimeSource: loadRuntimeSource(), known: knownFrom(one('known')) });
          writeFileSync(one('out'), html);
          out({ written: one('out'), bytes: Buffer.byteLength(html), policyFingerprint: policyFingerprint(policy) });
          break;
        }
        default: usage(`unknown command ${cmd}`);
      }
    }
  }
} catch (e) {
  if (!(e instanceof CalcError)) throw e;
  console.error(JSON.stringify({ error: { code: e.code, message: e.message, ...(e.detail ? { detail: e.detail } : {}) } }));
  process.exit(2);
}
