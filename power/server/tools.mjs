// Tool definitions and handlers. Every tool is read-only: it parses its
// arguments, calls the checker in ./vendor/audit.mjs and returns data.
// Tool registry plus the original three promise/guard tools. Every tool is read-only: it
// parses its arguments, calls a bundled library and returns data.
import { AuditInputError, preparePolicy } from './vendor/src/audit.mjs';
import { ToolError, isObject, isScalar } from './errors.mjs';
import { DEFAULT_EDITS, DEFAULT_GUARD, MAX_EDITS, MAX_GUARD_RULES, guardEdits } from './guard.mjs';
import { LIMITS, asDocument, readSample, rejectUnknown } from './inputs.mjs';
import { FINITE_TOOLS } from './finite-tools.mjs';
import { CALC_TOOLS } from './calc-tools.mjs';
import { LEGACY_TOOLS, withLookupTools } from './legacy-tools.mjs';
import { TEXT_VIEWS } from './legacy-text.mjs';
import { translateError } from './translate.mjs';

export { LIMITS };

// The disputed promise in the bundled example: a late, standard, remote delivery.
const SAMPLE_DISPUTED_FACTS = Object.freeze({ service: 'standard', arrival: 'late', zone: 'remote' });

// ---------- input handling ----------
function asLater(value) {
  let doc = asDocument(value, 'later');
  // Accept a bare book as well as { book, source }.
  if (doc.book === undefined && Array.isArray(doc.rules)) doc = { book: doc };
  const rules = doc.book?.rules;
  if (Array.isArray(rules) && rules.length > LIMITS.maxRules) {
    throw new ToolError('LIMIT_EXCEEDED', `later policy has ${rules.length} rules; the limit is ${LIMITS.maxRules}`);
  }
  return doc;
}

function checkPromiseShape(p, at) {
  if (!isObject(p)) throw new ToolError('INVALID_INPUT', `${at} must be an object`);
  if (p.id !== undefined && (typeof p.id !== 'string' || p.id === '')) {
    throw new ToolError('INVALID_INPUT', `${at}.id must be a non-empty string`);
  }
  if (!isObject(p.facts) || !Object.values(p.facts).every(isScalar)) {
    throw new ToolError('INVALID_INPUT', `${at}.facts must be an object of strings, numbers or booleans`);
  }
  if (!isScalar(p.expected)) {
    throw new ToolError('INVALID_INPUT', `${at}.expected must be a string, number or boolean`);
  }
}

const reviewFromPromises = (promises) => ({ candidate: { book: { precedents: promises } } });

function asPrevious(value) {
  const doc = asDocument(value, 'previous');
  const precedents = doc.candidate?.book?.precedents;
  if (Array.isArray(precedents) && precedents.length > LIMITS.maxPrecedents) {
    throw new ToolError('LIMIT_EXCEEDED', `previous review has ${precedents.length} promises; the limit is ${LIMITS.maxPrecedents}`);
  }
  return doc;
}

function asPromises(list) {
  if (!Array.isArray(list) || list.length === 0) throw new ToolError('INVALID_INPUT', '`promises` must be a non-empty array');
  if (list.length > LIMITS.maxPrecedents) {
    throw new ToolError('LIMIT_EXCEEDED', `\`promises\` has ${list.length} entries; the limit is ${LIMITS.maxPrecedents}`);
  }
  return list.map((p, i) => {
    checkPromiseShape(p, `promises[${i}]`);
    return { id: p.id ?? `promise-${i + 1}`, facts: p.facts, expected: p.expected };
  });
}

// Returns { later, previous, bundled } where `previous` is a full review document.
function resolveDocuments(args, { allowPromise = false } = {}) {
  const hasPrevious = args.previous !== undefined;
  const hasPromises = args.promises !== undefined;
  const hasPromise = allowPromise && args.promise !== undefined;
  if (Number(hasPrevious) + Number(hasPromises) + Number(hasPromise) > 1) {
    throw new ToolError('INVALID_INPUT', `give only one of ${allowPromise ? '`previous`, `promises` or `promise`' : '`previous` or `promises`'}`);
  }
  if (args.later === undefined && !hasPrevious && !hasPromises && !hasPromise) {
    return { later: readSample('later.policy.json'), previous: readSample('previous.review.json'), bundled: true };
  }
  if (args.later === undefined) {
    throw new ToolError('INVALID_INPUT', '`later` is required when you supply your own promises. Omit every document argument to use the bundled example.');
  }
  const later = asLater(args.later);
  let previous;
  if (hasPrevious) previous = asPrevious(args.previous);
  else if (hasPromises) previous = reviewFromPromises(asPromises(args.promises));
  else if (hasPromise) previous = reviewFromPromises(asPromises([args.promise]));
  else throw new ToolError('INVALID_INPUT', 'supply `previous`, `promises`' + (allowPromise ? ' or `promise`' : '') + ' alongside `later`');
  return { later, previous, bundled: false };
}

function runAudit(later, previous) {
  try {
    return preparePolicy(later).audit(previous).cases;
  } catch (e) {
    if (e instanceof AuditInputError) throw new ToolError('INVALID_DOCUMENT', e.message);
    throw e;
  }
}

// ---------- tools ----------

const canon = (v) => JSON.stringify(v, (_k, x) => (isObject(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x));

const STATUS_KEYS = { upheld: 'upheld', reversed: 'reversed', conflict: 'conflict', undecided: 'undecided', 'missing-input': 'missingInput' };

function checkPromises(args) {
  rejectUnknown(args, ['later', 'previous', 'promises']);
  const { later, previous, bundled } = resolveDocuments(args);
  const cases = runAudit(later, previous);
  const summary = { total: cases.length, upheld: 0, reversed: 0, conflict: 0, undecided: 0, missingInput: 0 };
  for (const c of cases) summary[STATUS_KEYS[c.status]] += 1;
  return { documents: bundled ? 'bundled-sample' : 'supplied', summary, cases };
}

// Independent cross-check of each citation against the later document itself.
function verifyCitations(laterDoc, deciding) {
  const rules = Array.isArray(laterDoc.book?.rules) ? laterDoc.book.rules : [];
  const text = typeof laterDoc.source === 'string' ? laterDoc.source : null;
  return deciding.map((d) => {
    const rule = rules.find((r) => r?.id === d.id);
    return {
      id: d.id,
      source: d.source,
      matchesApprovedRule: Boolean(rule) && rule.status === 'approved' && rule.source === d.source,
      foundInPolicyText: text === null ? null : text.includes(d.source),
    };
  });
}

function checkDisputedPromise(args) {
  rejectUnknown(args, ['later', 'previous', 'promises', 'promise', 'caseId', 'facts']);
  if (args.caseId !== undefined && (typeof args.caseId !== 'string' || args.caseId === '')) {
    throw new ToolError('INVALID_INPUT', '`caseId` must be a non-empty string');
  }
  if (args.facts !== undefined && (!isObject(args.facts) || !Object.values(args.facts).every(isScalar))) {
    throw new ToolError('INVALID_INPUT', '`facts` must be an object of strings, numbers or booleans');
  }
  if (args.caseId !== undefined && args.facts !== undefined) {
    throw new ToolError('INVALID_INPUT', 'give `caseId` or `facts`, not both');
  }
  if (args.promise !== undefined && (args.caseId !== undefined || args.facts !== undefined)) {
    throw new ToolError('INVALID_INPUT', '`promise` already identifies the case; omit `caseId` and `facts`');
  }

  const { later, previous, bundled } = resolveDocuments(args, { allowPromise: true });
  const originals = previous.candidate?.book?.precedents;
  const rows = runAudit(later, previous);

  let selected;
  if (args.promise !== undefined) selected = rows;
  else if (args.caseId !== undefined) selected = rows.filter((r) => r.id === args.caseId);
  else if (args.facts !== undefined) selected = rows.filter((r) => canon(r.facts) === canon(args.facts));
  else if (bundled) selected = rows.filter((r) => canon(r.facts) === canon(SAMPLE_DISPUTED_FACTS));
  else throw new ToolError('INVALID_INPUT', 'name the disputed promise with `caseId` or `facts`');

  if (selected.length === 0) {
    const wanted = args.caseId !== undefined ? `id "${args.caseId}"` : `facts ${canon(args.facts ?? SAMPLE_DISPUTED_FACTS)}`;
    throw new ToolError('CASE_NOT_FOUND', `no promise in the previous review has ${wanted}`, { availableIds: rows.map((r) => r.id) });
  }
  if (selected.length > 1) {
    throw new ToolError('AMBIGUOUS_CASE', 'several promises match; name one with `caseId`', { matchingIds: selected.map((r) => r.id) });
  }

  const row = selected[0];
  const original = originals.find((p) => p.id === row.id);
  const citations = verifyCitations(later, row.deciding);
  const verification = {
    factsMatchOriginalPromise: canon(row.facts) === canon(original.facts),
    expectedMatchesOriginalPromise: row.expected === original.expected,
    citations,
    allCitationsVerified: citations.every((c) => c.matchesApprovedRule && c.foundInPolicyText !== false),
  };
  const winners = row.deciding.map((d) => `${d.id}: "${d.source}"`).join(' | ');
  const verdictText = {
    upheld: `Promise kept. Expected ${JSON.stringify(row.expected)}, later policy gives ${JSON.stringify(row.actual)}.`,
    reversed: `Promise broken. Expected ${JSON.stringify(row.expected)}, later policy gives ${JSON.stringify(row.actual)}.`,
    conflict: `Approved clauses disagree for this case. Expected ${JSON.stringify(row.expected)}; no single outcome.`,
    undecided: `No approved clause decides this case. Expected ${JSON.stringify(row.expected)}.`,
    'missing-input': `The later policy needs input(s) this promise lacks: ${row.missing.join(', ')}. Expected ${JSON.stringify(row.expected)}.`,
  }[row.status];

  return {
    documents: bundled ? 'bundled-sample' : 'supplied',
    status: row.status,
    summary: winners ? `${verdictText} Winning source: ${winners}` : verdictText,
    case: row,
    winningSource: row.deciding,
    verification,
  };
}

function checkTeamEdits(args) {
  rejectUnknown(args, ['edits', 'guard']);
  const usingDefaults = args.guard === undefined;
  const guard = usingDefaults ? DEFAULT_GUARD : args.guard;
  const edits = args.edits === undefined ? DEFAULT_EDITS : args.edits;
  return { guard: usingDefaults ? 'bundled-fictional' : 'supplied', ...guardEdits(guard, edits) };
}

// ---------- schemas ----------

const scalar = { type: ['string', 'number', 'boolean'] };
const documentSchema = (what) => ({
  type: ['object', 'string'],
  description: `${what} as a JSON object, or a string containing that JSON (at most ${LIMITS.maxDocumentChars} characters).`,
});
const factsSchema = { type: 'object', additionalProperties: scalar, description: 'Map of input name to value.' };
const promiseSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', minLength: 1, description: 'Optional label. Matching never depends on it.' },
    facts: factsSchema,
    expected: { ...scalar, description: 'The outcome the owner approved for these facts.' },
  },
  required: ['facts', 'expected'],
  additionalProperties: false,
};
const laterSchema = documentSchema(
  `The later policy: { "book": { "inputs": {name: [values]}, "rules": [{ "id", "source", "status": "approved"|"draft", "when": {}, "then": {"decide": v} | {"set": {fact: v}}, "overrides": [ids] }] , "derived": {} }, "source": "optional policy text" }. A bare book object is also accepted. At most ${LIMITS.maxRules} rules.`,
);

const documentsNote = 'Omit every document argument to run the bundled shipping-credit example.';

export const TOOLS = [
  {
    name: 'check_promises',
    title: 'Check earlier promises against a later policy',
    description:
      `Read-only. Re-evaluates every promise from an earlier policy review against a later policy and reports, per promise, the original facts, expected outcome, actual outcome, status (upheld, reversed, conflict, undecided, missing-input) and the exact winning clauses with their source text. Promises are matched by their facts, not case id. ${documentsNote}`,
    inputSchema: {
      type: 'object',
      properties: {
        later: laterSchema,
        previous: documentSchema(`The earlier review, with promises at candidate.book.precedents (each { id, facts, expected }; at most ${LIMITS.maxPrecedents}).`),
        promises: {
          type: 'array',
          minItems: 1,
          maxItems: LIMITS.maxPrecedents,
          items: promiseSchema,
          description: 'Shortcut for `previous`: a plain list of promises. Give one of `previous` or `promises`.',
        },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        documents: { enum: ['bundled-sample', 'supplied'] },
        summary: {
          type: 'object',
          properties: Object.fromEntries(['total', 'upheld', 'reversed', 'conflict', 'undecided', 'missingInput'].map((k) => [k, { type: 'integer' }])),
          required: ['total', 'upheld', 'reversed', 'conflict', 'undecided', 'missingInput'],
        },
        cases: { type: 'array', items: { type: 'object' } },
      },
      required: ['documents', 'summary', 'cases'],
    },
    handler: checkPromises,
  },
  {
    name: 'check_disputed_promise',
    title: 'Check one disputed promise with its winning source',
    description:
      `Read-only. Checks a single disputed promise and returns its original facts, expected and actual outcome, the exact winning source text, and a cross-check that each cited sentence exists in the later policy. Name the case by \`caseId\` or \`facts\` (with \`previous\` or \`promises\`), or supply one \`promise\` directly. ${documentsNote} The bundled example checks the late, standard, remote delivery.`,
    inputSchema: {
      type: 'object',
      properties: {
        later: laterSchema,
        previous: documentSchema('The earlier review (see check_promises).'),
        promises: { type: 'array', minItems: 1, maxItems: LIMITS.maxPrecedents, items: promiseSchema, description: 'A plain list of promises, used instead of `previous`.' },
        promise: { ...promiseSchema, description: 'One promise to check. Use instead of `previous`/`promises`/`caseId`/`facts`.' },
        caseId: { type: 'string', minLength: 1, description: 'Id of the promise in `previous` or `promises`.' },
        facts: { ...factsSchema, description: 'Select the promise whose original facts equal these.' },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        documents: { enum: ['bundled-sample', 'supplied'] },
        status: { enum: ['upheld', 'reversed', 'conflict', 'undecided', 'missing-input'] },
        summary: { type: 'string' },
        case: { type: 'object' },
        winningSource: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, source: { type: 'string' } }, required: ['id', 'source'] } },
        verification: { type: 'object' },
      },
      required: ['documents', 'status', 'summary', 'case', 'winningSource', 'verification'],
    },
    handler: checkDisputedPromise,
  },
  {
    name: 'check_team_edits',
    title: 'Check proposed team setting edits against the workflow guard',
    description:
      'Read-only. Evaluates proposed team setting edits against a guard and reports allowed, blocked (protected setting) or denied (unlisted setting or unpermitted value). Nothing is ever changed. With no arguments it demonstrates the fictional Harbor Lane shipping desk guard: one allowed edit (team.standupTime) and one protected setting (policy.promises.expected).',
    inputSchema: {
      type: 'object',
      properties: {
        edits: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_EDITS,
          items: {
            type: 'object',
            properties: { setting: { type: 'string', minLength: 1 }, value: scalar },
            required: ['setting', 'value'],
            additionalProperties: false,
          },
        },
        guard: {
          type: 'object',
          description: `Optional guard. Default is the bundled fictional team. At most ${MAX_GUARD_RULES} rules.`,
          properties: {
            team: { type: 'string' },
            rules: {
              type: 'array',
              maxItems: MAX_GUARD_RULES,
              items: {
                type: 'object',
                properties: {
                  setting: { type: 'string', minLength: 1 },
                  effect: { enum: ['allow', 'protect'] },
                  values: { type: 'array', minItems: 1, items: scalar },
                  reason: { type: 'string' },
                },
                required: ['setting', 'effect'],
                additionalProperties: false,
              },
            },
          },
          required: ['rules'],
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        guard: { enum: ['bundled-fictional', 'supplied'] },
        team: { type: ['string', 'null'] },
        readOnly: { const: true },
        results: { type: 'array', items: { type: 'object' } },
      },
      required: ['guard', 'readOnly', 'results'],
    },
    handler: checkTeamEdits,
  },
].map((t) => ({ ...t, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } }));

// The finite tools also accept `book` (a lookup by name). LEGACY_TOOLS adds the tools legacy clients call by name.
// A tool listed in TEXT_VIEWS answers its content[0].text with the published JSON that earlier clients read; its
// structuredContent stays the native document. See legacy-text.mjs.
export const ALL_TOOLS = [...TOOLS, ...withLookupTools(FINITE_TOOLS), ...CALC_TOOLS, ...LEGACY_TOOLS]
  .map((t) => (TEXT_VIEWS[t.name] ? { ...t, textView: TEXT_VIEWS[t.name] } : t));

/** The result of the handler: a value, or a promise of one (a handler that verifies with asynchronous modules). */
export function callTool(name, args, tools = ALL_TOOLS) {
  const tool = tools.find((t) => t.name === name);
  if (!tool) return undefined;
  if (!isObject(args)) throw new ToolError('INVALID_INPUT', '`arguments` must be an object');
  try {
    const out = tool.handler(args);
    return out !== null && typeof out === 'object' && typeof out.then === 'function' ? out.catch((e) => { throw translateError(e); }) : out;
  } catch (e) {
    throw translateError(e);
  }
}