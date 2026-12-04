// Policy terms of a public workspace: the numbers inside one clause's expression, the clause's cited source, and one named
// case whose expected result the owner types. A workspace is { title, description?, before, after, profile, facts } as
// typed/public-author.mjs reads and writes it.
//
// An edit changes only what it names: the chosen clause (its literal numbers and its source), the chosen case (its name,
// facts and its expected value for one output). The before policy, every other case and every other expected value stay
// exactly as they were. The edited workspace is read again by the shared public review (authorWorkspaceDetailed), so the
// verdict and the receipt come from the same code that checks every other workspace. The stated expectation is never used as
// the answer; the review computes the result and compares it.
//
// Refusals throw TermsError with a sentence for the owner and change nothing. A failing review is not a refusal: it is returned
// with its report, so the evidence stays on screen. Pure and browser-safe (no node imports, no I/O).
import { authorWorkspaceDetailed, checkWorkspaceReceipt, sealWorkspace } from '../typed/public-author.mjs';
import { compilePublicTyped } from '../typed/public-runtime.mjs';
import { parseDate } from '../typed/dates.mjs';
import { currencyExponent, formatMinor, inputSpecs, isObj, labelOf, parseMinor } from './policy-info.mjs';

export const TERMS_LIMITS = Object.freeze({ maxName: 128, maxSource: 4000 });

export class TermsError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = 'TermsError';
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}
const fail = (code, message, detail) => { throw new TermsError(code, message, detail); };

// Keys whose values are names, modes or structure rather than numbers the owner can change.
const SKIP = new Set(['op', 'ref', 'rounding', 'currency', 'unit', 'dimension', 'scale', 'table', 'clause', 'fallback', 'name', 'version', 'field', 'id', 'source', 'basis']);
const SEGMENT = { when: 'condition', cond: 'condition', then: 'then', else: 'else' };
const ITEM = { args: 'argument', branches: 'branch', tiers: 'tier' };

const quantityText = (value, scale) => {
  const digits = String(Number(scale) || 1).length - 1;
  const s = String(Math.abs(value)).padStart(digits + 1, '0');
  const body = digits === 0 ? s : `${s.slice(0, -digits)}.${s.slice(-digits)}`;
  return `${value < 0 ? '-' : ''}${body}`;
};
// "2.50" -> 250 for a quantity of scale 100. null when the text has more decimals than the scale allows.
function parseQuantity(text, scale) {
  const digits = String(Number(scale) || 1).length - 1;
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m || (m[3] ?? '').length > digits) return null;
  const n = Number(`${m[1]}${m[2]}${(m[3] ?? '').padEnd(digits, '0')}`);
  return Number.isSafeInteger(n) ? n : null;
}
const isDay = (text) => /^\d{4}-\d{2}-\d{2}$/.test(text) && parseDate(text) !== null;
const caseSafe = (c) => JSON.stringify(c);

function textOf(term, value = term.value) {
  if (term.kind === 'money') return formatMinor(value, term.currency);
  if (term.kind === 'quantity') return quantityText(value, term.scale);
  return String(value);
}

/** Canonical text of a case's facts (keys sorted), so two cases with the same facts compare equal. */
export function caseKey(facts) {
  if (Array.isArray(facts)) return `[${facts.map(caseKey).join(',')}]`;
  if (isObj(facts)) return `{${Object.keys(facts).sort().map((k) => `${JSON.stringify(k)}:${caseKey(facts[k])}`).join(',')}}`;
  return JSON.stringify(facts);
}

const stepOf = (policy, stepId) => {
  const step = (policy?.steps ?? []).find((s) => s.id === stepId);
  if (!step) fail('UNKNOWN_CLAUSE', `${stepId} is not a clause of this policy.`);
  return step;
};

/**
 * The numeric terms of one clause, in the order they appear. Each term: { key, path, kind, value, text, label, currency?,
 * unit?, scale? } where kind is number (an integer), money (minor units of `currency`), quantity (units of 1/scale) or date.
 * `path` starts at the step (["expr", ...]) and `label` names the place in the expression, for example
 * "min · argument 2 · amount (USD)". Duplicate labels get a number, so every label is unique within the clause.
 */
export function clauseTerms(policy, stepId) {
  const step = stepOf(policy, stepId);
  const found = [];
  const add = (kind, path, where, fields) => found.push({ kind, path, where: where.length ? where : ['value'], ...fields });
  const visit = (node, path, where) => {
    if (typeof node === 'number') {
      if (Number.isSafeInteger(node)) add('number', path, where, { value: node });
      return;
    }
    if (!isObj(node) || node.ref !== undefined) return;
    if (node.money !== undefined) {
      if (Number.isSafeInteger(node.money)) add('money', [...path, 'money'], [...where, `amount (${node.currency})`], { value: node.money, currency: node.currency });
      return;
    }
    if (node.quantity !== undefined) {
      if (Number.isSafeInteger(node.quantity)) add('quantity', [...path, 'quantity'], [...where, `quantity (${node.unit})`], { value: node.quantity, unit: node.unit, scale: node.scale });
      return;
    }
    if (node.date !== undefined) {
      if (typeof node.date === 'string' && isDay(node.date)) add('date', [...path, 'date'], [...where, 'date'], { value: node.date });
      return;
    }
    const base = typeof node.op === 'string' ? [...where, node.op] : where;
    for (const k of Object.keys(node)) {
      if (SKIP.has(k)) continue;
      const v = node[k];
      if (Array.isArray(v)) v.forEach((x, i) => visit(x, [...path, k, i], [...base, `${ITEM[k] ?? 'item'} ${i + 1}`]));
      else if (k === 'price' && typeof node.currency === 'string') visit(v, [...path, k], [...base, `price (${node.currency} minor units)`]);
      else visit(v, [...path, k], [...base, SEGMENT[k] ?? k]);
    }
  };
  visit(step.expr, ['expr'], []);
  const counts = new Map();
  for (const t of found) { const l = t.where.join(' · '); counts.set(l, (counts.get(l) ?? 0) + 1); }
  const seen = new Map();
  return found.map((t) => {
    let label = t.where.join(' · ');
    if (counts.get(label) > 1) {
      const n = (seen.get(label) ?? 0) + 1;
      seen.set(label, n);
      label = `${label} (${n})`;
    }
    const term = { key: JSON.stringify(t.path), path: t.path, kind: t.kind, value: t.value, label };
    for (const f of ['currency', 'unit', 'scale']) if (t[f] !== undefined) term[f] = t[f];
    term.text = textOf(term);
    return term;
  });
}

// "25.00" for money, "2.50" for a quantity, "12" for a number, the day for a date. Exact text, never a float.
function parseTerm(term, text) {
  const t = String(text ?? '').trim();
  const bad = (what) => fail('BAD_TERM', `${term.label}: enter ${what}.`);
  if (term.kind === 'number') {
    const n = /^-?\d+$/.test(t) ? Number(t) : NaN;
    if (!Number.isSafeInteger(n)) bad('a whole number');
    return n;
  }
  if (term.kind === 'money') {
    const n = parseMinor(t, term.currency);
    if (n === null) bad(`an exact amount in ${term.currency} with up to ${currencyExponent(term.currency)} decimals`);
    return n;
  }
  if (term.kind === 'quantity') {
    const n = parseQuantity(t, term.scale);
    if (n === null) bad(`an exact number of ${term.unit} with up to ${String(Number(term.scale) || 1).length - 1} decimals`);
    return n;
  }
  if (!isDay(t)) bad('a real date as YYYY-MM-DD');
  return t;
}

function setAt(root, path, value) {
  let cursor = root;
  for (const part of path.slice(0, -1)) cursor = cursor[part];
  cursor[path[path.length - 1]] = value;
}

/** The output names of a policy with their owner labels and public types: [{ name, label, type }]. */
export function outputChoices(policy) {
  const types = compileOrFail(policy, 'after').outputTypes;
  return Object.keys(types).sort().map((name) => ({ name, label: policy.fieldLabels?.[name] ?? name, type: types[name] }));
}

function compileOrFail(policy, side) {
  try { return compilePublicTyped(policy); } catch (e) { fail('BAD_WORKSPACE', `The ${side} policy does not compile: ${e.message}`, { side }); }
}

// The expected result is typed in the output's own type. Money in its currency; an enum is text (the review checks it).
function parseExpected(type, text, output) {
  const t = String(text ?? '').trim();
  const label = `the expected ${output}`;
  if (!t) fail('NO_EXPECTED', `Enter ${label}. It is never filled in for you.`);
  if (type?.type === 'money') {
    const n = parseMinor(t, type.currency);
    if (n === null) fail('BAD_EXPECTED', `Enter ${label} as an exact amount in ${type.currency} with up to ${currencyExponent(type.currency)} decimals.`);
    return n;
  }
  if (type?.type === 'integer') {
    const n = /^-?\d+$/.test(t) ? Number(t) : NaN;
    if (!Number.isSafeInteger(n)) fail('BAD_EXPECTED', `Enter ${label} as a whole number.`);
    return n;
  }
  if (type?.type === 'quantity') {
    const n = parseQuantity(t, type.scale);
    if (n === null) fail('BAD_EXPECTED', `Enter ${label} as an exact number of ${type.unit}.`);
    return n;
  }
  if (type?.type === 'boolean') {
    if (t !== 'true' && t !== 'false') fail('BAD_EXPECTED', `Enter ${label} as true or false.`);
    return t === 'true';
  }
  if (type?.type === 'date') {
    if (!isDay(t)) fail('BAD_EXPECTED', `Enter ${label} as a real date, YYYY-MM-DD.`);
    return t;
  }
  if (type?.type === 'enum' || type?.type === 'string') return t;
  return fail('UNSUPPORTED_OUTPUT', `${output} has a type that cannot be typed as an expected result here.`);
}

/** An expected value as the text a person types for it (the inverse of parseExpected). */
export function expectedText(type, value) {
  if (value === undefined || value === null) return '';
  if (type?.type === 'money') return formatMinor(value, type.currency);
  if (type?.type === 'quantity') return quantityText(value, type.scale);
  return String(value);
}

/** An expected value with its unit for a person to read: "12.50 USD", "yes", "2026-04-01". */
export function expectedDisplay(type, value) {
  if (value === undefined || value === null) return '';
  if (type?.type === 'money') return `${formatMinor(value, type.currency)} ${type.currency}`;
  if (type?.type === 'quantity') return `${quantityText(value, type.scale)} ${type.unit}`;
  if (type?.type === 'boolean') return value ? 'true' : 'false';
  return String(value);
}

/** A fact as a person reads it: money with its currency, a quantity with its unit, a list as its item count. */
export function factDisplay(policy, name, raw) {
  const spec = inputSpecs(policy).find((i) => i.name === name)?.spec;
  if (raw === undefined) return 'not answered';
  if (spec?.type === 'money') return `${formatMinor(raw, spec.currency)} ${spec.currency}`;
  if (spec?.type === 'quantity') return `${quantityText(raw, spec.scale)} ${spec.unit}`;
  if (spec?.type === 'list' || Array.isArray(raw)) return `${raw.length} item${raw.length === 1 ? '' : 's'}`;
  if (typeof raw === 'boolean') return raw ? 'yes' : 'no';
  return String(raw);
}

/**
 * Checks a workspace object and returns { workspace, report }, as typed/public-author.mjs does. Throws TermsError with the
 * reason when the workspace is not valid. A failing review is a report, not an error.
 */
export function openWorkspace(doc) {
  try { return authorWorkspaceDetailed(doc); } catch (e) {
    fail(e.code ?? 'BAD_WORKSPACE', e.message, e.detail);
  }
}

/** JSON text of a workspace file (a leading byte order mark is allowed) -> { workspace, report }. */
export function readWorkspaceText(text) {
  const body = String(text ?? '').replace(/^\uFEFF/, '');
  let doc;
  try { doc = JSON.parse(body); } catch (e) { fail('BAD_JSON', `The file is not valid JSON: ${e.message}`); }
  return openWorkspace(doc);
}

/** A bundled example -> { workspace, report }: its baseline and proposed policies, its review profile and sample facts. */
export function workspaceFromExample(example) {
  const before = example?.policies?.before ?? example?.before;
  const after = example?.policies?.after ?? example?.after;
  if (!before || !after) fail('NO_VERSIONS', 'This example has no baseline and proposed policy.');
  return openWorkspace({
    title: example.title,
    ...(example.description ? { description: example.description } : {}),
    before: structuredClone(before), after: structuredClone(after),
    profile: structuredClone(example.profile), facts: structuredClone(example.facts),
  });
}

/** The working policy with its named cases -> { workspace, report }. A working policy without cases cannot be reviewed. */
export function workspaceFromDraft(draft) {
  const cases = draft?.profile?.cases ?? [];
  if (!draft?.policy || cases.length === 0) fail('NO_CASES', 'The working policy has no named cases yet. Start from a bundled example or import a workspace.');
  return openWorkspace({
    title: draft.policy.name || 'Working policy',
    before: structuredClone(draft.base ?? draft.policy),
    after: structuredClone(draft.policy),
    profile: structuredClone(draft.profile),
    facts: structuredClone(cases[0].facts),
  });
}

/**
 * The review of a validated workspace as the page shows it: every case of the profile with its kind (protected or changed),
 * each output the case names with the expected, before and after values, the case's own failures from the shared report, and
 * the verdict. Values come from the same runtime that the review used; nothing is recomputed from the expectations.
 */
export function reviewRows(ws, report = null) {
  const before = compileOrFail(ws.before, 'before');
  const after = compileOrFail(ws.after, 'after');
  const protectedIds = new Set((ws.before.precedents ?? []).map((p) => p.id));
  const failures = (report?.failures ?? []).map((f) => ({ id: f.id ?? null, code: f.code ?? null, message: f.message ?? f.reason ?? '' }));
  const outcome = (compiled, facts) => {
    try { return { values: compiled.evaluate(facts, { trace: false }).outputs, error: null }; } catch (e) { return { values: {}, error: e?.code ?? 'ERROR' }; }
  };
  const shown = (side, compiled, name) => (side.error !== null
    ? `cannot be decided (${side.error})`
    : expectedDisplay(compiled.outputTypes[name], side.values[name]));
  const cases = ws.profile.cases.map((c) => {
    const b = outcome(before, c.facts), a = outcome(after, c.facts);
    const outputs = Object.keys(c.expected ?? {}).sort().map((name) => {
      const expected = c.expected[name];
      return {
        name,
        label: ws.after.fieldLabels?.[name] ?? name,
        expected: { raw: expected, display: expectedDisplay(after.outputTypes[name], expected) },
        before: shown(b, before, name),
        after: shown(a, after, name),
        matches: a.error === null && a.values[name] === expected,
      };
    });
    const own = failures.filter((f) => f.id === c.id);
    return {
      id: c.id,
      kind: protectedIds.has(c.id) ? 'protected' : 'changed',
      facts: c.facts,
      outputs,
      failures: own,
      passed: own.length === 0 && outputs.every((o) => o.matches),
    };
  });
  return { passed: report ? report.passed : null, failures, cases };
}

/**
 * Applies one owner edit to a validated workspace. `edit`:
 *   clause   the step id to change
 *   values   { [term key]: text } for the numbers of that clause that the owner changed (unchanged text is fine)
 *   source   the cited source text of the clause
 *   from     the id of the case being edited, or null for a new case
 *   name     the case name (a new name renames the case, unless it is protected)
 *   facts    { [input name]: raw value } for every input of the policy
 *   output   the output the expectation is for
 *   expected the expected result as typed
 * -> { workspace, report, protected, changes } where `changes` lists what moved: terms, source, case and expectation.
 */
export function editTerms(ws, edit = {}) {
  if (!isObj(edit)) fail('BAD_EDIT', 'The edit is missing.');
  const stepId = edit.clause;
  const step = stepOf(ws.after, stepId);
  const compiled = compileOrFail(ws.after, 'after');
  const output = String(edit.output ?? '');
  if (!Object.hasOwn(compiled.outputTypes, output)) fail('UNKNOWN_OUTPUT', 'Choose a result of this policy.');
  const type = compiled.outputTypes[output];

  // 1. the clause: literal numbers and its source
  const terms = clauseTerms(ws.after, stepId);
  const byKey = new Map(terms.map((t) => [t.key, t]));
  const newStep = structuredClone(step);
  const termChanges = [];
  for (const [key, text] of Object.entries(edit.values ?? {})) {
    const term = byKey.get(key);
    if (!term) fail('UNKNOWN_TERM', 'That number is no longer in this clause. Choose the clause again.');
    const value = parseTerm(term, text);
    if (value === term.value) continue;
    setAt(newStep, term.path, value);
    termChanges.push({ label: term.label, from: term.text, to: textOf(term, value) });
  }
  const source = String(edit.source ?? '').trim();
  if (!source) fail('NO_SOURCE', 'Enter the cited source text of this clause.');
  if (source.length > TERMS_LIMITS.maxSource) fail('SOURCE_TOO_LONG', `The source text is longer than ${TERMS_LIMITS.maxSource} characters.`);
  newStep.source = source;

  // 2. the case: name, facts and the one expected value
  const name = String(edit.name ?? '').trim();
  if (!name) fail('NO_CASE_NAME', 'Name the case.');
  if (name.length > TERMS_LIMITS.maxName) fail('CASE_NAME_TOO_LONG', `The case name is longer than ${TERMS_LIMITS.maxName} characters.`);
  const from = edit.from ?? null;
  const cases = ws.profile.cases;
  if (from !== null && !cases.some((c) => c.id === from)) fail('UNKNOWN_CASE', `${from} is not a case of this workspace.`);
  const facts = {};
  for (const input of inputSpecs(ws.after)) {
    const v = edit.facts?.[input.name];
    if (v === undefined) fail('MISSING_FACT', `Enter ${labelOf(ws.after, input.name)} for this case.`);
    facts[input.name] = structuredClone(v);
  }
  const key = caseKey(facts);

  // A protected case is an earlier promise of the baseline. Its name, facts and expected value are kept.
  const pinned = (ws.before.precedents ?? []).find((p) => p.id === (from ?? name)) ?? null;
  if (pinned) {
    if (name !== pinned.id) fail('PROTECTED_NAME', `${pinned.id} is an earlier promise and keeps its name.`);
    if (caseKey(pinned.facts) !== key) fail('PROTECTED_FACTS', `${pinned.id} is an earlier promise: its facts are kept. Change a number or the source, or add another case.`);
  }
  const expected = parseExpected(type, edit.expected, output);
  if (pinned?.expected && Object.hasOwn(pinned.expected, output) && pinned.expected[output] !== expected) {
    fail('PROTECTED_EXPECTED', `${pinned.id} is an earlier promise: its expected ${output} is ${expectedDisplay(type, pinned.expected[output])} and stays so.`);
  }

  // A name is one case, and one set of facts is one case in the profile or the baseline. The proposed policy's own copy of the
  // same facts takes the typed expectation below; it does not refuse the edit.
  const saved = [...cases, ...(ws.before.precedents ?? [])].filter((c) => c.id !== from);
  const named = [...saved, ...(ws.after.precedents ?? []).filter((c) => c.id !== from)];
  for (const c of named) {
    if (c.id === name && caseKey(c.facts) !== key) fail('NAME_TAKEN', `The name ${name} already belongs to different facts. Choose another name, or select that case.`);
  }
  for (const c of saved) {
    if (c.id !== name && caseKey(c.facts) === key) fail('FACTS_TAKEN', `These facts already belong to ${c.id}. Select that case to edit its expectation.`);
  }

  const target = cases.find((c) => c.id === (from ?? name)) ?? null;
  const entry = { ...(target ?? {}), id: name, facts, expected: { ...(target?.expected ?? {}), [output]: expected } };
  const profileCases = target ? cases.map((c) => (c === target ? entry : c)) : [...cases, entry];
  const sameAsBefore = target !== null && target.id === name && caseKey(target.facts) === key && caseSafe(target.expected?.[output]) === caseSafe(expected);
  const action = target === null ? 'added' : sameAsBefore ? 'unchanged' : 'updated';

  // The proposed policy's own precedents follow the edit: the edited case by its name, and any copy with the same facts by its
  // facts (only the chosen output's expected value changes). The baseline is never written here.
  const afterPrecedents = ws.after.precedents;
  const nextPrecedents = afterPrecedents?.map((p) => {
    if (p.id === (from ?? name)) return { ...p, id: name, facts, expected: { ...p.expected, [output]: expected } };
    if (caseKey(p.facts) === key) return { ...p, expected: { ...p.expected, [output]: expected } };
    return p;
  });

  const after = {
    ...ws.after,
    steps: ws.after.steps.map((s) => (s.id === stepId ? newStep : s)),
    ...(nextPrecedents ? { precedents: nextPrecedents } : {}),
  };
  const next = {
    title: ws.title,
    ...(ws.description !== undefined ? { description: ws.description } : {}),
    before: ws.before,
    after,
    profile: { ...ws.profile, cases: profileCases },
    facts,
  };
  let opened;
  try { opened = authorWorkspaceDetailed(next); } catch (e) {
    fail(e.code ?? 'REFUSED', e.message, e.detail);
  }
  return {
    workspace: opened.workspace,
    report: opened.report,
    protected: pinned !== null,
    changes: {
      clause: stepId,
      terms: termChanges,
      source: source === step.source ? null : { from: step.source, to: source },
      case: { id: name, from, action },
      output,
      expected: expectedDisplay(type, expected),
    },
  };
}

/** The receipt of a workspace's review (typed/public-review.mjs format) and its check against the same workspace. */
export function receiptOf(ws) { return sealWorkspace(ws); }
export function checkReceipt(receipt, ws) { return checkWorkspaceReceipt(receipt, ws); }
