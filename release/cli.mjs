// Isolated CLI router for the submission preflight. See release/README.md for the contract.
//
//   route(argv, io) -> Promise<number>   exit code; writes only through io.stdout / io.stderr
//
// argv[0] is one of COMMANDS (an optional leading "release" word is accepted). Nothing here reads
// process.argv or calls process.exit, so another entry point can mount it.
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  buildReceipt, ReleaseInputError, ANSWER_IDS, exampleEvidence, DEFAULT_LIMIT_SECONDS,
} from '../web/public/js/features/release-core.mjs';
import { collectGithub, parseRepoSlug } from '../web/public/js/features/release-github.mjs';
import { replayReceipt, isClean } from '../web/public/js/features/release-replay.mjs';
import { collectLocal } from './src/local.mjs';
import { formatReceipt, formatReplay } from './src/format.mjs';

export const COMMANDS = ['preflight', 'preflight-github', 'preflight-replay'];
const MAX_FILE = 2 * 1024 * 1024;

export const USAGE = `Usage:
  preflight [--repo <dir>] [--rev <commit>] [entrant options] [output options]
      Inspect the committed files of a local repository (default: current directory, HEAD).
      A repository with no commit works; observations are then "unknown".
  preflight-github <owner/repo> [revision] [entrant options] [output options]
      Read-only, unauthenticated, pinned to the commit the revision resolves to.
      Without a revision the default branch is used.
  preflight-replay <receipt.json> [--repo <dir>] [--offline] [--json]
      Check a saved receipt is intact, then repeat its original request and report what changed.

Entrant options (typed by the person submitting; never verified):
  --entrant <file.json>   JSON with appUrl, youtubeUrl, seconds, durationSource, media, kiroEvidence, notes, answers
  --app-url <url>  --youtube-url <url>  --seconds <n>  --duration-source <entrant|file>
  --kiro-evidence <text>  --notes <text>  --answer <id>=<yes|no|unsure>   (repeatable)
  answer ids: ${ANSWER_IDS.join(', ')}
  --limit-seconds <n>     video length limit used for the check (default ${DEFAULT_LIMIT_SECONDS})
Output options:
  --json                  print the receipt JSON only
  --receipt <file>        also write the receipt (refuses to overwrite unless --force)
  --strict                exit 1 unless the verdict is no-problems-found
Exit codes: 0 ran and reported; 1 --strict not met, or replay not "unchanged"; 2 bad usage or input; 3 repository could not be inspected.
`;

class UsageError extends Error {}

function parse(argv, spec) {
  const out = { _: [], answer: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    let [k, v] = a.slice(2).split(/=(.*)/s, 2);
    if (spec.bool.includes(k)) { if (v !== undefined) throw new UsageError(`--${k} takes no value.`); out[k] = true; continue; }
    if (!spec.value.includes(k)) throw new UsageError(`Unknown option --${k}.`);
    if (v === undefined) { v = argv[++i]; if (v === undefined) throw new UsageError(`--${k} needs a value.`); }
    if (k === 'answer') out.answer.push(v); else out[k] = v;
  }
  return out;
}

const ENTRANT_VALUE = ['entrant', 'app-url', 'youtube-url', 'seconds', 'duration-source', 'kiro-evidence', 'notes', 'answer', 'limit-seconds'];
const OUT_BOOL = ['json', 'strict', 'force'];
const OUT_VALUE = ['receipt'];

function defaults(io) {
  return {
    stdout: io.stdout ?? process.stdout, stderr: io.stderr ?? process.stderr, cwd: io.cwd ?? process.cwd(),
    fetch: io.fetch ?? globalThis.fetch, runGit: io.runGit, now: io.now,
    readFile: io.readFile ?? ((p) => {
      const st = statSync(p);
      if (st.size > MAX_FILE) throw new ReleaseInputError(`${p} is larger than ${MAX_FILE} bytes.`);
      return readFileSync(p, 'utf8');
    }),
    writeFile: io.writeFile ?? ((p, text, force) => writeFileSync(p, text, { encoding: 'utf8', flag: force ? 'w' : 'wx' })),
  };
}

function entrantFrom(o, io) {
  let e = {};
  if (o.entrant) {
    try { e = JSON.parse(io.readFile(o.entrant)); } catch (x) {
      throw new ReleaseInputError(`Cannot use --entrant ${o.entrant}: ${x instanceof SyntaxError ? 'not valid JSON' : x.message}`);
    }
    if (!e || typeof e !== 'object' || Array.isArray(e)) throw new ReleaseInputError('--entrant file must hold a JSON object.');
  }
  e = { ...e, answers: { ...(e.answers ?? {}) } };
  const map = { 'app-url': 'appUrl', 'youtube-url': 'youtubeUrl', seconds: 'seconds', 'duration-source': 'durationSource', 'kiro-evidence': 'kiroEvidence', notes: 'notes' };
  for (const [flag, key] of Object.entries(map)) if (o[flag] !== undefined) e[key] = o[flag];
  for (const a of o.answer) {
    const m = /^([A-Za-z]+)=(.*)$/.exec(a);
    if (!m || !ANSWER_IDS.includes(m[1])) throw new UsageError(`--answer needs <id>=<value> with id one of ${ANSWER_IDS.join(', ')}.`);
    e.answers[m[1]] = m[2];
  }
  return e;
}

function limitFrom(o) {
  if (o['limit-seconds'] === undefined) return {};
  const n = Number(o['limit-seconds']);
  if (!Number.isFinite(n) || n <= 0) throw new UsageError('--limit-seconds must be a positive number.');
  return { limitSeconds: n };
}

function emit(io, receipt, o) {
  if (o.receipt) {
    try { io.writeFile(o.receipt, `${JSON.stringify(receipt, null, 2)}\n`, !!o.force); } catch (x) {
      throw new ReleaseInputError(x.code === 'EEXIST' ? `${o.receipt} already exists. Use --force to replace it.` : `Cannot write ${o.receipt}: ${x.message}`);
    }
  }
  io.stdout.write(o.json ? `${JSON.stringify(receipt, null, 2)}\n` : formatReceipt(receipt));
  return o.strict && receipt.report.verdict.code !== 'no-problems-found' ? 1 : 0;
}

async function cmdPreflight(argv, io) {
  const o = parse(argv, { value: [...ENTRANT_VALUE, ...OUT_VALUE, 'repo', 'rev'], bool: OUT_BOOL });
  if (o._.length) throw new UsageError(`preflight takes no positional argument (got "${o._[0]}"). Use --repo and --rev.`);
  const evidence = await collectLocal({ cwd: resolve(io.cwd, o.repo ?? '.'), revision: o.rev ?? null, runGit: io.runGit, now: io.now });
  return emit(io, buildReceipt(evidence, entrantFrom(o, io), limitFrom(o)), o);
}

async function cmdGithub(argv, io) {
  const o = parse(argv, { value: [...ENTRANT_VALUE, ...OUT_VALUE], bool: OUT_BOOL });
  if (o._.length < 1 || o._.length > 2) throw new UsageError('preflight-github needs <owner/repo> and an optional revision.');
  if (typeof io.fetch !== 'function') throw new ReleaseInputError('No fetch function is available in this runtime.');
  const evidence = await collectGithub({ slug: o._[0], revision: o._[1] ?? null, fetch: io.fetch, now: io.now });
  return emit(io, buildReceipt(evidence, entrantFrom(o, io), limitFrom(o)), o);
}

export function recollectFor(io, repoDir) {
  return async (receipt) => {
    const s = receipt.evidence.source;
    if (s.type === 'example') return exampleEvidence();
    if (s.type === 'github') {
      const { owner, repo } = parseRepoSlug(s.repository);
      if (typeof io.fetch !== 'function') throw new ReleaseInputError('No fetch function is available in this runtime.');
      return collectGithub({ owner, repo, revision: s.requestedRevision, fetch: io.fetch, now: io.now });
    }
    const ev = await collectLocal({ cwd: repoDir, revision: s.requestedRevision, runGit: io.runGit, now: io.now });
    return ev;
  };
}

async function cmdReplay(argv, io) {
  const o = parse(argv, { value: ['repo'], bool: ['json', 'offline'] });
  if (o._.length !== 1) throw new UsageError('preflight-replay needs exactly one receipt file.');
  let receipt;
  try { receipt = JSON.parse(io.readFile(o._[0])); } catch (x) {
    throw new ReleaseInputError(`Cannot read receipt ${o._[0]}: ${x instanceof SyntaxError ? 'not valid JSON' : x.message}`);
  }
  const result = await replayReceipt(receipt, { recollect: o.offline ? null : recollectFor(io, resolve(io.cwd, o.repo ?? '.')) });
  const { evidenceNow, ...printable } = result;
  io.stdout.write(o.json ? `${JSON.stringify(printable, null, 2)}\n` : formatReplay(result));
  return isClean(result) ? 0 : 1;
}

export async function route(argv, ioIn = {}) {
  const io = defaults(ioIn);
  const args = [...argv];
  if (args[0] === 'release') args.shift();
  const cmd = args.shift();
  try {
    if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') { io.stdout.write(USAGE); return cmd ? 0 : 2; }
    if (cmd === 'preflight') return await cmdPreflight(args, io);
    if (cmd === 'preflight-github') return await cmdGithub(args, io);
    if (cmd === 'preflight-replay') return await cmdReplay(args, io);
    io.stderr.write(`Unknown command "${cmd}". Commands: ${COMMANDS.join(', ')}.\n`);
    return 2;
  } catch (e) {
    if (e instanceof UsageError) { io.stderr.write(`${e.message}\n\n${USAGE}`); return 2; }
    if (e instanceof ReleaseInputError) { io.stderr.write(`${e.message}\n`); return e.code === 'not-a-repo' ? 3 : 2; }
    io.stderr.write(`Unexpected failure: ${e?.message ?? e}\n`);
    return 3;
  }
}
