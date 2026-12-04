// Tools for legacy clients: list_books, decide, explain, consult, teach_exception, preview_amendment,
// replay_receipt, quote_reimbursement, compare_reimbursements, evaluate_calculation, review_calculation.
//
// Three of those names (teach_exception, replay_receipt, evaluate_calculation) already exist in this
// server with their original inputs and are not redefined: they keep working unchanged. The other
// eight are defined here, each over the same bundled project modules as the rest of the server:
//   finite/        decide, explain, consult, preview_amendment (and the lookup form of teach/replay)
//   expenses/      quote_reimbursement, compare_reimbursements
//   calculations/  review_calculation
//
// Every tool is read-only. A policy comes either from a BOOK looked up by name (bundled, catalog or
// workspace; see books.mjs) or from an inline `policy` document, never from both. Results carry the
// real evaluation trace: which rows matched, which survived, who overrode whom, what was derived.
//
// Book lookup goes through legacy-books.mjs, which checks the book's labeled source at lookup time
// (refusing a drifted book with SOURCE_DRIFT) and compiles workspace `then.set` books. Several tools also
// take a PUBLIC argument form, dispatched by its own argument names and run on the project's modules
// (legacy-public.mjs, loaded lazily by legacy-backend.mjs):
//   consult { book, answers, detail }, teach_exception { book, fix, preserve, expected, incumbent, answers,
//   offset }, preview_amendment { book, candidate_json, source_markdown, include_explanations },
//   evaluate_calculation { book_json | example, revision, facts_json, partial, goal, evidence, receipt },
//   review_calculation { before_json, after_json, profile_json? | example, receipt, probe_facts_json,
//   interactions, probe_limit, diagnostics }, replay_receipt { receipt_json, book | current_json, strict_source }.
// The original argument forms are unchanged; both are listed in one input schema per tool.
import { ToolError, isObject } from './errors.mjs';
import { LIMITS, asDocument, checkInt, checkJsonBounds, checkScalarFacts, finiteExhibits, findCalculation, rejectUnknown } from './inputs.mjs';
import { SOURCES, compileDocument, contentId, discoverBooks, findBook, resolveRoots } from './books.mjs';
import { FINITE_TOOLS } from './finite-tools.mjs';
import { CALC_TOOLS } from './calc-tools.mjs';
import { bookInfo, normalizeDocument, resolveLegacyBook, sessionWorkspace, verifyEntry } from './legacy-books.mjs';
import { projectModule } from './legacy-backend.mjs';
import {
  CONSULT_DETAILS, EVIDENCE_LEVELS, PROBE_LIMIT_MAX, PUBLIC_MODES, PUBLIC_REVISION_DEFAULT, REVISIONS,
  isFiniteReceipt, isPublicConsult, isPublicEvaluate, isPublicPreview, isPublicReplay, isPublicReview, isPublicTeach,
  nativeReceipt, normalizeReplayAliases, publicConsult, publicEvaluate, publicPreview, publicReplayChecked, publicReview, publicTeach,
} from './legacy-public.mjs';
import { brief } from './translate.mjs';
import { withContext } from './legacy-text.mjs';
import {
  FiniteError, classifyRows, enumerate, evaluate, evaluateThreeWays, findAlternatives, policyId, policyLink, recordVerdict,
} from './vendor/finite/index.mjs';
import { GOALS, interviewCore } from './vendor/finite/interview.mjs';
import { checkFacts } from './vendor/finite/engine.mjs';
import { CalcError, compareRevisions } from './vendor/calculations/src/index.js';
import { TOOLS as EXPENSE_TOOLS } from './vendor/expenses/mcp.mjs';
import { isExpenseError } from './vendor/expenses/src/index.mjs';

export const LEGACY_TOOL_NAMES = Object.freeze([
  'list_books', 'decide', 'explain', 'consult', 'teach_exception', 'preview_amendment', 'replay_receipt',
  'quote_reimbursement', 'compare_reimbursements', 'evaluate_calculation', 'review_calculation',
]);

const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const anyObject = { type: 'object' };
const scalar = { type: ['string', 'number', 'boolean'] };

// ---------- shared schema and checks ----------

const lookupProps = {
  book: {
    type: 'string',
    minLength: 1,
    maxLength: 128,
    description: 'A book looked up by name (see list_books): a workspace book, a catalog book or a bundled policy. A name, not a path. Give this or `policy`.',
  },
  source: { enum: SOURCES, description: 'With `book`: look only in this source. Needed when two sources have a book of the same name.' },
};
const inlinePolicyProp = {
  type: ['object', 'string'],
  description: `An inline policy document you pass yourself (a finite table, a finite-policy file or a { book } document), as an object or a JSON string of at most ${LIMITS.maxDocumentChars} characters. Give this or \`book\`.`,
};
const exhibitProp = { type: 'string', minLength: 1, description: 'Older spelling of a bundled `book`. Give at most one of `book` and `exhibit`.' };
const factsProp = { type: 'object', additionalProperties: scalar, description: 'Fact values by field name.' };
const limitProp = (max) => ({ type: 'integer', minimum: 1, maximum: max, description: `Largest number of fact combinations to enumerate (maximum ${max}). Over it the tool refuses; it never samples.` });
const bookResultProp = { type: 'object', description: 'Where the policy came from: { name, source, file, contentSha256 }.' };

const decidingOf = (c, ids) => ids.map((id) => ({ id, source: c.rowById.get(id).source }));
const policyInfo = (table) => ({ name: table.name, id: policyId(table), link: policyLink(table) });

function requireFacts(args) {
  if (args.facts === undefined) throw new ToolError('INVALID_INPUT', '`facts` is required');
  return checkScalarFacts(args.facts, 'facts');
}

function completeFacts(c, facts) {
  checkFacts(c, facts);
  const missing = c.inputNames.filter((n) => facts[n] === undefined || facts[n] === null);
  if (missing.length > 0) {
    throw new ToolError(
      'INVALID_INPUT',
      `this call needs every fact; missing: ${missing.join(', ')}. Use consult when facts are partial.`,
      { missing, values: Object.fromEntries(missing.map((m) => [m, c.domains.get(m)])) },
    );
  }
}

function evaluation(c, facts) {
  const res = evaluate(c, facts);
  const rows = classifyRows(c, facts, res);
  const derived = Object.fromEntries(c.derivedNames.filter((d) => Object.hasOwn(res.known, d)).map((d) => [d, res.known[d]]));
  return {
    res,
    rows,
    status: res.kind,
    outcome: res.kind === 'decided' ? res.outcome : null,
    deciding: decidingOf(c, res.deciding),
    trace: { known: res.known, derived, matched: res.matched, survivors: res.survivors, suppressedBy: res.suppressedBy, rows },
  };
}

// ---------- list_books ----------

function summarise(entry, cache) {
  const base = {
    name: entry.name,
    source: entry.source,
    file: entry.file,
    contentSha256: entry.fileSha256 ?? contentId(entry.doc),
    bytes: entry.bytes,
  };
  try {
    const c = compileDocument(normalizeDocument(entry.doc), { label: entry.source === 'bundled' ? 'exhibit' : 'book', group: entry.file === null ? null : `${entry.source}:${entry.file}`, cache });
    const t = c.table;
    return {
      ...base,
      valid: true,
      title: entry.doc.title ?? t.name,
      policyId: policyId(t),
      fields: Object.fromEntries(Object.entries(t.fields).map(([k, f]) => [k, f.values])),
      derived: Object.fromEntries(Object.entries(t.derived ?? {}).map(([k, f]) => [k, f.values])),
      outcomes: t.outcomes,
      rows: t.rows.length,
      draftRows: t.rows.filter((r) => r.status === 'draft').length,
      precedents: (t.precedents ?? []).length,
    };
  } catch (e) {
    const code = e instanceof ToolError ? e.code : e instanceof FiniteError ? 'INVALID_DOCUMENT' : null;
    if (code === null) throw e;
    return { ...base, valid: false, problems: [{ code, message: e.message }] };
  }
}

function listBooks(args) {
  rejectUnknown(args, ['source', 'name']);
  if (args.source !== undefined && !SOURCES.includes(args.source)) throw new ToolError('INVALID_INPUT', `\`source\` must be one of ${SOURCES.join(', ')}`);
  const roots = resolveRoots();
  if (args.name !== undefined) {
    const entry = findBook(args.name, { source: args.source, roots });
    const s = summarise(entry);
    return { fictional: false, book: bookInfo({ name: entry.name, source: entry.source, file: entry.file, contentSha256: s.contentSha256 }), summary: s, sourceVerification: listedVerification(entry), document: entry.doc };
  }
  const found = discoverBooks(roots);
  const bundled = findBundled();
  const order = { bundled: 0, catalog: 1, workspace: 2 };
  const all = [...bundled, ...found.entries]
    .filter((e) => args.source === undefined || e.source === args.source)
    .sort((a, b) => order[a.source] - order[b.source] || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const books = all.map((e) => summarise(e));
  const registry = registryView(all, books, args.source === undefined);
  return {
    count: books.length,
    available: { bundled: bundled.length > 0, catalog: found.entries.some((e) => e.source === 'catalog'), workspace: found.entries.some((e) => e.source === 'workspace') },
    searched: roots.dirs.map((d) => ({ source: d.source, dir: relativeDisplay(roots.root, d.dir), only: d.flat ? '*.book.json' : '*.json' })),
    books,
    skipped: found.skipped.filter((s) => args.source === undefined || s.source === args.source),
    registry,
    note: 'Look a book up by name with `book` in decide, explain, consult and the other tools. An inline document goes in `policy` instead. Files are re-read on every call. `id` and `status` are the workspace registry\'s own view of a registered book; a book is only answered from while its labeled source matches its approved rules.',
  };
}

// The source check as list_books reports it: never fatal, so one drifted book does not hide the others.
function listedVerification(entry) {
  try {
    return verifyEntry(entry, { tool: 'list_books' });
  } catch (e) {
    if (!(e instanceof ToolError)) throw e;
    return { status: e.code === 'SOURCE_DRIFT' ? 'drifted' : 'unchecked', error: { code: e.code, message: e.message } };
  }
}

/**
 * The workspace registry beside the book list: registered books get the registry's `id` and `status`
 * (and its source status); registered books the lookup did not list (for example from
 * $AS_PROMISED_RULEBOOKS) are appended with source "registry". Without the workspace backend the
 * list is unchanged and `registry.available` is false.
 */
function registryView(entries, books, appendUnlisted) {
  let W;
  try {
    W = projectModule('workspace/src/workspace.mjs', ['createWorkspace', 'loadAll', 'driftOf', 'PACKAGE_CATALOG'], { tool: 'list_books' });
  } catch (e) {
    if (!(e instanceof ToolError)) throw e;
    return { available: false, reason: e.message };
  }
  const ws = sessionWorkspace(W);
  const { rootInfo, entries: registered, warnings } = W.loadAll(ws);
  const key = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const byPath = new Map(registered.filter((r) => typeof r.path === 'string').map((r) => [key(r.path), r]));
  const sourceStatus = (r) => {
    if (!r.valid) return null;
    try { return W.driftOf(r).status; } catch { return 'unchecked'; }
  };
  const seen = new Set();
  entries.forEach((e, i) => {
    const r = typeof e.abs === 'string' ? byPath.get(key(e.abs)) : undefined;
    if (!r) return;
    seen.add(r);
    Object.assign(books[i], { id: r.id, status: r.valid ? 'ok' : 'invalid', sourceStatus: sourceStatus(r) });
  });
  if (appendUnlisted) {
    for (const r of registered) {
      if (seen.has(r)) continue;
      books.push(r.valid
        ? { name: r.id, source: 'registry', file: r.file, contentSha256: r.sha256, valid: true, id: r.id, status: 'ok', sourceStatus: sourceStatus(r), title: r.name, fields: r.book.inputs, rows: r.book.rules.length, draftRows: r.book.rules.filter((x) => x.status === 'draft').length, precedents: (r.book.precedents ?? []).length }
        : { name: r.id, source: 'registry', file: r.file, valid: false, id: r.id, status: 'invalid', problems: [{ code: r.error?.code ?? 'invalid-book', message: r.error?.message ?? 'invalid' }] });
    }
  }
  return { available: true, origin: rootInfo.origin, warnings };
}

function findBundled() {
  return finiteExhibits().map((e) => ({ source: 'bundled', name: e.name, file: null, abs: null, bytes: null, fileSha256: null, doc: e.doc }));
}
function relativeDisplay(root, dir) {
  const rel = dir.startsWith(root) ? dir.slice(root.length).replace(/^[\\/]+/, '').replaceAll('\\', '/') : dir;
  return rel === '' ? '.' : rel;
}

// ---------- decide ----------

function crossCheck(r, facts) {
  try {
    const t = evaluateThreeWays(r.table, facts, r.audit());
    const summary = (x) => ({ kind: x.kind, outcome: x.outcome ?? null, deciding: x.deciding ?? [] });
    return { agree: t.agree, evaluators: { engine: summary(t.engine), audit: summary(t.audit), reference: summary(t.reference) } };
  } catch (e) {
    if (!(e instanceof FiniteError)) throw e;
    return { agree: null, error: e.message };
  }
}

function decide(args) {
  rejectUnknown(args, ['book', 'source', 'exhibit', 'policy', 'facts']);
  const r = resolveLegacyBook(args, { tool: 'decide' });
  const facts = requireFacts(args);
  completeFacts(r.compiled, facts);
  const e = evaluation(r.compiled, facts);
  return withContext({
    book: r.info,
    sourceVerification: r.verification,
    policy: policyInfo(r.table),
    facts,
    status: e.status,
    outcome: e.outcome,
    deciding: e.deciding,
    trace: e.trace,
    crossCheck: crossCheck(r, facts),
    compiledCache: { hit: r.cacheHit },
    note: e.status === 'decided' ? null : e.status === 'conflict' ? 'Approved rows disagree. This is a finding for the policy owner; nothing was resolved.' : 'No approved row decides these facts. Drafts have no authority.',
  }, { c: r.compiled, res: e.res, table: r.table, facts, args });
}

// ---------- explain ----------

function narrate(c, e) {
  const lines = [];
  if (e.status === 'decided') lines.push(`Outcome ${JSON.stringify(e.outcome)}, decided by ${e.deciding.map((d) => d.id).join(', ')}.`);
  else if (e.status === 'conflict') lines.push(`Conflict: ${e.deciding.map((d) => d.id).join(', ')} all survive and disagree. No outcome.`);
  else lines.push('No approved row decides these facts.');
  for (const r of e.rows) {
    switch (r.status) {
      case 'deciding': lines.push(`${r.id} decides ${JSON.stringify(r.outcome ?? e.outcome)}: "${r.source}"`); break;
      case 'applied': lines.push(`${r.id} applies (${JSON.stringify(r.outcome)}) but does not decide: "${r.source}"`); break;
      case 'derives': lines.push(`${r.id} derives ${r.field} = ${JSON.stringify(r.value)}: "${r.source}"`); break;
      case 'overridden': lines.push(`${r.id} matched but is overridden by ${r.overriddenBy.join(', ')}: "${r.source}"`); break;
      case 'skipped': lines.push(`${r.id} does not apply: ${r.why}.`); break;
      case 'draft': lines.push(`${r.id} is a draft and has no authority.`); break;
      case 'pending': lines.push(`${r.id}: ${r.why}`); break;
      default: break;
    }
  }
  return lines;
}

function explain(args) {
  rejectUnknown(args, ['book', 'source', 'exhibit', 'policy', 'facts', 'whyNot', 'limit']);
  const r = resolveLegacyBook(args, { tool: 'explain' });
  const c = r.compiled;
  const facts = requireFacts(args);
  if (typeof args.book === 'string') completeFacts(c, facts);
  else checkFacts(c, facts);
  const complete = c.inputNames.every((n) => facts[n] !== undefined && facts[n] !== null);
  const e = evaluation(c, facts);
  const out = withContext({
    book: r.info,
    sourceVerification: r.verification,
    policy: policyInfo(r.table),
    facts,
    complete,
    status: e.status,
    outcome: e.outcome,
    deciding: e.deciding,
    narrative: narrate(c, e),
    trace: e.trace,
    compiledCache: { hit: r.cacheHit },
  }, { c, res: e.res, table: r.table, facts, args });
  if (!complete) out.note = `Not every fact was given (${c.inputNames.filter((n) => facts[n] === undefined).join(', ')}). Rows that depend on them are listed as pending. Use consult to be asked for the next fact.`;
  if (args.whyNot !== undefined) {
    if (typeof args.whyNot !== 'string' || !c.outcomes.includes(args.whyNot)) {
      throw new ToolError('INVALID_INPUT', `\`whyNot\` must be one of the declared outcomes: ${c.outcomes.join(', ')}`);
    }
    if (!complete) throw new ToolError('INVALID_INPUT', '`whyNot` needs every fact', { missing: c.inputNames.filter((n) => facts[n] === undefined) });
    const limit = checkInt(args.limit, 'limit', { min: 1, max: LIMITS.maxCombinations, fallback: LIMITS.maxCombinations });
    const alt = findAlternatives(r.table, facts, { target: args.whyNot, limit });
    out.whyNot = {
      target: args.whyNot,
      alreadyTheOutcome: e.outcome === args.whyNot,
      smallestChanges: { oneFact: alt.oneInput, twoFacts: alt.twoInput },
      note: 'Changes to the FACTS that would give this outcome under the current policy. It proposes no change to the policy.',
    };
  }
  return out;
}

// ---------- consult ----------

function consult(args) {
  if (isPublicConsult(args)) return publicConsult(args);
  rejectUnknown(args, ['book', 'source', 'exhibit', 'policy', 'facts', 'goal', 'alternatives', 'target', 'record', 'limit']);
  const r = resolveLegacyBook(args, { tool: 'consult' });
  const c = r.compiled;
  const given = args.facts === undefined ? {} : checkScalarFacts(args.facts, 'facts');
  const limit = checkInt(args.limit, 'limit', { min: 1, max: LIMITS.maxCombinations, fallback: LIMITS.maxCombinations });
  const goal = args.goal ?? 'outcome';
  if (!GOALS.includes(goal)) throw new ToolError('INVALID_INPUT', `\`goal\` must be one of ${GOALS.join(', ')}`);
  if (args.target !== undefined && args.alternatives !== true) throw new ToolError('INVALID_INPUT', '`target` only applies with `alternatives: true`');
  if (args.record !== undefined && !isObject(args.record)) throw new ToolError('INVALID_INPUT', '`record` must be an object { by?, note? }');
  checkFacts(c, given);
  const known = Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined && v !== null));
  const comps = enumerate(c, { fixed: known, limit });
  const result = interviewCore(c, r.table, known, comps, goal);
  const partial = evaluate(c, known);
  const out = {
    book: r.info,
    sourceVerification: r.verification,
    policy: policyInfo(r.table),
    facts: given,
    goal,
    status: result.status,
    requiresSecondCall: result.status === 'needs-fact',
    nextStep: null,
    winningSource: result.deciding ?? [],
    result,
    trace: { goal, completionsEvaluated: comps.length, known: partial.known, matched: partial.matched, survivors: partial.survivors, suppressedBy: partial.suppressedBy },
    compiledCache: { hit: r.cacheHit },
  };
  if (result.status === 'needs-fact') {
    const q = result.question;
    out.nextStep = `Not decided yet. Ask the user: "${q.prompt}" (one of ${JSON.stringify(q.values)}). Then call consult again with the same book and that answer added to \`facts\`. Nothing is remembered between calls.`;
  } else if (result.status === 'decided' && result.basis === 'all-completions') {
    out.nextStep = 'Decided only because every combination of the unanswered facts gives the same result. Say so when reporting.';
  }
  if (args.alternatives === true) out.alternatives = findAlternatives(r.table, known, { target: args.target, limit });
  if (args.record !== undefined) {
    rejectUnknown(args.record, ['by', 'note']);
    for (const k of ['by', 'note']) if (args.record[k] !== undefined && typeof args.record[k] !== 'string') throw new ToolError('INVALID_INPUT', `\`record.${k}\` must be a string`);
    try {
      out.receipt = recordVerdict(r.table, known, { by: args.record.by ?? null, note: args.record.note ?? '' });
      out.receiptNote = 'Sealed verdict returned as data, not saved. Check it later with replay_receipt and the same policy. `by` is only what the caller supplied.';
    } catch (e) {
      if (!(e instanceof FiniteError) || !['incomplete-facts', 'no-decision'].includes(e.code)) throw e;
      out.receipt = null;
      out.receiptNote = `No receipt: ${e.message}`;
    }
  }
  return out;
}

// ---------- the lookup form of the existing finite tools ----------

const LOOKUP_TOOLS = ['consult_policy', 'teach_exception', 'preview_change', 'replay_receipt'];

/**
 * Same tool, same inputs, plus `book`/`source`. Without them the original handler runs untouched.
 * With them the book is looked up by name and handed to the original handler as a validated table
 * (a bundled book keeps its `exhibit` form, so its built-in teaching scenario still applies).
 */
export function withBookLookup(tool) {
  const original = tool.handler;
  const pub = PUBLIC_FORMS[tool.name];
  const lookup = (args) => {
    if (args.book === undefined && args.source === undefined) return original(args);
    if (args.book === undefined) throw new ToolError('INVALID_INPUT', '`source` needs `book`');
    if (args.exhibit !== undefined || args.policy !== undefined) throw new ToolError('INVALID_INPUT', 'give `book` or `exhibit` or `policy`, only one of them');
    const { book, source, ...rest } = args;
    const r = resolveLegacyBook({ book, source }, { tool: tool.name });
    const forward = r.entry?.source === 'bundled' ? { ...rest, exhibit: r.entry.name } : { ...rest, policy: r.table };
    const out = original(forward);
    return isObject(out) ? { book: r.info, sourceVerification: r.verification, ...out } : out;
  };
  return {
    ...tool,
    description: `${tool.description} Also accepts \`book\` (a workspace, catalog or bundled book looked up by name, see list_books) instead of \`exhibit\` or \`policy\`.${pub ? ` ${pub.description}` : ''}`,
    inputSchema: pub ? pub.schema({ ...tool.inputSchema, properties: { ...tool.inputSchema.properties, ...lookupProps } }) : { ...tool.inputSchema, properties: { ...tool.inputSchema.properties, ...lookupProps } },
    outputSchema: pub ? looseOutput(tool.outputSchema, pub.output) : tool.outputSchema,
    handler(args) {
      const input = pub?.normalize ? pub.normalize(args) : args;
      if (pub && pub.is(input)) {
        const out = pub.run(input);
        if (out !== undefined) return out;
        return lookup(inlineNormalized(pub.forward(input))); // a Power-native receipt in receipt_json
      }
      return lookup(inlineNormalized(input));
    },
  };
}

// An inline workspace book may write a derived fact as then.set; compile it as the same then.derive.
function inlineNormalized(args) {
  if (args.policy === undefined) return args;
  return { ...args, policy: normalizeDocument(asDocument(args.policy, 'policy')) };
}

/** The output schema without `required`, so both argument forms validate against it. */
function looseOutput(schema, extra = {}) {
  const { required, ...rest } = schema ?? { type: 'object' };
  return { ...rest, type: 'object', properties: { ...(rest.properties ?? {}), ...extra }, additionalProperties: true };
}

// ---------- public argument forms (see legacy-public.mjs) ----------

const nonEmpty = (description) => ({ type: 'string', minLength: 1, description });
const jsonText = (description) => ({ type: 'string', minLength: 1, maxLength: LIMITS.maxDocumentChars, description });
const questionAnswer = {
  type: 'object',
  properties: {
    question_id: {
      anyOf: [{ type: 'string', pattern: '^[0-9a-f]{64}$' }, { type: 'integer', minimum: 0 }],
      description: 'The question the owner answered: its 64 lowercase hex `id` (the published text, one history uses ids only), or the integer `question.question_id` of the structured result.',
    },
    change: { type: 'boolean', description: 'true: the new outcome applies there. false: keep today\'s decision. Only what the owner said.' },
  },
  required: ['question_id', 'change'],
  additionalProperties: false,
};

const PUBLIC_FORMS = {
  teach_exception: {
    is: isPublicTeach,
    run: publicTeach,
    description: 'Public form: { book (a registered rule book), fix and preserve (full facts; a field may be named by its displayed fieldLabels label), expected (new outcome for fix), incumbent (id of the rule that wins fix today), answers [{ question_id, change }]?, offset? }. It asks the OWNER one question at a time and never builds or approves the rule. The text result is { status: question|agreed|satisfied|impossible|unmodeled, baseline (the version id of the checked book with its Markdown), modeled, viable (scopes still possible after the answers so far), answered, fieldLabels, question: { id (64 lowercase hex, bound to book, Markdown, scenario and answers so far), prompt, facts, keep (today\'s outcome), apply (the outcome asked for), keepScopes, applyScopes (viable scopes left by each answer) } } or, once the owner agrees, { when, changed, preserved, changes (10 rows a page), offset, next_offset }. An answer names its question: { question_id: <id>, change }, in the order asked; a wrong, stale or out-of-order id is refused, and so is an `offset` greater than 0 before the owner has agreed (`offset: 0` is the same call as no offset). Once the owner has agreed, `offset` pages the changed scenarios, 10 rows a page in the book\'s field order, up to 4096 scenarios (the public cap; a larger book is not modeled); an `offset` at or past the last changed scenario is refused (`offset-out-of-range`), and `next_offset` is null on the last page. The structured result keeps the scope engine inspection (integer question_id) with the same page of changes and `changesPage`.',
    schema: (s) => ({
      ...s,
      properties: {
        ...s.properties,
        fix: { type: 'object', additionalProperties: scalar, description: 'Public form: every input fact of the case to change.' },
        preserve: { type: 'object', additionalProperties: scalar, description: 'Public form: every input fact of a case that must keep today\'s decision.' },
        expected: nonEmpty('Public form: the new outcome for `fix`, as the owner stated it.'),
        incumbent: { type: ['string', 'array'], items: { type: 'string', minLength: 1 }, description: 'Public form: the id of the rule that wins the fix case today (or a list).' },
        offset: { type: 'integer', minimum: 0, description: 'Public form: page the changed scenarios of an agreed scope, 10 rows a page, starting at this position (0 is the same as omitting it). Refused before the owner has agreed unless it is 0, and refused at or past the last changed scenario.' },
        answers: {
          type: 'array',
          maxItems: 256,
          description: 'Owner answers. Public form: [{ question_id, change }]. Exhibit/policy form: [{ facts, expected, approvedBy }]. Never invent either.',
          items: { anyOf: [questionAnswer, s.properties.answers.items] },
        },
      },
    }),
  },
  replay_receipt: {
    is: isPublicReplay,
    run: publicReplayChecked,
    output: {
      detected: { type: ['string', 'null'], description: 'Public form: the receipt format that was detected.' },
      current: { type: 'object', description: 'Public form: the current policy the receipt was checked against, when one was given.' },
      sourceVerification: { type: 'object' },
      result: { type: 'object', description: 'Public form: the independent verification, with every check and the recomputed values.' },
      verifiedBy: { type: 'array', items: { type: 'string' } },
      book: { type: 'object' },
      recorded: { type: 'object' },
      evaluators: {},
    },
    // `current_book` is the earlier spelling of `book`. A native finite `receipt` may be the whole result of the
    // tool that made it (a sealed verdict or amendment next to its explanation); the receipt inside is replayed.
    normalize: (args) => {
      const n = normalizeReplayAliases(args);
      return n.receipt !== undefined && n.receipt_json === undefined && isFiniteReceipt(n.receipt) ? { ...n, receipt: JSON.parse(nativeReceipt(n)) } : n;
    },
    forward: (args) => {
      const { receipt_json: _r, receipt: _n, current_json: policy, strict_source: _s, ...rest } = args;
      return { ...rest, receipt: nativeReceipt(args), ...(policy === undefined ? {} : { policy }) };
    },
    description: 'Public form: { receipt_json (a precedent-loom/review-1 receipt, loom-typed-receipt-1, loom-typed-case-1, loom-case-package-1 or #loom-case link, as text; the object a tool returned is accepted as is, serialized whole), book? or current_book? or current_json? (the current policy; `current_book` is the earlier spelling of `book`, and two that disagree are refused), strict_source?, limit? }. A source that no longer matches the book\'s approved rules is refused (SOURCE_DRIFT). The text result is { verified: true, kind, fingerprint, evidence (the verdict or amendment evidence; for a typed review the report, also as `report`), ... }; the structured result is the full native verifier. A receipt that does not verify (altered fingerprint or evidence, a current policy or source it does not describe) is an error REPLAY_REFUSED with its failed checks; an authentic review whose report says passed: false is a success. Verified independently by replay-compat: every recorded result is recomputed from the receipt\'s own content.',
    schema: (s) => {
      const { required, ...rest } = s;
      return {
        ...rest,
        properties: {
          ...s.properties,
          receipt_json: { type: ['string', 'object'], description: 'Public form: the receipt, package or link as text, or the receipt object exactly as a tool returned it.' },
          current_json: jsonText('Public form: the current policy as JSON text (instead of `book`).'),
          current_book: { type: ['string', 'object'], description: 'Public form: earlier spelling of `book` (a registered book name) for the current policy. Refused when it names a different book than `book`.' },
          strict_source: { type: 'boolean', description: 'Public form: refuse an amendment that rewords a clause it keeps.' },
        },
      };
    },
  },
  preview_amendment: {
    is: isPublicPreview,
    run: publicPreview,
    description: 'Public form: { book (a registered rule book), candidate_json (the candidate book as JSON text; owner metadata such as fieldLabels and any key order are fine), source_markdown? (its labeled Markdown), include_explanations? }. The text result is the public preview report { passed, structural: { passed, total, covered, dead, problems }, cases, lost, sources, changes: [{ facts, before, after, expected }], explanationOnly }. It passes only when the candidate is sound, keeps every protected case, has a Markdown paragraph for each clause and every change is adjudicated by one of its saved cases. Nothing is written or approved.',
    schema: (s) => ({
      ...s,
      properties: {
        ...s.properties,
        candidate_json: jsonText('Public form: the candidate rule book as JSON text (raw, { book, source } or checked { sha256, book }).'),
        source_markdown: { type: 'string', maxLength: LIMITS.maxDocumentChars, description: 'Public form: the candidate\'s labeled Markdown source. Default: the candidate\'s embedded source, else the current one.' },
        include_explanations: { type: 'boolean', description: 'Public form: add before/after explanations for every promise and every listed decision change.' },
      },
    }),
  },
};

export const withLookupTools = (tools) => tools.map((t) => (LOOKUP_TOOLS.includes(t.name) ? withBookLookup(t) : t));

const finiteTool = (name) => {
  const t = FINITE_TOOLS.find((x) => x.name === name);
  if (!t) throw new Error(`missing finite tool ${name}`);
  return t;
};

// ---------- reimbursements (expenses/) ----------

function expenseTool(name, titleText) {
  const source = EXPENSE_TOOLS.find((t) => t.name === name);
  if (!source) throw new Error(`missing expenses tool ${name}`);
  return {
    name,
    title: titleText,
    description: source.description,
    inputSchema: source.inputSchema,
    outputSchema: { type: 'object', description: 'The quote or comparison produced by the expenses module, with its clause ledger.' },
    handler(args) {
      try {
        return source.handler(args);
      } catch (e) {
        if (!isExpenseError(e)) throw e;
        const code = e.code === 'INPUT_TOO_LARGE' ? 'LIMIT_EXCEEDED' : 'INVALID_INPUT';
        throw new ToolError(code, e.message, { code: e.code, ...(brief(e.detail) ?? {}) });
      }
    },
  };
}

// ---------- review_calculation (calculations/) ----------

const CASE_KINDS = ['fix', 'preserve'];

function reviewCalculation(args) {
  if (isPublicReview(args)) return publicReview(args);
  rejectUnknown(args, ['before', 'after', 'cases']);
  if (args.before === undefined || args.after === undefined) throw new ToolError('INVALID_INPUT', '`before` and `after` are required');
  if (!Array.isArray(args.cases) || args.cases.length === 0 || args.cases.length > LIMITS.maxCases) {
    throw new ToolError('INVALID_INPUT', `\`cases\` must be an array of 1 to ${LIMITS.maxCases} cases`);
  }
  const side = (value, label) => {
    if (!isObject(value)) throw new ToolError('INVALID_INPUT', `\`${label}\` must be { example } or { policy }`);
    rejectUnknown(value, ['example', 'policy']);
    if ((value.example === undefined) === (value.policy === undefined)) throw new ToolError('INVALID_INPUT', `\`${label}\`: give exactly one of \`example\` (a bundled calculation, see list_policies) or \`policy\``);
    let doc;
    let origin;
    if (value.example !== undefined) {
      if (typeof value.example !== 'string') throw new ToolError('INVALID_INPUT', `\`${label}.example\` must be a string`);
      doc = findCalculation(value.example).doc;
      origin = { source: 'bundled-example', name: value.example };
    } else {
      doc = asDocument(value.policy, `${label}.policy`);
      origin = { source: 'supplied', name: null };
    }
    checkJsonBounds(doc, label);
    return { doc, origin };
  };
  const before = side(args.before, 'before');
  const after = side(args.after, 'after');
  const seen = new Set();
  const cases = args.cases.map((c, i) => {
    const at = `cases[${i}]`;
    if (!isObject(c)) throw new ToolError('INVALID_INPUT', `\`${at}\` must be an object`);
    rejectUnknown(c, ['id', 'kind', 'facts', 'expected']);
    if (typeof c.id !== 'string' || c.id === '' || seen.has(c.id)) throw new ToolError('INVALID_INPUT', `\`${at}.id\` must be a unique non-empty string`);
    seen.add(c.id);
    if (!CASE_KINDS.includes(c.kind)) throw new ToolError('INVALID_INPUT', `\`${at}.kind\` must be "fix" (should change) or "preserve" (must not change)`);
    if (typeof c.expected !== 'string' || c.expected === '') throw new ToolError('INVALID_INPUT', `\`${at}.expected\` is required: the exact result text the owner expects, such as "20.00 USD". It is never inferred.`);
    if (!isObject(c.facts)) throw new ToolError('INVALID_INPUT', `\`${at}.facts\` must be an object of fact values`);
    checkJsonBounds(c.facts, `${at}.facts`, { maxDepth: 8, maxNodes: 5_000 });
    return { id: c.id, kind: c.kind, facts: c.facts, expected: c.expected };
  });
  let review;
  try {
    review = compareRevisions(before.doc, after.doc, cases);
  } catch (e) {
    if (e instanceof CalcError && e.code === 'INVALID_REVISION') throw new ToolError('INVALID_DOCUMENT', e.message, { code: e.code, ...(brief(e.detail) ?? {}) });
    throw e;
  }
  const s = review.summary;
  return {
    before: before.origin,
    after: after.origin,
    verdict: s.broken > 0 ? 'protected-case-broken' : s.stillFailing > 0 ? 'repair-incomplete' : 'revision-safe-for-named-cases',
    review,
    note: 'Only the named cases were evaluated. A preserved case that breaks is a finding for the owner: do not change its expected result to make it pass.',
  };
}

// ---------- definitions ----------

const tools = [
  {
    name: 'list_books',
    title: 'List the books you can look up by name',
    description:
      'Read-only. Lists the finite-policy books available by name: bundled fictional policies, catalog books (catalog/ in the workspace) and workspace books (*.book.json, books/, rulebooks/). Each entry has its source, file, content SHA-256, policy id, fields, outcomes, row and precedent counts, or the problems that make it unusable (structured result). Without a filter the text result is an array of { name, inputs (field to domain), precedents, source, rows } for the usable books, one per name. `name` returns one full document. Books are looked up by name with `book`; an inline document is passed as `policy` instead. Files are re-read on every call.',
    inputSchema: {
      type: 'object',
      properties: {
        source: { enum: SOURCES, description: 'List only this source.' },
        name: { type: 'string', minLength: 1, maxLength: 128, description: 'Return the full document of this book.' },
      },
      additionalProperties: false,
    },
    outputSchema: { type: 'object', properties: { books: { type: 'array', items: anyObject }, available: anyObject }, additionalProperties: true },
    handler: listBooks,
  },
  {
    name: 'decide',
    title: 'Decide one case with the full evaluation trace',
    description:
      'Read-only. Decides one case against a book (looked up by `book`) or an inline `policy`. `facts` must give every input field; use consult for partial facts. Returns status (decided, conflict or undecided), the outcome, the deciding rows with their exact source sentences, and the trace: derived facts, every matching row, the survivors, who overrode whom and each row\'s status. Drafts have no authority. The result is recalculated by three bundled evaluators and `crossCheck.agree` says whether they matched. Nothing is saved. The text result starts { kind: decision|conflict|gap, outcome, deciding: [rule ids], trace: [{ id, source, matched, effect, overriddenBy }] } with the cited sentences as `winners`; ids are in English locale order. The structured result keeps the cited `deciding` objects and the full evaluation trace.',
    inputSchema: {
      type: 'object',
      properties: { ...lookupProps, exhibit: exhibitProp, policy: inlinePolicyProp, facts: { ...factsProp, description: 'Every input field and its value.' } },
      required: ['facts'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: { book: bookResultProp, status: { enum: ['decided', 'conflict', 'undecided'] }, outcome: { type: ['string', 'null'] }, deciding: { type: 'array', items: anyObject }, trace: anyObject, crossCheck: anyObject },
      required: ['book', 'status', 'outcome', 'deciding', 'trace', 'crossCheck'],
    },
    handler: decide,
  },
  {
    name: 'explain',
    title: 'Explain why a case gets its outcome',
    description:
      'Read-only. Explains a decision in plain sentences, one per row: which row decides and with which source sentence, which matched but were overridden and by whom, which do not apply and why, which are drafts. Named books require every input. Inline policies and exhibits accept partial facts and list pending rows. With `whyNot` (a declared outcome) and complete facts it also lists the smallest changes to the FACTS that would give that outcome; it proposes no policy change. The text result is { kind, outcome, deciding: [rule ids], trace (rows that matched, English locale id order), counterfactual } where counterfactual is the nearest change of the facts that gives a different decision (or `whyNot`), derived from the same book, or null.',
    inputSchema: {
      type: 'object',
      properties: {
        ...lookupProps, exhibit: exhibitProp, policy: inlinePolicyProp, facts: factsProp,
        whyNot: { type: 'string', minLength: 1, description: 'A declared outcome the case did not get. Needs complete facts.' },
        limit: limitProp(LIMITS.maxCombinations),
      },
      required: ['facts'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: { book: bookResultProp, complete: { type: 'boolean' }, status: { enum: ['decided', 'conflict', 'undecided'] }, narrative: { type: 'array', items: { type: 'string' } }, trace: anyObject },
      required: ['book', 'complete', 'status', 'narrative', 'trace'],
    },
    handler: explain,
  },
  {
    name: 'consult',
    title: 'Consult a book with partial facts',
    description:
      `Read-only. Given the facts known so far, says whether the outcome is settled and cites the deciding sources, or returns ONE question and sets requiresSecondCall: ask the user, then call again with the answer in \`facts\`. Nothing is remembered between calls. \`goal\` sets how certain the answer must be before it stops asking: "outcome" (default), "rules" (same deciding rows) or "trace" (same full trace). A decision that holds only because every completion agrees is labelled basis "all-completions". Optional \`alternatives\` and sealed verdict \`record\` as in consult_policy. Bounded to ${LIMITS.maxCombinations} fact combinations. Public form: { book, answers, detail } runs the project's public consult (workspace/src/public-consult.mjs) on a registered rule book and returns its result (complete, next, outcomes, winningRules, trace, citations) with requiresSecondCall.`,
    inputSchema: {
      type: 'object',
      properties: {
        ...lookupProps, exhibit: exhibitProp, policy: inlinePolicyProp, facts: factsProp,
        goal: { enum: GOALS, description: 'Default outcome.' },
        alternatives: { type: 'boolean', description: 'List the smallest fact changes that change the outcome. Needs every fact.' },
        target: { type: 'string', description: 'With `alternatives`: only changes that reach this outcome.' },
        record: { type: 'object', properties: { by: { type: 'string' }, note: { type: 'string' } }, additionalProperties: false, description: 'Also return a sealed verdict receipt for replay_receipt. Needs every fact and a decided outcome.' },
        limit: limitProp(LIMITS.maxCombinations),
        answers: { type: 'object', additionalProperties: { type: ['string', 'number', 'boolean', 'null'] }, description: 'Public form: the answers known so far, by input name (null or absent = unknown). Needs a registered `book`.' },
        detail: { enum: CONSULT_DETAILS, description: 'Public form: how settled the answer must be: "outcome" (default), "winners" (same winning rules) or "trace" (same full trace).' },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: { book: { type: ['object', 'string'] }, status: { enum: ['decided', 'needs-fact', 'no-decision'] }, requiresSecondCall: { type: 'boolean' }, nextStep: { type: ['string', 'null'] }, winningSource: { type: 'array', items: anyObject }, result: anyObject, trace: { type: ['object', 'array', 'null'] }, complete: { type: 'boolean' }, next: { type: ['object', 'null'] }, outcomes: { type: 'array', items: anyObject }, winningRules: { type: ['array', 'null'] }, citations: { type: 'array', items: anyObject }, sourceVerification: anyObject },
      additionalProperties: true,
    },
    handler: consult,
  },
  {
    ...finiteTool('preview_change'),
    name: 'preview_amendment',
    title: 'Preview a proposed amendment against the saved promises',
    description:
      'Read-only. Legacy name of preview_change with the same inputs. Shows what a proposed amendment would do without applying it: give `changeSet` (explicit rows and precedents) or `teaching` (the teach_exception inputs plus `accept`). Every saved promise is re-checked by its facts, never its id. Reports reversed promises with the clause that caused them, stale explanations, and how many fact combinations change outcome. Returns the candidate table and an amendment receipt as data only. Approvals are only the names the caller passes in; never invent them. The policy is a `book` lookup, an `exhibit` or an inline `policy`.',
  },
  expenseTool('quote_reimbursement', 'Quote a disruption reimbursement with its clause ledger'),
  expenseTool('compare_reimbursements', 'Compare two reimbursement schedules'),
  {
    name: 'review_calculation',
    title: 'Review a calculation revision against fix and preserve cases',
    description:
      `Read-only. Compares two revisions of an exact calculation (each { example } or { policy }) on named cases (1 to ${LIMITS.maxCases}). A "fix" case should change to its expected result; a "preserve" case must keep it. Reports per case the outcome in both revisions and the exact clauses and rates reached, the source text that changed, rate-schedule changes and coverage gaps. Expected results are required and never inferred. verdict "protected-case-broken" is a finding for the owner: do not change the expectation to make it pass. Only the named cases are evaluated. Public form: { before_json, after_json, profile_json } (JSON strings) or { example, revision? }, with receipt?. Public form with probe_facts_json (seed facts): the boundary probe of both revisions. Its published text is the ordered document (scope, tested, unchanged, changed, invalid, witnesses, errors, truncated); the structured content carries the legacy rich probe under probe. interactions? adds pairs of facts, probe_limit? sets the budget, diagnostics? reports the profile status. Without a seed, profile_json runs typed/public-review.mjs on every profile case of both revisions, and the text is the portable report.`,
    inputSchema: {
      type: 'object',
      properties: {
        before: { type: 'object', description: 'The current calculation: { example } or { policy }.', properties: { example: { type: 'string', minLength: 1 }, policy: { type: ['object', 'string'] } }, additionalProperties: false },
        after: { type: 'object', description: 'The proposed calculation: { example } or { policy }.', properties: { example: { type: 'string', minLength: 1 }, policy: { type: ['object', 'string'] } }, additionalProperties: false },
        cases: {
          type: 'array',
          minItems: 1,
          maxItems: LIMITS.maxCases,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', minLength: 1 },
              kind: { enum: CASE_KINDS, description: '"fix": should change to `expected`. "preserve": must keep `expected`.' },
              facts: { type: 'object', description: 'Every fact the policies need.' },
              expected: { type: 'string', minLength: 1, description: 'Exact result text the owner expects, such as "20.00 USD".' },
            },
            required: ['id', 'kind', 'facts', 'expected'],
            additionalProperties: false,
          },
        },
        before_json: { type: 'string', minLength: 1, maxLength: LIMITS.maxDocumentChars, description: 'Public form: the current loom-typed-1 policy as JSON text.' },
        after_json: { type: 'string', minLength: 1, maxLength: LIMITS.maxDocumentChars, description: 'Public form: the proposed loom-typed-1 policy as JSON text.' },
        profile_json: { type: 'string', minLength: 1, maxLength: LIMITS.maxDocumentChars, description: 'Public form: the review profile { mode, cases } as JSON text. Leave it out with probe_facts_json to run the boundary probe.' },
        example: { type: 'string', minLength: 1, description: 'Public form: a public typed example (typed/examples-public), instead of the three *_json arguments.' },
        edition: { enum: ['archived', 'native'], description: 'Public form, with example: archived (default) is the owners\' archived policy text that case codes and the public calculator use; native is the current authored exhibit.' },
        revision: { enum: ['after', 'broad'], description: 'Public form, with example: the revision reviewed against before. Default after.' },
        receipt: { type: 'boolean', description: 'Public form: return the sealed loom-typed-receipt-1 AS the tool document (nothing wrapped around it), so the whole returned object can be passed to replay_receipt. A failing profile is sealed too. Not combined with probe_facts_json.' },
        probe_facts_json: { type: 'string', minLength: 1, maxLength: LIMITS.maxDocumentChars, description: 'Public form: seed facts (JSON text). Its boundary probe of where results change is the published text (the ordered document). Structured content adds the legacy rich probe under probe. An optional profile_json that parses and evaluates adds its review beside it.' },
        interactions: { type: 'boolean', description: 'Public form, with probe_facts_json: also probe pairs of facts together.' },
        probe_limit: { type: 'integer', minimum: 1, maximum: PROBE_LIMIT_MAX, description: `Public form, with probe_facts_json: evaluation budget of the probe, 1 to ${PROBE_LIMIT_MAX}. Omitted: 96.` },
        diagnostics: { type: 'boolean', description: 'Public form, with probe_facts_json: add a diagnostics object to the structured content: whether the optional profile_json was absent, used or ignored (and why).' },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        verdict: { enum: ['revision-safe-for-named-cases', 'repair-incomplete', 'protected-case-broken', 'profile-passed', 'profile-failed'], description: 'Report form. Absent when receipt: true returns the sealed receipt itself.' },
        review: anyObject,
        policies: { type: 'object', description: 'Public report form: where each revision came from.' },
        report: { type: 'object', description: 'Public report form, and the recorded report inside a sealed receipt.' },
        probe: anyObject,
        note: { type: 'string' },
        backend: { type: 'string' },
        format: { type: 'string', description: 'Sealed receipt form (receipt: true): loom-typed-receipt-1.' },
        verifier: { type: 'string' },
        before: { type: 'object' },
        after: { type: 'object' },
        profile: { type: 'object' },
        evidenceDigest: { type: 'string' },
        fingerprint: { type: 'string' },
        scope: { type: 'string', description: 'Boundary probe form: "one-input boundary probes" or "one- and two-input boundary probes".' },
        tested: { type: 'integer', minimum: 0 },
        unchanged: { type: 'integer', minimum: 0 },
        changed: { type: 'integer', minimum: 0 },
        invalid: { type: 'integer', minimum: 0 },
        witnesses: { type: 'array', items: anyObject, description: 'Boundary probe form: each variant whose outputs differ between the two revisions.' },
        errors: { type: 'array', items: anyObject, description: 'Boundary probe form: each variant that one revision refuses or fails to evaluate.' },
        truncated: { type: 'boolean', description: 'Boundary probe form: true when the budget stopped the probe before every variant.' },
        diagnostics: { type: 'object', description: 'Boundary probe form, with diagnostics: true: the profile status (absent, used or ignored) and why it was ignored.' },
        probe: { type: ['object', 'null'], description: 'Boundary probe form: the legacy rich probe report (structured content only); null when it could not be computed, with probeError.' },
        probeError: { type: 'object', description: 'Boundary probe form: why the legacy rich probe report is null.' },
      },
      additionalProperties: true,
    },
    handler: reviewCalculation,
  },
];

// preview_amendment is preview_change under another name, so it also gets the book lookup.
export const LEGACY_TOOLS = tools.map((t) => (t.name === 'preview_amendment' ? withBookLookup(t) : t)).map((t) => ({ ...t, annotations }));

// ---------- evaluate_calculation: the public typed form beside the original one ----------
//
// evaluate_calculation is defined in calc-tools.mjs and listed from CALC_TOOLS by tools.mjs. Its original
// inputs keep working unchanged; the public form (book_json | example, revision, facts_json, partial, goal,
// evidence, receipt) is added here, in place, before tools.mjs reads the array (calc-tools.mjs is evaluated
// first and this module before tools.mjs's own body), so the server lists one evaluate_calculation.
export const EVALUATE_NATIVE_MODES = Object.freeze(['run', 'prove', 'counterexamples', 'describe']);
const strOrNull = { type: ['string', 'null'] };

// One flat schema for every document evaluate_calculation returns, so a strict client validates all of them:
//   native    { policy, mode, nativeMode, facts, requiresSecondCall, nextStep, result? }       (original calc-policy/1 form)
//   public    { outputs, deciding, trace, policy, publicMode: "full", facts, ... }              (complete facts)
//             { outputs, deciding, needed, ..., publicMode: "partial", goal, ... }               (partial facts)
//             { publicMode: "describe", inputs, outputs, steps, ... }                            (help)
//   sealed    the loom-typed-case-1 itself (partial + receipt: true)
// `mode` is only ever the native mode; the public form reports `publicMode`.
const EVALUATE_OUTPUT = {
  type: 'object',
  properties: {
    policy: { type: 'object', description: 'Where the policy came from.' },
    mode: { enum: EVALUATE_NATIVE_MODES, description: 'Native form only: the calc-policy/1 mode that ran.' },
    nativeMode: { enum: EVALUATE_NATIVE_MODES, description: 'Native form only: same as `mode`, named so it cannot be mistaken for `publicMode`.' },
    publicMode: { enum: PUBLIC_MODES, description: 'Public form only: full (complete facts), partial (consultation) or describe (help).' },
    facts: { type: 'object' },
    requiresSecondCall: { type: 'boolean' },
    nextStep: strOrNull,
    result: { type: 'object', description: 'Native form: the calculation result. The public form has no `result` wrapper.' },
    outputs: { type: 'object', description: 'Public form: output name -> value, from the public evaluator.' },
    deciding: { type: 'object', description: 'Public form: output name -> id of the deciding step.' },
    trace: { type: 'array', description: 'Public full form: every step reached, with its source sentence and value.' },
    goal: strOrNull,
    needed: { type: 'object' },
    evidence: { description: 'Public partial form: the evidence asked for (shape depends on `evidence`).' },
    missing: { type: 'array', items: { type: 'string' } },
    nextQuestion: strOrNull,
    complete: { type: 'boolean' },
    scope: { type: 'string' },
    completions: { type: ['integer', 'null'] },
    possibilities: { type: 'object' },
    backend: { type: 'string' },
    note: { type: 'string' },
    defaultRevision: { enum: REVISIONS },
    defaultEdition: { enum: ['archived', 'native'] },
    edition: { enum: ['archived', 'native'] },
    evidenceLevels: { type: 'array' },
    examples: { type: 'array', items: { type: 'object' } },
    title: strOrNull,
    name: strOrNull,
    example: strOrNull,
    policyName: strOrNull,
    primaryGoal: strOrNull,
    inputs: { type: 'object' },
    steps: { type: 'array', items: { type: 'object' } },
    revisions: { type: 'array', items: { enum: REVISIONS } },
    sampleFacts: { type: 'object' },
    format: { type: 'string', description: 'Sealed form (partial + receipt: true): loom-typed-case-1.' },
  },
  additionalProperties: true,
};

export function withPublicEvaluate(tool) {
  const original = tool.handler;
  return {
    ...tool,
    description: `${tool.description} NATIVE form (above): \`example\` names a bundled calc-policy/1 (list_policies), facts go in \`facts\`, and \`mode\` is the native mode. PUBLIC form (typed examples and loom-typed-1 policies): give \`facts_json\` (JSON text) or \`help: true\`. The two forms have different input fields: the public example "library" takes kind, due and returned, the native "library" takes asOf, graceDays and lines. { help: true } lists the public examples with their input fields, outputs and revisions; { example, help: true } describes one (\`mode: "describe"\` beside a public argument means the same, while \`mode: "describe"\` alone is the native description). Public form: { book_json (a loom-typed-1 policy as JSON text) or example (a public typed example), revision? (before, after or broad; default ${PUBLIC_REVISION_DEFAULT}), facts_json, partial? }. Without partial it evaluates complete facts with the public runtime and returns the evaluator's outputs, deciding and trace at the top level of the result, with publicMode "full". With partial: true it runs the public consultation (publicMode "partial": outputs, deciding, needed, missing, nextQuestion, complete, ...) and may take goal and evidence; with receipt: true the result IS the sealed loom-typed-case-1, ready for replay_receipt.`,
    inputSchema: {
      ...tool.inputSchema,
      properties: {
        ...tool.inputSchema.properties,
        mode: { enum: EVALUATE_NATIVE_MODES, description: 'Native form: run (default), prove, counterexamples or describe. With a public argument only "describe" is accepted, as help.' },
        example: { type: 'string', minLength: 1, description: 'Native form: a bundled calc-policy/1 example (see list_policies). Public form (with `facts_json` or `help`): a public typed example (library, reimbursement, invoice, rounding, calendar, energy, freight).' },
        book_json: { type: 'string', minLength: 1, maxLength: LIMITS.maxDocumentChars, description: 'Public form: a loom-typed-1 policy as JSON text. Give this or `example`.' },
        edition: { enum: ['archived', 'native'], description: 'Public form, with example: archived (default) is the owners\' archived policy text that case codes and the public calculator use; native is the current authored exhibit.' },
        revision: { enum: REVISIONS, description: `Public form, with \`example\`: which revision to evaluate. Default ${PUBLIC_REVISION_DEFAULT}.` },
        facts_json: { type: 'string', minLength: 1, maxLength: LIMITS.maxDocumentChars, description: 'Public form: the facts as a JSON object in text.' },
        help: { type: 'boolean', description: 'Public form: describe the public examples (or `example`): input fields, outputs, revisions, sample facts. Evaluates nothing.' },
        partial: { type: 'boolean', description: 'Public form: the facts may be partial; answer with the public typed consultation.' },
        goal: { type: 'string', minLength: 1, description: 'Public form, partial only: the output to settle first.' },
        evidence: { enum: EVIDENCE_LEVELS, description: 'Public form, partial only: false, true, "result", "trace", "deciding" or "full".' },
        receipt: { type: 'boolean', description: 'Public form, partial only: return the sealed loom-typed-case-1 AS the tool document, so the whole returned object can be passed to replay_receipt.' },
      },
    },
    outputSchema: EVALUATE_OUTPUT,
    handler(args) {
      return isPublicEvaluate(args) ? publicEvaluate(args) : original(args);
    },
  };
}
const wrappedEvaluate = new WeakSet();
{
  const i = CALC_TOOLS.findIndex((t) => t.name === 'evaluate_calculation');
  if (i >= 0 && !wrappedEvaluate.has(CALC_TOOLS[i])) {
    CALC_TOOLS[i] = withPublicEvaluate(CALC_TOOLS[i]);
    wrappedEvaluate.add(CALC_TOOLS[i]);
  }
}
