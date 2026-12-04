// View model shared by the web panel and the offline calculator: how an input is described and answered, and how a
// consult result reads as a cited answer. Pure and browser-safe; it decides nothing (the runtime does).
// Only what a consult needs, imported by name: the umbrella typed/public-explore.mjs would also pull in the probe, the
// what-if search and the case sealer, which a consult never runs.
import { consultPreparedTyped } from '../typed/public-explore-consult.mjs';
import { consultDetailedTyped } from '../typed/public-explore-detail.mjs';
import { CalcError, currencyExponent, defaultGoal, formatMinor, formatValue, inputSpecs, labelOf, listShape, outputNames, parseMinor, stepMap } from './policy-info.mjs';
import { parseDate } from '../typed/dates.mjs';

const dec = (scale) => String(scale).length - 1;

/** How the form shows one input: { name, label, kind, control, options?, min?, max?, hint, unit?, currency? }. */
export function describeInput(policy, input) {
  const { name, spec, kind } = typeof input === 'string' ? inputSpecs(policy).find((i) => i.name === input) : input;
  const out = { name, kind, label: labelOf(policy, name), prompt: spec.prompt ?? null };
  switch (kind) {
    case 'boolean': return { ...out, control: 'choice', options: [{ value: true, text: 'yes' }, { value: false, text: 'no' }], hint: 'yes or no' };
    case 'enum': return { ...out, control: 'choice', options: [...new Set(spec.values)].map((v) => ({ value: v, text: v })), hint: `one of ${[...new Set(spec.values)].join(', ')}` };
    case 'date': {
      // a date can be bounded by min and max, or by a declared list of values (the archived policies declare the dates they cover)
      const listed = Array.isArray(spec.values) && spec.values.length ? [...spec.values].sort() : null;
      const min = spec.min ?? listed?.[0] ?? null, max = spec.max ?? listed?.[listed.length - 1] ?? null;
      return { ...out, control: 'date', min, max, hint: `a date (YYYY-MM-DD)${min && max ? ` from ${min} to ${max}` : ''}` };
    }
    case 'money': {
      const e = currencyExponent(spec.currency);
      return { ...out, control: 'text', currency: spec.currency, min: spec.min ?? null, max: spec.max ?? null, hint: `an amount in ${spec.currency}${e ? ` with up to ${e} decimals` : ', whole units'}` };
    }
    case 'quantity': return { ...out, control: 'text', unit: spec.unit, scale: spec.scale, min: spec.min ?? null, max: spec.max ?? null, hint: `a number of ${spec.unit} with up to ${dec(spec.scale)} decimals` };
    case 'integer': return { ...out, control: 'text', min: spec.min ?? null, max: spec.max ?? null, hint: `a whole number${spec.min !== undefined || spec.max !== undefined ? ` (${spec.min ?? '...'} to ${spec.max ?? '...'})` : ''}` };
    case 'list': {
      const shape = listShape(spec);
      return { ...out, control: 'list', fields: shape?.fields.map((f) => f.name) ?? [], maxItems: shape?.max ?? 0, hint: `up to ${shape?.max ?? 0} lines; one line per item as ${shape?.fields.map((f) => f.name).join(', ')}; [] or the box below for a list known to be empty` };
    }
    default: return { ...out, control: 'text', hint: '' };
  }
}

function scalarFromText(kind, spec, text, where) {
  const t = String(text).trim();
  if (kind === 'boolean') { if (t === 'true' || t === 'yes') return true; if (t === 'false' || t === 'no') return false; throw new CalcError('BAD_ANSWER', `${where}: answer yes or no`); }
  if (kind === 'enum') { if (!spec.values.includes(t)) throw new CalcError('BAD_ANSWER', `${where}: choose one of ${spec.values.join(', ')}`); return t; }
  if (kind === 'date') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(t) || parseDate(t) === null) throw new CalcError('BAD_ANSWER', `${where}: enter a real date as YYYY-MM-DD`);
    if (Array.isArray(spec.values) && spec.values.length && !spec.values.includes(t)) throw new CalcError('BAD_ANSWER', `${where}: this policy covers only ${[...spec.values].sort().join(', ')}`);
    return t;
  }
  let n;
  if (kind === 'money') n = parseMinor(t, spec.currency);
  else if (kind === 'quantity') {
    const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(t);
    const d = dec(spec.scale);
    n = m && (m[3] ?? '').length <= d ? Number(`${m[1]}${m[2]}${(m[3] ?? '').padEnd(d, '0')}`) : null;
  } else n = /^-?\d+$/.test(t) ? Number(t) : null;
  if (n === null || !Number.isSafeInteger(n)) throw new CalcError('BAD_ANSWER', `${where}: enter ${kind === 'integer' ? 'a whole number' : 'an exact number'}${kind === 'money' ? ` (up to ${currencyExponent(spec.currency)} decimals)` : ''}`);
  if (spec.min !== undefined && n < spec.min) throw new CalcError('BAD_ANSWER', `${where}: below the minimum`);
  if (spec.max !== undefined && n > spec.max) throw new CalcError('BAD_ANSWER', `${where}: above the maximum`);
  return n;
}

/** Text typed by a person -> the raw public value. Throws CalcError BAD_ANSWER with a sentence for the form. */
export function parseAnswer(policy, name, text) {
  const input = inputSpecs(policy).find((i) => i.name === name);
  if (!input) throw new CalcError('BAD_ANSWER', `${name} is not an input of this policy`);
  if (input.kind !== 'list') return scalarFromText(input.kind, input.spec, text, input.name);
  const shape = listShape(input.spec);
  if (String(text).trim() === '[]') return []; // an explicit empty list: known, with no items
  const lines = String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length > shape.max) throw new CalcError('BAD_ANSWER', `${name}: at most ${shape.max} lines`);
  return lines.map((line, i) => {
    const cells = line.split(',').map((c) => c.trim());
    if (cells.length !== shape.fields.length) throw new CalcError('BAD_ANSWER', `${name} line ${i + 1}: expected ${shape.fields.length} values (${shape.fields.map((f) => f.name).join(', ')})`);
    return Object.fromEntries(shape.fields.map((f, j) => [f.name, scalarFromText(f.kind, f.spec, cells[j], `${name} line ${i + 1} ${f.name}`)]));
  });
}

/** Raw public value -> the text the form shows in its field. */
export function answerText(policy, name, raw) {
  const input = inputSpecs(policy).find((i) => i.name === name);
  if (!input || raw === undefined || raw === null) return '';
  const one = (kind, spec, v) => {
    if (kind === 'money') return formatMinor(v, spec.currency);
    if (kind === 'quantity') return formatValue(v, { type: 'quantity', unit: '', scale: spec.scale }).trim();
    return String(v);
  };
  if (input.kind === 'list') {
    const shape = listShape(input.spec);
    return raw.map((item) => shape.fields.map((f) => one(f.kind, f.spec, item[f.name])).join(', ')).join('\n');
  }
  return one(input.kind, input.spec, raw);
}

/** Shows a raw value of an input for reading: money with its currency, a list as its length. */
export function displayAnswer(policy, name, raw) {
  const input = inputSpecs(policy).find((i) => i.name === name);
  if (!input || raw === undefined) return 'not answered';
  if (input.kind === 'money') return `${formatMinor(raw, input.spec.currency)} ${input.spec.currency}`;
  if (input.kind === 'quantity') return formatValue(raw, { type: 'quantity', unit: input.spec.unit, scale: input.spec.scale });
  if (input.kind === 'list') return `${raw.length} item${raw.length === 1 ? '' : 's'}`;
  if (input.kind === 'boolean') return raw ? 'yes' : 'no';
  return String(raw);
}

// ---- step graph --------------------------------------------------------------------------------------------------------

// Names a step expression refers to: { ref }, branch and fallback clauses.
function refsOf(node, out = new Set()) {
  if (Array.isArray(node)) { for (const x of node) refsOf(x, out); return out; }
  if (node === null || typeof node !== 'object') return out;
  if (typeof node.ref === 'string') out.add(node.ref);
  if (typeof node.clause === 'string') out.add(node.clause);
  if (typeof node.fallback === 'string') out.add(node.fallback);
  if (typeof node.name === 'string' && Object.keys(node).length <= 2 && node.op === 'ref') out.add(node.name);
  for (const v of Object.values(node)) if (v !== null && typeof v === 'object') refsOf(v, out);
  return out;
}

/** Steps an output depends on, in declaration order: { steps: [id], inputs: Set }. */
export function closureOf(policy, output) {
  const steps = stepMap(policy);
  const seen = new Set();
  const inputs = new Set();
  const names = new Set(inputSpecs(policy).map((i) => i.name));
  const visit = (id) => {
    if (seen.has(id) || !steps.has(id)) return;
    seen.add(id);
    for (const r of refsOf(steps.get(id).expr)) { if (steps.has(r)) visit(r); else if (names.has(r)) inputs.add(r); }
  };
  visit(policy.outputs?.[output]);
  return { steps: [...steps.keys()].filter((id) => seen.has(id)), inputs };
}

/** The first step on the goal's path whose own expression names `input`: the step that asks for it. */
export function askingStep(policy, goal, input) {
  const steps = stepMap(policy);
  const goals = goal ? [goal] : outputNames(policy);
  for (const g of goals) {
    for (const id of closureOf(policy, g).steps) if (refsOf(steps.get(id).expr).has(input)) return { id, source: steps.get(id).source };
  }
  return null;
}

// ---- consult -------------------------------------------------------------------------------------------------------------

function questionOf(policy, input, goal, pub, detail) {
  const label = labelOf(policy, input);
  const base = { input, label };
  // A question the owner wrote: the prompt and reason are theirs, and so is the citation, if they gave one. The public
  // answer carries exactly that. A step reached independently is never presented as their citation: it comes back as
  // `evidence` (the step the question's input was found in), for a reader to see as execution evidence, not authorship.
  if (pub.question?.input === input) {
    const clause = pub.question.clause ?? null;
    const reached = clause ? null : (detail?.question?.input === input ? detail.question.clause : null) ?? askingStep(policy, goal, input);
    return { ...base, authored: true, prompt: pub.question.prompt, reason: pub.question.reason, clause, evidence: reached ?? null };
  }
  if (detail?.question?.input === input) return { ...base, authored: false, prompt: detail.question.prompt, reason: detail.question.reason, clause: detail.question.clause ?? askingStep(policy, goal, input), evidence: null };
  const spec = inputSpecs(policy).find((i) => i.name === input);
  const d = describeInput(policy, spec);
  const vals = goal && pub.possibilities?.[goal];
  return {
    ...base, authored: false, prompt: `${spec.spec.prompt ?? label} (${d.hint})`,
    reason: `${goal ?? 'The answer'} cannot be decided until ${input} is known${Array.isArray(vals) && vals.length ? `; it can be ${vals.join(' or ')}` : ''}.`,
    clause: askingStep(policy, goal, input), evidence: null,
  };
}
/**
 * One consult as an owner reads it.
 *   { goal, outputs: [{ name, label, decided, value, display, step, source, basis, needs, options, open }], next, complete,
 *     completions, scope, missing, trace, unused }
 * `next` is the exact next question { input, label, prompt, reason, clause: { id, source } } or null. It follows the public
 * answer's nextQuestion, the same one a sealed case records. The detailed adapter, when present, adds the outcome
 * partitions (which values lead where); everything else comes from the public answer and the policy text.
 */
export function consultView(program, facts, goal, { detail = true, allOutputs = false } = {}) {
  const policy = program.book;
  const g = goal ?? (allOutputs ? null : defaultGoal(policy));
  const pub = consultPreparedTyped(program, facts, { goal: g ?? undefined, evidence: 'trace' });
  let det = null;
  if (detail && !pub.complete && typeof consultDetailedTyped === 'function') {
    try { det = consultDetailedTyped(program, facts, { goal: g ?? undefined, evidence: 'trace' }); } catch { det = null; }
  }
  const steps = stepMap(policy);
  const names = g ? [g] : outputNames(policy);
  const outputs = names.map((name) => {
    const decided = Object.hasOwn(pub.outputs, name);
    const step = decided ? pub.deciding?.[name] ?? null : null;
    const part = det?.possibilities?.[name];
    const values = pub.possibilities?.[name];
    return {
      name, label: labelOf(policy, name), decided,
      value: decided ? pub.outputs[name] : null,
      display: decided ? formatValue(pub.outputs[name], program.outputTypes[name]) : null,
      step, source: step ? steps.get(step)?.source ?? '' : null,
      basis: decided ? pub.evidence?.outputBasis?.[name] ?? null : null,
      needs: pub.needed?.[name] ?? null,
      options: part?.exhaustive
        ? part.outcomes.filter((o) => 'value' in o).map((o) => ({ value: o.value, display: formatValue(o.value, program.outputTypes[name]), step: o.deciding, count: o.count, when: o.when ?? null }))
        : Array.isArray(values) ? values.map((v) => ({ value: v, display: formatValue(v, program.outputTypes[name]), step: null, count: null, when: null })) : null,
      open: part && !part.exhaustive ? { reason: part.reason, unknown: part.unknown ?? [] } : null,
    };
  });
  const trace = pub.evidence?.trace ?? [];
  const used = new Set(trace.map((t) => t.id));
  const unused = [];
  for (const o of outputs) {
    if (!o.decided) continue;
    for (const id of closureOf(policy, o.name).steps) if (!used.has(id) && !unused.some((u) => u.id === id)) unused.push({ id, source: steps.get(id).source, output: o.name });
  }
  return {
    goal: g, outputs, complete: pub.complete, completions: pub.completions, scope: pub.scope,
    next: pub.nextQuestion ? questionOf(policy, pub.nextQuestion, g, pub, det) : null,
    missing: pub.missing, trace, unused,
  };
}

/** Full evaluation of every output for complete facts, with the trace (steps actually evaluated, with sources). */
export function recompute(program, facts) {
  const r = program.evaluate(facts, { trace: true });
  const policy = program.book;
  const steps = stepMap(policy);
  return {
    outputs: Object.keys(r.outputs).map((name) => ({
      name, label: labelOf(policy, name), value: r.outputs[name], display: formatValue(r.outputs[name], program.outputTypes[name]),
      step: r.deciding[name], source: steps.get(r.deciding[name])?.source ?? '',
    })),
    trace: r.trace,
  };
}
