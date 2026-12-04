// Public rule-book commands: list, query, check, drift, consult, decide LA-..., impact, preview, approve.
// Engines are the workspace module's (workspace/src). Books come from AS_PROMISED_RULEBOOKS, then ./rulebooks,
// then the package catalog/ (the shared reviewed catalog; workspace/catalog is empty). A book whose companion
// policies/<id>.md is missing (in a policies directory that exists, or was read earlier in this session) or has drifted from
// its rules is refused by query, consult and decide with exit 1.
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { compareIds, done, EXIT, factsFrom, loadSibling, PublicError, readTextFile, splitArgs, usage, rejectFlags } from './public-common.mjs';
import { impactResult, loadCheckers, previewResult } from './public-workspace-review.mjs';


async function workspace(ctx) {
  const W = await loadSibling(ctx.root, 'workspace/src/workspace.mjs', 'module workspace');
  const E = await loadSibling(ctx.root, 'workspace/src/errors.mjs', 'module workspace');
  const ws = W.createWorkspace({ cwd: ctx.cwd, env: ctx.env, catalogDir: path.join(ctx.root, 'catalog') });
  return { W, E, ws };
}

/** Run a workspace operation; a WorkspaceError becomes a coded PublicError (exit 2). */
async function guard(ctx, fn) {
  const { W, E, ws } = await workspace(ctx);
  try { return await fn(W, ws, E); } catch (e) {
    if (e instanceof E.WorkspaceError) throw new PublicError(e.code, e.message, e.details ?? {}, refusalExit(e.code));
    throw e;
  }
}

/** A book refused for its policy text (drift, or a companion that is missing) is a refusal (exit 1), not a usage error. */
const REFUSED_CODES = new Set(['source-drift', 'source-missing']);
const refusalExit = (code) => (REFUSED_CODES.has(code) ? EXIT.NO : EXIT.USAGE);

const rowOf = (r) => ({
  id: r.id,
  source: r.source,
  matched: { ...r.matchedFacts },
  effect: 'decide' in r.effect ? { decide: r.effect.decide } : { set: { ...r.effect.set } },
  overriddenBy: [...r.overriddenBy].sort(compareIds),
});

/**
 * Public trace rows, exactly {id, source, matched, effect, overriddenBy}, in English locale order of the rule id (R1, R11,
 * R6) with each override list in the same order. The engine's own trace is chronological (derivation rounds, then the
 * order the rules are stored in); this is the published evidence, so the same policy gives the same rows whatever order its
 * rules are stored or fire in. One sort of the raw rows, one copy of each.
 */
export function publicTrace(_book, trace) {
  return [...trace].sort((a, b) => compareIds(a.id, b.id)).map(rowOf);
}

/**
 * A book is answered only from policy text that matches its rules. A directory of policies that exists for a book
 * directory must hold the selected book's companion (policies/<id>.md, or policies/<name>.md); one that distributes no
 * policies directory is a checked-only catalog and answers from the checked book. An embedded source also stands alone.
 */
function refuseDrift(W, p) {
  // One definition for every origin: a missing companion (in an existing or previously read policies directory), and
  // an approved rule whose text moved, are refused by the workspace module. Exit 1 through guard.
  W.requireSourceInSync(p);
  const d = W.driftOf(p);
  if (d.status === 'drifted') {
    const errs = d.findings.filter((f) => f.severity === 'error');
    const from = p.origin === 'default' ? ' from the packaged catalog' : '';
    throw new PublicError('source-drift', `Book "${p.id}"${from} is refused: its policy text no longer matches its rules (${errs.length} finding(s)). First: ${errs[0]?.message ?? 'drift'}`, { book: p.id, findings: errs }, EXIT.NO);
  }
}

const decisionOf = (book, r) => ({ kind: r.kind, outcome: r.outcome ?? null, deciding: [...r.deciding].sort(compareIds), trace: publicTrace(book, r.trace) });

/** `--native` asks for the previous, richer report of list, check, impact and preview. Returns the flags without it. */
function takeNative(flags) {
  return { native: flags.includes('--native'), flags: flags.filter((f) => f !== '--native') };
}

export async function list(ctx, args) {
  const split = splitArgs(args);
  const { native, flags } = takeNative(split.flags);
  const { words } = split;
  rejectFlags('list', flags);
  if (words.length) throw usage('list takes no arguments.');
  return guard(ctx, (W, ws) => {
    if (native) return done(W.listBooks(ws).books.filter((b) => b.status === 'ok').map((b) => ({ name: b.name, inputs: [...b.inputs] })));
    // Every registered book with its input domains: the field names and every value each may take.
    const out = W.loadAll(ws).entries.filter((e) => e.valid).map((e) => ({ name: e.name, inputs: Object.fromEntries(Object.entries(e.book.inputs).map(([k, vals]) => [k, [...vals]])) }));
    return done(out);
  });
}

export async function query(ctx, args) {
  const { words, flags } = splitArgs(args);
  rejectFlags('query', flags);
  if (words.length < 1 || words.length > 2) throw usage('Usage: query <book> <facts-json>');
  const [book, factsText] = words.length === 2 ? words : [undefined, words[0]];
  const facts = factsFrom(ctx.cwd, factsText, 'facts');
  return guard(ctx, (W, ws) => {
    const p = W.selectBook(ws, book);
    refuseDrift(W, p);
    const r = W.decidePrepared(p, facts);
    return done(decisionOf(p.book, r), r.kind === 'decision' ? EXIT.OK : EXIT.NO);
  });
}

export async function consult(ctx, args) {
  const { words, flags } = splitArgs(args);
  rejectFlags('consult', flags);
  if (words.length < 2 || words.length > 3) throw usage('Usage: consult <book> <facts-json> [outcome|winners|trace]');
  const [book, factsText, detail = 'outcome'] = words;
  const facts = factsFrom(ctx.cwd, factsText, 'facts');
  return guard(ctx, async (W, ws) => {
    const p = W.selectBook(ws, book);
    refuseDrift(W, p);
    const { preparePublicConsult } = await loadSibling(ctx.root, 'workspace/src/public-consult.mjs', 'workspace public consult');
    return done(preparePublicConsult(p.book).consult(facts, detail));
  });
}

async function checkOne(W, ws, selectorOrCandidate) {
  const r = selectorOrCandidate.candidate ? W.checkPrepared(ws, selectorOrCandidate.candidate) : W.checkBook(ws, selectorOrCandidate.selector);
  const results = r.precedents?.results ?? [];
  return { name: r.book.name ?? r.book.id, passed: r.ok === true, total: r.total ?? 0, precedentFailures: results.filter((x) => x.status !== 'upheld').length };
}

/** The clashing rules of a conflict as "ID \u00b7 exact source", in English locale order of the id (R1, R10, R5). */
const rulesOf = (p, ids) => [...ids].sort(compareIds).map((id) => `${id} \u00b7 ${p.compiled.ruleById.get(id).source}`);

/** Findings that belong to the saved cases or the labeled source, not to the structure of the rules. */
const NOT_STRUCTURAL = /^(precedent-|source-)/;

/**
 * The public report of one prepared book: {name, passed, total, covered, dead, problems, precedentFailures}.
 * dead: ids of rules that never decide anything. problems: every fact set the book does not resolve, as
 * {facts, kind: 'conflict'|'gap', rules: ["ID \u00b7 exact source"]} (a conflict lists the clashing rules, a gap none).
 * precedentFailures: each saved case that is not upheld, {id, expected, actual}.
 */
export async function fullReport(ctx, W, ws, p) {
  const { structural, precedentFailures, passed } = await checkReport(ctx, W, ws, p);
  const { passed: _rulesOnly, ...rest } = structural;
  return { name: p.name ?? p.id, passed, ...rest, precedentFailures };
}

/**
 * The candidate's complete structural check, {passed, total, covered, dead, problems}: the `check` report without its name
 * and saved-case failures. `passed` is about the rules alone (no gap, conflict, dead rule or unusable book); saved cases and
 * labeled source are judged separately. The `preview` command reports this object as `structural`.
 */
export async function structuralReport(ctx, W, ws, p) {
  return (await checkReport(ctx, W, ws, p)).structural;
}

async function checkReport(ctx, W, ws, p) {
  if (!p.valid || !p.compiled) {
    // An unusable book decides nothing: each blocking diagnostic is listed (kind "invalid", the message as its only rule).
    const errs = (p.diagnostics ?? []).filter((d) => d.severity === 'error');
    const messages = errs.length ? errs.map((d) => d.message) : [p.error?.message ?? 'The book is not usable.'];
    return { passed: false, structural: { passed: false, total: 0, covered: 0, dead: [], problems: messages.map((m) => ({ facts: {}, kind: 'invalid', rules: [m] })) }, precedentFailures: [] };
  }
  const r = W.checkPrepared(ws, p);
  const problems = [];
  let covered = 0;
  if (r.complete) {
    const E = await loadSibling(ctx.root, 'workspace/src/engine.mjs', 'module workspace');
    const en = W.getEnumeration(ws, p, r.limit);
    covered = en.total;
    en.codes.forEach((code, i) => {
      const kind = en.labels[code];
      if (kind !== 'gap' && kind !== 'conflict') return;
      covered--;
      const facts = E.factsAt(p.compiled, i);
      problems.push({ facts, kind, rules: kind === 'conflict' ? rulesOf(p, E.decide(p.compiled, facts).deciding) : [] });
    });
  }
  const structural = {
    passed: !(r.findings ?? []).some((f) => f.severity === 'error' && !NOT_STRUCTURAL.test(f.code ?? '')),
    total: r.total ?? 0,
    covered,
    dead: (r.unreachable ?? []).map((u) => u.rule).sort(compareIds),
    problems,
  };
  return {
    passed: r.ok === true,
    structural,
    precedentFailures: (r.precedents?.results ?? []).filter((x) => x.status !== 'upheld').map((x) => ({ id: x.id, expected: x.expected, actual: x.actual ?? x.status })),
  };
}

/**
 * The first policy draft of the airline book, before anyone recorded a priority: its ten clauses (the historical R8 is a
 * derived fact), no default R11, no overrides and no saved cases. 96 fact sets: 36 decided, 54 conflicting, 6 uncovered.
 */
async function originalAirline(ctx, W, ws) {
  const H = await loadSibling(ctx.root, 'catalog/src/historical.mjs', 'module catalog');
  const book = H.airlineBaseline();
  const original = { ...book, rules: book.rules.filter((r) => r.id !== 'R11').map((r) => ({ ...r, overrides: [] })), precedents: [] };
  const sha256 = (await loadSibling(ctx.root, 'catalog/src/core.mjs', 'module catalog')).digestBook(original);
  return W.prepareCandidate(ws, { parsed: { format: 'checked', book: original, sha256 }, sourceText: null, label: 'original' });
}

export async function check(ctx, args) {
  const split = splitArgs(args);
  const { native, flags } = takeNative(split.flags);
  const { words } = split;
  rejectFlags('check', flags);
  if (words.length > 1) throw usage('Usage: check [book | original | policy-file.json]. Two existing files are a promise audit (native).');
  return guard(ctx, async (W, ws) => {
    const one = native
      ? (x) => checkOne(W, ws, x.candidate ? { candidate: x.candidate } : { selector: x.selector })
      : (x) => (x.candidate ? fullReport(ctx, W, ws, x.candidate) : fullReport(ctx, W, ws, W.selectBook(ws, x.selector)));
    let reports;
    if (words.length === 0) {
      const books = W.listBooks(ws).books;
      reports = [];
      for (const b of books) {
        if (b.status !== 'ok') { reports.push(native ? { name: b.name ?? b.id, passed: false, total: 0, precedentFailures: 0 } : { name: b.name ?? b.id, passed: false, total: 0, covered: 0, dead: [], problems: [], precedentFailures: [] }); continue; }
        reports.push(await one({ selector: b.id }));
      }
    } else {
      const file = path.resolve(ctx.cwd, words[0]);
      if (existsSync(file) && lstatSync(file).isFile()) {
        const B = await loadSibling(ctx.root, 'workspace/src/book.mjs', 'module workspace');
        const parsed = B.readBookText(readFileSync(file, 'utf8'), words[0]);
        const candidate = W.prepareCandidate(ws, { parsed, sourceText: parsed.embeddedSource ?? null, label: path.basename(file).replace(/\.json$/, '') });
        const r = await one({ candidate });
        reports = [{ ...r, name: candidate.name ?? r.name }];
      } else if (words[0] === 'original' && !W.listBooks(ws).books.some((b) => b.id === 'original' || b.name === 'original')) {
        reports = [await one({ candidate: await originalAirline(ctx, W, ws) })];
      } else {
        reports = [await one({ selector: words[0] })];
      }
    }
    return done(reports, reports.every((r) => r.passed) ? EXIT.OK : EXIT.NO);
  });
}

export async function drift(ctx, args) {
  const { words, flags } = splitArgs(args);
  rejectFlags('drift', flags);
  if (words.length > 1) throw usage('Usage: drift [book]');
  return guard(ctx, (W, ws) => {
    // A named book is selected once and its report made from that selection; with no name every valid book is reported.
    const books = words.length ? [W.selectBook(ws, words[0])] : W.loadAll(ws).entries.filter((e) => e.valid);
    const out = books.map((p) => {
      const r = W.driftPrepared(p);
      return { name: r.book.name, issues: r.findings.filter((f) => f.severity === 'error') };
    });
    return done(out, out.some((o) => o.issues.length) ? EXIT.NO : EXIT.OK);
  });
}

/** decide [LA-xxx]: the registered booking's facts decided by the shared packaged airline-refunds book. No id: the first booking. */
export async function decideBooking(ctx, args) {
  const { words, flags } = splitArgs(args);
  rejectFlags('decide', flags);
  if (words.length > 1) throw usage('Usage: decide [LA-<booking>] (no booking means the first built-in booking)');
  const { BOOKINGS } = await loadSibling(ctx.root, 'catalog/src/released-data.mjs', 'module catalog');
  const id = (words[0] ?? BOOKINGS[0].id).toUpperCase();
  const booking = BOOKINGS.find((b) => b.id === id);
  if (!booking) throw new PublicError('unknown-booking', `No booking ${id}. Known: ${BOOKINGS.map((b) => b.id).join(', ')}.`, { known: BOOKINGS.map((b) => b.id) });
  const W = await loadSibling(ctx.root, 'workspace/src/workspace.mjs', 'module workspace');
  const E = await loadSibling(ctx.root, 'workspace/src/errors.mjs', 'module workspace');
  // The catalog directory is its own root (rulebooks/ + policies/), whatever the caller's env or cwd say.
  const catalogDir = path.join(ctx.root, 'catalog');
  const ws = W.createWorkspace({ cwd: catalogDir, env: {}, catalogDir });
  try {
    const p = W.selectBook(ws, 'airline-refunds');
    refuseDrift(W, { ...p, origin: 'default' });
    const r = W.decidePrepared(p, booking.facts);
    const view = decisionOf(p.book, r);
    const winners = view.deciding.map((rid) => ({ id: rid, source: p.compiled.ruleById.get(rid).source }));
    return done({ booking: booking.id, route: booking.route, facts: { ...booking.facts }, ...view, winners }, r.kind === 'decision' ? EXIT.OK : EXIT.NO);
  } catch (e) {
    if (e instanceof E.WorkspaceError) throw new PublicError(e.code, e.message, e.details ?? {}, refusalExit(e.code));
    throw e;
  }
}

// ---- impact / preview / approve ------------------------------------------------------------------

const REVIEW_OPTS = {
  book: { type: 'string' }, candidate: { type: 'string' }, source: { type: 'string' }, digest: { type: 'string' },
  'reviewed-by': { type: 'string' }, 'explicit-reviewed': { type: 'boolean' }, limit: { type: 'string' }, git: { type: 'boolean' },
  native: { type: 'boolean' },
};
const DIGEST = /^[0-9a-f]{64}$/i;
const SOURCE_FILE = /\.(md|markdown|txt)$/i;
const BOOK_FILE = /\.json$/i;

const isFile = (cwd, word) => { try { return lstatSync(path.resolve(cwd, word)).isFile(); } catch { return false; } };

/** Old spelling `--reviewed NAME` is `--reviewed-by NAME`; a bare `--reviewed` is `--explicit-reviewed`. */
function normalizeReviewed(args) {
  return args.map((a, i) => {
    if (a !== '--reviewed') return a;
    const next = args[i + 1];
    return next === undefined || next.startsWith('--') ? '--explicit-reviewed' : '--reviewed-by';
  });
}

/**
 * Put the positional words in place. Two layouts, told apart by whether the first word is an existing file:
 *   candidate [source] [book]    the legacy form: preview candidate.json policies/X.md [oldBook]
 *   [book] candidate [source]    the book first (1 word: the candidate)
 * Approve takes the 64-hex digest as a word anywhere, or --digest. No digest means it is recomputed (see approve).
 */
function place(cmd, v, words, cwd) {
  let fileFirst = false;
  const give = (name, w) => { if (v[name] !== undefined) throw usage(`${cmd}: ${name} given twice.`); v[name] = w; };
  let pos = words;
  if (cmd === 'approve') {
    const digests = pos.filter((w) => DIGEST.test(w));
    if (digests.length > 1) throw usage('approve: more than one digest.');
    if (digests.length) { give('digest', digests[0]); pos = pos.filter((w) => w !== digests[0]); }
  }
  if (pos.length === 0) return fileFirst;
  if (pos.length > 3) throw usage(`${cmd}: too many arguments.`);
  if (isFile(cwd, pos[0])) {
    fileFirst = true;
    give('candidate', pos[0]);
    const rest = pos.slice(1);
    // preview and impact: a policy file (.json) after the candidate is the baseline, not the source text.
    const isSource = (w) => SOURCE_FILE.test(w) || (isFile(cwd, w) && (cmd === 'approve' || !BOOK_FILE.test(w)));
    if (rest.length && isSource(rest[0])) give('source', rest.shift());
    if (rest.length > 1) throw usage(`${cmd}: too many arguments.`);
    if (rest.length) give('book', rest[0]);
    return fileFirst;
  }
  if (pos.length === 1) { give('candidate', pos[0]); return fileFirst; }
  if (BOOK_FILE.test(pos[0])) throw new PublicError('file-not-found', `${cmd}: "${pos[0]}" is not a file. Give the candidate first (candidate.json [source.md] [book]) or the book first (book candidate.json [source.md]).`, { file: pos[0] });
  give('book', pos[0]);
  give('candidate', pos[1]);
  if (pos.length === 3) give('source', pos[2]);
  return fileFirst;
}

function parseReview(cmd, args, cwd) {
  let parsed;
  try { parsed = parseArgs({ args: normalizeReviewed(args), options: REVIEW_OPTS, allowPositionals: true, strict: true }); } catch (e) { throw usage(`${cmd}: ${e.message}`); }
  const v = { ...parsed.values };
  let fileFirst = false;
  if (v.git && cmd !== 'impact') throw usage(`${cmd}: --git is only for impact.`);
  if (v.native && cmd === 'approve') throw usage('approve: --native is only for impact and preview.');
  if (v.git) {
    if (parsed.positionals.length > 1) throw usage('impact --git takes one book: impact --git <book>.');
    if (parsed.positionals.length) { if (v.book !== undefined) throw usage('impact: book given twice.'); v.book = parsed.positionals[0]; }
  } else fileFirst = place(cmd, v, parsed.positionals, cwd);
  let limit;
  if (v.limit !== undefined) { limit = Number(v.limit); if (!Number.isInteger(limit) || limit < 1) throw usage(`${cmd}: --limit must be a positive integer.`); }
  return { v, limit, fileFirst };
}

/** The book a candidate is about: the named book, else the book called what the candidate is called, else the only book. */
function bookFor(W, E, ws, selector, loaded) {
  if (selector !== undefined) return W.selectBook(ws, selector);
  const named = loaded.parsed.book?.name;
  let first = null;
  if (typeof named === 'string' && named !== '') {
    try { return W.selectBook(ws, named); } catch (e) { if (!(e instanceof E.WorkspaceError) || e.code !== 'book-not-found') throw e; first = e; }
  }
  try { return W.selectBook(ws, undefined); } catch (e) { throw first ?? e; }
}

/** The report of a comparison that is not an approval: the base is named by what it is, and there is no digest to approve. */
function readOnly(report, baseLabel) {
  const { digest: _digest, ...rest } = report;
  return { ...rest, base: { ...report.base, id: baseLabel }, next: 'Read-only comparison. Nothing was written.' };
}

/** impact with no arguments: the bundled airline amendment, its prior book against the catalog's scoped candidate. */
async function bundledImpact(ctx, W, ws, R, limit) {
  const C = await loadSibling(ctx.root, 'catalog/src/core.mjs', 'module catalog');
  const doc = JSON.parse(readFileSync(path.join(ctx.root, 'catalog', 'amendments', 'airline-refunds.json'), 'utf8'));
  const sealed = (label, entry) => ({ parsed: { format: 'checked', book: entry.book, sha256: entry.sha256 }, sourceText: C.renderPolicyMarkdown(entry.book), label });
  const prior = sealed('airline-refunds (prior)', doc.prior);
  const base = W.prepareCandidate(ws, { parsed: prior.parsed, sourceText: prior.sourceText, label: prior.label });
  const scoped = sealed('airline-refunds (scoped)', doc.scoped);
  const loaded = { parsed: scoped.parsed, sourceText: scoped.sourceText, kind: 'bundled-amendment', file: null };
  return done({ ...readOnly(R.reviewAgainst(ws, base, loaded, { limit }).report, prior.label), amendment: { slug: doc.slug, title: doc.title, candidate: 'scoped' } });
}

/**
 * impact --git <book>: the checked rulebook as it is in immutable HEAD (the base) against the working file. Read-only:
 * only rev-parse and cat-file are run (public-git.mjs). A HEAD copy whose sha256 does not match its book is refused.
 */
async function gitPair(ctx, W, E, ws, book) {
  const Git = await import('./public-git.mjs');
  const B = await loadSibling(ctx.root, 'workspace/src/book.mjs', 'module workspace');
  const git = ctx.git ?? Git.defaultGit;
  const working = W.selectBook(ws, book);
  const where = Git.locate(git, working.path);
  const read = (file) => git.read(where.top, where.head, where.rel(file));
  const rel = where.rel(working.path);
  const text = read(working.path);
  if (text == null) throw new PublicError('git-not-in-revision', `${rel} is not in ${where.head.slice(0, 12)} (HEAD), so there is no committed version to compare with. Nothing was written.`, { path: rel, revision: where.head });
  let parsed;
  try { parsed = B.readBookText(text, `HEAD:${rel}`); } catch (e) {
    if (e instanceof E.WorkspaceError) throw new PublicError(e.code, `The committed ${rel} is refused: ${e.message}`, { ...(e.details ?? {}), path: rel, revision: where.head });
    throw e;
  }
  const sourceText = working.source.path ? read(working.source.path) : null;
  const base = W.prepareCandidate(ws, { parsed, sourceText, label: `HEAD:${rel}` });
  const loaded = { parsed: { format: working.format, book: working.book, sha256: working.sha256 }, sourceText: working.source.text, kind: 'working-file', file: working.path };
  return { base, loaded, working, rel, where };
}

async function gitImpact(ctx, W, E, ws, R, book, limit) {
  const { base, loaded, rel, where } = await gitPair(ctx, W, E, ws, book);
  return done({ ...readOnly(R.reviewAgainst(ws, base, loaded, { limit }).report, `HEAD:${rel}`), git: { revision: where.head, path: rel } });
}

/** A prepared book that can be compared, or a coded refusal (exit 2) that names what is wrong. */
function usable(p, what) {
  if (!p.valid) {
    const first = (p.diagnostics ?? []).find((d) => d.severity === 'error');
    throw new PublicError(`invalid-${what}`, `The ${what} is not a usable rule book: ${first?.message ?? p.error?.message ?? 'invalid'}`, { diagnostics: (p.diagnostics ?? []).filter((d) => d.severity === 'error') });
  }
  return p;
}

/** The baseline file (raw or checked, in any directory) as a prepared book. A checked file's sha256 is verified. */
async function baselineFromFile(ctx, W, ws, file) {
  const B = await loadSibling(ctx.root, 'workspace/src/book.mjs', 'module workspace');
  const parsed = B.readBookText(readTextFile(ctx.cwd, file, 'baseline'), file);
  return W.prepareCandidate(ws, { parsed, sourceText: parsed.embeddedSource ?? null, label: 'baseline' });
}

/**
 * Public impact with no argument: the installed active airline-refunds edition (R8 limited to unused standard fares)
 * against the early R2 change (every unused standard fare refunded in full), sealed by the historical amendment.
 */
async function activeAgainstBroad(ctx, W, ws) {
  const B = await loadSibling(ctx.root, 'workspace/src/book.mjs', 'module workspace');
  const C = await loadSibling(ctx.root, 'catalog/src/core.mjs', 'module catalog');
  const H = await loadSibling(ctx.root, 'catalog/src/historical.mjs', 'module catalog');
  const broad = H.historicalAmendment('airline-refunds').broad;
  const sealed = C.verifyEntry({ sha256: broad.sha256, book: broad.book });
  if (!sealed.ok) throw new PublicError('amendment-refused', `The airline-refunds amendment is not authentic: ${sealed.problems[0]}`, { problems: sealed.problems });
  const active = B.readBookText(readFileSync(path.join(ctx.root, 'catalog', 'rulebooks', 'airline-refunds.json'), 'utf8'), 'catalog/rulebooks/airline-refunds.json');
  return {
    base: W.prepareCandidate(ws, { parsed: active, sourceText: null, label: 'airline-refunds (active)' }),
    cand: W.prepareCandidate(ws, { parsed: { format: 'checked', book: broad.book, sha256: broad.sha256 }, sourceText: null, label: 'airline-refunds (early R2)' }),
  };
}

export function reviewCommand(cmd) {
  return async (ctx, args) => {
    const { v, limit, fileFirst } = parseReview(cmd, args, ctx.cwd);
    return guard(ctx, async (W, ws, E) => {
      const R = await loadSibling(ctx.root, 'workspace/src/review.mjs', 'module workspace');
      const native = v.native === true || cmd === 'approve';
      const X = native ? null : await loadCheckers(ctx.root);
      if (cmd === 'impact' && v.git) {
        if (v.candidate !== undefined || v.source !== undefined) throw usage('impact --git <book> compares HEAD with the working file; it takes no candidate.');
        if (native) return gitImpact(ctx, W, E, ws, R, v.book, limit);
        const { base, working } = await gitPair(ctx, W, E, ws, v.book);
        return done(impactResult(X, usable(base, 'committed book').book, usable(working, 'working book').book));
      }
      if (cmd === 'impact' && v.candidate === undefined && v.book === undefined) {
        if (native) return bundledImpact(ctx, W, ws, R, limit);
        const { base, cand } = await activeAgainstBroad(ctx, W, ws);
        return done(impactResult(X, base.book, cand.book));
      }
      if (v.candidate === undefined) throw usage(`${cmd}: a candidate file is required.`);
      const loaded = R.loadCandidate(ws, { file: v.candidate, sourceFile: v.source });
      if (!native) {
        // preview and impact: the baseline is an explicit policy file (anywhere), else a registered book.
        const base = v.book !== undefined && isFile(ctx.cwd, v.book) ? await baselineFromFile(ctx, W, ws, v.book) : bookFor(W, E, ws, v.book, loaded);
        usable(base, 'baseline');
        const cand = W.prepareCandidate(ws, { parsed: loaded.parsed, sourceText: loaded.sourceText, label: 'candidate' });
        if (cmd === 'impact') return done(impactResult(X, base.book, usable(cand, 'candidate').book));
        // The candidate's complete normal check is the report's `structural`, the same one `check` gives.
        const structural = await structuralReport(ctx, W, ws, cand);
        if (!cand.valid) return done({ passed: false, structural, cases: [], lost: [], sources: [], changes: [], explanationOnly: 0 }, EXIT.NO);
        const r = previewResult(X, base.book, cand.book, loaded.sourceText, structural);
        return done(r, r.passed ? EXIT.OK : EXIT.NO);
      }
      const base = bookFor(W, E, ws, v.book, loaded);
      if (cmd !== 'approve') {
        const r = R.reviewAgainst(ws, base, loaded, { limit }).report;
        return done(r, cmd === 'preview' && !r.promotable ? EXIT.NO : EXIT.OK);
      }
      const approval = { book: base.id, candidate: { file: v.candidate, sourceFile: v.source }, digest: v.digest, reviewedBy: v['reviewed-by'], explicitReviewed: v['explicit-reviewed'], limit };
      // The historical form (`approve candidate.json [source.md] --reviewed`) answers "needs a reviewer" as a refusal, exit 1.
      const asRefusal = (e) => (fileFirst && e instanceof E.WorkspaceError && e.code === 'needs-approval' ? new PublicError(e.code, e.message, e.details ?? {}, EXIT.NO) : e);
      if (approval.digest === undefined) {
        // No digest given: approval names the preview of this exact book, candidate and source itself. The reviewer is
        // checked first (approveChange throws needs-approval before it looks at the digest), and approveChange still
        // re-reviews under its lock and refuses anything that is not promotable.
        try { await R.approveChange(ws, approval); } catch (e) {
          if (!(e instanceof E.WorkspaceError) || e.code !== 'needs-digest') throw asRefusal(e);
          approval.digest = R.reviewAgainst(ws, base, loaded, { limit }).report.digest;
        }
      }
      let r;
      try { r = await R.approveChange(ws, approval); } catch (e) { throw asRefusal(e); }
      return done(r, r.status === 'refused' ? EXIT.NO : EXIT.OK);
    });
  };
}

export const handlers = {
  list, query, consult, check, drift, decide: decideBooking,
  impact: reviewCommand('impact'), preview: reviewCommand('preview'), approve: reviewCommand('approve'),
};