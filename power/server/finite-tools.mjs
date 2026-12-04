// Tools over finite policies: list, consult, teach, preview and replay.
// Every handler is read-only: it builds answers in memory and returns data.
// Nothing is saved, approved or applied by any of them.
import { ToolError, isObject } from './errors.mjs';
import { brief } from './translate.mjs';
import {
  LIMITS, calculationExamples, checkCase, checkInt, checkScalarFacts, finiteExhibits, readSample, rejectUnknown,
  resolvePolicy, toTable, asDocument, checkJsonBounds,
} from './inputs.mjs';
import {
  FiniteError, acceptCandidate, answerTeaching, applyChangeSet, compile, enumerate, findAlternatives, interview,
  openCaseFile, policyId, policyLink, prepare, recordVerdict, rejectCandidate, replayAmendment, reviewEdit, startTeaching,
  verifyVerdict,
} from './bundle.mjs';

const EVALUATORS = 'Recalculated by three evaluators bundled in this plugin (the finite engine, the src/audit.mjs checker and a plain reference evaluator). They are separate code paths, but they ship together; this is not a check from a separate installation.';

const policyInfo = (table, source) => ({ name: table.name, id: policyId(table), link: policyLink(table), source });

const policyProps = {
  exhibit: { type: 'string', minLength: 1, description: 'Name of a bundled fictional policy (see list_policies). Give this or `policy`.' },
  policy: {
    type: ['object', 'string'],
    description: `Your own finite policy as a JSON object or JSON string (at most ${LIMITS.maxDocumentChars} characters): a finite-table/1 table { fields, derived, outcomes, rows, precedents }, a finite-policy/1 file, or a { book: { inputs, rules } } policy document. Limits: ${LIMITS.maxFields} fields, ${LIMITS.maxRows} rows.`,
  },
};
const limitProp = (max, dflt) => ({ type: 'integer', minimum: 1, maximum: max, description: `Largest number of fact combinations to enumerate. Default ${dflt}, maximum ${max}. A bigger policy is refused with LIMIT_EXCEEDED, never sampled.` });
const caseProp = (what) => ({
  type: 'object',
  properties: { facts: { type: 'object', additionalProperties: { type: ['string', 'number', 'boolean'] } }, expected: { type: ['string', 'number', 'boolean'], description: `${what} outcome. Must be a declared outcome.` } },
  required: ['facts', 'expected'],
  additionalProperties: false,
});
const answerProp = {
  type: 'array',
  maxItems: LIMITS.maxAnswers,
  description: 'Owner answers to earlier questions, in the order given. Each needs the outcome the owner intends and the owner\'s own name. Never invent either.',
  items: {
    type: 'object',
    properties: {
      facts: { type: 'object', additionalProperties: { type: ['string', 'number', 'boolean'] }, description: 'A complete set of facts, as asked in `question.facts`.' },
      expected: { type: ['string', 'number', 'boolean'] },
      approvedBy: { type: 'string', minLength: 1, description: 'Name of the person who gave the answer, as that person stated it.' },
    },
    required: ['facts', 'expected', 'approvedBy'],
    additionalProperties: false,
  },
};
const rejectionProp = {
  type: 'array',
  maxItems: LIMITS.maxRejections,
  description: 'Candidates the owner rejected. Applied after `answers`.',
  items: {
    type: 'object',
    properties: { candidateId: { type: 'string', minLength: 1 }, by: { type: 'string', minLength: 1 }, reason: { type: 'string' } },
    required: ['candidateId', 'by'],
    additionalProperties: false,
  },
};

const stringOnly = (v, label) => {
  if (typeof v !== 'string' || v.trim() === '') throw new ToolError('INVALID_INPUT', `\`${label}\` must be a non-empty string`);
  return v;
};

// ---------- list_policies ----------

function finiteSummary(entry) {
  const table = toTable(entry.doc, { label: entry.name });
  return {
    kind: 'finite',
    name: entry.name,
    title: entry.doc.title ?? table.name,
    policy: policyInfo(table, 'bundled-exhibit'),
    fields: Object.fromEntries(Object.entries(table.fields).map(([k, f]) => [k, f.values])),
    derived: Object.fromEntries(Object.entries(table.derived ?? {}).map(([k, f]) => [k, f.values])),
    outcomes: table.outcomes,
    rows: table.rows.length,
    draftRows: table.rows.filter((r) => r.status === 'draft').length,
    precedents: (table.precedents ?? []).length,
    scenario: entry.doc.scenario ?? null,
    usedBy: ['consult_policy', 'teach_exception', 'preview_change', 'replay_receipt'],
  };
}

function calculationSummary(entry) {
  const p = prepare(entry.doc);
  return {
    kind: 'calculation',
    name: entry.name,
    title: entry.doc.name,
    facts: p.describeFacts().map((f) => ({ name: f.name, type: f.type })),
    clauses: Object.keys(entry.doc.clauses ?? {}),
    usedBy: ['evaluate_calculation', 'compare_calculations'],
  };
}

const REVIEW_NAME = 'shipping-promise-review';

function listPolicies(args) {
  rejectUnknown(args, ['kind', 'name']);
  const kinds = ['all', 'finite', 'calculation', 'review'];
  if (args.kind !== undefined && !kinds.includes(args.kind)) throw new ToolError('INVALID_INPUT', `\`kind\` must be one of ${kinds.join(', ')}`);
  const kind = args.kind ?? 'all';
  const want = (k) => kind === 'all' || kind === k;

  if (args.name !== undefined) {
    stringOnly(args.name, 'name');
    const found = [
      ...(want('finite') ? finiteExhibits().filter((e) => e.name === args.name).map((e) => ({ kind: 'finite', document: e.doc })) : []),
      ...(want('calculation') ? calculationExamples().filter((e) => e.name === args.name).map((e) => ({ kind: 'calculation', document: e.doc })) : []),
      ...(want('review') && args.name === REVIEW_NAME ? [{ kind: 'review', document: { previous: readSample('previous.review.json'), later: readSample('later.policy.json') } }] : []),
    ];
    if (found.length === 0) throw new ToolError('POLICY_NOT_FOUND', `no bundled ${kind === 'all' ? 'policy' : kind} named "${args.name}"`, { available: availableNames() });
    return { fictional: true, name: args.name, ...found[0], ambiguousWith: found.slice(1).map((f) => f.kind) };
  }

  const policies = [
    ...(want('finite') ? finiteExhibits().map(finiteSummary) : []),
    ...(want('calculation') ? calculationExamples().map(calculationSummary) : []),
    ...(want('review') ? [{
      kind: 'review',
      name: REVIEW_NAME,
      title: 'Shipping credit: earlier promises against a later policy',
      usedBy: ['check_promises', 'check_disputed_promise'],
      note: 'Call those tools with no arguments to run it.',
    }] : []),
  ];
  return { fictional: true, count: policies.length, policies };
}

function availableNames() {
  return { finite: finiteExhibits().map((e) => e.name), calculation: calculationExamples().map((e) => e.name), review: [REVIEW_NAME] };
}

// ---------- consult_policy ----------

function consultPolicy(args) {
  rejectUnknown(args, ['exhibit', 'policy', 'facts', 'alternatives', 'target', 'record', 'limit']);
  const { table, source } = resolvePolicy(args);
  const facts = args.facts === undefined ? {} : checkScalarFacts(args.facts, 'facts');
  const limit = checkInt(args.limit, 'limit', { min: 1, max: LIMITS.maxCombinations, fallback: LIMITS.maxCombinations });
  if (args.target !== undefined && args.alternatives !== true) throw new ToolError('INVALID_INPUT', '`target` only applies with `alternatives: true`');
  if (args.record !== undefined && !isObject(args.record)) throw new ToolError('INVALID_INPUT', '`record` must be an object { by?, note? }');

  const result = interview(table, facts, { limit });
  const out = {
    policy: policyInfo(table, source),
    facts,
    status: result.status,
    requiresSecondCall: result.status === 'needs-fact',
    nextStep: null,
    winningSource: result.deciding ?? [],
    result,
  };
  if (result.status === 'needs-fact') {
    const q = result.question;
    out.nextStep = `Not decided yet. Ask the user: "${q.prompt}" (one of ${JSON.stringify(q.values)}). Then call consult_policy again with the same policy and that answer added to \`facts\`. Nothing is remembered between calls.`;
  } else if (result.status === 'decided') {
    out.nextStep = result.basis === 'all-completions'
      ? 'Decided only because every combination of the unanswered facts gives the same outcome. Say so when reporting.'
      : null;
  }

  if (args.alternatives === true) {
    out.alternatives = findAlternatives(table, facts, { target: args.target, limit });
  }
  if (args.record !== undefined) {
    rejectUnknown(args.record, ['by', 'note']);
    for (const k of ['by', 'note']) if (args.record[k] !== undefined && typeof args.record[k] !== 'string') throw new ToolError('INVALID_INPUT', `\`record.${k}\` must be a string`);
    try {
      out.receipt = recordVerdict(table, facts, { by: args.record.by ?? null, note: args.record.note ?? '' });
      out.receiptNote = 'Sealed verdict returned as data, not saved anywhere. Check it later with replay_receipt and the same policy. `by` is only what the caller supplied.';
    } catch (e) {
      if (!(e instanceof FiniteError) || !['incomplete-facts', 'no-decision'].includes(e.code)) throw e;
      out.receipt = null;
      out.receiptNote = `No receipt: ${e.message}`;
    }
  }
  return out;
}

// ---------- teach_exception ----------

const TEACH_KEYS = ['exhibit', 'policy', 'repair', 'protect', 'answers', 'rejections', 'ruleId', 'limit'];

function teachInputs(args, table, exhibit) {
  let { repair, protect } = args;
  if (repair === undefined && protect === undefined && exhibit?.doc.scenario) ({ repair, protect } = exhibit.doc.scenario);
  if (repair === undefined || protect === undefined) {
    throw new ToolError('INVALID_INPUT', 'give both `repair` and `protect` cases (each { facts, expected })' + (exhibit ? '; this exhibit has no bundled scenario' : ''));
  }
  const answers = args.answers ?? [];
  const rejections = args.rejections ?? [];
  if (!Array.isArray(answers) || answers.length > LIMITS.maxAnswers) throw new ToolError('INVALID_INPUT', `\`answers\` must be an array of at most ${LIMITS.maxAnswers}`);
  if (!Array.isArray(rejections) || rejections.length > LIMITS.maxRejections) throw new ToolError('INVALID_INPUT', `\`rejections\` must be an array of at most ${LIMITS.maxRejections}`);
  const cleanAnswers = answers.map((a, i) => {
    const c = checkCase(a, `answers[${i}]`);
    return { ...c, approvedBy: stringOnly(a.approvedBy, `answers[${i}].approvedBy`) };
  });
  const cleanRejections = rejections.map((r, i) => {
    if (!isObject(r)) throw new ToolError('INVALID_INPUT', `\`rejections[${i}]\` must be an object`);
    return { candidateId: stringOnly(r.candidateId, `rejections[${i}].candidateId`), by: stringOnly(r.by, `rejections[${i}].by`), reason: r.reason === undefined ? null : String(r.reason).slice(0, 500) };
  });
  if (args.ruleId !== undefined) stringOnly(args.ruleId, 'ruleId');
  const limit = checkInt(args.limit, 'limit', { min: 1, max: LIMITS.maxTeachCombinations, fallback: 1000 });
  return { repair: checkCase(repair, 'repair'), protect: checkCase(protect, 'protect'), answers: cleanAnswers, rejections: cleanRejections, ruleId: args.ruleId, limit };
}

// Rebuilds the teaching session from its inputs. The session is plain data derived from them,
// so the server keeps no state between calls.
function buildSession(table, t) {
  let s = startTeaching(table, { repair: t.repair, protect: t.protect, ruleId: t.ruleId, limit: t.limit });
  for (const a of t.answers) s = answerTeaching(table, s, a);
  for (const r of t.rejections) s = rejectCandidate(table, s, r.candidateId, { by: r.by, reason: r.reason });
  return s;
}

const proposedRow = (row) => ({ id: row.id, when: row.when, effect: row.effect, overrides: row.overrides.map((o) => o.target), source: row.source, status: 'draft' });

function publicSession(s) {
  return {
    status: s.status,
    message: s.message,
    ruleId: s.ruleId,
    cases: s.cases.map(({ id, role, facts, expected }) => ({ id, role, facts, expected })),
    answers: s.answers,
    rejections: s.rejections,
    candidates: s.candidates.map((c) => ({
      id: c.id,
      conditions: c.conditions,
      equivalentWordings: c.equivalent,
      proposedRow: proposedRow(c.row),
      changedOutcomes: c.changed,
      staleExplanationsIfAccepted: c.staleIfAccepted,
    })),
    eliminated: s.eliminated.map((e) => ({ id: e.id, conditions: e.conditions, by: e.by })),
    excluded: { count: s.excluded.count, byCode: s.excluded.byCode, examples: s.excluded.examples.slice(0, 5) },
    question: s.question && {
      prompt: s.question.prompt,
      facts: s.question.facts,
      currentOutcome: s.question.currentOutcome,
      options: s.question.options.map((o) => ({ expected: o.expected, candidates: o.candidates })),
    },
  };
}

function teachException(args) {
  rejectUnknown(args, TEACH_KEYS);
  const { table, source, exhibit } = resolvePolicy(args, { teaching: true });
  const t = teachInputs(args, table, exhibit);
  const s = buildSession(table, t);
  const out = { policy: policyInfo(table, source), ...publicSession(s), requiresSecondCall: false, nextStep: null };
  if (s.status === 'ambiguous') {
    out.requiresSecondCall = true;
    const opts = out.question.options.map((o) => `${JSON.stringify(o.expected)} (candidates ${o.candidates.join(', ')})`).join('; ');
    out.nextStep = `Needs the owner. Ask the owner exactly: "${out.question.prompt}" Options: ${opts}. Do not choose for them. Then call teach_exception again with the same arguments plus answers: [${JSON.stringify({ facts: out.question.facts, expected: '<owner outcome>', approvedBy: '<owner name>' })}].`;
  } else if (s.status === 'resolved') {
    out.requiresSecondCall = true;
    out.nextStep = `One rule remains (${s.candidates[0].id}). To see the exact change and the promise review, call preview_change with teaching: { repair, protect, answers, accept: { approvedBy, source } }. The owner supplies approvedBy and the source sentence.`;
  } else if (s.status === 'satisfied') out.nextStep = 'Both cases already get their expected outcomes. Nothing to change.';
  else if (s.status === 'impossible') out.nextStep = 'No single new row fits. Report `excluded` and `eliminated` to the owner; do not loosen a promise.';
  return out;
}

// ---------- preview_change ----------

const BLOCKED = new Set(['ambiguous', 'impossible', 'satisfied', 'needs-priority-approval', 'stale-explanations', 'needs-approver', 'missing-source', 'would-reverse', 'candidate-eliminated']);

const label = (e) => (e.kind === 'decided' ? e.outcome : e.kind);

function outcomeChanges(base, candidate) {
  try {
    const before = enumerate(compile(base), { limit: LIMITS.maxCombinations });
    const after = enumerate(compile(candidate), { limit: LIMITS.maxCombinations });
    if (before.length !== after.length) return { skipped: 'the two policies have different fields' };
    const changed = [];
    before.forEach((b, i) => {
      if (label(b) !== label(after[i])) changed.push({ facts: b.facts, before: label(b), after: label(after[i]), deciding: after[i].deciding });
    });
    return { combinations: before.length, changed: changed.length, examples: changed.slice(0, 10) };
  } catch (e) {
    if (e instanceof FiniteError) return { skipped: e.message };
    throw e;
  }
}

function reviewSummary(base, candidate) {
  const r = reviewEdit(base, candidate);
  return {
    accepted: r.accepted,
    promisesChecked: r.promises,
    problems: r.problems.slice(0, 20),
    reversed: r.reversed.slice(0, 20).map(({ id, facts, expected, actual, deciding, message }) => ({ id, facts, expected, actual, deciding, message })),
    staleExplanations: r.staleSources.slice(0, 20),
  };
}

function checkChangeSet(cs) {
  if (!isObject(cs)) throw new ToolError('INVALID_INPUT', '`changeSet` must be an object');
  rejectUnknown(cs, ['addRows', 'editRows', 'addPrecedents', 'confirm']);
  const list = (k) => {
    const v = cs[k] ?? [];
    if (!Array.isArray(v) || v.length > LIMITS.maxChangeItems) throw new ToolError('INVALID_INPUT', `\`changeSet.${k}\` must be an array of at most ${LIMITS.maxChangeItems}`);
    return v;
  };
  const addRows = list('addRows').map((r, i) => {
    const at = `changeSet.addRows[${i}]`;
    if (!isObject(r) || typeof r.id !== 'string' || r.id === '' || !isObject(r.effect) || typeof r.source !== 'string') {
      throw new ToolError('INVALID_INPUT', `\`${at}\` needs string \`id\` and \`source\` and an object \`effect\` ({ decide } or { set, value })`);
    }
    if (r.when !== undefined) checkScalarFacts(r.when, `${at}.when`);
    if (r.overrides !== undefined && (!Array.isArray(r.overrides) || !r.overrides.every((o) => typeof o === 'string' || (isObject(o) && typeof o.target === 'string')))) {
      throw new ToolError('INVALID_INPUT', `\`${at}.overrides\` must list row ids or { target, approvedBy }`);
    }
    return { id: r.id, when: r.when ?? {}, effect: r.effect, source: r.source, overrides: (r.overrides ?? []).map((o) => (typeof o === 'string' ? { target: o, approvedBy: null } : { target: o.target, approvedBy: o.approvedBy ?? null })), status: r.status === 'approved' ? 'approved' : 'draft', approvedBy: typeof r.approvedBy === 'string' ? r.approvedBy : null };
  });
  const editRows = list('editRows').map((e, i) => {
    if (!isObject(e) || typeof e.id !== 'string' || typeof e.source !== 'string') throw new ToolError('INVALID_INPUT', `\`changeSet.editRows[${i}]\` needs string \`id\` and \`source\``);
    return { id: e.id, source: e.source };
  });
  const addPrecedents = list('addPrecedents').map((p, i) => {
    const c = checkCase(p, `changeSet.addPrecedents[${i}]`);
    return { id: typeof p.id === 'string' && p.id !== '' ? p.id : `added-${i + 1}`, ...c, approvedBy: typeof p.approvedBy === 'string' ? p.approvedBy : null };
  });
  const confirm = list('confirm').map((c, i) => {
    if (!isObject(c) || typeof c.id !== 'string' || typeof c.by !== 'string') throw new ToolError('INVALID_INPUT', `\`changeSet.confirm[${i}]\` needs string \`id\` and \`by\``);
    return { id: c.id, by: c.by };
  });
  return { addRows, editRows, addPrecedents, confirm };
}

function checkAccept(accept) {
  if (!isObject(accept)) throw new ToolError('INVALID_INPUT', '`teaching.accept` must be an object');
  rejectUnknown(accept, ['candidateId', 'approvedBy', 'source', 'approveOverrides', 'staleResolutions', 'at']);
  const res = accept.staleResolutions ?? {};
  if (!isObject(res) || Object.keys(res).length > LIMITS.maxChangeItems) throw new ToolError('INVALID_INPUT', '`staleResolutions` must be an object of row id to { text } or { keep: true }');
  for (const [id, r] of Object.entries(res)) {
    if (!isObject(r) || (r.text !== undefined && typeof r.text !== 'string') || (r.keep !== undefined && r.keep !== true)) {
      throw new ToolError('INVALID_INPUT', `\`staleResolutions.${id}\` must be { text } or { keep: true }`);
    }
  }
  if (accept.approveOverrides !== undefined && typeof accept.approveOverrides !== 'boolean') throw new ToolError('INVALID_INPUT', '`approveOverrides` must be true or false');
  for (const k of ['candidateId', 'approvedBy', 'source', 'at']) if (accept[k] !== undefined && typeof accept[k] !== 'string') throw new ToolError('INVALID_INPUT', `\`${k}\` must be a string`);
  return accept;
}

function previewChange(args) {
  rejectUnknown(args, ['exhibit', 'policy', 'changeSet', 'teaching']);
  if ((args.changeSet === undefined) === (args.teaching === undefined)) {
    throw new ToolError('INVALID_INPUT', 'give exactly one of `changeSet` (an explicit edit) or `teaching` (the teach_exception inputs plus `accept`)');
  }
  const teaching = args.teaching !== undefined;
  const { table, source, exhibit } = resolvePolicy(args, { teaching });
  const base = { policy: policyInfo(table, source), applied: false, appliedNote: 'Preview only. The policy was not changed and nothing was saved or approved.' };

  if (!teaching) {
    const cs = checkChangeSet(args.changeSet);
    const candidate = applyChangeSet(table, cs);
    return { ...base, kind: 'change-set', candidate: { id: policyId(candidate) }, review: reviewSummary(table, candidate), outcomeChanges: outcomeChanges(table, candidate), requiresSecondCall: false };
  }

  if (!isObject(args.teaching)) throw new ToolError('INVALID_INPUT', '`teaching` must be an object');
  rejectUnknown(args.teaching, [...TEACH_KEYS.filter((k) => !['exhibit', 'policy'].includes(k)), 'accept']);
  const t = teachInputs(args.teaching, table, exhibit);
  const accept = checkAccept(args.teaching.accept ?? {});
  const session = buildSession(table, t);
  try {
    const { table: next, changeSet, record } = acceptCandidate(table, session, accept);
    const replay = replayAmendment(record, table);
    return {
      ...base,
      kind: 'teaching',
      ready: true,
      requiresSecondCall: false,
      candidate: { id: policyId(next), table: next },
      changeSet,
      review: reviewSummary(table, next),
      outcomeChanges: outcomeChanges(table, next),
      receipt: record,
      receiptNote: 'Sealed amendment record, returned as data and not saved. The approvals in it are exactly the names the caller supplied; this tool cannot verify that the owner gave them. Replay it with replay_receipt against the ORIGINAL policy.',
      selfReplay: { ok: replay.ok, failed: replay.checks.filter((c) => !c.ok).map((c) => c.name), evaluators: EVALUATORS },
    };
  } catch (e) {
    if (!(e instanceof FiniteError) || !BLOCKED.has(e.code)) throw e;
    const needsMore = ['ambiguous', 'needs-priority-approval', 'stale-explanations', 'needs-approver', 'missing-source'].includes(e.code);
    return {
      ...base,
      kind: 'teaching',
      ready: false,
      requiresSecondCall: needsMore,
      blockedBy: { code: e.code, message: e.message, details: e.code === 'ambiguous' ? {} : brief(e.details) ?? {} },
      session: publicSession(session),
      nextStep: needsMore
        ? 'The owner must supply what is named in `blockedBy`, then call preview_change again with it added (an answer in `answers`, or `accept.approvedBy`, `accept.source`, `accept.approveOverrides: true`, or `accept.staleResolutions`). Do not fill these in yourself.'
        : 'The change cannot be made as taught. Report `blockedBy` and `session` to the owner. Do not change any promise.',
    };
  }
}

// ---------- replay_receipt ----------

function replayReceipt(args) {
  rejectUnknown(args, ['receipt', 'exhibit', 'policy', 'link', 'limit']);
  if (args.receipt === undefined) throw new ToolError('INVALID_INPUT', '`receipt` is required: a finite-verdict/1, finite-amendment/1 or finite-case/1 object or JSON string');
  const receipt = asDocument(args.receipt, 'receipt');
  checkJsonBounds(receipt, 'receipt', { maxDepth: 30, maxNodes: 60_000 });
  if (args.link !== undefined) stringOnly(args.link, 'link');
  const { table, source } = resolvePolicy(args);
  const info = policyInfo(table, source);

  switch (receipt.format) {
    case 'finite-verdict/1': {
      const r = verifyVerdict(receipt, table);
      return { format: receipt.format, policy: info, ...summarise(r), evaluators: EVALUATORS, recorded: { facts: receipt.facts, outcome: receipt.outcome, deciding: receipt.deciding } };
    }
    case 'finite-amendment/1': {
      const r = replayAmendment(receipt, table);
      return { format: receipt.format, policy: info, ...summarise(r), evaluators: EVALUATORS, recorded: { baseId: receipt.baseId, candidateId: receipt.candidateId, approvedBy: receipt.approvedBy } };
    }
    case 'finite-case/1': {
      const limit = checkInt(args.limit, 'limit', { min: 1, max: LIMITS.maxCombinations, fallback: LIMITS.maxCombinations });
      const r = openCaseFile(receipt, { policy: table, link: args.link, limit });
      return {
        format: receipt.format,
        policy: info,
        ok: r.ok,
        problems: r.problems,
        summary: r.ok ? 'The case file is intact and matches this exact policy.' : `${r.problems.length} problem(s): ${r.problems.map((p) => p.code).join(', ')}`,
        answers: r.ok ? r.answers : undefined,
        next: r.ok ? r.interview : undefined,
        requiresSecondCall: r.ok && r.interview.status === 'needs-fact',
      };
    }
    default:
      throw new ToolError('INVALID_DOCUMENT', `\`receipt.format\` is ${JSON.stringify(receipt.format)}; expected finite-verdict/1, finite-amendment/1 or finite-case/1`);
  }
}

function summarise(r) {
  const failed = r.checks.filter((c) => !c.ok);
  return {
    ok: r.ok,
    checks: r.checks,
    summary: r.ok ? `All ${r.checks.length} checks passed.` : `${failed.length} of ${r.checks.length} checks failed: ${failed.map((c) => c.name).join(', ')}.`,
  };
}

// ---------- definitions ----------

const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const anyObject = { type: 'object' };

export const FINITE_TOOLS = [
  {
    name: 'list_policies',
    title: 'List the bundled fictional policies',
    description:
      'Read-only. Lists the fictional policies bundled with this power: finite decision tables (for consult_policy, teach_exception, preview_change, replay_receipt), calculation policies (for evaluate_calculation, compare_calculations) and the shipping promise review (for check_promises). Pass `name` to get one full document to inspect or edit and resubmit.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { enum: ['all', 'finite', 'calculation', 'review'], description: 'Default all.' },
        name: { type: 'string', minLength: 1, description: 'Return the full document of this bundled policy.' },
      },
      additionalProperties: false,
    },
    outputSchema: { type: 'object', properties: { fictional: { const: true } }, required: ['fictional'] },
    handler: listPolicies,
  },
  {
    name: 'consult_policy',
    title: 'Consult a finite policy with partial facts',
    description:
      `Read-only. Given a finite policy and the facts known so far, says whether the outcome is settled, and cites the exact deciding source sentence(s) with every other row's status (applied, overridden, skipped, draft, pending). If more is needed it returns ONE question and sets requiresSecondCall: you must ask the user and call again with the answer in \`facts\`; nothing is remembered between calls. A decision that holds only because every completion agrees is labelled basis "all-completions". Optional \`alternatives\` (needs complete facts) lists one-input and two-input changes that alter the outcome. Optional \`record\` returns a sealed verdict receipt as data (not saved). Bounded to ${LIMITS.maxCombinations} fact combinations.`,
    inputSchema: {
      type: 'object',
      properties: {
        ...policyProps,
        facts: { type: 'object', additionalProperties: { type: ['string', 'number', 'boolean'] }, description: 'Known facts. Omit or leave out any you do not know.' },
        alternatives: { type: 'boolean', description: 'List smallest fact changes that change the outcome. Needs every fact.' },
        target: { type: 'string', description: 'With `alternatives`: only changes that reach this outcome.' },
        record: { type: 'object', properties: { by: { type: 'string' }, note: { type: 'string' } }, additionalProperties: false, description: 'Also return a sealed verdict receipt for replay_receipt. Needs every fact and a decided outcome.' },
        limit: limitProp(LIMITS.maxCombinations, LIMITS.maxCombinations),
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        policy: anyObject,
        facts: anyObject,
        status: { enum: ['decided', 'needs-fact', 'no-decision'] },
        requiresSecondCall: { type: 'boolean' },
        nextStep: { type: ['string', 'null'] },
        winningSource: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, source: { type: 'string' } }, required: ['id', 'source'] } },
        result: anyObject,
      },
      required: ['policy', 'status', 'requiresSecondCall', 'winningSource', 'result'],
    },
    handler: consultPolicy,
  },
  {
    name: 'teach_exception',
    title: 'Teach a fix-and-preserve pair and ask the owner which rule is meant',
    description:
      `Read-only. Given a case to repair and a case to protect (each { facts, expected }), searches the single new rows that would fix the first without reversing the second, any saved promise, or creating a conflict. If more than one plausible rule remains it returns one question for the OWNER (status "ambiguous", requiresSecondCall: true). It never decides for them: ask the owner, then call again with the same arguments plus \`answers\` [{ facts, expected, approvedBy }]. Status "resolved" means one rule remains; use preview_change to see the exact change. Nothing is saved. With a bundled \`exhibit\` and no cases, its built-in scenario is used. Bounded: ${LIMITS.maxTeachFields} fields, ${LIMITS.maxTeachRows} rows, ${LIMITS.maxTeachCombinations} combinations.`,
    inputSchema: {
      type: 'object',
      properties: {
        ...policyProps,
        repair: { ...caseProp('The intended'), description: 'A case the policy currently gets wrong. Must give every field.' },
        protect: { ...caseProp('The protected'), description: 'A case that must keep its outcome. Must give every field.' },
        answers: answerProp,
        rejections: rejectionProp,
        ruleId: { type: 'string', minLength: 1, description: 'Id for the proposed new row. Default is generated.' },
        limit: limitProp(LIMITS.maxTeachCombinations, 1000),
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        policy: anyObject,
        status: { enum: ['satisfied', 'ambiguous', 'resolved', 'impossible'] },
        message: { type: 'string' },
        requiresSecondCall: { type: 'boolean' },
        nextStep: { type: ['string', 'null'] },
        candidates: { type: 'array', items: anyObject },
        question: { type: ['object', 'null'] },
      },
      required: ['policy', 'status', 'message', 'requiresSecondCall', 'candidates'],
    },
    handler: teachException,
  },
  {
    name: 'preview_change',
    title: 'Preview a proposed policy change against the saved promises',
    description:
      'Read-only. Shows what a proposed change would do, without applying it. Give either `changeSet` (explicit addRows, editRows, addPrecedents) or `teaching` (the teach_exception inputs plus `accept`). It reviews every saved promise (matched by facts, never by id), reports reversed promises with the clause that caused them, stale explanations, and how many fact combinations change outcome. A teaching preview that is not ready returns ready: false with blockedBy and requiresSecondCall: the owner must supply the missing answer, approver name, source sentence, priority approval or explanation resolution. The owner\'s approvals are only what the caller passes in; never invent them. On success it returns the candidate table and a sealed amendment receipt (data only) for replay_receipt.',
    inputSchema: {
      type: 'object',
      properties: {
        ...policyProps,
        changeSet: {
          type: 'object',
          description: `Explicit edit. Each list holds at most ${LIMITS.maxChangeItems} items. Rows: { id, when, effect: {decide}|{set,value}, source, overrides: [ids], status }.`,
          properties: {
            addRows: { type: 'array', items: anyObject },
            editRows: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, source: { type: 'string' } }, required: ['id', 'source'] } },
            addPrecedents: { type: 'array', items: caseProp('The promised') },
            confirm: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, by: { type: 'string' } }, required: ['id', 'by'] } },
          },
          additionalProperties: false,
        },
        teaching: {
          type: 'object',
          description: 'The same inputs as teach_exception (repair, protect, answers, rejections, ruleId, limit; with a bundled exhibit the scenario is the default) plus `accept`.',
          properties: {
            repair: caseProp('The intended'),
            protect: caseProp('The protected'),
            answers: answerProp,
            rejections: rejectionProp,
            ruleId: { type: 'string' },
            limit: limitProp(LIMITS.maxTeachCombinations, 1000),
            accept: {
              type: 'object',
              description: 'What the owner supplies to accept the one remaining rule.',
              properties: {
                candidateId: { type: 'string' },
                approvedBy: { type: 'string', minLength: 1, description: 'The owner\'s name, as the owner stated it.' },
                source: { type: 'string', minLength: 1, description: 'The source sentence for the new row, written or approved by the owner.' },
                approveOverrides: { type: 'boolean', description: 'True only if the owner approved the new row taking priority over the rows it overrides.' },
                staleResolutions: { type: 'object', additionalProperties: anyObject, description: 'Per stale row id: { text } to replace its explanation or { keep: true } if it still holds.' },
                at: { type: 'string', description: 'Optional timestamp to record. Omitted by default so output is reproducible.' },
              },
              additionalProperties: false,
            },
          },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        policy: anyObject,
        kind: { enum: ['change-set', 'teaching'] },
        applied: { const: false },
        requiresSecondCall: { type: 'boolean' },
        review: anyObject,
        outcomeChanges: anyObject,
      },
      required: ['policy', 'kind', 'applied', 'requiresSecondCall'],
    },
    handler: previewChange,
  },
  {
    name: 'replay_receipt',
    title: 'Replay a receipt without trusting its hash',
    description:
      `Read-only. Recalculates a supplied receipt against the policy it names: a finite-verdict/1 (outcome and deciding rows), a finite-amendment/1 (re-applies the change set, re-checks every promise, approvals and explanations, and why each rejected rule was rejected) or a finite-case/1 (seal, policy version, answers). A receipt whose hash was recomputed after editing is still caught, because the content is recalculated. ${EVALUATORS} Pass the policy the receipt was made on (\`exhibit\` or \`policy\`); for a stored table pass the table or its finite-policy file, not a converted document, or its id will differ.`,
    inputSchema: {
      type: 'object',
      properties: {
        receipt: { type: ['object', 'string'], description: 'The receipt as a JSON object or string.' },
        ...policyProps,
        link: { type: 'string', description: 'For a case file: a finite-policy link it must match.' },
        limit: limitProp(LIMITS.maxCombinations, LIMITS.maxCombinations),
      },
      required: ['receipt'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: { format: { type: 'string' }, policy: anyObject, ok: { type: 'boolean' }, summary: { type: 'string' } },
      required: ['format', 'policy', 'ok', 'summary'],
    },
    handler: replayReceipt,
  },
].map((t) => ({ ...t, annotations }));
