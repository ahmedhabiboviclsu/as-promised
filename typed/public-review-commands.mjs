// Command adapter for the public typed review, built on this module's own engine (public-review.mjs).
//
//   review  <before.json> <after.json> <profile.json> [<profile.json>...] [--detailed]
//   review  --workflow <name> [--detailed]
//   seal    <before.json> <after.json> <profile.json>   |  seal --workflow <name>
//   replay  <receipt.json>
//   workflows
//
// One profile prints its report ({ report, evidenceDigest, coverage, fingerprints } with --detailed). Several profiles
// print { reports: [{ profile, report | detailed }] }, with the policies prepared once. Exit codes: 0 every review
// passed / receipt faithful / listing; 1 a review failed or the receipt is not faithful; 2 usage or input error.
// executeReviewCommand is browser-safe (objects in, objects out); it uses api.preparePublicReview when the api has it
// and falls back to api.reviewPublicTyped[Detailed], so an older api object keeps working. Only runReviewCli touches
// the file system, and it loads node:fs lazily.
import { ReviewError } from './public-review-model.mjs';
import { portableReport } from './public-review-portable.mjs';

export const USAGE = [
  'usage: public-review review <before.json> <after.json> <profile.json> [<profile.json>...] [--detailed]',
  '       public-review review --workflow <name> [--detailed]',
  '       public-review seal <before.json> <after.json> <profile.json> | seal --workflow <name>',
  '       public-review replay <receipt.json>',
  '       public-review workflows',
].join('\n');

const MAX_FILE_CHARS = 9_000_000;


async function defaultApi() {
  return import('./public-review.mjs');
}

// input: { command, before?, after?, profile?, profiles?, receipt?, workflow?, detailed?, options? }
// api: the public-review.mjs exports (injectable for tests). Returns { exitCode, result }.
export async function executeReviewCommand(input, api) {
  const a = api ?? await defaultApi();
  const options = { ...(input.options ?? {}) };
  const bundle = () => {
    if (input.workflow !== undefined) {
      const w = a.getPublicWorkflow(input.workflow);
      return [w.before, w.after, [w.profile]];
    }
    const profiles = input.profiles ?? (input.profile === undefined ? undefined : [input.profile]);
    for (const [k, v] of [['before', input.before], ['after', input.after], ['profile', profiles]]) if (v === undefined) throw new ReviewError('USAGE', `${input.command} needs before, after and profile (or a workflow name)`);
    if (!Array.isArray(profiles) || profiles.length === 0) throw new ReviewError('USAGE', `${input.command} needs at least one profile`);
    return [input.before, input.after, profiles];
  };
  switch (input.command) {
    case 'review': {
      const [before, after, profiles] = bundle();
      let run;
      if (typeof a.preparePublicReview === 'function') {
        const prepared = a.preparePublicReview(before, after, options);
        run = input.detailed ? (p) => prepared.review(p) : (p) => prepared.report(p);
      } else run = (p) => (input.detailed ? a.reviewPublicTypedDetailed(before, after, p, options) : a.reviewPublicTyped(before, after, p, options));
      const results = profiles.map(run);
      const passed = results.every((r) => (input.detailed ? r.report.passed : r.passed));
      const exitCode = passed ? 0 : 1;
      // Plain reports carry the portable failure rows, the same ones a receipt carries; --detailed keeps the engine's diagnostics.
      // The portable projection comes from the API when it provides one (older injected APIs do not), else from the local module.
      const shown = input.detailed ? results : results.map((r) => (a.portableReport ?? portableReport)(r));
      if (results.length === 1 && input.profiles === undefined) return { exitCode, result: shown[0] };
      return { exitCode, result: { reports: shown.map((r, i) => ({ profile: input.profileNames?.[i] ?? i, [input.detailed ? 'detailed' : 'report']: r })) } };
    }
    case 'seal': {
      const [before, after, profiles] = bundle();
      if (profiles.length !== 1) throw new ReviewError('USAGE', 'seal takes exactly one profile');
      // The receipt is written either way; a sealed denial exits 1 so a workflow that relies on a passing review stops.
      const sealed = a.sealTypedReview(before, after, profiles[0], options);
      return { exitCode: sealed.report.passed ? 0 : 1, result: sealed };
    }
    case 'replay': {
      if (input.receipt === undefined) throw new ReviewError('USAGE', 'replay needs a receipt');
      const r = a.replayTypedReceipt(input.receipt, options);
      // A refused receipt is not authenticated: it prints its mismatches and no report. A genuine denial prints its authenticated
      // report and exits 1; an approved review exits 0.
      if (!r.ok) return { exitCode: 1, result: { ok: false, fingerprintValid: r.fingerprintValid, passed: false, mismatches: r.mismatches } };
      return { exitCode: r.passed ? 0 : 1, result: r };
    }
    case 'workflows':
      return { exitCode: 0, result: { workflows: a.listPublicWorkflows() } };
    default:
      throw new ReviewError('USAGE', `unknown command ${JSON.stringify(input.command)}`);
  }
}

function parseArgs(argv) {
  const pos = [];
  const opt = { workflow: undefined, detailed: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === '--help' || x === '-h') opt.help = true;
    else if (x === '--detailed') opt.detailed = true;
    else if (x === '--workflow') { if (i + 1 >= argv.length) throw new ReviewError('USAGE', '--workflow needs a name'); opt.workflow = argv[++i]; }
    else if (x.startsWith('--')) throw new ReviewError('USAGE', `unknown option ${x}`);
    else pos.push(x);
  }
  return { pos, opt };
}

// Node entry. io = { stdout, stderr, cwd, api } for tests. Returns the exit code.
export async function runReviewCli(argv, io = {}) {
  const out = io.stdout ?? ((s) => process.stdout.write(s));
  const err = io.stderr ?? ((s) => process.stderr.write(s));
  try {
    const { pos, opt } = parseArgs(argv);
    if (opt.help || pos.length === 0) { out(`${USAGE}\n`); return opt.help ? 0 : 2; }
    const [command, ...files] = pos;
    const input = { command, detailed: opt.detailed };
    const readJson = async (file) => {
      const fs = await import('node:fs/promises');
      const path = await import('node:path');
      let text;
      try { text = await fs.readFile(path.resolve(io.cwd ?? process.cwd(), file), 'utf8'); } catch (e) { throw new ReviewError('USAGE', `cannot read ${file}: ${e.code ?? e.message}`); }
      if (text.length > MAX_FILE_CHARS) throw new ReviewError('TOO_LARGE', `${file} is larger than ${MAX_FILE_CHARS} characters`);
      try { return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); } catch (e) { throw new ReviewError('BAD_JSON', `${file} is not valid JSON: ${e.message}`); }
    };
    if (command === 'review' || command === 'seal') {
      if (opt.workflow !== undefined) { if (files.length) throw new ReviewError('USAGE', `${command} --workflow takes no files`); input.workflow = opt.workflow; }
      else {
        const many = command === 'review' && files.length > 3;
        if (files.length < 3 || (command === 'seal' && files.length !== 3)) throw new ReviewError('USAGE', `${command} needs <before> <after> <profile>\n${USAGE}`);
        const docs = await Promise.all(files.map(readJson));
        [input.before, input.after] = docs;
        if (many) { input.profiles = docs.slice(2); input.profileNames = files.slice(2); } else input.profile = docs[2];
      }
    } else if (command === 'replay') {
      if (files.length !== 1) throw new ReviewError('USAGE', `replay needs <receipt>\n${USAGE}`);
      input.receipt = await readJson(files[0]);
    } else if (command === 'workflows') {
      if (files.length) throw new ReviewError('USAGE', 'workflows takes no arguments');
    } else throw new ReviewError('USAGE', `unknown command ${JSON.stringify(command)}\n${USAGE}`);
    const { exitCode, result } = await executeReviewCommand(input, io.api);
    out(`${JSON.stringify(result, null, 2)}\n`);
    return exitCode;
  } catch (e) {
    err(`${JSON.stringify({ error: { code: e.code ?? 'ERROR', message: e.message, ...(e.detail !== undefined ? { detail: e.detail } : {}) } })}\n`);
    return 2;
  }
}




