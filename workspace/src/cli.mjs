// loom-workspace command line. Stdout is JSON. Exit 0 = success, 1 = a valid report that says
// no (failed check, gap/conflict, not promotable, refused), 2 = bad usage or unusable input
// (a JSON error object goes to stderr and nothing to stdout).
import { parseArgs } from 'node:util';
import { performance } from 'node:perf_hooks';
import { WorkspaceError, toErrorJson } from './errors.mjs';
import { createWorkspace, listBooks, selectBook, decideBook, explainBook, consultBook, checkBook, driftBook, PRIMARY_RULEBOOKS_ENV, PRIMARY_DRAFTS_ENV } from './workspace.mjs';
import { previewChange, approveChange } from './review.mjs';
import { saveDraft, listDrafts } from './drafts.mjs';
import { crossCheckWithFinite } from './crosscheck.mjs';
import { PreparedCache } from './cache.mjs';
import { enumerateBook } from './engine.mjs';
import { readBookText } from './book.mjs';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const OPT = {
  book: { type: 'string', short: 'b' },
  facts: { type: 'string' },
  set: { type: 'string', multiple: true },
  limit: { type: 'string' },
  candidate: { type: 'string' },
  source: { type: 'string' },
  digest: { type: 'string' },
  'reviewed-by': { type: 'string' },
  'explicit-reviewed': { type: 'boolean' },
  'cross-check': { type: 'boolean' },
  title: { type: 'string' },
  runs: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
};

const COMMANDS = {
  list: { opts: [], text: 'List the books the project can see: ./rulebooks, then AS_PROMISED_RULEBOOKS, then the packaged catalog. Shows id, name, origin, rule counts, inputs, source status. Invalid books are listed with their error. Exit 0.', usage: 'list' },
  decide: { opts: ['book', 'facts', 'set'], text: 'Decide one complete set of facts. Prints kind (decision|conflict|gap), outcome, deciding rule ids and an ordered trace (matched facts, effect, overriddenBy). Exit 0 for a decision, 1 for a conflict or gap.', usage: 'decide [--book B] (--facts JSON | --set input=value ...)' },
  explain: { opts: ['book', 'facts', 'set'], text: 'Like decide, plus sentences with each rule\'s exact source sentence and why every other rule did not apply.', usage: 'explain [--book B] (--facts JSON | --set input=value ...)' },
  consult: { opts: ['book', 'facts', 'set', 'limit'], text: 'Decide from partial facts. Prints status decided (every completion agrees) or needs-fact with the next question. Exit 1 only when every completion is a gap or conflict.', usage: 'consult [--book B] [--facts JSON | --set input=value ...] [--limit N]' },
  check: { opts: ['book', 'limit', 'cross-check'], text: 'Exhaustive check of every input combination: gaps, conflicts, unreachable rules, every precedent (upheld/reversed/gap/conflict/missing-input) and source drift. --cross-check also runs the finite/ analyzer. Past --limit (default 50000) the check is reported incomplete. Exit 1 if any error finding.', usage: 'check [--book B] [--limit N] [--cross-check]' },
  drift: { opts: ['book'], text: 'Compare each rule\'s source with its labeled paragraph in policies/<id>.md (or the embedded source). Reports source-drift, source-missing, source-orphan. Exit 1 on drift.', usage: 'drift [--book B]' },
  impact: { opts: ['book', 'candidate', 'source', 'limit'], text: 'Read-only comparison of a candidate with the current book: every original promise re-checked by its facts, decision changes, blockers. Exit 0.', usage: 'impact [--book B] --candidate FILE [--source FILE] [--limit N]' },
  preview: { opts: ['book', 'candidate', 'source', 'limit'], text: 'Like impact, plus the digest that approve needs. Candidate may be a checked book, {book, source}, a raw book, or a draft file. Exit 1 when not promotable. Writes nothing.', usage: 'preview [--book B] --candidate FILE [--source FILE] [--limit N]' },
  approve: { opts: ['book', 'candidate', 'source', 'digest', 'reviewed-by', 'explicit-reviewed', 'limit'], text: 'Replace the book, its policies/<id>.md and an approval record together, or not at all. Needs the preview digest and --reviewed-by NAME (or --explicit-reviewed). Original expectations are never edited. Safe to retry. Refuses books from the packaged catalog. Exit 1 when refused.', usage: 'approve [--book B] --candidate FILE [--source FILE] --digest HEX (--reviewed-by NAME | --explicit-reviewed)' },
  draft: { opts: ['candidate', 'source', 'book', 'title'], text: 'Save a candidate into the draft area (./.loom-drafts or AS_PROMISED_DRAFTS). Writes nothing else.', usage: 'draft --candidate FILE [--source FILE] [--book BASE] [--title T]' },
  drafts: { opts: [], text: 'List saved drafts.', usage: 'drafts' },
  bench: { opts: ['book', 'runs'], text: 'Time cold and warm verification of one book. Reports enumerations performed, so you can see a warm check does not enumerate again.', usage: 'bench [--book B] [--runs N]' },
};

export const HELP = `loom-workspace: discover, decide, explain, check, review and approve finite rule books. Local and offline.

Usage: loom-workspace <command> [options]

Commands:
${Object.entries(COMMANDS).map(([n, c]) => `  ${n.padEnd(9)}${c.usage}`).join('\n')}
  help     help [command]

Where books live (first that holds a *.json book wins):
  1. ${PRIMARY_RULEBOOKS_ENV}=DIR   (policies/*.md are read from DIR/../policies)
  2. ./rulebooks             (policies/*.md from ./policies)
  3. the packaged catalog/rulebooks and catalog/policies (read-only)
Drafts go to ./.loom-drafts or ${PRIMARY_DRAFTS_ENV}.
Existing projects can also use PRECEDENT_LOOM_RULEBOOKS and PRECEDENT_LOOM_DRAFTS.

Book files: checked {sha256, book}, {book, source}, or a raw book. A checked book's sha256 is the
SHA-256 of the compact UTF-8 JSON of its book, in property order. Source Markdown is "# name" then
one "ID. exact sentence" paragraph per rule.

Exit codes: 0 ok, 1 valid report that says no, 2 usage or unusable input (JSON error on stderr).`;

const usageError = (m) => new WorkspaceError('usage', m);

function coerceFacts(ws, v, bookSel) {
  let facts = {};
  if (v.facts !== undefined) {
    try { facts = JSON.parse(v.facts); } catch (e) { throw usageError(`--facts is not valid JSON: ${e.message}`); }
    if (facts === null || typeof facts !== 'object' || Array.isArray(facts)) throw usageError('--facts must be a JSON object');
  }
  if (v.set?.length) {
    const domains = selectBook(ws, bookSel).compiled.domains;
    for (const s of v.set) {
      const i = s.indexOf('=');
      if (i < 1) throw usageError(`--set expects input=value, got "${s}"`);
      const k = s.slice(0, i);
      const raw = s.slice(i + 1);
      const dom = domains.get(k);
      const match = dom?.find((d) => String(d) === raw);
      facts[k] = match !== undefined ? match : raw;
    }
  }
  return facts;
}

const num = (s, name, min = 1) => {
  if (s === undefined) return undefined;
  const n = Number(s);
  if (!Number.isInteger(n) || n < min) throw usageError(`--${name} must be an integer >= ${min}`);
  return n;
};

async function bench(ws, book, runs = 200) {
  const cache = new PreparedCache();
  const w = createWorkspace({ cwd: ws.cwd, env: ws.env, catalogDir: ws.catalogDir, cache, limit: ws.defaultLimit });
  const t0 = performance.now();
  const cold = checkBook(w, book);
  const coldMs = performance.now() - t0;
  const afterCold = cache.stats().enumerations;
  const times = [];
  for (let i = 0; i < runs; i++) { const s = performance.now(); checkBook(w, book); times.push((performance.now() - s) * 1000); }
  times.sort((a, b) => a - b);
  const p = selectBook(w, book);
  const s0 = performance.now();
  enumerateBook(p.compiled, { limit: ws.defaultLimit });
  const enumMs = performance.now() - s0;
  const st = cache.stats();
  return {
    book: p.id, combinations: cold.total, runs,
    coldCheckMs: +coldMs.toFixed(3),
    warmCheckMicros: { median: +times[Math.floor(times.length / 2)].toFixed(1), p95: +times[Math.floor(times.length * 0.95)].toFixed(1) },
    oneUncachedEnumerationMs: +enumMs.toFixed(3),
    enumerations: { afterColdCheck: afterCold, afterWarmChecks: st.enumerations },
    cache: st,
    note: 'A warm check reads and hashes the book and source bytes (so any change is seen) but reuses the memoized enumeration.',
  };
}

/** Run the CLI. Returns {code, stdout, stderr} so tests can call it in process. */
export async function main(argv, { cwd = process.cwd(), env = process.env, cache } = {}) {
  const out = { code: 0, stdout: '', stderr: '' };
  const emit = (v) => { out.stdout += `${JSON.stringify(v, null, 2)}\n`; };
  try {
    const [cmd, ...rest] = argv;
    if (cmd === undefined || cmd === 'help' || cmd === '--help' || cmd === '-h') {
      const topic = rest[0];
      if (topic && COMMANDS[topic]) out.stdout = `loom-workspace ${COMMANDS[topic].usage}\n\n${COMMANDS[topic].text}\n`;
      else if (topic) throw usageError(`Unknown command "${topic}". Run "loom-workspace help".`);
      else out.stdout = `${HELP}\n`;
      return out;
    }
    const spec = COMMANDS[cmd];
    if (!spec) throw usageError(`Unknown command "${cmd}". Run "loom-workspace help".`);
    let v;
    try {
      ({ values: v } = parseArgs({ args: rest, options: Object.fromEntries([...spec.opts, 'help'].map((k) => [k, OPT[k]])), strict: true, allowPositionals: false }));
    } catch (e) { throw usageError(`${e.message}. Run "loom-workspace help ${cmd}".`); }
    if (v.help) { out.stdout = `loom-workspace ${spec.usage}\n\n${spec.text}\n`; return out; }
    const ws = createWorkspace({ cwd, env, ...(cache ? { cache } : {}) });
    const limit = num(v.limit, 'limit');
    switch (cmd) {
      case 'list': emit(listBooks(ws)); break;
      case 'decide': case 'explain': {
        const facts = coerceFacts(ws, v, v.book);
        const r = (cmd === 'decide' ? decideBook : explainBook)(ws, v.book, facts);
        emit(r);
        if (r.kind !== 'decision') out.code = 1;
        break;
      }
      case 'consult': {
        const r = consultBook(ws, v.book, coerceFacts(ws, v, v.book), { limit });
        emit(r);
        if (r.status === 'undecided') out.code = 1;
        break;
      }
      case 'check': {
        const r = checkBook(ws, v.book, { limit });
        if (v['cross-check']) {
          const p = selectBook(ws, v.book);
          r.crossCheck = r.complete ? await crossCheckWithFinite(p.book, r) : { status: 'unavailable', reason: 'The workspace check was incomplete.' };
        }
        emit(r);
        if (!r.ok) out.code = 1;
        break;
      }
      case 'drift': { const r = driftBook(ws, v.book); emit(r); if (r.status === 'drifted') out.code = 1; break; }
      case 'impact': case 'preview': {
        const r = previewChange(ws, v.book, { file: v.candidate, sourceFile: v.source }, { limit });
        emit(r);
        if (cmd === 'preview' && !r.promotable) out.code = 1;
        break;
      }
      case 'approve': {
        const r = await approveChange(ws, { book: v.book, candidate: { file: v.candidate, sourceFile: v.source }, digest: v.digest, reviewedBy: v['reviewed-by'], explicitReviewed: v['explicit-reviewed'], limit });
        emit(r);
        if (r.status === 'refused') out.code = 1;
        break;
      }
      case 'draft': {
        if (!v.candidate) throw usageError('--candidate FILE is required');
        let text;
        try { text = readFileSync(path.resolve(cwd, v.candidate), 'utf8'); } catch (e) { throw new WorkspaceError('file-not-found', `Cannot read candidate: ${e.message}`); }
        const parsed = readBookText(text, 'candidate');
        let source;
        if (v.source) { try { source = readFileSync(path.resolve(cwd, v.source), 'utf8'); } catch (e) { throw new WorkspaceError('file-not-found', `Cannot read source: ${e.message}`); } }
        emit(saveDraft(ws, { candidate: { book: parsed.book }, source: source ?? parsed.embeddedSource ?? undefined, base: v.book, title: v.title }));
        break;
      }
      case 'drafts': emit(listDrafts(ws)); break;
      case 'bench': emit(await bench(ws, v.book, num(v.runs, 'runs'))); break;
      default: throw usageError(`Unhandled command ${cmd}`);
    }
  } catch (e) {
    if (!(e instanceof WorkspaceError)) throw e;
    out.stdout = '';
    out.stderr = `${JSON.stringify(toErrorJson(e), null, 2)}\n`;
    out.code = 2;
  }
  return out;
}
