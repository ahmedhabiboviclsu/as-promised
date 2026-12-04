// Public (historical-format) submission receipts: Node side. Contract: release/PUBLIC-RECEIPT.md.
//
//   import { handlers } from '../release/public-receipt.mjs'
//   const { exit, stdout, stderr } = await handlers.preflight(ctx, args)     // same shape as bin/public-*.mjs handlers
//
// ctx: { cwd, fetch?, runGit?, now?, readFile?, writeFile?, exists? }. Only cwd is required. Nothing here reads
// process.argv, calls process.exit, changes the working directory, or touches the network unless the
// invoked verb is `preflight-github` (or `preflight-replay --recollect` on a github receipt) AND ctx.fetch
// is given. Git is only ever run through release/src/local.mjs (read-only allow-list).
//
// Output of the three verbs (JSON unless --text):
//   preflight [revision]               the signed envelope itself: { format, snapshot, answers, sha256 }
//   preflight [revision] <new.json>    the envelope is written to the new file (created exclusively); stdout is
//                                      exactly { file, revision, sha256 }
//   preflight-github <owner/repo> [rev]   the same two forms as preflight (the file comes from --save <path>)
//   preflight-replay <receipt>         { receipt, summary }, offline; "recollect" is added only with --recollect
//
// The format, validation, summary and replay logic is shared with the browser panel and lives in
// web/public/js/features/release-public.mjs; it is re-exported here.
import { lstatSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import {
  ANSWER_IDS, ReleaseInputError, normalizeEntrant,
} from '../web/public/js/features/release-core.mjs';
import { collectGithub, parseRepoSlug } from '../web/public/js/features/release-github.mjs';
import {
  PublicReceiptError, DURATION_SOURCES_PUBLIC, LIMITS, exportPublic, importPublic, replayPublicReceipt, summarizePublic,
  detectReceiptKind, formatPublicSummary, parsePublicText, decodeReceiptBytes,
} from '../web/public/js/features/release-public.mjs';
import { collectLocal } from './src/local.mjs';
import { route as nativeRoute } from './cli.mjs';

export * from '../web/public/js/features/release-public.mjs';

/** Largest answers or entrant file. */
const MAX_INPUT_BYTES = 1024 * 1024;
/** Largest file read as a receipt (a native receipt is bigger than a public one; a public one is checked again by characters). */
const MAX_RECEIPT_READ = 2 * 1024 * 1024;
const FULL_SHA = /^[0-9a-f]{40}$/;
const ANSWER_KEYS = ['app', 'youtube', 'seconds', 'durationSource', 'kiroEvidence', 'notes', 'confirmations'];

export const USAGE = {
  preflight: 'preflight [revision] [new-file.json] [--repo <dir>] [input options] [--text]',
  'preflight-github': 'preflight-github <owner/repo | https://github.com/owner/repo> [full-40-character-revision] [input options] [--save <new-file.json>] [--text]',
  'preflight-replay': 'preflight-replay <receipt.json> [--recollect [--repo <dir>]] [--text]',
};
const INPUT_OPTIONS = `Input options (what the entrant states; never verified):
  --answers <file.json>     { app, youtube, seconds, durationSource, kiroEvidence, notes, confirmations } as in the receipt
  --entrant <file.json>     the native entrant object instead
  --app-url <url> --youtube-url <url> --seconds <n> --duration-source <entrant|"selected file">
  --kiro-evidence <text> --notes <text>
  --confirm <id>[=yes|no]   repeatable; ids: ${ANSWER_IDS.join(', ')}.  --confirm-all  answers yes to all 8.
A confirmation you do not give is left out of the receipt and reads back as unverified (never as "no").
--json is accepted and changes nothing (JSON is the default).`;
const HELP = {
  preflight: `usage: ${USAGE.preflight}
  Reads the committed files of the local repository (default: cwd, HEAD; or the revision). Read-only; no network.
  stdout is the signed receipt itself: { format, snapshot, answers, sha256 }.
  A second word, or a single word ending in .json, is a new file for the receipt. It is created exclusively
  (an existing file is an error and is never replaced) and stdout is then exactly { file, revision, sha256 }.
${INPUT_OPTIONS}
  The richer native receipt is "release preflight ..." or "native preflight ...".\n`,
  'preflight-github': `usage: ${USAGE['preflight-github']}
  Read-only, unauthenticated requests to api.github.com, made only because you ran this command. Without a revision the
  default branch is resolved to one commit SHA and every later read uses that SHA. With a full revision, GitHub must
  answer with that exact commit. stdout is the signed receipt itself; with --save it is exactly { file, revision, sha256 }.
${INPUT_OPTIONS}
  The richer native receipt is "release preflight-github ..." or "native preflight-github ...".\n`,
  'preflight-replay': `usage: ${USAGE['preflight-replay']}
  Verifies the receipt offline (format, bounds, sha256; UTF-8, UTF-8 with BOM and UTF-16 files are read) and prints
  { receipt, summary }. Unknown stays unknown. Nothing is looked up unless you pass --recollect.
  --recollect (explicit) looks at the pinned revision again (github: api.github.com; local: git, read-only) and adds "recollect".
  A native receipt (loom.release-receipt/1) is handed to the native replay unchanged.\n`,
};

class CliError extends Error {
  constructor(code, message, exit = 2, details = undefined) { super(message); this.code = code; this.exit = exit; this.details = details; }
}
const ok = (stdout) => ({ exit: 0, stdout, stderr: '' });
const fail = (exit, code, message, details) => ({ exit, stdout: '', stderr: `${JSON.stringify({ ok: false, error: { code, message, ...(details ? { details } : {}) } })}\n` });
const json = (v) => `${JSON.stringify(v, null, 2)}\n`;

// ---- argument parsing -------------------------------------------------------------------------

const VALUE = ['repo', 'answers', 'entrant', 'app-url', 'youtube-url', 'seconds', 'duration-source', 'kiro-evidence', 'notes', 'confirm', 'save'];
const BOOL = ['text', 'json', 'confirm-all', 'recollect', 'help'];

function parseArgs(argv, { value = VALUE, bool = BOOL } = {}) {
  const out = { _: [], confirm: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h') { out.help = true; continue; }
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const eq = a.indexOf('=');
    const k = eq < 0 ? a.slice(2) : a.slice(2, eq);
    let v = eq < 0 ? undefined : a.slice(eq + 1);
    if (bool.includes(k)) { if (v !== undefined) throw new CliError('usage', `--${k} takes no value.`); out[k] = true; continue; }
    if (!value.includes(k)) throw new CliError('usage', `Unknown option --${k}.`);
    if (v === undefined) { v = argv[++i]; if (v === undefined) throw new CliError('usage', `--${k} needs a value.`); }
    if (k === 'confirm') out.confirm.push(v); else out[k] = v;
  }
  return out;
}

function ioOf(ctx) {
  const cwd = path.resolve(ctx.cwd ?? process.cwd());
  const abs = (p) => path.resolve(cwd, p);
  return {
    cwd, abs,
    now: ctx.now ?? (() => new Date().toISOString()),
    /** Text of a file. UTF-8 (with or without BOM) and UTF-16 (either byte order) are read; bytes are checked before decoding. */
    readText(p, label, max = MAX_INPUT_BYTES) {
      let raw;
      if (ctx.readFile) {
        try { raw = ctx.readFile(p); } catch (e) { throw e instanceof CliError ? e : new CliError('file-not-found', `Cannot read ${label} "${p}": ${e.code ?? e.message}.`); }
      } else {
        let st;
        try { st = lstatSync(abs(p)); } catch (e) { throw new CliError('file-not-found', `Cannot read ${label} "${p}": ${e.code ?? e.message}.`); }
        if (!st.isFile()) throw new CliError('not-a-file', `${label} "${p}" is not a regular file.`);
        if (st.size > max) throw new CliError('file-too-large', `${label} "${p}" is ${st.size} bytes; the limit is ${max}.`);
        try { raw = readFileSync(abs(p)); } catch (e) { throw new CliError('file-not-found', `Cannot read ${label} "${p}": ${e.code ?? e.message}.`); }
      }
      return typeof raw === 'string' ? raw.replace(/^\uFEFF/, '') : decodeReceiptBytes(raw).text;
    },
    exists: (p) => (ctx.exists ? ctx.exists(p) : existsSync(abs(p))),
    writeNew(p, text) {
      try {
        if (ctx.writeFile) ctx.writeFile(p, text, false); else writeFileSync(abs(p), text, { encoding: 'utf8', flag: 'wx' });
      } catch (e) {
        if (e.code === 'EEXIST') throw new CliError('exists', `"${p}" already exists. It was not replaced.`);
        throw new CliError('write-failed', `Cannot write "${p}": ${e.code ?? e.message}.`);
      }
      return abs(p);
    },
  };
}

function readJsonObject(io, file, label) {
  let v;
  try { v = JSON.parse(io.readText(file, label)); } catch (e) {
    if (e instanceof CliError) throw e;
    throw new CliError('not-json', `${label} "${file}" is not valid JSON.`);
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new CliError('usage', `${label} "${file}" must hold a JSON object.`);
  return v;
}

/** Public answers object -> native entrant. Strict: unknown keys and bad values are errors. */
export function answersToEntrant(a) {
  const bad = Object.keys(a).filter((k) => !ANSWER_KEYS.includes(k));
  if (bad.length) throw new CliError('usage', `Unknown answers key(s): ${bad.join(', ')}.`);
  const ds = a.durationSource ?? 'entrant';
  if (!DURATION_SOURCES_PUBLIC.includes(ds) && ds !== 'file') throw new CliError('usage', 'durationSource must be "entrant" or "selected file".');
  for (const k of ['app', 'youtube', 'kiroEvidence', 'notes']) if (a[k] !== undefined && typeof a[k] !== 'string') throw new CliError('usage', `${k} must be a string.`);
  const seconds = a.seconds ?? null;
  if (seconds !== null && !(typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0 && seconds <= LIMITS.maxSeconds)) {
    throw new CliError('usage', `seconds must be null or a number from 0 to ${LIMITS.maxSeconds}.`);
  }
  const conf = a.confirmations ?? {};
  if (typeof conf !== 'object' || conf === null || Array.isArray(conf)) throw new CliError('usage', 'confirmations must be an object.');
  const answers = {};
  for (const [k, v] of Object.entries(conf)) {
    if (!ANSWER_IDS.includes(k)) throw new CliError('usage', `Unknown confirmation "${k}".`);
    if (v !== 'yes' && v !== 'no') throw new CliError('usage', `Confirmation ${k} must be "yes" or "no" (leave it out when it was not answered).`);
    answers[k] = v;
  }
  const fromFile = ds === 'selected file' || ds === 'file';
  return {
    appUrl: a.app ?? '', youtubeUrl: a.youtube ?? '', seconds, durationSource: fromFile ? 'file' : 'entrant',
    media: fromFile && seconds !== null ? { name: '(selected file)', size: null, type: '', seconds } : null,
    kiroEvidence: a.kiroEvidence ?? '', notes: a.notes ?? '', answers,
  };
}

function entrantFrom(o, io) {
  let e = {};
  if (o.answers && o.entrant) throw new CliError('usage', 'Use --answers or --entrant, not both.');
  if (o.answers) e = answersToEntrant(readJsonObject(io, o.answers, 'Answers file'));
  else if (o.entrant) e = readJsonObject(io, o.entrant, 'Entrant file');
  e = { ...e, answers: { ...(e.answers ?? {}) } };
  const map = { 'app-url': 'appUrl', 'youtube-url': 'youtubeUrl', 'kiro-evidence': 'kiroEvidence', notes: 'notes' };
  for (const [flag, key] of Object.entries(map)) if (o[flag] !== undefined) e[key] = o[flag];
  if (o.seconds !== undefined) e.seconds = o.seconds;
  if (o['duration-source'] !== undefined) {
    const d = o['duration-source'];
    if (d !== 'entrant' && d !== 'selected file' && d !== 'file') throw new CliError('usage', '--duration-source must be "entrant" or "selected file".');
    e.durationSource = d === 'entrant' ? 'entrant' : 'file';
  }
  if (o['confirm-all']) for (const id of ANSWER_IDS) e.answers[id] = 'yes';
  for (const c of o.confirm) {
    const m = /^([A-Za-z]+)(?:=(yes|no|unsure))?$/.exec(c);
    if (!m || !ANSWER_IDS.includes(m[1])) throw new CliError('usage', `--confirm needs <id>[=yes|no]; ids: ${ANSWER_IDS.join(', ')}.`);
    e.answers[m[1]] = m[2] ?? 'yes';
  }
  if (e.durationSource === 'file' && !e.media && e.seconds != null && e.seconds !== '' && Number.isFinite(Number(e.seconds))) {
    e.media = { name: '(selected file)', size: null, type: '', seconds: Number(e.seconds) };
  }
  const { entrant, problems } = normalizeEntrant(e);
  if (problems.length) throw new CliError('usage', `The entrant input has problems: ${problems.join(' ')}`);
  return entrant;
}

// ---- collection helpers ----------------------------------------------------------------------

/** "owner/repo" or a public GitHub repository URL -> { owner, repo }. Throws CliError. */
export function parseRepoArg(arg) {
  const text = String(arg ?? '').trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(text)) {
    let u;
    try { u = new URL(text); } catch { throw new CliError('bad-repo', 'That is not a valid URL.'); }
    if (u.protocol !== 'https:' || !['github.com', 'www.github.com'].includes(u.hostname.toLowerCase())) throw new CliError('bad-repo', 'Only https://github.com/<owner>/<repo> URLs are accepted.');
    if (u.username || u.password) throw new CliError('bad-repo', 'The URL must not contain a user name or password.');
    if (u.search || u.hash) throw new CliError('bad-repo', 'The URL must not have a query or fragment. Give a full revision as the next argument instead.');
    const seg = u.pathname.split('/').filter(Boolean);
    if (seg.length !== 2) throw new CliError('bad-repo', 'Use https://github.com/<owner>/<repo> (no extra path). Give a full revision as the next argument instead.');
    return parseSlug(`${seg[0]}/${seg[1]}`);
  }
  return parseSlug(text);
}
function parseSlug(s) {
  try { return parseRepoSlug(s); } catch (e) { throw new CliError('bad-repo', e.message); }
}

function wrapInput(fn) {
  return async (...a) => {
    try { return await fn(...a); } catch (e) {
      if (e instanceof CliError) return fail(e.exit, e.code, e.message, e.details);
      if (e instanceof PublicReceiptError) return fail(e.code === 'cannot-export' || e.code === 'not-pinned' ? 2 : 1, e.code, e.message, { problems: e.problems });
      if (e instanceof ReleaseInputError) return fail(e.code === 'not-a-repo' ? 3 : 2, e.code, e.message);
      return fail(2, 'internal', `Unexpected failure: ${e?.message ?? e}`);
    }
  };
}

/**
 * Output of preflight and preflight-github. The envelope itself by default. When it was written to a file,
 * exactly { file, revision, sha256 }.
 */
function reportReceipt(o, receipt, saved) {
  if (o.text) {
    const opened = importPublic(receipt);
    return ok(`${formatPublicSummary(opened.summary, receipt, opened.healthSummary)}${saved ? `Saved: ${saved}\n` : ''}`);
  }
  return ok(json(saved ? { file: saved, revision: receipt.snapshot.revision, sha256: receipt.sha256 } : receipt));
}

// ---- verbs ---------------------------------------------------------------------------------

async function preflight(ctx, args) {
  const o = parseArgs(args);
  if (o.help) return ok(HELP.preflight);
  const io = ioOf(ctx);
  if (o._.length > 2) throw new CliError('usage', `Usage: ${USAGE.preflight}`);
  let revision = null; let save = o.save ?? null;
  if (o._.length === 2) [revision, save] = o._;
  else if (o._.length === 1) { if (/\.json$/i.test(o._[0])) save ??= o._[0]; else revision = o._[0]; }
  if (o.save && o._.length === 2) throw new CliError('usage', 'Give the save path once.');
  if (save && io.exists(save)) throw new CliError('exists', `"${save}" already exists. It was not replaced.`);
  const entrant = entrantFrom(o, io);
  const evidence = await collectLocal({ cwd: io.abs(o.repo ?? '.'), revision, runGit: ctx.runGit, now: io.now });
  const receipt = exportPublic(evidence, entrant, { now: io.now });
  return reportReceipt(o, receipt, save ? io.writeNew(save, json(receipt)) : null);
}

async function preflightGithub(ctx, args) {
  const o = parseArgs(args);
  if (o.help) return ok(HELP['preflight-github']);
  const io = ioOf(ctx);
  if (o._.length < 1 || o._.length > 2) throw new CliError('usage', `Usage: ${USAGE['preflight-github']}`);
  const { owner, repo } = parseRepoArg(o._[0]);
  let revision = null;
  if (o._[1] !== undefined) {
    revision = o._[1].toLowerCase();
    if (!FULL_SHA.test(revision)) throw new CliError('bad-revision', 'The revision must be a full 40-character commit SHA. Leave it out to use the default branch, which is pinned to one commit before anything is read.');
  }
  if (typeof ctx.fetch !== 'function') throw new CliError('no-fetch', 'No fetch function is available in this runtime, so GitHub cannot be read.');
  if (o.save && io.exists(o.save)) throw new CliError('exists', `"${o.save}" already exists. It was not replaced.`);
  const entrant = entrantFrom(o, io);
  const evidence = await collectGithub({ owner, repo, revision, fetch: ctx.fetch, now: io.now });
  const mismatch = evidence.source.issues.find((i) => i.code === 'revision-mismatch' || i.code === 'tree-mismatch');
  if (revision && (mismatch || (evidence.source.revision && evidence.source.revision !== revision))) {
    throw new CliError('revision-mismatch', `${mismatch?.message ?? `GitHub answered with commit ${evidence.source.revision} for the requested ${revision}.`} Nothing was recorded.`, 1);
  }
  const receipt = exportPublic(evidence, entrant, { now: io.now });
  return reportReceipt(o, receipt, o.save ? io.writeNew(o.save, json(receipt)) : null);
}

async function preflightReplay(ctx, args) {
  // --offline is accepted and changes nothing: replay is offline unless --recollect is given.
  const o = parseArgs(args, { value: ['repo'], bool: ['text', 'json', 'recollect', 'offline', 'help'] });
  if (o.offline && o.recollect) throw new CliError('usage', '--offline and --recollect contradict each other.');
  if (o.help) return ok(HELP['preflight-replay']);
  const io = ioOf(ctx);
  if (o._.length !== 1) throw new CliError('usage', `Usage: ${USAGE['preflight-replay']}`);
  const text = io.readText(o._[0], 'Receipt', MAX_RECEIPT_READ);
  const kind = detectReceiptKind(text);
  if (kind === 'invalid-json') throw new CliError('not-json', 'The receipt is not valid JSON.');
  if (kind === 'native-receipt') {
    // Same receipt, other handler: the native replay keeps its own semantics (offline unless asked to look again).
    const out = []; const err = [];
    const code = await nativeRoute(['preflight-replay', o._[0], ...(o.recollect ? [] : ['--offline']), ...(o.text ? [] : ['--json']), ...(o.repo ? ['--repo', o.repo] : [])], {
      stdout: { write: (s) => out.push(s) }, stderr: { write: (s) => err.push(s) }, cwd: io.cwd, fetch: ctx.fetch, runGit: ctx.runGit, now: ctx.now,
      readFile: (p) => io.readText(p, 'Receipt', MAX_RECEIPT_READ),
    });
    return { exit: code, stdout: out.join(''), stderr: err.join('') };
  }
  if (kind !== 'public') throw new PublicReceiptError('invalid-receipt', 'This file is neither a public receipt nor a native receipt, so it was refused.', ['The "format" key is missing or is not a as-promised format.']);

  const options = {};
  if (o.recollect) {
    options.recollect = async (receipt) => {
      const s = receipt.snapshot;
      if (s.mode === 'github') {
        const { owner, repo } = parseSlug(s.repository);
        if (typeof ctx.fetch !== 'function') throw new CliError('no-fetch', 'No fetch function is available in this runtime.');
        return collectGithub({ owner, repo, revision: s.revision, fetch: ctx.fetch, now: io.now });
      }
      const ev = await collectLocal({ cwd: io.abs(o.repo ?? '.'), revision: s.revision, runGit: ctx.runGit, now: io.now });
      if (ev.source.repository.toLowerCase() !== s.repository.toLowerCase()) {
        throw new CliError('wrong-repository', `The repository here is "${ev.source.repository}", not "${s.repository}". Use --repo <dir> to point at the right one.`);
      }
      return ev;
    };
  } else if (o.repo) throw new CliError('usage', '--repo is only used with --recollect.');
  const r = await replayPublicReceipt(parsePublicText(text), options);
  return ok(o.text ? formatPublicSummary(r.summary, r.receipt, summarizePublic(r.receipt)) : json({ receipt: r.receipt, summary: r.summary, ...(r.recollect ? { recollect: r.recollect } : {}) }));
}

export const handlers = {
  preflight: wrapInput(preflight),
  'preflight-github': wrapInput(preflightGithub),
  'preflight-replay': wrapInput(preflightReplay),
};

/** Entry for a router that has already split the verb: publicRelease('preflight', args, ctx). */
export function publicRelease(name, args, ctx) {
  const h = Object.hasOwn(handlers, name) ? handlers[name] : null;
  if (!h) return Promise.resolve(fail(2, 'usage', `Unknown public release command "${name}".`));
  return h(ctx, args.includes('--help') || args.includes('-h') ? ['--help'] : args);
}
