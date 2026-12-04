// The four replay-compat commands. Each returns an exit code: 0 ok, 1 refused (tamper, mismatch, bad evidence), 2 usage or unreadable input.
import { ReplayError } from '../../web/public/js/features/replay-compat-engine.mjs';
import {
  rcEncodeCase, rcDecodeCase, rcMakePackage, rcOpenPackage, rcShareLink, rcParseShareLink, rcPolicyHash, RC_PACKAGE_FORMAT, rcFiniteDoc,
} from '../../web/public/js/features/replay-compat-codec.mjs';
import { readPolicy, readFacts, readText, readJson, parseJson, writeOut, parseArgs, intFlag, UsageError, classifyPolicy } from './io.mjs';
import { evaluateCase } from './evaluate.mjs';
import { replayDocument, parseReplayInput } from './replay.mjs';
import { renderResult, renderCase } from './readable.mjs';
import { buildConsultHtml } from './html.mjs';

const defaultIo = { out: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) };
const json = (v) => `${JSON.stringify(v, null, 2)}\n`;

export const COMMANDS = Object.freeze({
  'case-reference': { run: caseReference, usage: 'case-reference --policy <file> [--facts <json|file>] [--set name=value ...] [--goal <output>] [--json]' },
  'open-reference': { run: openReference, usage: 'open-reference <reference> --policy <file> [--evaluate] [--limit N] [--json]' },
  'case-package': { run: casePackage, usage: 'case-package create --policy <file> [--facts <json|file>] [--set name=value ...] [--goal <output>] [--out <file>]\n       case-package open <package|link> [--evaluate] [--policy-out <file>] [--json]\n       case-package link <package> [--origin <url>] [--route consult|expenses]\n       case-package html <package> [--out <file>] [--title <text>] [--route consult|expenses]' },
  replay: { run: replay, usage: 'replay <file|link|-> [--current <policy> [--current-against baseline|candidate]] [--limit N] [--typed-workflows <module>] [--strict-source] [--json]' },
});

function refusal(io, e, asJson) {
  const body = { ok: false, refused: [e.code ?? 'refused'], error: { code: e.code ?? 'refused', message: e.message } };
  io.out(asJson ? json(body) : `REFUSED  ${body.error.code}: ${e.message}\n`);
  return 1;
}

async function caseReference(argv, io) {
  const { flags } = parseArgs(argv, { policy: 'string', facts: 'string', set: 'multi', goal: 'string', json: 'boolean' });
  if (!flags.policy) throw new UsageError('--policy is required.');
  const { kind, doc } = readPolicy(flags.policy);
  const facts = readFacts(flags.facts, flags.set);
  const code = rcEncodeCase(kind, doc, { facts, goal: flags.goal ?? null });
  io.out(flags.json ? json({ code, kind, policyHash: rcPolicyHash(kind, doc), goal: flags.goal ?? null, answered: Object.keys(facts) }) : `${code}\n`);
  return 0;
}

async function openReference(argv, io) {
  const { flags, positional } = parseArgs(argv, { policy: 'string', evaluate: 'boolean', limit: 'string', json: 'boolean' });
  if (positional.length !== 1) throw new UsageError('Give exactly one reference.');
  if (!flags.policy) throw new UsageError('--policy is required.');
  const { kind, doc } = readPolicy(flags.policy);
  const code = positional[0] === '-' ? readText('-').trim() : positional[0];
  let opened;
  try { opened = rcDecodeCase(kind, doc, code); } catch (e) { if (e instanceof ReplayError) return refusal(io, e, flags.json); throw e; }
  const out = { ok: true, kind, policyHash: opened.policyHash, goal: opened.goal, facts: opened.facts };
  let decision = null;
  if (flags.evaluate) {
    try { decision = evaluateCase(kind, doc, { facts: opened.facts, goal: opened.goal }, { limit: intFlag(flags.limit, undefined, 'limit') }); } catch (e) { if (e instanceof ReplayError) return refusal(io, e, flags.json); throw e; }
    out.decision = decision;
  }
  io.out(flags.json ? json(out) : `${renderCase({ goal: out.goal, facts: out.facts }, decision).join('\n')}\n`);
  return 0;
}

function loadPackage(arg) {
  const text = arg === '-' ? readText('-') : /loom-case\/v1\//.test(arg) ? arg : readText(arg, 'package file');
  const pkg = parseReplayInput(text);
  if (pkg?.format !== RC_PACKAGE_FORMAT) throw new UsageError(`Not a ${RC_PACKAGE_FORMAT} document or #loom-case/v1 link.`);
  return pkg;
}

async function casePackage(argv, io) {
  const [sub, ...rest] = argv;
  if (!['create', 'open', 'link', 'html'].includes(sub)) throw new UsageError('Subcommand must be create, open, link or html.');
  if (sub === 'create') {
    const { flags } = parseArgs(rest, { policy: 'string', facts: 'string', set: 'multi', goal: 'string', out: 'string' });
    if (!flags.policy) throw new UsageError('--policy is required.');
    const { kind, doc } = readPolicy(flags.policy);
    const pkg = rcMakePackage(kind, doc, { facts: readFacts(flags.facts, flags.set), goal: flags.goal ?? null });
    writeOut(flags.out, `${JSON.stringify(pkg)}\n`);
    return 0;
  }
  const { flags, positional } = parseArgs(rest, { evaluate: 'boolean', 'policy-out': 'string', json: 'boolean', origin: 'string', route: 'string', out: 'string', title: 'string' });
  if (positional.length !== 1) throw new UsageError('Give exactly one package file or link.');
  const pkg = loadPackage(positional[0]);
  try {
    if (sub === 'open') {
      const opened = rcOpenPackage(pkg);
      if (flags['policy-out']) writeOut(flags['policy-out'], `${JSON.stringify(opened.doc, null, 2)}\n`);
      const out = { ok: true, kind: opened.kind, policyHash: opened.policyHash, goal: opened.goal, facts: opened.facts };
      let decision = null;
      if (flags.evaluate) {
        decision = evaluateCase(opened.kind, opened.kind === 'finite-v1' ? rcFiniteDoc(opened.doc) : opened.doc, { facts: opened.facts, goal: opened.goal });
        out.decision = decision;
      }
      io.out(flags.json ? json(out) : `${renderCase({ goal: out.goal, facts: out.facts }, decision).join('\n')}\n`);
      return 0;
    }
    rcOpenPackage(pkg); // links and pages are made only from packages that verify
    if (sub === 'link') {
      io.out(`${rcShareLink(pkg, { origin: flags.origin ?? '', route: flags.route ?? 'consult' })}\n`);
      return 0;
    }
    writeOut(flags.out, buildConsultHtml(pkg, { title: flags.title, route: flags.route ?? 'consult' }));
    return 0;
  } catch (e) {
    if (e instanceof ReplayError) return refusal(io, e, flags.json);
    throw e;
  }
}

async function replay(argv, io) {
  const { flags, positional } = parseArgs(argv, { current: 'string', 'current-against': 'string', limit: 'string', 'typed-workflows': 'string', 'strict-source': 'boolean', json: 'boolean' });
  if (positional.length !== 1) throw new UsageError('Give exactly one file, link or - for stdin.');
  if (flags['current-against'] !== undefined && !['baseline', 'candidate'].includes(flags['current-against'])) throw new UsageError('--current-against is baseline or candidate.');
  if (flags['current-against'] !== undefined && !flags.current) throw new UsageError('--current-against needs --current <policy>.');
  const arg = positional[0];
  let doc;
  try { doc = /^\S*loom-case\/v1\//.test(arg) ? parseReplayInput(arg) : parseReplayInput(readText(arg, 'file')); } catch (e) {
    if (e instanceof UsageError) throw e;
    if (e instanceof ReplayError) return refusal(io, e, flags.json);
    throw new UsageError(`The input is not valid JSON: ${e.message}`);
  }
  let result;
  try {
    result = await replayDocument(doc, {
      currentPolicy: flags.current ? readJson(flags.current, 'current policy') : undefined,
      limit: intFlag(flags.limit, undefined, 'limit'),
      typedWorkflowsPath: flags['typed-workflows'],
      strictSource: flags['strict-source'],
      currentAgainst: flags['current-against'],
    });
  } catch (e) {
    if (e instanceof ReplayError && e.code === 'unknown-format') throw new UsageError(e.message);
    if (e instanceof ReplayError) return refusal(io, e, flags.json);
    throw e;
  }
  io.out(flags.json ? json(result) : renderResult(result));
  return result.ok ? 0 : 1;
}

export async function runCli(name, argv, io = defaultIo) {
  const cmd = COMMANDS[name];
  if (!cmd) { io.err(`Unknown command ${name}.\n`); return 2; }
  if (argv.includes('--help') || argv.includes('-h')) { io.out(`usage: ${cmd.usage}\n`); return 0; }
  try {
    return await cmd.run(argv, io);
  } catch (e) {
    if (e instanceof UsageError) { io.err(`${name}: ${e.message}\nusage: ${cmd.usage}\n`); return 2; }
    if (e instanceof ReplayError) { io.err(`${name}: ${e.code}: ${e.message}\n`); return 2; }
    throw e;
  }
}

export { classifyPolicy, parseJson };
