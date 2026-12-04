// Owner form adapter: the labelled answers of a no-code form become a PAIR of general public policies (`loom-typed-1`, the
// dialect typed/public-runtime.mjs runs and typed/public-compile.mjs compiles) that declare exactly the same input fields,
// plus the review profile of the owner's named cases. Nothing here calculates: the amounts, the proportion and the rounding
// are the runtime's `scaleByRatio`, and the review and the receipt are typed/public-review.mjs (through typed/public-author.mjs).
// Pure and browser-safe (no node imports, no I/O). It is the same workspace shape `typed-author` writes and reads:
//   { title, description?, before, after, profile, facts }
//
// The rule the form describes (every name, wording and amount is the owner's; none is built in):
//   before   output = money x part / whole, rounded once                      (the current rule, cited with the current source text)
//   after    output = the full money amount where category is in the scope,    (the proposed rule, cited with the proposed source text)
//            otherwise the same proportion, still cited with the current text
// The category scope is one option or every option. Named cases are `changed` (the owner expects the proposed amount; the
// review checks it) or `protected` (an earlier promise: both policies must keep it). Expectations are always typed by the
// owner; nothing is defaulted from a calculation.
import { compilePublicTyped } from '../typed/public-runtime.mjs';
import { parseAmount, formatAmount, currencyExponent } from '../typed/public-author-core.mjs';
import { fail, isObj } from './policy-info.mjs';
import { ROUNDING_MODES, ROUNDING_RUNTIME } from './forms.mjs';

export const OWNER_FORM_FORMAT = 'loom-owner-form-1';
export const OWNER_KINDS = Object.freeze(['changed', 'protected']);
export const CURRENCIES = Object.freeze(['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'NZD', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'MXN', 'BRL', 'INR', 'CNY', 'JPY', 'KRW', 'SGD', 'HKD', 'AED', 'SAR', 'KWD', 'LYD', 'BHD', 'OMR', 'JOD', 'TND', 'ZAR']);
export const ROUNDING_CHOICES = ROUNDING_MODES;
// Each side of the paired rule picks one term. `proportion` is money x part / whole, rounded by the chosen mode and increment;
// `cap` is the money amount, up to the typed cap; `full` is the money amount; `fixed` is the typed amount whatever the money is.
export const TERMS = Object.freeze(['proportion', 'cap', 'full', 'fixed']);
export const TERM_TEXT = Object.freeze({ proportion: 'Proportion of the part over the whole', cap: 'Cap: the money amount, up to a cap', full: 'Full money amount', fixed: 'Fixed amount' });
// The increment is the smallest currency unit or a whole currency unit. It applies to the proportion, whatever the rounding mode.
export const INCREMENTS = Object.freeze(['minor', 'whole']);
// The money domain: `signed` (fresh authoring: amounts and expectations may be negative) or `nonnegative` (what an older
// artifact declares: its money input has min 0, and it is kept that way when it is reopened).
export const MONEY_DOMAINS = Object.freeze(['signed', 'nonnegative']);
const moneyIsSigned = (form) => form.moneyDomain !== 'nonnegative';
// Only a proportional side uses the part, the whole and their unit. Without one, the policies take the money and category only.
export function usesProportion(form) { return form.currentTerm === 'proportion' || form.proposedTerm === 'proportion'; }
// The part, the whole and the unit are declared by the policy when a side is proportional, or when an older artifact declared them
// (`keepQuantities`, set on reopen only). A new simple payment declares only the category and the money.
export function quantitiesDeclared(form) { return usesProportion(form) || form.keepQuantities === true; }
// Fixed step ids. They are structure, not wording: every sentence a person reads comes from the owner's own source text.
export const STEPS = Object.freeze({ proportion: 'Proportion', full: 'Full_amount', pick: 'Pick' });
const TERM_STEP = Object.freeze({ proportion: 'Proportion', cap: 'Cap', full: 'Full_amount', fixed: 'Fixed_amount' });
export const LIMITS = Object.freeze({ maxName: 100, maxText: 4000, maxOptions: 200, maxCases: 100, maxInt: 1_000_000_000 });

const NAME_OK = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const MARKS = /[\u0300-\u036f]/g;

// ---- the form -----------------------------------------------------------------------------------------------------

/** An empty form: every wording, name and amount is the owner's to write. */
export function blankOwnerForm() {
  return {
    format: OWNER_FORM_FORMAT,
    policyName: '', description: '', outputName: '', moneyName: '', currency: 'USD', rounding: 'half_up', increment: 'minor', moneyDomain: 'signed', keepQuantities: false,
    categoryName: '', options: [], partName: '', wholeName: '', unit: '',
    currentTerm: 'proportion', currentAmount: '', currentSource: '',
    proposedTerm: 'full', proposedAmount: '', proposedSource: '',
    scopeAll: true, scope: '',
    cases: [blankCase('changed'), blankCase('protected')],
  };
}
export function blankCase(kind) { return { kind, name: '', category: '', money: '', part: '', whole: '', expected: '' }; }

/** "Member, Visitor" or one per line -> ['Member', 'Visitor'] (trimmed, NFC, no blanks, no repeats, order kept). */
export function parseOptions(text) {
  const out = [];
  for (const raw of String(text ?? '').split(/[\r\n,;]+/)) {
    const v = raw.trim().normalize('NFC');
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

// A label ("Fee paid") -> an input or output name the runtime accepts ("Fee_paid"). Accents are dropped, anything else that a
// name cannot hold becomes "_", and a clash with another name gets a number.
export function identifierOf(label, taken = new Set(), fallback = 'field') {
  const text = String(label ?? '').trim().normalize('NFC');
  let id = NAME_OK.test(text) ? text : text.normalize('NFKD').replace(MARKS, '').replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  if (!id) id = fallback;
  if (!/^[A-Za-z_]/.test(id)) id = `${fallback}_${id}`;
  let unique = id, n = 2;
  while (taken.has(unique)) unique = `${id}_${n++}`;
  return unique;
}

const t = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim());
const nfc = (v) => t(v).normalize('NFC');

/**
 * Checks a form. -> [{ field, message }] where `field` names the control the message belongs to: 'policyName', 'options',
 * 'cases.0.expected', ... An empty list means the form can be built.
 */
export function ownerFormProblems(form) {
  const problems = [];
  const add = (field, message) => problems.push({ field, message });
  if (!isObj(form)) return [{ field: 'form', message: 'The form is missing.' }];
  const text = (field, label, max = LIMITS.maxName, required = true) => {
    const v = t(form[field]);
    if (required && !v) add(field, `Enter ${label}.`);
    else if (v.length > max) add(field, `${label[0].toUpperCase()}${label.slice(1)} is longer than ${max} characters.`);
    return v;
  };
  text('policyName', 'a name for the policy');
  text('outputName', 'a name for the result');
  text('moneyName', 'a name for the money amount');
  text('categoryName', 'a name for the category');
  if (quantitiesDeclared(form)) {
    text('partName', 'a name for the part (for example the unused amount)');
    text('wholeName', 'a name for the whole (for example the total amount)');
    text('unit', 'the unit of the part and the whole');
  }
  if (t(form.description).length > 4000) add('description', 'The description is longer than 4000 characters.');
  const cur = t(form.currency).toUpperCase();
  if (!/^[A-Z]{3}$/.test(cur)) add('currency', 'Choose a currency.');
  if (!ROUNDING_MODES.includes(form.rounding)) add('rounding', `Choose how to round: ${ROUNDING_MODES.join(', ')}.`);
  if (!INCREMENTS.includes(form.increment)) add('increment', 'Choose the smallest currency unit or a whole currency unit.');
  if (!MONEY_DOMAINS.includes(form.moneyDomain)) add('moneyDomain', `Choose whether amounts may be negative: ${MONEY_DOMAINS.join(', ')}.`);
  for (const side of ['current', 'proposed']) {
    const term = form[`${side}Term`];
    const sideName = side;
    if (!TERMS.includes(term)) { add(`${side}Term`, `Choose how the ${sideName} rule works: ${TERMS.join(', ')}.`); continue; }
    if (term !== 'cap' && term !== 'fixed') continue;
    const label = term === 'cap' ? 'the cap' : 'the fixed amount';
    const v = t(form[`${side}Amount`]);
    if (!v) add(`${side}Amount`, `Enter ${label} of the ${sideName} rule.`);
    else {
      const p = parseAmount(v, cur);
      if (p.error || p.minor < 0) add(`${side}Amount`, `${label[0].toUpperCase()}${label.slice(1)} of the ${sideName} rule: ${p.error ?? 'it cannot be negative'}.`);
    }
  }
  const options = Array.isArray(form.options) ? form.options.map(nfc).filter(Boolean) : [];
  if (new Set(options).size !== options.length) add('options', 'An option is listed twice.');
  if (options.length < 2) add('options', 'Name at least two options, so the rule can apply to some and not to others.');
  if (options.length > LIMITS.maxOptions) add('options', `At most ${LIMITS.maxOptions} options.`);
  if (options.some((o) => o.length > LIMITS.maxName)) add('options', `An option is longer than ${LIMITS.maxName} characters.`);
  const names = ['moneyName', 'categoryName', ...(quantitiesDeclared(form) ? ['partName', 'wholeName'] : []), 'outputName'].map((k) => [k, nfc(form[k]).toLowerCase()]);
  for (let i = 0; i < names.length; i++) for (let j = 0; j < i; j++) if (names[i][1] && names[i][1] === names[j][1]) add(names[i][0], 'Two names are the same; give each field its own name.');
  for (const [k, label] of [['currentSource', 'the current source text'], ['proposedSource', 'the proposed source text']]) {
    const v = t(form[k]);
    if (!v) add(k, `Enter ${label}: the sentence that will be cited.`);
    else if (v.length > LIMITS.maxText) add(k, `${label[0].toUpperCase()}${label.slice(1)} is longer than ${LIMITS.maxText} characters.`);
  }
  if (form.scopeAll !== true && !options.includes(nfc(form.scope))) add('scope', 'Choose the category the proposed rule applies to, or all of them.');

  const cases = Array.isArray(form.cases) ? form.cases : [];
  if (!cases.length) add('cases', 'Add at least one expectation: a changed case or a protected case.');
  if (cases.length > LIMITS.maxCases) add('cases', `At most ${LIMITS.maxCases} cases.`);
  const seen = new Set();
  cases.forEach((c, i) => {
    const p = `cases.${i}`;
    const who = `${c?.kind === 'protected' ? 'Protected' : 'Changed'} case ${cases.slice(0, i + 1).filter((x) => x?.kind === c?.kind).length}`;
    if (!isObj(c) || !OWNER_KINDS.includes(c.kind)) { add(p, `${who}: the kind must be changed or protected.`); return; }
    for (const q of readCase(form, c, { who, options, cur }).problems) add(`${p}.${q.field}`, q.message);
    const id = caseId(form, c);
    if (seen.has(id)) add(`${p}.name`, `${who}: another case is already named "${id}". Give each case its own name.`);
    seen.add(id);
    if (id.length > 200) add(`${p}.name`, `${who}: the name is longer than 200 characters.`);
  });  return problems;
}

const count = (s) => { const n = Number(s); return /^\d{1,10}$/.test(s) && n <= LIMITS.maxInt ? n : null; };

/**
 * The values of one case as the policies take them. -> { facts, expected, problems: [{ field, message }] } where `facts` is
 * { <category>: value, <money>: minor units, <part>: n, <whole>: n } and `expected` is minor units; both are null when a value
 * is missing or wrong. `expected: false` (a calculation with nothing to check) leaves the expectation out.
 */
export function readCase(form, c, { who = 'This case', options = null, cur = null, needExpected = true } = {}) {
  const problems = [];
  const add = (field, message) => problems.push({ field, message });
  const currency = cur ?? t(form.currency).toUpperCase();
  const opts = options ?? (Array.isArray(form.options) ? form.options.map(nfc) : []);
  const word = (k, fallback) => t(form[k]) || fallback;
  const signed = moneyIsSigned(form);
  const proportional = quantitiesDeclared(form);
  const category = nfc(c?.category);
  if (!opts.includes(category)) add('category', `${who}: choose a ${word('categoryName', 'category')} from the options.`);
  const money = parseAmount(t(c?.money), currency);
  if (!t(c?.money)) add('money', `${who}: enter ${word('moneyName', 'the amount')}.`);
  else if (money.error || (money.minor < 0 && !signed)) add('money', `${who}: ${money.error ?? 'the amount cannot be negative in this policy'}.`);
  let part = null, whole = null;
  if (proportional) {
    part = count(t(c?.part)); whole = count(t(c?.whole));
    if (!t(c?.part)) add('part', `${who}: enter ${word('partName', 'the part')}.`);
    else if (part === null) add('part', `${who}: ${word('partName', 'the part')} is a whole number of ${word('unit', 'units')}, 0 or more.`);
    if (!t(c?.whole)) add('whole', `${who}: enter ${word('wholeName', 'the whole')}.`);
    else if (whole === null || whole < 1) add('whole', `${who}: ${word('wholeName', 'the whole')} is a whole number of ${word('unit', 'units')}, 1 or more.`);
    else if (part !== null && part > whole) add('part', `${who}: ${word('partName', 'the part')} cannot be more than ${word('wholeName', 'the whole')}.`);
  }
  let expected = null;
  if (needExpected) {
    const e = parseAmount(t(c?.expected), currency);
    if (!t(c?.expected)) add('expected', `${who}: enter the expected ${word('outputName', 'result')}. It is never filled in for you.`);
    else if (e.error || (e.minor < 0 && !signed)) add('expected', `${who}: ${e.error ?? 'the expected amount cannot be negative in this policy'}.`);
    else expected = e.minor;
  }
  const ids = fieldIds(form);
  const facts = problems.some((p) => p.field !== 'expected')
    ? null
    : { [ids.category]: category, [ids.money]: money.minor, ...(proportional ? { [ids.part]: part, [ids.whole]: whole } : {}) };
  return { facts, expected, problems };
}
/** The name a case goes by: the one the owner typed, else the kind and the category ("Changed Member"). */
export function caseId(form, c) {
  const given = nfc(c?.name);
  if (given) return given;
  return `${c?.kind === 'protected' ? 'Protected' : 'Changed'} ${nfc(c?.category)}`.trim();
}

// ---- building -----------------------------------------------------------------------------------------------------

/**
 * The field names the policies use, derived from the labels. -> { category, money, part, whole, output } (names) and
 * `labels` (name -> the owner's wording, for fieldLabels).
 */
export function fieldIds(form) {
  const taken = new Set(Object.values(STEPS));
  const take = (label, fallback) => { const id = identifierOf(label, taken, fallback); taken.add(id); return id; };
  const category = take(form.categoryName, 'category'), money = take(form.moneyName, 'amount');
  const part = take(form.partName, 'part'), whole = take(form.wholeName, 'whole');
  const output = identifierOf(form.outputName, new Set(), 'result');
  return { category, money, part, whole, output };
}

const ref = (name) => ({ ref: name });
const eq = (name, value) => ({ op: 'eq', args: [ref(name), value] });

function inputsOf(form, ids, cur) {
  // Owner wording lives in the policy's fieldLabels, never in an input spec. A part or whole with a unit is measured: it is
  // the public quantity of that unit at scale 1 (one raw value is one unit), with the original bounds. The owner's name for
  // the measurement is both the unit and its dimension. Without a unit it is a whole-number count.
  const unit = nfc(form.unit);
  const measured = (min) => (unit ? { type: 'quantity', unit, dimension: unit, scale: 1, min } : { type: 'integer', min });
  return {
    [ids.category]: { type: 'enum', values: form.options.map(nfc) },
    [ids.money]: moneyIsSigned(form) ? { type: 'money', currency: cur } : { type: 'money', currency: cur, min: 0 },
    ...(quantitiesDeclared(form) ? { [ids.part]: measured(0), [ids.whole]: measured(1) } : {}),
  };
}

function caseOf(form, c, cur) {
  const r = readCase(form, c, { cur });
  return { id: caseId(form, c), facts: r.facts, expected: { [fieldIds(form).output]: r.expected } };
}

/** The increment in minor units: the smallest currency unit (1), or one whole unit of the currency (10 to the decimals). */
export function incrementOf(form, cur) { return form.increment === 'whole' ? 10 ** currencyExponent(cur) : 1; }

/** The owner's words for an increment, with the currency's real smallest unit (KWD 0.001, JPY 1). */
export function incrementLabel(currency, mode) {
  const cur = String(currency ?? '').toUpperCase();
  const d = currencyExponent(cur);
  const unit = d === 0 ? '1' : `0.${'0'.repeat(d - 1)}1`;
  return mode === 'whole' ? `Whole ${cur} (${cur} 1)` : `Smallest unit (${cur} ${unit})`;
}

// The step ids of the two sides. The current rule's id is its term's id; the proposed rule takes the same id family, with a
// suffix when both sides use the same term. The default pair (proportion, then full) keeps the ids it always had.
function termIds(form) {
  const current = TERM_STEP[form.currentTerm];
  const proposed = TERM_STEP[form.proposedTerm];
  return { current, proposed: proposed === current ? `${proposed}_proposed` : proposed };
}

// One side's term as a typed expression. A proportion is scaleByRatio with the mode, and the increment only when it is not the
// smallest unit (so the default pair keeps its exact policy). A cap is the money, at most the cap; a fixed amount is a literal.
function termExpr(kind, amount, ids, cur, inc, rounding) {
  if (kind === 'proportion') {
    const expr = { op: 'scaleByRatio', amount: ref(ids.money), numerator: ref(ids.part), denominator: ref(ids.whole), rounding };
    if (inc !== 1) expr.increment = inc;
    return expr;
  }
  if (kind === 'full') return ref(ids.money);
  const minor = parseAmount(amount, cur).minor;
  if (kind === 'cap') return { op: 'min', args: [ref(ids.money), { money: minor, currency: cur }] };
  return { money: minor, currency: cur };
}

// The words of one side's term, as the pick step cites them.
function termPhrase(form, side, cur) {
  const kind = form[`${side}Term`];
  if (kind === 'proportion') return `the proportion of ${nfc(form.partName)} over ${nfc(form.wholeName)}`;
  if (kind === 'full') return `the full ${nfc(form.moneyName)}`;
  const shown = `${formatAmount(parseAmount(t(form[`${side}Amount`]), cur).minor, cur)} ${cur}`;
  return kind === 'cap' ? `the ${nfc(form.moneyName)} up to ${shown}` : `the fixed amount ${shown}`;
}

/** The current and proposed steps of the paired rule, and the sentence the pick step cites for a scope. */
function termSteps(form, ids, cur) {
  const inc = incrementOf(form, cur);
  const rounding = ROUNDING_RUNTIME[form.rounding];
  const id = termIds(form);
  const currentStep = { id: id.current, source: t(form.currentSource), expr: termExpr(form.currentTerm, t(form.currentAmount), ids, cur, inc, rounding) };
  const proposedStep = { id: id.proposed, source: t(form.proposedSource), expr: termExpr(form.proposedTerm, t(form.proposedAmount), ids, cur, inc, rounding) };
  const pickSource = (scopeText) => `${nfc(form.outputName)} for ${scopeText} is ${termPhrase(form, 'proposed', cur)} (${proposedStep.id}); for every other case it is ${termPhrase(form, 'current', cur)} (${currentStep.id}).`;
  return { currentStep, proposedStep, pickSource };
}
/**
 * form -> { workspace, ids, cases } where workspace is { title, description?, before, after, profile, facts } exactly as
 * `typed-author` writes it. Throws CalcError BAD_FORM (detail.problems: [{ field, message }]) for a form that is not complete,
 * and compiles both policies with the public runtime, so a policy it returns is one the runtime accepts.
 */
export function buildOwnerWorkspace(form) {
  const problems = ownerFormProblems(form);
  if (problems.length) fail('BAD_FORM', `The form is not complete: ${problems.slice(0, 3).map((p) => p.message).join(' ')}${problems.length > 3 ? ` (and ${problems.length - 3} more)` : ''}`, { problems });
  const cur = t(form.currency).toUpperCase();
  const ids = fieldIds(form);
  const title = nfc(form.policyName);
  const inputs = inputsOf(form, ids, cur);
  const fieldLabels = { [ids.category]: nfc(form.categoryName), [ids.money]: nfc(form.moneyName), ...(quantitiesDeclared(form) ? { [ids.part]: nfc(form.partName), [ids.whole]: nfc(form.wholeName) } : {}), [ids.output]: nfc(form.outputName) };
  const cases = form.cases.map((c) => ({ kind: c.kind, ...caseOf(form, c, cur) }));
  const asCase = ({ id, facts, expected }) => ({ id, facts, expected });
  const { currentStep, proposedStep, pickSource } = termSteps(form, ids, cur);
  const scopeValues = form.scopeAll === true ? form.options.map(nfc) : [nfc(form.scope)];
  const when = scopeValues.length === 1 ? eq(ids.category, scopeValues[0]) : { op: 'or', args: scopeValues.map((v) => eq(ids.category, v)) };
  const scopeText = form.scopeAll === true ? `every ${nfc(form.categoryName)}` : `${nfc(form.categoryName)} ${scopeValues[0]}`;
  const base = { format: 'loom-typed-1', name: title, primaryGoal: ids.output, inputs, fieldLabels };
  const before = {
    ...base,
    steps: [currentStep],
    outputs: { [ids.output]: currentStep.id },
    precedents: cases.filter((c) => c.kind === 'protected').map(asCase),
  };
  const after = {
    ...base,
    steps: [
      currentStep,
      proposedStep,
      { id: STEPS.pick, source: pickSource(scopeText), expr: { op: 'choose', branches: [{ when, clause: proposedStep.id }], fallback: currentStep.id } },
    ],
    outputs: { [ids.output]: STEPS.pick },
    precedents: cases.map(asCase),
  };
  const sample = cases.find((c) => c.kind === 'changed') ?? cases[0];
  const workspace = {
    title,
    ...(t(form.description) ? { description: t(form.description) } : {}),
    before, after,
    profile: { mode: 'examples', cases: cases.map(asCase) },
    facts: { ...sample.facts },
  };
  for (const side of ['before', 'after']) {
    try { compilePublicTyped(workspace[side]); } catch (e) {
      if (e?.code) fail('BAD_FORM', `The form makes a ${side} policy the public runtime refuses: ${e.message}`, { code: e.code, side });
      throw e;
    }
  }
  return { workspace, ids, cases };
}

// ---- reading a workspace back into the form -------------------------------------------------------------------------

/**
 * The form that builds exactly this workspace, or null when the workspace is not one this adapter writes (another shape, or
 * edited by hand). The check is a rebuild: the answer is returned only when it reproduces the workspace member by member.
 */
export function formFromWorkspace(ws) {
  try {
    if (!isObj(ws) || !isObj(ws.before) || !isObj(ws.after) || !isObj(ws.profile)) return null;
    const { before, after } = ws;
    const names = Object.keys(before.inputs ?? {});
    // a simple payment declares the category and the money; a proportional one also declares the part and the whole
    if (names.length !== 2 && names.length !== 4) return null;
    const [category, money, part, whole] = names;
    const proportional = names.length === 4;
    const labelOf = (n) => before.fieldLabels?.[n] ?? n;
    const stepOf = (p, id) => p.steps?.find((s) => s.id === id);
    const output = Object.keys(before.outputs ?? {})[0];
    // the pick step names the proposed step (its clause) and the current step (its fallback); both are read by id
    const pick = after.steps?.find((s) => s.id === after.outputs?.[output]);
    const curStep = stepOf(before, before.outputs?.[output]), propStep = stepOf(after, pick?.expr?.branches?.[0]?.clause);
    if (!pick || !curStep || !propStep || pick.expr?.fallback !== curStep.id) return null;
    const prop = curStep, full = propStep;
    const options = before.inputs[category].values;
    const branch = pick.expr?.branches?.[0]?.when;
    const scopeAll = branch?.op === 'or';
    const scope = scopeAll ? '' : branch?.args?.[1];
    const protectedIds = new Set((before.precedents ?? []).map((p) => p.id));
    const cur = before.inputs[money].currency;
    // an older artifact declares min 0 on its money input; a fresh one declares no minimum. Anything else is not one of these.
    const moneyMin = before.inputs[money].min;
    const moneyDomain = moneyMin === 0 ? 'nonnegative' : moneyMin === undefined ? 'signed' : null;
    if (!moneyDomain) return null;
    // each side's term is read from its step: a proportion, a cap (min with a literal), a fixed literal, or the money itself
    const termOfStep = (s) => {
      const e = s.expr;
      if (e?.op === 'scaleByRatio') return { term: 'proportion', amount: '' };
      if (e?.op === 'min') return { term: 'cap', amount: formatAmount(e.args?.[1]?.money, cur) };
      if (e && e.money !== undefined) return { term: 'fixed', amount: formatAmount(e.money, cur) };
      return { term: 'full', amount: '' };
    };
    const current = termOfStep(prop), proposed = termOfStep(full);
    const scaled = [prop, full].find((s) => s.expr?.op === 'scaleByRatio')?.expr;
    // an unknown increment is left as it is: the rebuild below then refuses the workspace
    const increment = (scaled?.increment ?? 1) === 1 ? 'minor' : scaled.increment === 10 ** currencyExponent(cur) ? 'whole' : 'unknown';
    const form = {
      format: OWNER_FORM_FORMAT,
      policyName: ws.title, description: ws.description ?? '', outputName: labelOf(output), moneyName: labelOf(money), currency: cur,
      rounding: Object.keys(ROUNDING_RUNTIME).find((k) => ROUNDING_RUNTIME[k] === scaled?.rounding) ?? 'half_up',
      increment, moneyDomain, keepQuantities: proportional && current.term !== 'proportion' && proposed.term !== 'proportion',
      categoryName: labelOf(category), options: [...options], partName: proportional ? labelOf(part) : '', wholeName: proportional ? labelOf(whole) : '', unit: proportional ? (before.inputs[part].unit ?? '') : '',
      currentTerm: current.term, currentAmount: current.amount, currentSource: prop.source,
      proposedTerm: proposed.term, proposedAmount: proposed.amount, proposedSource: full.source,
      scopeAll, scope: scope ?? '',
      cases: (ws.profile.cases ?? []).map((c) => ({
        kind: protectedIds.has(c.id) ? 'protected' : 'changed',
        // a name the form would have made itself is left blank, so the form stays what the owner typed
        name: c.id,
        category: c.facts?.[category] ?? '', money: formatAmount(c.facts?.[money], cur), part: proportional ? String(c.facts?.[part]) : '', whole: proportional ? String(c.facts?.[whole]) : '',
        expected: formatAmount(c.expected?.[output], cur),
      })),
    };
    form.cases = form.cases.map((c) => ({ ...c, name: c.name === caseId(form, { ...c, name: '' }) ? '' : c.name }));
    const rebuilt = buildOwnerWorkspace(form).workspace;
    return JSON.stringify(rebuilt) === JSON.stringify(ws) ? form : null;
  } catch { return null; }
}

// ---- what the policies give --------------------------------------------------------------------------------------------

const displayMoney = (minor, cur) => `${formatAmount(minor, cur)} ${cur}`;

function evaluate(policy, facts, out, cur) {
  try {
    const r = compilePublicTyped(policy).evaluate(facts, { trace: true });
    const clause = r.deciding?.[out] ?? null;
    const step = r.trace?.find((x) => x.id === clause);
    return { ok: true, value: r.outputs[out], display: displayMoney(r.outputs[out], cur), clause, source: step?.source ?? '' };
  } catch (e) {
    return { ok: false, value: null, display: null, clause: null, source: '', error: `${e?.code ?? 'ERROR'}: ${e?.message ?? e}` };
  }
}

/** One calculation on both policies: { facts, before, after, changed }. The actual answers only: no expectation is attached. */
export function compareFacts(ws, facts) {
  const out = Object.keys(ws.before.outputs)[0];
  const cur = Object.values(ws.before.inputs).find((s) => s.type === 'money').currency;
  const before = evaluate(ws.before, facts, out, cur), after = evaluate(ws.after, facts, out, cur);
  return { facts, output: out, before, after, changed: before.ok && after.ok ? before.value !== after.value : null };
}

/** Answers typed into the form (category, money, part, whole) -> { problems } or the comparison of both policies. No expectation is read or implied. */
export function tryValues(form, ws, values) {
  const r = readCase(form, values, { needExpected: false, who: 'This calculation' });
  if (r.problems.length) return { problems: r.problems };
  return { problems: [], ...compareFacts(ws, r.facts) };
}
/**
 * The review of the workspace as an owner reads it, from the workspace and its review report only: one row per named case
 * with its kind, its facts, the owner's expectation, what each policy gives and the clause that decides it, and whether the
 * review keeps it. The verdict is the report's.
 */
export function describeOwnerWorkspace(ws, report = null) {
  const out = Object.keys(ws.before.outputs)[0];
  const cur = Object.values(ws.before.inputs).find((s) => s.type === 'money').currency;
  const protectedIds = new Set((ws.before.precedents ?? []).map((p) => p.id));
  const failures = (report?.failures ?? []).map((f) => ({ code: f.code, id: f.id ?? null, message: f.message }));
  const labels = ws.before.fieldLabels ?? {};
  const cases = ws.profile.cases.map((c) => {
    const expected = c.expected?.[out] ?? null;
    const row = compareFacts(ws, c.facts);
    const fails = failures.filter((f) => f.id === c.id);
    return {
      id: c.id, kind: protectedIds.has(c.id) ? 'protected' : 'changed', facts: c.facts, expected,
      expectedDisplay: expected === null ? null : displayMoney(expected, cur),
      before: row.before, after: row.after, changed: row.changed,
      passed: fails.length === 0 && row.after.ok && row.after.value === expected,
      failures: fails.map((f) => f.code),
    };
  });
  const verdict = report ? { passed: report.passed, total: report.total, changed: report.changed, unchanged: report.unchanged, failures } : null;
  return { title: ws.title, currency: cur, output: out, outputLabel: labels[out] ?? out, inputs: Object.keys(ws.before.inputs).map((n) => ({ name: n, label: labels[n] ?? n, type: ws.before.inputs[n].type })), cases, verdict };
}
