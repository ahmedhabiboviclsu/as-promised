// Public CLI handlers for the rate authoring verbs. The root adapter (bin/public-entry.mjs) registers them lazily through
// bin/public-typed-author.mjs; each handler is `(ctx, args) -> { exit, stdout, stderr }` with ctx = { cwd, stdin?, ... }.
//
//   typed-template [name] [--list] [--out FILE]   a rates CSV (default: fulfillment). stdout is the CSV itself.
//   typed-author <rates.csv|workspace.json|-> [--out FILE]
//                                                 { title, before, after, profile, facts } as JSON
//   typed-init <rates.csv|workspace.json|-> <DIR>   a new directory with index.html, workspace.json, review.receipt.json
//                                                 (and rates.csv for a CSV). typed-init <DIR> starts from the conservation sample.
//
// Exit 0 done, 2 bad usage, unusable input, or an existing target (nothing is ever overwritten), 1 an unexpected failure.
// A failure prints { ok: false, error: { code, message, details } } on stderr. No option overwrites a file or a directory.
import fs from 'node:fs';
import path from 'node:path';
import { AuthorError } from './public-author-core.mjs';
import { authorInput } from './public-author.mjs';
import { CLI_DEFAULT_TEMPLATE, DEFAULT_TEMPLATE, ratesTemplate, templateInfo, templateNames } from './public-author-templates.mjs';
import { initProject, readInputFile } from './public-author-node.mjs';

export const USAGE = [
  'usage: typed-template [name] [--list] [--out FILE]',
  '       typed-author <rates.csv|workspace.json|-> [--out FILE]',
  '       typed-init <rates.csv|workspace.json|-> <DIR>',
  '       typed-init <DIR>                       (starts from the conservation sample)',
].join('\n');

class Usage extends AuthorError {
  constructor(message, detail) { super('usage', `${message}\n${USAGE}`, detail); }
}

const fail = (e, exit = 2) => ({
  exit,
  stdout: '',
  stderr: `${JSON.stringify({ ok: false, error: { code: e.code ?? 'internal', message: e.message, details: e.detail ?? {} } }, null, 2)}\n`,
});
const ok = (text) => ({ exit: 0, stdout: text, stderr: '' });
const doneJson = (value) => ok(`${JSON.stringify(value, null, 2)}\n`);

// words and options: --out FILE | --out=FILE, --list, --json (accepted, changes nothing), -- (the rest are words)
function parse(cmd, args, { valued = [], bools = [] } = {}) {
  const words = [], o = {};
  let rest = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (rest || a === '-' || !a.startsWith('-')) { words.push(a); continue; }
    if (a === '--') { rest = true; continue; }
    if (a === '--json') continue;
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a);
    const k = m?.[1];
    if (k && valued.includes(k)) {
      if (m[2] !== undefined) o[k] = m[2];
      else if (i + 1 < args.length) o[k] = args[++i];
      else throw new Usage(`${cmd}: --${k} needs a value`);
    } else if (k && bools.includes(k) && m[2] === undefined) o[k] = true;
    else throw new Usage(`${cmd}: unknown option ${a.slice(0, 40)}${k === 'form' || k === 'force' ? ' (this command takes a rates CSV or a workspace.json and never overwrites)' : ''}`);
  }
  return { words, o };
}

async function stdinText(ctx) {
  const chunks = [];
  for await (const c of ctx.stdin ?? process.stdin) chunks.push(typeof c === 'string' ? Buffer.from(c) : c);
  return Buffer.concat(chunks).toString('utf8');
}

// Writes `data` to `file` (relative to cwd) only when nothing is there. -> bytes written
function writeNew(cwd, file, data) {
  const abs = path.resolve(cwd, file);
  try { fs.lstatSync(abs); throw new AuthorError('FILE_EXISTS', `"${file}" already exists; nothing was overwritten`, { file }); } catch (e) {
    if (e instanceof AuthorError) throw e;
    if (e.code !== 'ENOENT') throw new AuthorError('WRITE_FAILED', `cannot write "${file}": ${e.code ?? e.message}`, { file });
  }
  try { fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, data, { encoding: 'utf8', flag: 'wx' }); } catch (e) {
    if (e.code === 'EEXIST') throw new AuthorError('FILE_EXISTS', `"${file}" already exists; nothing was overwritten`, { file });
    throw new AuthorError('WRITE_FAILED', `cannot write "${file}": ${e.code ?? e.message}`, { file });
  }
  return Buffer.byteLength(data);
}

async function guarded(fn) {
  try { return await fn(); } catch (e) {
    if (e instanceof AuthorError || (e && typeof e.code === 'string' && /^(BAD_|TYPED|UNSAFE_|CSV_)/.test(e.code))) return fail(e);
    return fail({ code: 'internal', message: `failed: ${e?.message ?? e}` }, 1);
  }
}

export function typedTemplate(ctx, args) {
  return guarded(() => {
    const { words, o } = parse('typed-template', args, { valued: ['out'], bools: ['list'] });
    if (words.length > 1) throw new Usage('typed-template takes at most one template name');
    if (o.list) {
      if (words.length || o.out) throw new Usage('typed-template --list takes no name and no --out');
      return doneJson({ default: CLI_DEFAULT_TEMPLATE, templates: templateInfo() });
    }
    const name = words[0] ?? CLI_DEFAULT_TEMPLATE;
    const csv = ratesTemplate(name);
    if (o.out === undefined) return ok(csv);
    const bytes = writeNew(ctx.cwd ?? process.cwd(), o.out, csv);
    return doneJson({ written: o.out, bytes, template: name });
  });
}

export function typedAuthor(ctx, args) {
  return guarded(async () => {
    const { words, o } = parse('typed-author', args, { valued: ['out'] });
    if (words.length !== 1) throw new Usage(`typed-author needs one input file (a rates CSV or a workspace.json), got ${words.length}`);
    const cwd = ctx.cwd ?? process.cwd();
    const input = readInputFile(words[0], { cwd, stdinText: words[0] === '-' ? await stdinText(ctx) : undefined });
    const { workspace, report } = authorInput(input.text);
    const text = `${JSON.stringify(workspace, null, 2)}\n`;
    const failing = report && !report.passed ? failedReview(report) : null;
    if (o.out === undefined) return failing ? { exit: 1, stdout: text, stderr: reviewStderr(failing) } : ok(text);
    const bytes = writeNew(cwd, o.out, text);
    const done = doneJson({ written: o.out, bytes, title: workspace.title, review: reviewSummary(report) });
    return failing ? { ...done, exit: 1, stderr: reviewStderr(failing) } : done;
  });
}

// A failing review is a finding, not a usage error: the workspace is still written or printed, and the exit code is 1.
export const failedReview = (report) => ({
  code: 'REVIEW_FAILED',
  message: `the review fails: ${report.failures.length} finding${report.failures.length === 1 ? '' : 's'}; the workspace is still written, so the failure can be seen`,
  details: { passed: false, total: report.total, failures: report.failures.map((f) => ({ code: f.code, id: f.id, message: f.message })) },
});
const reviewStderr = (e) => `${JSON.stringify({ ok: false, error: e }, null, 2)}\n`;
const reviewSummary = (r) => ({ passed: r.passed, total: r.total, changed: r.changed, explanationOnly: r.explanationOnly, unchanged: r.unchanged, failures: r.failures.length });

export function typedInit(ctx, args) {
  return guarded(async () => {
    const { words } = parse('typed-init', args);
    if (words.length < 1 || words.length > 2) throw new Usage(`typed-init needs an input file and a new directory, got ${words.length} argument${words.length === 1 ? '' : 's'}`);
    const cwd = ctx.cwd ?? process.cwd();
    let r;
    if (words.length === 1) {
      // typed-init <DIR>: the conservation sample is the input, read as if it came from stdin
      r = await initProject('-', words[0], { cwd, stdinText: ratesTemplate() });
      r = { ...r, input: { path: `(template ${DEFAULT_TEMPLATE})`, kind: r.input.kind } };
    } else {
      const stdin = words[0] === '-' ? await stdinText(ctx) : undefined;
      r = await initProject(words[0], words[1], { cwd, stdinText: stdin });
    }
    const { failureList, ...summary } = r;
    const out = doneJson(summary);
    return failureList?.length ? { ...out, exit: 1, stderr: reviewStderr(failedReview({ passed: false, total: summary.review.total, failures: failureList })) } : out;
  });
}

export const handlers = Object.freeze({ 'typed-template': typedTemplate, 'typed-author': typedAuthor, 'typed-init': typedInit });
export { templateNames };
