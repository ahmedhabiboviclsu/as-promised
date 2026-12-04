// Node adapter for the public explore API: files in, JSON out. Only this file touches the file system.
//
//   consult <policy.json> [<facts.json|inline-json>] [--goal o] [--evidence result|trace|full]
//   probe   <policy.json> [<facts>] [--goal o] [--focus a,b] [--interactions] [--limits json]
//   what-if <policy.json> [<facts>] [--goal o] [--target json] [--editable a,b] [--limits json]
//   seal    <policy.json> [<facts>] [--goal o]     prints the loom-typed-case-1 receipt
//   replay  <case.json> [--current policy.json]
//
// A facts argument that starts with "{" is inline JSON; otherwise it is a file. Exit codes: 0 report, 1 replay not
// faithful, 2 usage or input error (one JSON error on stderr). Nothing is written except to stdout/stderr.
import { runExplore, EXPLORE_COMMANDS } from './public-explore.mjs';
import { TypedError } from './public-explore-core.mjs';

export const USAGE = [
  'usage: public-explore consult <policy.json> [<facts.json|inline-json>] [--goal output] [--evidence result|trace|full]',
  '       public-explore probe   <policy.json> [<facts>] [--goal output] [--focus a,b] [--interactions] [--limits json]',
  '       public-explore what-if <policy.json> [<facts>] [--goal output] [--target json] [--editable a,b] [--limits json]',
  '       public-explore seal    <policy.json> [<facts>] [--goal output]',
  '       public-explore replay  <case.json> [--current policy.json]',
].join('\n');

const MAX_FILE_CHARS = 9_000_000;
const VALUED = { consult: ['goal', 'evidence'], probe: ['goal', 'focus', 'limits'], 'what-if': ['goal', 'target', 'editable', 'limits'], seal: ['goal'], replay: ['current'] };
const SWITCHES = { probe: ['interactions'] };

function parseArgs(argv) {
  const pos = [];
  const opt = {};
  let help = false;
  const command = argv[0];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') help = true;
    else if (a === '--json') continue;
    else if (a.startsWith('--')) {
      const k = a.slice(2);
      if ((SWITCHES[command] ?? []).includes(k)) opt[k] = true;
      else if ((VALUED[command] ?? []).includes(k)) { if (i + 1 >= argv.length) throw new TypedError('USAGE', `--${k} needs a value`); opt[k] = argv[++i]; } else throw new TypedError('USAGE', `unknown option ${a.slice(0, 40)}`);
    } else pos.push(a);
  }
  return { pos, opt, help };
}

function parseJson(text, label) {
  try { return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); } catch (e) { throw new TypedError('BAD_JSON', `${label} is not valid JSON: ${e.message}`); }
}

// Run the explore command line. io = { stdout, stderr, cwd } (all optional). Returns the exit code.
export async function runExploreCli(argv, io = {}) {
  const out = io.stdout ?? ((s) => process.stdout.write(s));
  const err = io.stderr ?? ((s) => process.stderr.write(s));
  try {
    if (argv.length === 0) { out(`${USAGE}\n`); return 2; }
    if (argv[0] === '--help' || argv[0] === '-h') { out(`${USAGE}\n`); return 0; }
    const command = argv[0];
    if (!EXPLORE_COMMANDS.includes(command)) throw new TypedError('USAGE', `unknown command ${JSON.stringify(command)}\n${USAGE}`);
    const { pos, opt, help } = parseArgs(argv);
    if (help) { out(`${USAGE}\n`); return 0; }
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const readJson = async (file, label) => {
      let text;
      try { text = await fs.readFile(path.resolve(io.cwd ?? process.cwd(), file), 'utf8'); } catch (e) { throw new TypedError('USAGE', `cannot read ${label} ${file}: ${e.code ?? e.message}`); }
      if (text.length > MAX_FILE_CHARS) throw new TypedError('TOO_LARGE', `${file} is larger than ${MAX_FILE_CHARS} characters`);
      return parseJson(text, file);
    };
    const names = (s) => s.split(',').map((x) => x.trim()).filter(Boolean);
    const input = {};
    if (command === 'replay') {
      if (pos.length !== 1) throw new TypedError('USAGE', `replay needs <case.json>\n${USAGE}`);
      input.receipt = await readJson(pos[0], 'case');
      if (opt.current !== undefined) input.current = await readJson(opt.current, 'current policy');
    } else {
      if (pos.length < 1 || pos.length > 2) throw new TypedError('USAGE', `${command} needs <policy.json> and optionally <facts>\n${USAGE}`);
      input.policy = await readJson(pos[0], 'policy');
      if (pos.length === 2) input.facts = pos[1].trimStart().startsWith('{') ? parseJson(pos[1], 'facts') : await readJson(pos[1], 'facts');
      if (opt.goal !== undefined) input.goal = opt.goal;
      if (opt.evidence !== undefined) input.evidence = opt.evidence;
      if (opt.focus !== undefined) input.focus = names(opt.focus);
      if (opt.editable !== undefined) input.editable = names(opt.editable);
      if (opt.interactions) input.interactions = true;
      if (opt.limits !== undefined) input.limits = parseJson(opt.limits, '--limits');
      if (opt.target !== undefined) input.target = parseJson(opt.target, '--target');
    }
    const { exitCode, result } = runExplore(command, input);
    out(`${JSON.stringify(result, null, 2)}\n`);
    return exitCode;
  } catch (e) {
    if (!(e instanceof TypedError)) throw e;
    err(`${JSON.stringify({ error: { code: e.code, message: e.message, ...(e.detail !== undefined ? { detail: e.detail } : {}) } })}\n`);
    return 2;
  }
}
