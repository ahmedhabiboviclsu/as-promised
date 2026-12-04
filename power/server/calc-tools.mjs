// Tools over exact calculation policies (calc-policy/1): evaluate one, or compare two against
// protected cases. Read-only: policies and facts are data, results are returned and discarded.
import { ToolError, isObject } from './errors.mjs';
import { LIMITS, asDocument, checkInt, checkJsonBounds, findCalculation, rejectUnknown } from './inputs.mjs';
import { CalcError, prepare } from './bundle.mjs';
import { translateError } from './translate.mjs';

const MODES = ['run', 'prove', 'counterexamples', 'describe'];

function prepared(doc, label) {
  checkJsonBounds(doc, label);
  try {
    return prepare(doc);
  } catch (e) {
    if (e instanceof CalcError) {
      const code = e.code === 'LIMIT' ? 'LIMIT_EXCEEDED' : 'INVALID_DOCUMENT';
      throw new ToolError(code, `${label}: ${e.message}`, { code: e.code, ...(isObject(e.detail) ? { detail: e.detail } : {}) });
    }
    throw e;
  }
}

function checkFacts(facts, label) {
  if (!isObject(facts)) throw new ToolError('INVALID_INPUT', `\`${label}\` must be an object of fact values`);
  checkJsonBounds(facts, label, { maxDepth: 8, maxNodes: 5_000 });
  if (JSON.stringify(facts).length > LIMITS.maxCalcFactChars) throw new ToolError('LIMIT_EXCEEDED', `\`${label}\` is larger than ${LIMITS.maxCalcFactChars} characters`);
  return facts;
}

function resolveCalc(args) {
  if ((args.example === undefined) === (args.policy === undefined)) {
    throw new ToolError('INVALID_INPUT', 'give exactly one of `example` (a bundled calculation name from list_policies) or `policy` (your own calc-policy/1 document)');
  }
  if (args.example !== undefined) {
    if (typeof args.example !== 'string') throw new ToolError('INVALID_INPUT', '`example` must be a string');
    const ex = findCalculation(args.example);
    return { doc: ex.doc, source: 'bundled-example', name: ex.name };
  }
  return { doc: asDocument(args.policy, 'policy'), source: 'supplied', name: null };
}

const side = (value, label) => {
  if (!isObject(value)) throw new ToolError('INVALID_INPUT', `\`${label}\` must be { example } or { policy }`);
  rejectUnknown(value, ['example', 'policy']);
  return resolveCalc(value);
};

// ---------- evaluate_calculation ----------

function evaluateCalculation(args) {
  rejectUnknown(args, ['example', 'policy', 'mode', 'facts', 'expect', 'limit', 'max']);
  const mode = args.mode ?? 'run';
  if (!MODES.includes(mode)) throw new ToolError('INVALID_INPUT', `\`mode\` must be one of ${MODES.join(', ')}`);
  const { doc, source, name } = resolveCalc(args);
  const p = prepared(doc, 'policy');
  const facts = args.facts === undefined ? {} : checkFacts(args.facts, 'facts');
  const limit = checkInt(args.limit, 'limit', { min: 1, max: LIMITS.maxCalcCompletions, fallback: 10_000 });
  const max = checkInt(args.max, 'max', { min: 1, max: LIMITS.maxCounterexamples, fallback: 5 });
  if (args.expect !== undefined && mode !== 'counterexamples') throw new ToolError('INVALID_INPUT', '`expect` only applies with mode "counterexamples"');

  const out = {
    policy: { name: p.name, source, bundledName: name, facts: p.describeFacts(), clauses: Object.keys(doc.clauses ?? {}) },
    mode,
    nativeMode: mode,
    facts,
    requiresSecondCall: false,
    nextStep: null,
  };
  try {
    if (mode === 'describe') {
      return { ...out, note: 'Native calc-policy/1 description. The public typed examples (library, reimbursement, invoice, ...) have different input fields: call evaluate_calculation { help: true } or { example, help: true } for those.' };
    }
    if (mode === 'run') {
      const r = p.run(facts);
      return { ...out, result: r, reading: 'deciding = clauses and rates on the path that produced the value; executed = evaluated but not on that path; references = clauses that appear only in skipped branches.' };
    }
    if (mode === 'prove') {
      const r = p.prove(facts, { limit });
      out.requiresSecondCall = r.status === 'undetermined';
      if (out.requiresSecondCall) out.nextStep = `Some needed facts have no declared domain (${(r.needed ?? []).join(', ')}). Give them in \`facts\` and call again.`;
      return { ...out, result: r, scopeNote: 'A proof only covers the declared domains of the facts it had to branch on. It says nothing about values outside them.' };
    }
    if (args.expect === undefined || typeof args.expect !== 'string') {
      throw new ToolError('INVALID_INPUT', 'mode "counterexamples" needs `expect`: the result text to test, such as "20.00 USD"');
    }
    const r = p.counterexamples(facts, args.expect, { limit, max });
    return { ...out, expect: args.expect, result: r, scopeNote: 'Searches the declared domains of the facts still unknown. `complete: false` means the search stopped at the limit.' };
  } catch (e) {
    if (e instanceof CalcError) {
      const t = translateError(e);
      if (e.code === 'MISSING_FACT') t.message += '. Use mode "prove" with the facts you have to see which are needed.';
      throw t;
    }
    throw e;
  }
}

// ---------- compare_calculations ----------

const clauseRef = (c) => ({ id: c.id, kind: c.kind, source: c.source, ...(c.text !== undefined ? { text: c.text } : {}) });

function runOne(p, facts) {
  try {
    const r = p.run(facts);
    return {
      status: 'ok',
      display: r.display,
      deciding: r.deciding.map(clauseRef),
      executed: r.executed.map(clauseRef),
      references: r.references.map(clauseRef),
      arithmetic: r.arithmetic.map((a) => a.step),
    };
  } catch (e) {
    if (!(e instanceof CalcError)) throw e;
    return { status: 'error', error: { code: e.code, message: e.message } };
  }
}

const reachedIds = (r) => (r.status === 'ok' ? [...r.deciding, ...r.executed].map((c) => c.id) : []);

function compareCalculations(args) {
  rejectUnknown(args, ['before', 'after', 'cases']);
  if (args.before === undefined || args.after === undefined) throw new ToolError('INVALID_INPUT', '`before` and `after` are required');
  if (!Array.isArray(args.cases) || args.cases.length === 0 || args.cases.length > LIMITS.maxCases) {
    throw new ToolError('INVALID_INPUT', `\`cases\` must be an array of 1 to ${LIMITS.maxCases} cases`);
  }
  const b = side(args.before, 'before');
  const a = side(args.after, 'after');
  const before = prepared(b.doc, 'before');
  const after = prepared(a.doc, 'after');

  const seen = new Set();
  const rows = args.cases.map((c, i) => {
    const at = `cases[${i}]`;
    if (!isObject(c)) throw new ToolError('INVALID_INPUT', `\`${at}\` must be an object`);
    rejectUnknown(c, ['id', 'facts', 'expected', 'protected', 'note']);
    const id = c.id === undefined ? `case-${i + 1}` : c.id;
    if (typeof id !== 'string' || id === '' || seen.has(id)) throw new ToolError('INVALID_INPUT', `\`${at}.id\` must be a unique non-empty string`);
    seen.add(id);
    if (c.expected !== undefined && typeof c.expected !== 'string') throw new ToolError('INVALID_INPUT', `\`${at}.expected\` must be the result text, such as "20.00 USD"`);
    if (c.protected !== undefined && typeof c.protected !== 'boolean') throw new ToolError('INVALID_INPUT', `\`${at}.protected\` must be true or false`);
    const facts = checkFacts(c.facts, `${at}.facts`);

    const rb = runOne(before, facts);
    const ra = runOne(after, facts);
    const isProtected = c.protected === true;
    let expected = c.expected ?? null;
    let expectedFrom = c.expected === undefined ? null : 'declared';
    if (isProtected && expected === null && rb.status === 'ok') {
      expected = rb.display;
      expectedFrom = 'before-policy';
    }
    const holds = (r) => (isProtected && expected !== null ? r.status === 'ok' && r.display === expected : null);
    return {
      id,
      facts,
      protected: isProtected,
      expected,
      expectedFrom,
      before: rb,
      after: ra,
      changed: rb.status !== ra.status || (rb.status === 'ok' && rb.display !== ra.display) || (rb.status === 'error' && rb.error.code !== ra.error?.code),
      protectedHolds: { before: holds(rb), after: holds(ra) },
      reachedClauses: { before: reachedIds(rb), after: reachedIds(ra) },
      ...(c.note === undefined ? {} : { note: String(c.note).slice(0, 500) }),
    };
  });

  const protectedRows = rows.filter((r) => r.protected);
  const broken = protectedRows.filter((r) => r.protectedHolds.after === false);
  const unchecked = protectedRows.filter((r) => r.protectedHolds.after === null);
  return {
    before: { name: before.name, source: b.source, bundledName: b.name },
    after: { name: after.name, source: a.source, bundledName: a.name },
    summary: {
      cases: rows.length,
      changed: rows.filter((r) => r.changed).length,
      errors: rows.filter((r) => r.before.status === 'error' || r.after.status === 'error').length,
      protectedCases: protectedRows.length,
      protectedBroken: broken.map((r) => r.id),
      protectedUnchecked: unchecked.map((r) => r.id),
      verdict: protectedRows.length === 0 ? 'no-protected-cases' : broken.length > 0 ? 'protected-case-broken' : unchecked.length > 0 ? 'protected-case-unchecked' : 'protected-cases-hold',
    },
    cases: rows,
    note: 'Compares result display text exactly. A protected case with no `expected` is held to the before policy\'s own result (expectedFrom: "before-policy"), which is only as good as that policy. Owners decide expected outcomes: if a protected case breaks, report it; do not edit the expectation.',
  };
}

// ---------- definitions ----------

const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const anyObject = { type: 'object' };
const exampleProp = { type: 'string', minLength: 1, description: 'Name of a bundled fictional calculation (see list_policies). Give this or `policy`.' };
const policyProp = {
  type: ['object', 'string'],
  description: `Your own calc-policy/1 document as a JSON object or string (at most ${LIMITS.maxDocumentChars} characters, ${LIMITS.maxCalcNodes} JSON values, ${LIMITS.maxCalcDepth} levels deep). Shape: { schema: "calc-policy/1", name, facts: {name: {type, ...}}, clauses: {id: {source, text}}, defs, schedules, tiers, calendars, result: <expression> }. Typed values are strings such as "30.00 USD", "3 h" or "2024-02-29". Get a working one with list_policies { name }.`,
};
const sideProp = (what) => ({
  type: 'object',
  description: `${what}: { example } or { policy }.`,
  properties: { example: exampleProp, policy: policyProp },
  additionalProperties: false,
});

export const CALC_TOOLS = [
  {
    name: 'evaluate_calculation',
    title: 'Evaluate a calculation with its reached clauses',
    description:
      `Read-only. Evaluates an exact, data-defined calculation (money, quantities, dates, rounding, tiers). mode "run" (default) needs every fact and returns the result with the clauses that decided it, clauses evaluated but not on the path, clauses only in skipped branches, and each exact arithmetic step with its rounding. mode "prove" takes partial facts and reports whether the result is determined or depends on unknown facts, over their declared domains only (bounded to ${LIMITS.maxCalcCompletions} completions). mode "counterexamples" finds completions whose result differs from \`expect\`. mode "describe" lists the facts a policy needs. A failing calculation (zero divisor, unrounded money, incompatible units) is a CALCULATION_ERROR with the engine's code.`,
    inputSchema: {
      type: 'object',
      properties: {
        example: exampleProp,
        policy: policyProp,
        mode: { enum: MODES, description: 'Default run.' },
        facts: { type: 'object', description: 'Fact values by name. Partial facts are fine for prove and counterexamples.' },
        expect: { type: 'string', description: 'For counterexamples: the result text to test against, such as "20.00 USD".' },
        limit: { type: 'integer', minimum: 1, maximum: LIMITS.maxCalcCompletions, description: 'Completion bound for prove and counterexamples. Default 10000.' },
        max: { type: 'integer', minimum: 1, maximum: LIMITS.maxCounterexamples, description: 'Counterexamples to return. Default 5.' },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        policy: anyObject,
        mode: { enum: MODES },
        facts: anyObject,
        requiresSecondCall: { type: 'boolean' },
        nextStep: { type: ['string', 'null'] },
        result: anyObject,
      },
      required: ['policy', 'mode', 'facts', 'requiresSecondCall'],
    },
    handler: evaluateCalculation,
  },
  {
    name: 'compare_calculations',
    title: 'Compare two calculations on cases, with protected cases',
    description:
      `Read-only. Runs a before and an after calculation (each { example } or { policy }) on the same cases (1 to ${LIMITS.maxCases}; every fact supplied) and reports, per case, both results, the clauses each reached, whether the result changed, and for protected cases whether the expected result still holds. \`expected\` is the exact result text, such as "20.00 USD". A protected case without \`expected\` is held to the before policy's own result and is labelled so. A case that errors in either policy is reported inline, not as a tool error. verdict "protected-case-broken" is a finding to report to the owner; do not change the expected result to make it pass.`,
    inputSchema: {
      type: 'object',
      properties: {
        before: sideProp('The current calculation'),
        after: sideProp('The proposed calculation'),
        cases: {
          type: 'array',
          minItems: 1,
          maxItems: LIMITS.maxCases,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', minLength: 1 },
              facts: { type: 'object', description: 'Every fact the policies need.' },
              expected: { type: 'string', description: 'Exact result text the owner expects, such as "20.00 USD".' },
              protected: { type: 'boolean', description: 'True for a case whose result must not change.' },
              note: { type: 'string' },
            },
            required: ['facts'],
            additionalProperties: false,
          },
        },
      },
      required: ['before', 'after', 'cases'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        before: anyObject,
        after: anyObject,
        summary: {
          type: 'object',
          properties: {
            cases: { type: 'integer' },
            changed: { type: 'integer' },
            errors: { type: 'integer' },
            protectedCases: { type: 'integer' },
            protectedBroken: { type: 'array', items: { type: 'string' } },
            protectedUnchecked: { type: 'array', items: { type: 'string' } },
            verdict: { enum: ['no-protected-cases', 'protected-case-broken', 'protected-case-unchecked', 'protected-cases-hold'] },
          },
          required: ['cases', 'changed', 'protectedCases', 'protectedBroken', 'verdict'],
        },
        cases: { type: 'array', items: anyObject },
      },
      required: ['before', 'after', 'summary', 'cases'],
    },
    handler: compareCalculations,
  },
].map((t) => ({ ...t, annotations }));

