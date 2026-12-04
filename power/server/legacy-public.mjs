// Public-argument forms of the legacy tools. Each handler runs the project's own module for that edition
// (resolved lazily by legacy-backend.mjs) and returns its result as data; nothing here computes an answer
// of its own and nothing is precomputed. Every handler is read-only.
//
//   consult               { book, answers?, detail? }                 workspace/src/public-consult.mjs
//   teach_exception       { book, fix, preserve, expected, incumbent, answers?, offset? }   finite/scope-fast.mjs (inspect only)
//   preview_amendment     { book, candidate_json, source_markdown?, include_explanations? } workspace/src/review.mjs
//   evaluate_calculation  { book_json | example, revision?, facts_json, partial?, goal?, evidence?, receipt? }
//                         typed/public-runtime.mjs, typed/examples-public, typed/public-explore-consult.mjs, typed/public-case.mjs
//   review_calculation    { before_json, after_json, profile_json? } | { example, revision? }, receipt?, probe_facts_json?, interactions?, probe_limit?, diagnostics?
//                         typed/public-review.mjs; the boundary probe: typed/public-explore-ordered.mjs (shared with the CLI),
//                         typed/public-explore-probe.mjs for the optional diagnostics
//   replay_receipt        { receipt_json, book? | current_json?, strict_source?, limit? }   replay-compat (independent engines)
//
// Books come from legacy-books.mjs, so a book is only answered from when its labeled source checks out.
import { createHash } from 'node:crypto';
import { ToolError, isObject } from './errors.mjs';
import { LIMITS, rejectUnknown } from './inputs.mjs';
import { projectError, projectModule, projectRootOf, withProjectErrors } from './legacy-backend.mjs';
import { lookupBook, sessionWorkspace, workspaceBook } from './legacy-books.mjs';
import { declaredInterview } from './legacy-alias.mjs';
import { groupChanges, publishedTraceGroups } from './legacy-groups.mjs';
import { SCOPE_PAGE, canonicalFacts, contextOfHistory, convertHistory, isQuestionDigest, openingContext, replayAnswers, scopeDocument, versionId } from './legacy-scope.mjs';
import { withContext } from './legacy-text.mjs';

export const CONSULT_DETAILS = Object.freeze(['outcome', 'winners', 'trace']);
export const REVISIONS = Object.freeze(['before', 'after', 'broad']);
// An example is the owners' archived edition by default (typed/examples-public/archived.mjs: the documents the shared case
// codec and the public calculator use). edition: 'native' selects the current authored exhibit (examples-public/index.mjs).
export const EDITIONS = Object.freeze(['archived', 'native']);
function editionOf(args, tool) {
  const edition = args.edition ?? 'archived';
  if (!EDITIONS.includes(edition)) throw new ToolError('INVALID_INPUT', `\edition\ must be one of ${EDITIONS.join(', ')}`);
  return edition;
}
// -> loadPublicExample-compatible (name, section) loader for the edition
function exampleLoader(edition, tool) {
  const EX = projectModule('typed/examples-public/index.mjs', ['loadPublicExample', 'PUBLIC_EXAMPLE_NAMES'], { tool });
  if (edition === 'native') return { EX, load: (name, section) => EX.loadPublicExample(name, section) };
  const AR = projectModule('typed/examples-public/archived.mjs', ['loadArchivedPublicExample'], { tool });
  return { EX, load: (name, section) => (REVISIONS.includes(section) || section === 'profile' ? AR.loadArchivedPublicExample(name, section) : EX.loadPublicExample(name, section)) };
}
export const EVIDENCE_LEVELS = Object.freeze([false, true, 'result', 'trace', 'deciding', 'full']);
const MAX_ANSWERS = 256;
export const PROBE_LIMIT_MAX = 256;
export const PUBLIC_SCENARIOS = 4096;
const MAX_JSON = LIMITS.maxDocumentChars;

const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const present = (args, keys) => keys.some((k) => args[k] !== undefined);

// ---------- argument helpers ----------

function jsonArg(args, key, { required = false } = {}) {
  const v = args[key];
  if (v === undefined) {
    if (required) throw new ToolError('INVALID_INPUT', `\`${key}\` is required: a JSON document as a string`);
    return undefined;
  }
  if (typeof v !== 'string') throw new ToolError('INVALID_INPUT', `\`${key}\` must be a string holding JSON text`);
  if (v.length > MAX_JSON) throw new ToolError('LIMIT_EXCEEDED', `\`${key}\` is ${v.length} characters; the limit is ${MAX_JSON}`);
  try {
    return JSON.parse(v.replace(/^\uFEFF/, ''));
  } catch (e) {
    throw new ToolError('INVALID_INPUT', `\`${key}\` is not valid JSON: ${e.message}`);
  }
}

function boolArg(args, key) {
  if (args[key] !== undefined && typeof args[key] !== 'boolean') throw new ToolError('INVALID_INPUT', `\`${key}\` must be true or false`);
  return args[key] === true;
}

function intArg(args, key, { min, max }) {
  const v = args[key];
  if (v === undefined) return undefined;
  if (!Number.isInteger(v) || v < min || v > max) throw new ToolError('INVALID_INPUT', `\`${key}\` must be an integer from ${min} to ${max}`);
  return v;
}

function factsObject(value, label, { allowNull = false } = {}) {
  if (!isObject(value)) throw new ToolError('INVALID_INPUT', `\`${label}\` must be an object of fact values`);
  for (const [k, v] of Object.entries(value)) {
    const ok = ['string', 'number', 'boolean'].includes(typeof v) || (allowNull && v === null);
    if (!ok) throw new ToolError('INVALID_INPUT', `\`${label}.${k}\` must be a string, number or boolean${allowNull ? ' (or null for unknown)' : ''}`);
  }
  return value;
}

// Small bounded memo for prepared backends (content-keyed, so an edited book is a new key).
function memo(max) {
  const m = new Map();
  return (key, build) => {
    if (m.has(key)) {
      const v = m.get(key);
      m.delete(key);
      m.set(key, v);
      return v;
    }
    const v = build();
    m.set(key, v);
    while (m.size > max) m.delete(m.keys().next().value);
    return v;
  };
}
const consultMemo = memo(16);
const scopeMemo = memo(16);

// ---------- consult { book, answers, detail } ----------

export const isPublicConsult = (args) => present(args, ['answers', 'detail']);

export function publicConsult(args) {
  rejectUnknown(args, ['book', 'source', 'answers', 'detail', 'limit']);
  if (args.book === undefined) throw new ToolError('INVALID_INPUT', '`book` is required with `answers` or `detail` (a registered rule book; see list_books)');
  const detail = args.detail ?? 'outcome';
  if (!CONSULT_DETAILS.includes(detail)) throw new ToolError('INVALID_INPUT', `\`detail\` must be one of ${CONSULT_DETAILS.join(', ')}`);
  const answers = args.answers === undefined ? {} : factsObject(args.answers, 'answers', { allowNull: true });
  const limit = intArg(args, 'limit', { min: 1, max: LIMITS.maxCombinations });
  const wb = workspaceBook(args.book, { source: args.source, tool: 'consult' });
  const PC = projectModule('workspace/src/public-consult.mjs', ['preparePublicConsult'], { tool: 'consult' });
  const key = `${sha(JSON.stringify(wb.book))}|${limit ?? ''}`;
  const pc = withProjectErrors(() => consultMemo(key, () => PC.preparePublicConsult({ book: wb.book }, limit === undefined ? {} : { limit })));
  const r = withProjectErrors(() => pc.consult(answers, detail));
  return {
    ...r,
    lookup: wb.info,
    sourceVerification: wb.verification,
    answers,
    requiresSecondCall: !r.complete,
    nextStep: r.complete
      ? null
      : `Not settled at detail "${detail}". Ask the user for "${r.next.key}" (one of ${JSON.stringify(r.next.values)}), then call consult again with the same book and that answer added to \`answers\`. Nothing is remembered between calls.`,
    backend: 'workspace/src/public-consult.mjs',
  };
}

// ---------- teach_exception { book, fix, preserve, expected, incumbent, answers[{question_id, change}], offset } ----------
//
// The structured result is the engine's own inspection (finite/scope-fast.mjs). The published text is the canonical
// scope document (legacy-scope.mjs). An answer names its question either by the integer `index` the engine gave
// (structured `question.question_id`) or by the 64-hex id of the published document; one history uses one kind.

const isQuestionAnswer = (a) => isObject(a) && Object.hasOwn(a, 'question_id');
export const isPublicTeach = (args) => present(args, ['fix', 'preserve', 'incumbent', 'offset', 'expected'])
  || (Array.isArray(args.answers) && args.answers.some(isQuestionAnswer));

export function publicTeach(args) {
  rejectUnknown(args, ['book', 'source', 'fix', 'preserve', 'expected', 'incumbent', 'answers', 'offset', 'ruleId', 'limit']);
  for (const k of ['book', 'fix', 'preserve', 'expected', 'incumbent']) {
    if (args[k] === undefined) throw new ToolError('INVALID_INPUT', `\`${k}\` is required: teach_exception takes a registered \`book\`, full \`fix\` and \`preserve\` facts, the \`expected\` new outcome and the \`incumbent\` rule id that wins the fix case today`);
  }
  const fixGiven = factsObject(args.fix, 'fix');
  const preserveGiven = factsObject(args.preserve, 'preserve');
  if (typeof args.expected !== 'string' || args.expected === '') throw new ToolError('INVALID_INPUT', '`expected` must be the new outcome for the fix case, as a non-empty string');
  const incumbent = args.incumbent;
  const idOk = (x) => typeof x === 'string' && x !== '' && x.length <= 128;
  if (!(idOk(incumbent) || (Array.isArray(incumbent) && incumbent.length > 0 && incumbent.length <= 32 && incumbent.every(idOk)))) {
    throw new ToolError('INVALID_INPUT', '`incumbent` must be the id of the rule that wins the fix case today (or a list of such ids)');
  }
  const answers = args.answers ?? [];
  if (!Array.isArray(answers) || answers.length > MAX_ANSWERS) throw new ToolError('INVALID_INPUT', `\`answers\` must be an array of at most ${MAX_ANSWERS} { question_id, change }`);
  const byDigest = answers.some((a) => isObject(a) && typeof a.question_id === 'string');
  const mapped = answers.map((a, i) => {
    if (!isObject(a)) throw new ToolError('INVALID_INPUT', `\`answers[${i}]\` must be { question_id, change }`);
    rejectUnknown(a, ['question_id', 'change']);
    if (byDigest) {
      if (!isQuestionDigest(a.question_id)) throw new ToolError('INVALID_INPUT', `\`answers[${i}].question_id\` must be the 64 lowercase hex id of a question the interview asked; one history does not mix ids and integers`, { code: 'bad-question-id', position: i });
    } else if (!Number.isInteger(a.question_id) || a.question_id < 0) {
      throw new ToolError('INVALID_INPUT', `\`answers[${i}].question_id\` must be the non-negative integer question_id of an earlier question`);
    }
    if (typeof a.change !== 'boolean') throw new ToolError('INVALID_INPUT', `\`answers[${i}].change\` must be true (apply the new outcome there) or false (keep today's decision)`);
    return byDigest ? { question_id: a.question_id, change: a.change } : { index: a.question_id, change: a.change };
  });
  const offset = intArg(args, 'offset', { min: 0, max: 1_000_000 });
  if (args.ruleId !== undefined && (typeof args.ruleId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(args.ruleId))) throw new ToolError('INVALID_INPUT', '`ruleId` must be a rule id such as "A1"');
  // The public interview models at most PUBLIC_SCENARIOS assignments of a book and lists every changed one: nothing is cut short.
  const limit = intArg(args, 'limit', { min: 1, max: PUBLIC_SCENARIOS }) ?? PUBLIC_SCENARIOS;
  const wb = workspaceBook(args.book, { source: args.source, tool: 'teach_exception' });
  // A displayed label ("Fragile parcel") may stand for its field; the canonical field name is used from here on.
  const fix = canonicalFacts(wb.book, fixGiven, 'fix');
  const preserve = canonicalFacts(wb.book, preserveGiven, 'preserve');
  const S = projectModule('finite/scope-fast.mjs', ['prepareScopeInterview'], { tool: 'teach_exception' });
  const options = { ...(args.ruleId ? { ruleId: args.ruleId } : {}), limit };
  const input = { book: wb.book, ...(wb.sourceText === null ? {} : { source: wb.sourceText }) };
  const pair = { fix, preserve, expected: args.expected };
  const key = sha(JSON.stringify([wb.book, wb.sourceText, fix, preserve, args.expected, incumbent, options]));
  // The structured result is the engine's own inspection, numbered the way the engine numbers assignments (field names
  // sorted). The published document is the same interview in the book's declared field order (legacy-alias.mjs).
  const iv = withProjectErrors(() => scopeMemo(`engine|${key}`, () => S.prepareScopeInterview(input, pair, incumbent, options)));
  const declared = withProjectErrors(() => scopeMemo(`declared|${key}`, () => declaredInterview(S, input, pair, incumbent, options)));
  const baseline = versionId(wb.book, wb.sourceText);
  const opening = openingContext({ baseline, fix, preserve, expected: args.expected, incumbent });
  let historyDeclared;
  let context;
  let history;
  if (byDigest) {
    ({ history: historyDeclared, context } = withProjectErrors(() => replayAnswers(declared, opening, mapped)));
    history = convertHistory(wb.book, historyDeclared, 'declared', 'sorted');
  } else {
    history = mapped;
  }
  // `offset: 0` before the owner has agreed is the same call as no offset: there is nothing to page yet, and nothing is
  // refused. A later offset pages the changed scenarios of the agreed scope, so it needs an agreed scope.
  let r = withProjectErrors(() => iv.inspect(history, {}));
  if (offset !== undefined && (r.resolved || offset > 0)) {
    if (!r.resolved) {
      throw new ToolError('INVALID_INPUT', '`offset` pages the changed scenarios of an agreed scope, and the owner has not agreed on one yet. Answer the open question first; nothing is paged before the interview is settled.', { code: 'premature-paging', answered: history.length });
    }
    r = withProjectErrors(() => iv.inspect(history, { detail: true }));
  }
  if (!byDigest) {
    historyDeclared = convertHistory(wb.book, history, 'sorted', 'declared');
    context = withProjectErrors(() => contextOfHistory(declared, opening, historyDeclared));
  }
  const changedTotal = r.resolved && Array.isArray(r.candidates) && r.candidates[0] ? r.candidates[0].impact.count : 0;
  if (offset !== undefined && r.resolved && offset > 0 && offset >= changedTotal) {
    throw new ToolError('INVALID_INPUT', `\`offset\` ${offset} is past the last changed scenario: the agreed scope changes ${changedTotal}, so the offsets are 0 to ${Math.max(0, changedTotal - 1)}.`, { code: 'offset-out-of-range', offset, changed: changedTotal });
  }
  const question = r.question ? { question_id: r.question.index, ...r.question } : null;
  const status = !r.viable ? (r.reason === 'satisfied' ? 'satisfied' : 'impossible') : r.resolved ? 'resolved' : 'ambiguous';
  const out = {
    book: wb.info,
    sourceVerification: wb.verification,
    status,
    requiresSecondCall: question !== null,
    nextStep: question
      ? `Ask the OWNER: "${question.prompt}" Then call teach_exception again with the same arguments and { question_id: ${question.question_id}, change: true|false } added to \`answers\`. Never answer for the owner.`
      : status === 'resolved'
        ? 'One rule remains. Nothing was changed or approved: show the proposal to the owner. Building and approving the rule is a separate, human step outside this read-only tool.'
        : null,
    question,
    inspection: { ...r, question },
    backend: 'finite/scope-fast.mjs',
  };
  if (offset !== undefined && r.resolved) {
    // The structured result carries only the page of changed scenarios that was asked for, in the engine's own numbering.
    out.inspection.candidates = r.candidates.map((c) => ({ ...c, impact: { ...c.impact, changes: (c.impact.changes ?? []).slice(offset, offset + SCOPE_PAGE) } }));
    out.changesPage = { offset, returned: out.inspection.candidates[0]?.impact.changes.length ?? 0, total: changedTotal, pageSize: SCOPE_PAGE };
  }  return withContext(out, {
    text: () => ({
      ...withProjectErrors(() => scopeDocument({ book: wb.book, iv: declared, baseline, context, history: historyDeclared, offset: offset ?? 0 })),
      book: wb.info,
      sourceVerification: wb.verification,
      backend: 'finite/scope-fast.mjs',
    }),
  });
}
// ---------- preview_amendment { book, candidate_json, source_markdown, include_explanations } ----------

export const isPublicPreview = (args) => present(args, ['candidate_json', 'source_markdown', 'include_explanations']);

function explainOn(E, compiled, facts) {
  try {
    const r = E.decide(compiled, facts);
    return {
      kind: r.kind,
      outcome: r.outcome ?? null,
      deciding: r.deciding,
      sentences: r.trace.map((t) => `${t.id}${'decide' in t.effect ? ` decides ${JSON.stringify(t.effect.decide)}` : ` sets ${Object.entries(t.effect.set).map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join(', ')}`}${t.overriddenBy.length ? `, but ${t.overriddenBy.join(', ')} take priority` : ''}: "${t.source}"`),
    };
  } catch (e) {
    return { error: { code: e?.code ?? 'error', message: e?.message ?? String(e) } };
  }
}

export async function publicPreview(args) {
  rejectUnknown(args, ['book', 'source', 'candidate_json', 'source_markdown', 'include_explanations', 'limit']);
  if (args.book === undefined) throw new ToolError('INVALID_INPUT', '`book` is required: the registered rule book the amendment would replace (see list_books)');
  if (typeof args.candidate_json !== 'string') throw new ToolError('INVALID_INPUT', '`candidate_json` is required: the candidate book as a JSON string');
  if (args.candidate_json.length > MAX_JSON) throw new ToolError('LIMIT_EXCEEDED', `\`candidate_json\` is ${args.candidate_json.length} characters; the limit is ${MAX_JSON}`);
  if (args.source_markdown !== undefined && (typeof args.source_markdown !== 'string' || args.source_markdown.length > MAX_JSON)) throw new ToolError('INVALID_INPUT', `\`source_markdown\` must be labeled Markdown of at most ${MAX_JSON} characters`);
  const explanations = boolArg(args, 'include_explanations');
  const limit = intArg(args, 'limit', { min: 1, max: LIMITS.maxCombinations });
  const tool = 'preview_amendment';
  const found = lookupBook(args.book, { source: args.source, tool });
  if (found.entry?.source === 'bundled' || typeof found.doc?.format === 'string') {
    throw new ToolError('INVALID_INPUT', `"${args.book}" is a finite table, not a registered rule book. Use \`changeSet\` or \`teaching\` to preview a change to it.`);
  }
  const W = projectModule('workspace/src/workspace.mjs', ['createWorkspace', 'prepareCandidate', 'PACKAGE_CATALOG'], { tool });
  const R = projectModule('workspace/src/review.mjs', ['reviewAgainst'], { tool });
  const B = projectModule('workspace/src/book.mjs', ['readBookText'], { tool });
  const E = projectModule('workspace/src/engine.mjs', ['decide'], { tool });
  const reviewed = withProjectErrors(() => {
    const ws = sessionWorkspace(W);
    let base = found.registry;
    if (!base) {
      const book = isObject(found.doc.book) ? found.doc.book : found.doc;
      base = W.prepareCandidate(ws, { parsed: { format: 'raw', book, sha256: sha(JSON.stringify(book)) }, sourceText: found.sourceText, label: found.info.name });
    }
    if (!base.valid || !base.compiled) throw new ToolError('INVALID_DOCUMENT', `Book "${args.book}" does not pass the workspace checker: ${base.error?.message ?? 'invalid'}`);
    const parsed = B.readBookText(args.candidate_json, 'candidate_json');
    const loaded = { parsed, sourceText: args.source_markdown ?? parsed.embeddedSource ?? null, kind: 'book' };
    const { report, cand } = R.reviewAgainst(ws, base, loaded, limit === undefined ? {} : { limit });
    const out = { book: found.info, sourceVerification: found.verification, applied: false, ...report };
    if (explanations) {
      const pairs = [
        ...(report.promises?.results ?? []).map((p) => ({ kind: 'promise', id: p.id, facts: p.facts, expected: p.expected, status: p.status })),
        ...(report.decisionChanges?.examples ?? []).map((x, i) => ({ kind: 'decision-change', id: `change-${i + 1}`, facts: x.facts })),
      ];
      out.explanations = cand.compiled
        ? pairs.map((p) => ({ ...p, before: explainOn(E, base.compiled, p.facts), after: explainOn(E, cand.compiled, p.facts) }))
        : [];
    }
    out.backend = 'workspace/src/review.mjs';
    return { out, ws, base, cand, loaded, W, E };
  });
  const text = await previewText(reviewed, found);
  return withContext(reviewed.out, { text: () => text });
}

/**
 * The published preview: the public `preview` command's report {passed, structural, cases, lost, sources, changes,
 * explanationOnly} (bin/public-workspace-review.mjs), plus the candidate's own check at the top level {total, covered,
 * dead, problems, failures} (bin/public-workspace.mjs), and what did not change, with the changes grouped by before and after.
 *
 * This is the same call the public command makes. `structural` is the candidate's own structural check from the
 * workspace checker ({passed, total, covered, dead, problems}), handed to the public report as it is: the candidate book
 * goes in exactly as the owner wrote it (any key order, owner metadata such as `fieldLabels`), so what `structural`
 * lists is what the checker found in the rules and nothing about how the book is laid out.
 */
async function previewText({ out, ws, base, cand, loaded, W, E }, found) {
  const tool = 'preview_amendment';
  const PR = projectModule('bin/public-workspace-review.mjs', ['previewResult', 'coreBook'], { tool });
  const PW = projectModule('bin/public-workspace.mjs', ['fullReport', 'structuralReport'], { tool });
  const X = {
    C: projectModule('catalog/src/core.mjs', ['evaluate', 'enumerateFacts'], { tool }),
    H: projectModule('catalog/src/historical.mjs', ['explainAssignment'], { tool }),
    B: projectModule('workspace/src/book.mjs', ['derivedDomains', 'checkSource'], { tool }),
  };
  const ctx = { root: projectRootOf('workspace/src/workspace.mjs'), cwd: process.cwd() };
  const structure = await withProjectErrors(() => PW.structuralReport(ctx, W, ws, cand));
  const empty = { passed: false, structural: structure, cases: [], lost: [], sources: [], changes: [], explanationOnly: 0 };
  let report;
  let comparable = false;
  if (!cand.valid) {
    report = empty;
  } else {
    try {
      // the Markdown the candidate was prepared with: the one it brought, else the current one, as reviewAgainst does
      report = PR.previewResult(X, base.book, cand.book, cand.source?.text ?? loaded.sourceText, structure);
      comparable = true;
    } catch (e) {
      if (e?.name !== 'PublicError') throw projectError(e);
      // the two books cannot be compared fact set by fact set: a finding of the candidate, listed beside its own problems
      report = { ...empty, structural: { ...structure, passed: false, problems: [...structure.problems, { facts: {}, kind: 'invalid', rules: [`candidate: ${e.message}`] }] } };
    }
  }
  const checked = await withProjectErrors(() => PW.fullReport(ctx, W, ws, cand));
  // the two books as the catalog checker reads them, to explain each changed scenario in both (legacy-groups.mjs)
  const coreBefore = report.changes.length > 0 ? PR.coreBook(X, base.book) : null;
  const coreAfter = report.changes.length > 0 ? PR.coreBook(X, cand.book) : null;
  const effectsOf = (core) => new Map((core?.rules ?? []).map((r) => [r.id, JSON.stringify(r.then)]));
  const effectsBefore = effectsOf(coreBefore);
  const effectsAfter = effectsOf(coreAfter);
  const diagnostics = {
    unchanged: Math.max(0, checked.total - report.changes.length),
    groups: groupChanges(report.changes, (side, facts) => ({ ...X.H.explainAssignment(side === 'before' ? coreBefore : coreAfter, facts), effects: side === 'before' ? effectsBefore : effectsAfter }), Object.keys(cand.book.inputs)),
    total: checked.total,
    covered: checked.covered,
    dead: checked.dead,
    problems: checked.problems,
    failures: checked.precedentFailures,
  };
  if (!out.explanations) {
    return { ...report, ...diagnostics, book: found.info, sourceVerification: found.verification, applied: false, backend: 'bin/public-workspace-review.mjs' };
  }
  out.previewDiagnostics = diagnostics;
  const grouped = comparable
    ? publishedTraceGroups(base, cand, X.C.enumerateFacts, E.decide)
    : { changes: report.changes, explanationOnly: report.explanationOnly, unchanged: 0, groups: [] };
  return { ...report, ...grouped };
}
// ---------- evaluate_calculation { book_json | example, revision, facts_json, partial, goal, evidence, receipt } ----------

// `mode` joins the public keys only as `mode: "describe"` beside another public argument (see publicHelp).
export const isPublicEvaluate = (args) => present(args, ['book_json', 'facts_json', 'edition', 'revision', 'partial', 'goal', 'evidence', 'receipt', 'help']);

// The public form without `revision` evaluates the example's AFTER revision: the revision the example
// proposes, and the one review_calculation reviews against `before`. `before` and `broad` stay explicit.
export const PUBLIC_REVISION_DEFAULT = 'after';
export const PUBLIC_MODES = Object.freeze(['full', 'partial', 'describe']);

function typedPolicy(args, tool, { revisionDefault }) {
  const hasJson = args.book_json !== undefined;
  const hasExample = args.example !== undefined;
  if (hasJson === hasExample) throw new ToolError('INVALID_INPUT', 'give exactly one of `book_json` (a loom-typed-1 policy as JSON text) or `example` (a public typed example)');
  if (hasJson) {
    if (args.revision !== undefined) throw new ToolError('INVALID_INPUT', '`revision` selects a revision of an `example`; it does not apply to `book_json`');
    return { policy: jsonArg(args, 'book_json'), origin: { source: 'supplied', name: null, revision: null } };
  }
  if (typeof args.example !== 'string') throw new ToolError('INVALID_INPUT', '`example` must be a string');
  const revision = args.revision ?? revisionDefault;
  if (!REVISIONS.includes(revision)) throw new ToolError('INVALID_INPUT', `\`revision\` must be one of ${REVISIONS.join(', ')}`);
  const edition = editionOf(args, tool);
  const { EX, load } = exampleLoader(edition, tool);
  if (!EX.PUBLIC_EXAMPLE_NAMES.includes(args.example)) throw new ToolError('POLICY_NOT_FOUND', `no public typed example "${args.example}"`, { available: [...EX.PUBLIC_EXAMPLE_NAMES] });
  return { policy: withProjectErrors(() => load(args.example, revision)), origin: { source: 'public-example', name: args.example, revision, edition }, EX };
}

// The evaluator's own document goes at the top level of the answer; the diagnostics added here sit beside it
// and may never replace one of its fields.
function withDiagnostics(document, diagnostics) {
  const clash = Object.keys(diagnostics).filter((k) => Object.hasOwn(document, k));
  if (clash.length > 0) throw new ToolError('INTERNAL', `evaluator field(s) ${clash.join(', ')} collide with the diagnostics of the answer`);
  return { ...document, ...diagnostics };
}

const describePolicy = (policy) => ({
  policyName: policy?.name ?? null,
  primaryGoal: policy?.primaryGoal ?? null,
  inputs: policy?.inputs ?? {},
  outputs: policy?.outputs ?? {},
  steps: (policy?.steps ?? []).map((s) => ({ id: s.id, source: s.source })),
});

/**
 * help: true (or mode: "describe" beside a public argument). What a host needs to call the public form
 * without guessing: the public examples, their revisions, input fields (with types, values and ranges),
 * outputs, sample facts and the default revision. Native calc-policy/1 examples are described by the
 * native `mode: "describe"` and have different fields.
 */
function publicHelp(args, tool) {
  for (const k of ['facts_json', 'partial', 'goal', 'evidence', 'receipt']) {
    if (args[k] !== undefined) throw new ToolError('INVALID_INPUT', `\`${k}\` does not apply with \`help\`; help describes a policy and evaluates nothing`);
  }
  const edition = editionOf(args, tool);
  const { load } = exampleLoader(edition, tool);
  const listPublic = projectModule('typed/examples-public/index.mjs', ['listPublicExamples'], { tool }).listPublicExamples;
  const base = {
    publicMode: 'describe',
    requiresSecondCall: false,
    nextStep: null,
    defaultRevision: PUBLIC_REVISION_DEFAULT,
    defaultEdition: 'archived',
    evidenceLevels: EVIDENCE_LEVELS,
    backend: 'typed/examples-public/index.mjs',
  };
  if (args.example === undefined && args.book_json === undefined) {
    if (args.revision !== undefined) throw new ToolError('INVALID_INPUT', '`revision` needs `example`');
    return withProjectErrors(() => ({
      ...base,
      edition,
      note: 'The public typed examples. Call again with `example` (and `revision`) for one of them, then evaluate it with `facts_json`.',
      examples: listPublic().map((e) => ({
        name: e.name,
        title: e.title,
        revisions: e.sections.filter((x) => REVISIONS.includes(x)),
        ...describePolicy(load(e.name, PUBLIC_REVISION_DEFAULT)),
      })),
    }));
  }
  const { policy, origin } = typedPolicy(args, tool, { revisionDefault: PUBLIC_REVISION_DEFAULT });
  return withProjectErrors(() => {
    const out = { ...base, policy: { ...origin, format: policy?.format ?? null }, ...describePolicy(policy) };
    if (origin.source === 'public-example') {
      const listed = listPublic().find((e) => e.name === origin.name);
      out.example = origin.name;
      out.title = listed?.title ?? null;
      out.revisions = (listed?.sections ?? []).filter((x) => REVISIONS.includes(x));
      out.sampleFacts = load(origin.name, 'facts');
    }
    return out;
  });
}

export function publicEvaluate(args) {
  rejectUnknown(args, ['book_json', 'example', 'edition', 'revision', 'facts_json', 'partial', 'goal', 'evidence', 'receipt', 'help', 'mode']);
  const tool = 'evaluate_calculation';
  if (args.mode !== undefined && args.mode !== 'describe') {
    throw new ToolError('INVALID_INPUT', '`mode` selects a native calc-policy/1 evaluation (run, prove, counterexamples, describe) and is not part of the public form. The public form uses `partial` (consultation) and `help` (describe); `mode: "describe"` beside a public argument means `help: true`');
  }
  if (boolArg(args, 'help') || args.mode === 'describe') return publicHelp(args, tool);
  const facts = jsonArg(args, 'facts_json', { required: true });
  if (!isObject(facts)) throw new ToolError('INVALID_INPUT', '`facts_json` must hold a JSON object of fact values');
  const partial = boolArg(args, 'partial');
  if (!partial) {
    for (const k of ['goal', 'evidence', 'receipt']) if (args[k] !== undefined) throw new ToolError('INVALID_INPUT', `\`${k}\` only applies with \`partial: true\``);
  }
  if (args.goal !== undefined && (typeof args.goal !== 'string' || args.goal === '')) throw new ToolError('INVALID_INPUT', '`goal` must be an output name');
  if (args.evidence !== undefined && !EVIDENCE_LEVELS.includes(args.evidence)) throw new ToolError('INVALID_INPUT', '`evidence` must be false, true, "result", "trace", "deciding" or "full"');
  const receipt = boolArg(args, 'receipt');
  const { policy, origin } = typedPolicy(args, tool, { revisionDefault: PUBLIC_REVISION_DEFAULT });
  const RT = projectModule('typed/public-runtime.mjs', ['compilePublicTyped'], { tool });
  return withProjectErrors(() => {
    const program = RT.compilePublicTyped(policy);
    const where = { policy: { ...origin, format: policy?.format ?? null }, facts };
    if (!partial) {
      const document = program.evaluate(facts, { trace: true });
      return withContext(withDiagnostics(document, {
        ...where, publicMode: 'full', requiresSecondCall: false, nextStep: null, backend: 'typed/public-runtime.mjs',
      }), { text: () => document });
    }
    const goalOption = args.goal !== undefined ? { goal: args.goal } : {};
    if (receipt) {
      // The sealed loom-typed-case-1 IS the document, exactly as replay_receipt reads it.
      const K = projectModule('typed/public-case.mjs', ['sealTypedCase'], { tool });
      return K.sealTypedCase(program, facts, goalOption);
    }
    const C = projectModule('typed/public-explore-consult.mjs', ['consultPreparedTyped'], { tool });
    const answer = C.consultPreparedTyped(program, facts, { ...goalOption, ...(args.evidence !== undefined ? { evidence: args.evidence } : {}) });
    const requiresSecondCall = answer.complete === false;
    return withContext(withDiagnostics(answer, {
      ...where,
      publicMode: 'partial',
      goal: args.goal ?? null,
      requiresSecondCall,
      nextStep: requiresSecondCall && answer.nextQuestion
        ? `Not decided yet. Ask the user for "${answer.nextQuestion}", then call again with it added to \`facts_json\`. Nothing is remembered between calls.`
        : null,
      backend: 'typed/public-explore-consult.mjs',
    }), { text: () => answer });
  });
}

// ---------- review_calculation { before_json, after_json, profile_json? } | { example, revision? } ----------

const REVIEW_JSON = ['before_json', 'after_json', 'profile_json'];
const REVIEW_KEYS = [...REVIEW_JSON, 'example', 'edition', 'revision', 'receipt', 'probe_facts_json', 'interactions', 'probe_limit', 'diagnostics'];
export const isPublicReview = (args) => present(args, REVIEW_KEYS);

const REVIEW_NOTE = 'Every profile case was evaluated on both revisions. A failed case is a finding for the owner: do not change its expected result to make it pass.';

// The optional profile of a boundary probe. A profile that parses and evaluates adds its review beside the probe; one that
// does not is ignored, and the probe stands alone with no verdict.
function optionalReview(RV, before, after, profileOf) {
  try {
    const profile = profileOf();
    if (profile === undefined) return { status: 'absent' };
    return { status: 'used', report: RV.reviewPublicTyped(before, after, profile) };
  } catch (e) {
    return { status: 'ignored', reason: String(e?.message ?? e).slice(0, 300) };
  }
}

// Seed facts route here before any profile is read. The ordered probe is the published text, exactly as the CLI reports it.
// Structured content is native: the rich probe under `probe` (or null with probeError), the review fields when a profile is used.
function boundaryProbe(tool, { before, after, origin, seed, interactions, limit, diagnostics, profileOf }) {
  const O = projectModule('typed/public-explore-ordered.mjs', ['probeOrderedTyped'], { tool });
  const P = projectModule('typed/public-explore-probe.mjs', ['probeChangesTyped'], { tool });
  const RV = projectModule('typed/public-review.mjs', ['reviewPublicTyped'], { tool });
  return withProjectErrors(() => {
    const ordered = O.probeOrderedTyped(before, after, seed, { pairs: interactions, ...limit });
    let rich = null;
    let richError;
    try {
      rich = P.probeChangesTyped(before, after, seed, { pairs: interactions, ...limit });
    } catch (e) {
      const err = projectError(e);
      richError = { code: err.code ?? 'INTERNAL', message: String(err.message ?? err).slice(0, 300) };
    }
    const review = optionalReview(RV, before, after, profileOf);
    const native = {
      ...ordered,
      policies: origin,
      ...(review.status === 'used' ? { verdict: review.report.passed ? 'profile-passed' : 'profile-failed', report: review.report, note: REVIEW_NOTE } : {}),
      probe: rich,
      ...(richError ? { probeError: richError } : {}),
      backend: 'typed/public-explore-ordered.mjs',
      ...(diagnostics ? { diagnostics: { profile: review.status, ...(review.reason !== undefined ? { reason: review.reason } : {}) } } : {}),
    };
    return withContext(native, { text: () => ordered });
  });
}

export function publicReview(args) {
  rejectUnknown(args, REVIEW_KEYS);
  const tool = 'review_calculation';
  const hasJson = present(args, ['before_json', 'after_json', 'profile_json']);
  if (hasJson === (args.example !== undefined)) throw new ToolError('INVALID_INPUT', 'give either `before_json` and `after_json` (JSON strings, with `profile_json` or `probe_facts_json`) or `example` (a public typed example)');
  let before;
  let after;
  let origin;
  let exampleProfile;
  if (hasJson) {
    for (const k of ['before_json', 'after_json']) if (args[k] === undefined) throw new ToolError('INVALID_INPUT', `\`${k}\` is required with the other *_json arguments`);
    if (args.revision !== undefined) throw new ToolError('INVALID_INPUT', '`revision` only applies to `example`');
    before = jsonArg(args, 'before_json');
    after = jsonArg(args, 'after_json');
    origin = { source: 'supplied', name: null, revision: 'after' };
  } else {
    if (typeof args.example !== 'string') throw new ToolError('INVALID_INPUT', '`example` must be a string');
    const revision = args.revision ?? 'after';
    if (revision !== 'after' && revision !== 'broad') throw new ToolError('INVALID_INPUT', '`revision` must be "after" or "broad" (the revision reviewed against "before")');
    const edition = editionOf(args, tool);
    const { EX, load } = exampleLoader(edition, tool);
    if (!EX.PUBLIC_EXAMPLE_NAMES.includes(args.example)) throw new ToolError('POLICY_NOT_FOUND', `no public typed example "${args.example}"`, { available: [...EX.PUBLIC_EXAMPLE_NAMES] });
    withProjectErrors(() => {
      before = load(args.example, 'before');
      after = load(args.example, revision);
      exampleProfile = load(args.example, 'profile');
    });
    origin = { source: 'public-example', name: args.example, revision, edition };
  }
  const receipt = boolArg(args, 'receipt');
  const probeSeed = jsonArg(args, 'probe_facts_json');
  if (probeSeed === undefined && (args.interactions !== undefined || args.probe_limit !== undefined || args.diagnostics !== undefined)) throw new ToolError('INVALID_INPUT', '`interactions`, `probe_limit` and `diagnostics` only apply with `probe_facts_json`');
  if (probeSeed !== undefined && !isObject(probeSeed)) throw new ToolError('INVALID_INPUT', '`probe_facts_json` must hold a JSON object of seed facts');
  if (receipt && probeSeed !== undefined) throw new ToolError('INVALID_INPUT', '`receipt: true` returns the sealed receipt alone; ask for the probe in a separate call without `receipt`');
  const interactions = boolArg(args, 'interactions');
  const diagnostics = boolArg(args, 'diagnostics');
  const probeLimit = intArg(args, 'probe_limit', { min: 1, max: PROBE_LIMIT_MAX });
  const limit = probeLimit !== undefined ? { limit: probeLimit } : {};
  const profileOf = hasJson ? () => jsonArg(args, 'profile_json') : () => exampleProfile;

  if (probeSeed !== undefined) {
    return boundaryProbe(tool, { before, after, origin, seed: probeSeed, interactions, limit, diagnostics, profileOf });
  }
  if (hasJson && args.profile_json === undefined) throw new ToolError('INVALID_INPUT', 'Provide both books, and a profile for an amendment review (`profile_json`), or seed facts (`probe_facts_json`) for a boundary probe');
  const RV = projectModule('typed/public-review.mjs', ['reviewPublicTyped', 'sealTypedReview', 'portableReport'], { tool });
  const profile = profileOf();
  return withProjectErrors(() => {
    // The sealed receipt IS the document, exactly as replay_receipt reads it. A failing profile is sealed
    // and replays like a passing one: replaying checks the recorded evidence, not the owner's verdict.
    if (receipt) return RV.sealTypedReview(before, after, profile);
    const report = RV.reviewPublicTyped(before, after, profile);
    const native = {
      policies: origin,
      verdict: report.passed ? 'profile-passed' : 'profile-failed',
      report,
      note: REVIEW_NOTE,
      backend: 'typed/public-review.mjs',
    };
    // The published text is the portable report (the same form a sealed receipt carries); the native channel keeps the full one.
    return withContext(native, { text: () => RV.portableReport(report) });
  });
}

// ---------- replay_receipt { receipt_json, book? | current_json?, strict_source?, limit? } ----------

// Native replay_receipt takes `receipt`: finite-* receipts stay with the original handler, anything else is public.
export const isFiniteReceipt = (value) => {
  let doc = value;
  if (typeof doc === 'string') {
    try { doc = JSON.parse(doc); } catch { return false; }
  }
  doc = unwrapToolResult(doc);
  return isObject(doc) && typeof doc.format === 'string' && doc.format.startsWith('finite-');
};
export const isPublicReplay = (args) => present(args, ['receipt_json', 'current_json', 'current_book', 'strict_source'])
  || (args.receipt !== undefined && !present(args, ['policy', 'exhibit', 'link']) && !isFiniteReceipt(args.receipt));

/**
 * A caller may hand over the whole object a tool returned instead of the receipt inside it: the MCP result
 * { content, structuredContent }, or a tool document that carries the receipt as `receipt` (a sealed verdict
 * or amendment next to its explanation). A document that is itself a receipt is returned as is.
 */
export function unwrapToolResult(doc) {
  let cur = doc;
  for (let depth = 0; depth < 4; depth += 1) {
    if (!isObject(cur) || typeof cur.format === 'string' || typeof cur.verifier === 'string') return cur;
    if (isObject(cur.structuredContent)) cur = cur.structuredContent;
    else if (Array.isArray(cur.content) && typeof cur.content[0]?.text === 'string') {
      try { cur = JSON.parse(cur.content[0].text); } catch { return cur; }
    } else if (isObject(cur.receipt)) cur = cur.receipt;
    else return cur;
  }
  return cur;
}

/**
 * `current_book` is the earlier spelling of `book` (a current policy by registered name; an object is a
 * current policy document, like `current_json`). Two spellings that disagree are refused, never merged.
 */
export function normalizeReplayAliases(args) {
  if (args.current_book === undefined) return args;
  const { current_book: alias, ...rest } = args;
  if (typeof alias === 'string') {
    if (rest.book !== undefined && rest.book !== alias) {
      throw new ToolError('INVALID_INPUT', `\`book\` (${JSON.stringify(rest.book)}) and \`current_book\` (${JSON.stringify(alias)}) name different current books; give one`);
    }
    return { ...rest, book: alias };
  }
  if (isObject(alias)) {
    const text = JSON.stringify(alias);
    if (rest.current_json !== undefined && rest.current_json !== text) throw new ToolError('INVALID_INPUT', '`current_json` and `current_book` hold different current policies; give one');
    return { ...rest, current_json: text };
  }
  throw new ToolError('INVALID_INPUT', '`current_book` must be a registered book name (or a current policy object)');
}

// The receipt text of a replay call: `receipt_json` (string or object) or the native `receipt` spelling.
function receiptText(args) {
  if (args.receipt_json !== undefined && args.receipt !== undefined) throw new ToolError('INVALID_INPUT', 'give `receipt_json` or `receipt`, not both');
  const v = args.receipt_json ?? args.receipt;
  if (typeof v === 'string') return v;
  if (isObject(v)) return JSON.stringify(v);
  throw new ToolError('INVALID_INPUT', '`receipt_json` is required: the receipt, case package or #loom-case link as a string (a receipt object is accepted too)');
}

/** The finite receipt of a replay call, for the original handler. */
export function nativeReceipt(args) {
  const text = receiptText(args);
  try {
    return JSON.stringify(unwrapToolResult(JSON.parse(text)));
  } catch {
    return text;
  }
}

const REPLAY_TOOL = 'replay_receipt';
const replayModules = () => ({
  RP: projectModule('replay-compat/src/replay.mjs', ['detectFormat', 'parseReplayInput'], { tool: REPLAY_TOOL }),
  IO: projectModule('replay-compat/src/io.mjs', ['classifyPolicy'], { tool: REPLAY_TOOL }),
});

function currentPolicy(args) {
  if (args.book !== undefined && args.current_json !== undefined) throw new ToolError('INVALID_INPUT', 'give at most one of `book` (a registered current book) and `current_json` (a current policy as JSON text)');
  if (args.current_json !== undefined) return { doc: jsonArg(args, 'current_json'), origin: { source: 'supplied' } };
  if (args.book === undefined) return null;
  const found = lookupBook(args.book, { source: args.source, tool: REPLAY_TOOL });
  if (typeof found.doc?.format === 'string') return { doc: found.doc, origin: found.info, verification: found.verification, finiteTable: true };
  const book = isObject(found.doc.book) ? found.doc.book : found.doc;
  return { doc: found.sourceText === null ? { book } : { book, source: found.sourceText }, origin: found.info, verification: found.verification };
}

/**
 * Returns the replay result, or `undefined` when the receipt is a Power-native finite receipt that the
 * caller should hand to the original replay_receipt handler.
 */
export function publicReplay(args) {
  rejectUnknown(args, ['receipt_json', 'receipt', 'book', 'source', 'current_json', 'current_book', 'strict_source', 'limit']);
  args = normalizeReplayAliases(args);
  const text = receiptText(args);
  if (text.length > LIMITS.maxReceiptChars) throw new ToolError('LIMIT_EXCEEDED', `\`receipt_json\` is ${text.length} characters; the limit is ${LIMITS.maxReceiptChars}`);
  const strictSource = boolArg(args, 'strict_source');
  const limit = intArg(args, 'limit', { min: 1, max: 1_000_000 });
  const { RP, IO } = replayModules();
  let doc;
  try {
    doc = unwrapToolResult(RP.parseReplayInput(text));
  } catch (e) {
    if (e instanceof SyntaxError) throw new ToolError('INVALID_INPUT', `\`receipt_json\` is neither JSON nor a #loom-case link: ${e.message}`);
    throw projectError(e);
  }
  const format = RP.detectFormat(doc);
  const current = currentPolicy(args);
  const finish = (result, verifiedBy) => ({
    format: result.format ?? format,
    detected: format,
    ok: result.ok === true,
    summary: result.ok === true
      ? `Verified: the receipt was re-evaluated from its own content${current ? ' and checked against the current policy' : ''}; nothing recorded was trusted.`
      : `Refused: ${(result.refused ?? []).join(', ') || 'verification failed'}.`,
    ...(current ? { current: current.origin, ...(current.verification ? { sourceVerification: current.verification } : {}) } : {}),
    result,
    verifiedBy,
  });
  return withProjectErrors(() => {
    switch (format) {
      case 'review-1': {
        const V = projectModule('web/public/js/features/replay-compat-verify.mjs', ['rcVerifyReview'], { tool: REPLAY_TOOL });
        const E = projectModule('replay-compat/src/engines.mjs', ['finiteEngines'], { tool: REPLAY_TOOL });
        let cur;
        if (current) {
          const c = IO.classifyPolicy(current.doc);
          if (c.kind !== 'finite-v1') throw new ToolError('INVALID_INPUT', 'the current policy of a review-1 receipt must be a finite { book, source } policy');
          cur = c.doc;
        }
        const r = V.rcVerifyReview(doc, { engines: E.finiteEngines(), current: cur, ...(limit ? { limit } : {}), strictSource });
        return finish(r, ['workspace/src', 'replay-compat/portable']);
      }
      case 'typed-case': {
        const T = projectModule('replay-compat/src/typed.mjs', ['verifyTypedCase'], { tool: REPLAY_TOOL });
        return finish(T.verifyTypedCase(doc, current ? { current: current.doc } : {}), ['replay-compat/src/typed.mjs']);
      }
      case 'typed-public-receipt': {
        if (current) throw new ToolError('INVALID_INPUT', 'a public typed review receipt carries both of its policies; `book` and `current_json` do not apply');
        const T = projectModule('replay-compat/src/typed.mjs', ['verifyPublicTypedReceipt'], { tool: REPLAY_TOOL });
        return finish(T.verifyPublicTypedReceipt(doc), ['replay-compat/src/typed.mjs']);
      }
      case 'case-package': {
        const C = projectModule('web/public/js/features/replay-compat-codec.mjs', ['rcOpenPackage', 'rcFiniteDoc'], { tool: REPLAY_TOOL });
        const EV = projectModule('replay-compat/src/evaluate.mjs', ['evaluateCase'], { tool: REPLAY_TOOL });
        const checks = [];
        const r = { ok: false, format: doc.format, kind: null, refused: [], checks, recomputed: null, subject: null, engines: [] };
        const add = (name, ok, detail) => { checks.push({ name, ok, detail }); if (!ok) r.refused.push(name); return ok; };
        let opened;
        try {
          opened = C.rcOpenPackage(doc);
          add('package', true, 'The package expands within bounds and its reference belongs to the expanded policy.');
        } catch (e) {
          if (e?.name !== 'ReplayError') throw e;
          add('package', false, `${e.code}: ${e.message}`);
          return finish(r, []);
        }
        r.kind = opened.kind;
        r.subject = { policyHash: opened.policyHash };
        r.case = { goal: opened.goal, facts: opened.facts };
        const pdoc = opened.kind === 'finite-v1' ? C.rcFiniteDoc(opened.doc) : opened.doc;
        const decision = EV.evaluateCase(opened.kind, pdoc, { facts: opened.facts, goal: opened.goal }, limit ? { limit } : {});
        r.recomputed = decision;
        r.engines = decision.engines ?? [];
        add('evaluation', decision.status !== 'refused', decision.status === 'refused' ? `${decision.code}: ${decision.message}` : `Recomputed: ${decision.status}${decision.outcome ? ` (${decision.outcome})` : ''}.`);
        r.ok = checks.every((c) => c.ok);
        return finish(r, r.engines);
      }
      case 'expense-link': {
        const X = projectModule('web/public/js/features/replay-compat-expense.mjs', ['rcVerifyExpenseLink'], { tool: REPLAY_TOOL });
        const ledger = projectModule('expenses/src/index.mjs', ['compareReimbursements'], { tool: REPLAY_TOOL });
        const r = X.rcVerifyExpenseLink(doc.text, { ledger });
        return finish({ ...r, recomputed: r.compare ? { compare: r.compare } : null }, ['expenses/src/public-ledger.mjs']);
      }
      case 'typed-receipt':
      case 'interview-link':
        throw new ToolError('INVALID_INPUT', `a ${format} needs an asynchronous verifier that this read-only server does not run; replay it with \`node replay-compat/bin/replay.mjs\``, { format });
      default:
        if (isObject(doc) && typeof doc.format === 'string' && doc.format.startsWith('finite-')) return undefined; // Power-native receipt
        throw new ToolError('INVALID_DOCUMENT', 'not a replayable receipt: expected a precedent-loom/review-1 receipt, a loom-typed-receipt-1, a loom-typed-case-1, a loom-case-package-1, a #loom-case link or a finite-* receipt');
    }
  });
}

// ---------- replay_receipt: the published verification ----------

const REFUSED = 'REPLAY_REFUSED';

/**
 * publicReplay (the native verification, structured) plus the published document. Verification is the public `replay`
 * command's own (bin/public-replay.mjs verifyAny over replay-compat), so the answer is {verified: true, kind, fingerprint,
 * evidence, ...}: the verdict or amendment evidence, or for a public typed review the report. A receipt that is refused
 * (altered fingerprint or evidence, a current policy or source it does not describe) is an error with the refusal's
 * checks, never a successful result. An authentic review that failed its profile is a faithful success with
 * `passed: false` in its report. A Power-native finite receipt is left to the original handler (undefined).
 */
export function publicReplayChecked(args) {
  const native = publicReplay(args);
  return native === undefined ? undefined : verifiedWithText(args, native);
}

async function verifiedWithText(args, native) {
  const tool = REPLAY_TOOL;
  const normal = normalizeReplayAliases(args);
  const RP = projectModule('replay-compat/src/replay.mjs', ['detectFormat', 'parseReplayInput'], { tool });
  const doc = unwrapToolResult(RP.parseReplayInput(receiptText(normal)));
  if (native.ok !== true) throw refusal(native.format, native.result?.refused ?? [], native.result?.checks ?? [], doc?.fingerprint ?? doc?.hash ?? null);
  const M = { RC: projectModule('replay-compat/src/index.mjs', ['detectFormat', 'replayDocument', 'rcOpenPackage', 'rcFiniteDoc', 'ReplayError'], { tool }), IO: projectModule('replay-compat/src/io.mjs', ['classifyPolicy', 'UsageError'], { tool }) };
  const P = projectModule('bin/public-replay.mjs', ['verifyAny'], { tool });
  const current = currentPolicy(normal);
  let verified;
  try {
    verified = await P.verifyAny({ root: projectRootOf('replay-compat/src/replay.mjs'), cwd: process.cwd() }, M, doc, { current: current?.doc });
  } catch (e) {
    if (e?.name !== 'PublicError') throw projectError(e);
    if (e.code === 'replay-refused') throw refusal(e.details?.format, e.details?.refused ?? [], e.details?.checks ?? [], e.details?.fingerprint ?? null, e.details?.engines);
    throw new ToolError(e.code === 'usage' ? 'INVALID_INPUT' : 'INVALID_DOCUMENT', e.message, e.details);
  }
  const value = verified.value;
  if (value.kind === 'calculation') {
    // The review's own report, and the low-level verdict of its verifier, beside the evidence.
    const RV = projectModule('typed/public-review.mjs', ['replayTypedReceipt'], { tool });
    const low = withProjectErrors(() => RV.replayTypedReceipt(doc));
    value.report = value.evidence;
    value.native = { ok: low.ok, fingerprintValid: low.fingerprintValid, mismatches: low.mismatches, passed: low.passed, evidenceDigest: low.evidenceDigest };
  }
  return withContext(native, { text: () => ({ ...value, ...(current ? { currentPolicy: current.origin } : {}), backend: 'bin/public-replay.mjs' }) });
}

function refusal(format, refused, checks, fingerprint, engines) {
  const first = checks.find((c) => c.ok === false);
  return new ToolError(REFUSED, `Replay refused: ${refused.join(', ') || 'verification failed'}.${first?.detail ? ` ${first.detail}` : ''}`, { format: format ?? null, fingerprint, refused, ...(engines ? { engines } : {}), checks: checks.map(({ name, ok, detail }) => ({ name, ok, detail })) });
}
