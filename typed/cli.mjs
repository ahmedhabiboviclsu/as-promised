#!/usr/bin/env node
// typed-eval: evaluate a loom-typed-1 policy against inputs. Local and offline.
//
//   typed-eval <policy.json> <inputs.json|-> [--outputs a,b] [--evidence result|deciding|full] [--compact]
//
// Prints one JSON document on stdout. Failures print {"error":{code,message,...}} on stderr and exit 2.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const USAGE = 'usage: typed-eval <policy.json> <inputs.json|-> [--outputs a,b] [--evidence result|deciding|full] [--compact]';

class UsageError extends Error { constructor(m) { super(m); this.code = 'USAGE'; } }

function parseArgs(argv) {
  const pos = [];
  const opt = { evidence: 'full', compact: false, outputs: undefined, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { if (i + 1 >= argv.length) throw new UsageError(`${a} needs a value`); return argv[++i]; };
    if (a === '--help' || a === '-h') opt.help = true;
    else if (a === '--compact') opt.compact = true;
    else if (a === '--outputs') opt.outputs = val().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--evidence') opt.evidence = val();
    else if (a.startsWith('--')) throw new UsageError(`unknown option ${a}`);
    else pos.push(a);
  }
  return { pos, opt };
}

async function readStdin(stdin) {
  const chunks = [];
  for await (const c of stdin) chunks.push(typeof c === 'string' ? Buffer.from(c, 'utf8') : c);
  return Buffer.concat(chunks).toString('utf8');
}

// Returns the exit code. io = { stdout, stderr, stdin, cwd } for tests; defaults to the process.
export async function main(argv, io = {}) {
  const out = io.stdout ?? ((s) => process.stdout.write(s));
  const err = io.stderr ?? ((s) => process.stderr.write(s));
  const cwd = io.cwd ?? process.cwd();
  try {
    const { pos, opt } = parseArgs(argv);
    if (opt.help) { out(`${USAGE}\n`); return 0; }
    if (pos.length !== 2) throw new UsageError(`expected a policy file and an inputs file. ${USAGE}`);
    if (!['result', 'deciding', 'full'].includes(opt.evidence)) throw new UsageError('--evidence must be result, deciding or full');
    const { prepareTyped, evaluate, parseJsonText } = await import('./index.mjs');
    const read = (p) => readFile(resolve(cwd, p), 'utf8').catch((e) => { throw new UsageError(`cannot read ${p}: ${e.code ?? e.message}`); });
    const policyText = await read(pos[0]);
    const inputText = pos[1] === '-' ? await readStdin(io.stdin ?? process.stdin) : await read(pos[1]);
    let result;
    try {
      const prepared = prepareTyped(parseJsonText(policyText, pos[0]));
      result = evaluate(prepared, parseJsonText(inputText, pos[1]), { outputs: opt.outputs, evidence: opt.evidence });
    } catch (nativeError) {
      // A public loom-typed-1 policy that the native reader refuses runs on the public runtime, as the root typed-eval does.
      // Native policies keep their native path; when both readers refuse, the native error is the one reported.
      result = await publicEvaluate(parseJsonText(policyText, pos[0]), parseJsonText(inputText, pos[1]), opt).catch(() => null);
      if (result === null) throw nativeError;
    }
    out(`${JSON.stringify(result, null, opt.compact ? 0 : 2)}\n`);
    return 0;
  } catch (e) {
    const body = { code: e.code ?? 'ERROR', message: e.message };
    if (e.step !== undefined) body.step = e.step;
    if (e.detail !== undefined) body.detail = e.detail;
    err(`${JSON.stringify({ error: body })}\n`);
    return 2;
  }
}

// The public evaluation with the same report shape as the root typed-eval: outputs; deciding unless evidence is result;
// trace at evidence full. Throws when the public runtime refuses the policy or the facts.
async function publicEvaluate(policy, facts, opt) {
  const { compilePublicTyped } = await import('./public-runtime.mjs');
  const wantTrace = opt.evidence === 'full';
  const full = compilePublicTyped(policy).evaluate(facts, { trace: wantTrace });
  const r = { outputs: full.outputs };
  if (opt.evidence !== 'result') r.deciding = full.deciding;
  if (wantTrace) r.trace = full.trace;
  if (opt.outputs) {
    const keep = new Set(opt.outputs);
    for (const part of ['outputs', 'deciding']) if (r[part]) r[part] = Object.fromEntries(Object.entries(r[part]).filter(([k]) => keep.has(k)));
  }
  return r;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
