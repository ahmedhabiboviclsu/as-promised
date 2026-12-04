// Historical edit reviews: the fixtures behind the four public edit reviews (shipping, airline-broad,
// airline-narrow, kiro-narrow) and the Kiro broad candidate. Pure: no file or network access.
//
// A baseline is the policy as it stood before the disputed case. A candidate is a proposal only. Nothing here
// records an approval by a person. Books keep the key order of the released catalog, because the SHA-256 of a
// book is taken over its compact JSON.
//
// Explanation of one assignment: the rules whose conditions hold (with their source text), the rules that decide
// (with their source text) and the derived facts. An assignment is an explanation-only change when its outcome
// stays the same and its explanation differs. "Misleading derived evidence" means a candidate still reports a
// derived fact for an assignment whose outcome the candidate changed.
import { checkPrecedents, digestBook, diffRules, enumerateFacts, evaluate, renderPolicyMarkdown, sealBook } from './core.mjs';
import { buildExhibit } from './exhibit.mjs';
import { CATALOG } from './definitions.mjs';

export const HISTORICAL_FORMAT = 'catalog-historical/1';
/** The four public edit reviews, in the order the review catalog lists them. */
export const HISTORICAL_IDS = Object.freeze(['shipping', 'airline-broad', 'airline-narrow', 'kiro-narrow']);
/** Amendment documents and exhibits exist for these two policies (each has a broad and a narrow candidate). */
export const HISTORICAL_AMENDMENT_SLUGS = Object.freeze(['airline-refunds', 'kiro-workspace-demo']);

const clone = (v) => structuredClone(v);
const rule = (id, source, when, then, overrides = []) => ({ id, source, when, then, overrides, status: 'approved' });
const decide = (outcome) => ({ decide: outcome });
const promise = (id, facts, expected) => ({ id, facts, expected });
const activeBook = (slug) => clone(CATALOG.find((d) => d.slug === slug).book);
const withRule = (book, replacement) => ({ ...book, rules: book.rules.map((r) => (r.id === replacement.id ? clone(replacement) : r)) });
const source = (book, title) => ({ book, source: renderPolicyMarkdown(book, { title }), sha256: digestBook(book) });

// ---------------------------------------------------------------- airline refunds
// The released R8 is the one currently installed. The historical baseline used a derivation instead, written with the
// public checker's effect key `set` (the native model serializes the same derivation as `derive`).
const AIRLINE_HISTORICAL_R8 = rule(
  'R8',
  'A delay of under three hours does not change the terms of your fare.',
  { disruption: 'delay_under_3h' },
  { set: { fare_terms: 'unchanged' } },
);
const AIRLINE_BROAD_R2 = rule('R2', 'Standard fares are refunded in full if the ticket is unused.', { fare: 'standard', ticket_state: 'unused' }, decide('full_refund'), ['R11']);

/** Released active airline book, minus its precedents, with the historical R8. */
export function airlineBaseline() {
  const { precedents: _released, ...book } = activeBook('airline-refunds');
  return withRule(book, AIRLINE_HISTORICAL_R8);
}

// Both candidates keep the released fix and preserve cases, in the released field order.
const airlinePrecedents = () => clone(activeBook('airline-refunds').precedents);

/** Broad: R2 refunds every unused standard ticket in full, whatever the disruption. R8 is kept. */
export function airlineBroad() {
  return { ...withRule(airlineBaseline(), AIRLINE_BROAD_R2), precedents: airlinePrecedents() };
}

/** Narrow: R8 becomes the released active clause. Nothing else changes. */
export function airlineNarrow() {
  const active = activeBook('airline-refunds').rules.find((r) => r.id === 'R8');
  return { ...withRule(airlineBaseline(), active), precedents: airlinePrecedents() };
}

// ---------------------------------------------------------------- Kiro workspace demo
const KIRO_K1_NARROW = rule('K1', 'The fictional project permits documentation edits.', { target: 'documentation' }, decide('allow'));
const KIRO_K2_BROAD = rule('K2', 'The proposed project rule permits edits to workspace settings.', { target: 'workspace_settings' }, decide('allow'));
const KIRO_FIX = promise('fix', { target: 'documentation' }, 'allow');

/** The released Kiro baseline: K1 denies documentation, K2 protects workspace settings, one preserve case. */
export function kiroBaseline() {
  return activeBook('kiro-workspace-demo');
}

/** Narrow: K1 permits documentation edits. K2 is unchanged. */
export function kiroNarrow() {
  const [preserve] = kiroBaseline().precedents;
  return { ...withRule(kiroBaseline(), KIRO_K1_NARROW), precedents: [clone(KIRO_FIX), preserve] };
}

/** Broad: narrow, and K2 also permits workspace-settings edits. This reverses the preserve case. */
export function kiroBroad() {
  return withRule(kiroNarrow(), KIRO_K2_BROAD);
}

// ---------------------------------------------------------------- shipping credit
const SHIPPING_FIX = promise('repair', { service: 'standard', arrival: 'late', zone: 'local' }, 'service_credit');

/** Baseline shipping-credit policy with its two promises. S2 overrides S1. */
export function shippingBaseline() {
  return {
    name: 'shipping-credit',
    inputs: { service: ['standard', 'priority'], arrival: ['on_time', 'late'], zone: ['local', 'remote'] },
    derived: {},
    rules: [
      rule('S1', 'A shipment earns no service credit unless a listed exception applies.', {}, decide('no_credit')),
      rule('S2', 'A late priority shipment earns a service credit in either zone.', { service: 'priority', arrival: 'late' }, decide('service_credit'), ['S1']),
    ],
    precedents: [
      promise('late-priority-remote', { service: 'priority', arrival: 'late', zone: 'remote' }, 'service_credit'),
      promise('on-time-standard-local', { service: 'standard', arrival: 'on_time', zone: 'local' }, 'no_credit'),
    ],
  };
}

/**
 * The proposed change, the clause named Exception, which overrides S1 for late local shipments. It saves the repair case.
 * The released v1 shipping candidate serialized Exception as id, source, when, then, status, overrides (status before
 * overrides, unlike S1 and S2). Historical version ids and receipt fingerprints sign that exact order, so it is kept.
 */
export function shippingCandidate() {
  const base = shippingBaseline();
  const { overrides, ...rest } = rule('Exception', 'Late local shipments earn a service credit.', { arrival: 'late', zone: 'local' }, decide('service_credit'), ['S1']);
  const exception = { ...rest, overrides };
  return { ...base, rules: [...base.rules, exception], precedents: [...base.precedents, clone(SHIPPING_FIX)] };
}

// ---------------------------------------------------------------- registry

const BOOKS = {
  'airline-baseline': airlineBaseline,
  'airline-broad': airlineBroad,
  'airline-narrow': airlineNarrow,
  'kiro-baseline': kiroBaseline,
  'kiro-narrow': kiroNarrow,
  'kiro-broad': kiroBroad,
  'shipping-baseline': shippingBaseline,
  'shipping-candidate': shippingCandidate,
};
export const HISTORICAL_BOOKS = Object.freeze(Object.keys(BOOKS));

/** A fresh historical book by name (see HISTORICAL_BOOKS). Throws RangeError for an unknown name. */
export function historicalBook(name) {
  if (!Object.hasOwn(BOOKS, name)) throw new RangeError(`no historical book ${JSON.stringify(name)}; known: ${HISTORICAL_BOOKS.join(', ')}`);
  return BOOKS[name]();
}

const SCENARIOS = {
  'airline-refunds': () => { const p = activeBook('airline-refunds').precedents; return { repair: p.find((c) => c.id === 'fix'), protect: p.find((c) => c.id === 'preserve') }; },
  'kiro-workspace-demo': () => { const [preserve] = kiroBaseline().precedents; return { repair: clone(KIRO_FIX), protect: preserve }; },
  'shipping-credit': () => ({ repair: clone(SHIPPING_FIX), protect: clone(shippingBaseline().precedents[1]) }),
};

const NOTICE = 'Historical fixture rebuilt from the released books. Fictional. No approval by a person is recorded.';

const REVIEWS = {
  shipping: {
    mode: 'repair',
    edition: 'shipping',
    title: 'Shipping credit: teach the late local exception',
    notice: 'Historical fixture. Fictional shipping policy. No approval by a person is recorded.',
    baseline: shippingBaseline,
    baselineTitle: undefined,
    candidate: shippingCandidate,
    candidateTitle: undefined,
    label: 'Late local shipments earn a service credit.',
    scenario: SCENARIOS['shipping-credit'],
  },
  'airline-broad': {
    mode: 'amendment',
    edition: 'airline-refunds',
    title: 'Airline refunds: unused standard fares',
    notice: NOTICE,
    baseline: airlineBaseline,
    baselineTitle: 'airline refunds',
    candidate: airlineBroad,
    candidateTitle: 'airline-refunds',
    label: 'Broad: every unused standard fare is refunded in full',
    scenario: SCENARIOS['airline-refunds'],
  },
  'airline-narrow': {
    mode: 'amendment',
    edition: 'airline-refunds',
    title: 'Airline refunds: unused standard fares',
    notice: NOTICE,
    baseline: airlineBaseline,
    baselineTitle: 'airline refunds',
    candidate: airlineNarrow,
    candidateTitle: 'airline-refunds',
    label: 'Narrow: an unused standard fare on a short delay is refunded in full',
    scenario: SCENARIOS['airline-refunds'],
  },
  'kiro-narrow': {
    mode: 'amendment',
    edition: 'kiro-workspace-demo',
    title: 'Kiro workspace setting: allow documentation edits',
    notice: 'Simulation note: a fictional project simulation, not a real workspace policy. No approval by a person is recorded.',
    baseline: kiroBaseline,
    baselineTitle: undefined,
    candidate: kiroNarrow,
    candidateTitle: undefined,
    label: 'Narrow: only documentation edits are allowed',
    scenario: SCENARIOS['kiro-workspace-demo'],
  },
};

// ---------------------------------------------------------------- comparison

/** Outcome, rules that hold, rules that decide and derived facts for one complete fact set. */
export function explainAssignment(book, facts) {
  const r = evaluate(book, facts);
  const values = { ...facts, ...r.derived };
  return {
    outcome: r.outcome ?? null,
    matching: book.rules.filter((x) => Object.entries(x.when).every(([k, v]) => values[k] === v)).map(({ id, source: s }) => ({ id, source: s })),
    deciding: r.deciding,
    derived: r.derived,
  };
}

const sameFacts = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Compare a candidate with its baseline over every assignment.
 * `scenario` = { repair, protect }. Protected cases are the baseline's precedents plus `protect`.
 * A protected case is reversed when the baseline upholds it and the candidate does not.
 */
export function compareHistorical(baseline, candidate, scenario) {
  if (JSON.stringify(baseline.inputs) !== JSON.stringify(candidate.inputs)) throw new RangeError('baseline and candidate must declare identical inputs');
  const protectedCases = [...(baseline.precedents ?? [])];
  if (scenario.protect && !protectedCases.some((c) => sameFacts(c.facts, scenario.protect.facts))) protectedCases.push(clone(scenario.protect));
  const before = checkPrecedents(protectedCases, baseline);
  const after = checkPrecedents(protectedCases, candidate);
  const reversedProtected = after.filter((c, i) => before[i].upheld && !c.upheld).map((c) => c.id);
  const repair = checkPrecedents([scenario.repair], candidate)[0];
  const rows = enumerateFacts(baseline).map((facts) => {
    const b = explainAssignment(baseline, facts);
    const c = explainAssignment(candidate, facts);
    const outcomeChanged = b.outcome !== c.outcome;
    return {
      facts, before: b, after: c, outcomeChanged,
      explanationOnly: !outcomeChanged && JSON.stringify(b) !== JSON.stringify(c),
      misleadingDerived: outcomeChanged && Object.keys(c.derived).length > 0,
    };
  });
  const outcomeChanges = rows.filter((r) => r.outcomeChanged).map((r) => ({ facts: r.facts, from: { outcome: r.before.outcome, deciding: r.before.deciding.map((d) => d.id) }, to: { outcome: r.after.outcome, deciding: r.after.deciding.map((d) => d.id) } }));
  const explanationOnly = rows.filter((r) => r.explanationOnly).map((r) => r.facts);
  const misleadingDerived = rows.filter((r) => r.misleadingDerived).map((r) => ({ facts: r.facts, outcome: r.after.outcome, derived: r.after.derived }));
  const candidateOwnPrecedents = checkPrecedents(candidate.precedents ?? [], candidate);
  return {
    total: rows.length,
    counts: {
      total: rows.length,
      outcomeChanges: outcomeChanges.length,
      explanationOnly: explanationOnly.length,
      reversedProtected: reversedProtected.length,
      misleadingDerived: misleadingDerived.length,
    },
    outcomeChanges,
    explanationOnly,
    misleadingDerived,
    rules: diffRules(baseline, candidate),
    repair: { id: repair.id, met: repair.upheld, outcome: repair.outcome, deciding: repair.deciding },
    protectedCases: after.map((c, i) => ({ id: c.id, expected: c.expected, outcome: c.outcome, kept: c.upheld, wasKept: before[i].upheld })),
    reversedProtected,
    candidateContradicts: candidateOwnPrecedents.filter((c) => !c.upheld).map((c) => c.id),
  };
}

/**
 * Adoption gate. A candidate is adoptable when it meets the disputed case and reverses no protected case.
 * Misleading derived evidence and self-contradicting saved precedents are flags: they do not block adoption
 * by themselves, but a reviewer must see them.
 */
export function assessAdoption(comparison) {
  const reasons = [];
  if (!comparison.repair.met) reasons.push(`disputed case ${comparison.repair.id} is not met`);
  for (const id of comparison.reversedProtected) reasons.push(`protected case ${id} is reversed`);
  const flags = [];
  if (comparison.misleadingDerived.length) flags.push(`misleading derived evidence: ${comparison.misleadingDerived.length} changed assignment(s) still report a derived fact`);
  if (comparison.candidateContradicts.length) flags.push(`candidate contradicts its own saved case(s): ${comparison.candidateContradicts.join(', ')}`);
  return { adoptable: reasons.length === 0, reasons, flags };
}

// ---------------------------------------------------------------- exports

/**
 * One public edit review in the shape the browser review catalog reads: baseline and proposal with their sources,
 * the scenario, the comparison and the adoption assessment. `id` is one of HISTORICAL_IDS.
 */
export function historicalReview(id) {
  if (!Object.hasOwn(REVIEWS, id)) throw new RangeError(`no historical review ${JSON.stringify(id)}; known: ${HISTORICAL_IDS.join(', ')}`);
  const d = REVIEWS[id];
  const baseline = d.baseline();
  const candidate = d.candidate();
  const scenario = d.scenario();
  const comparison = compareHistorical(baseline, candidate, scenario);
  return {
    format: HISTORICAL_FORMAT,
    kind: 'review',
    id,
    title: d.title,
    mode: d.mode,
    edition: d.edition,
    notice: d.notice,
    baseline: source(baseline, d.baselineTitle),
    proposal: { ...source(candidate, d.candidateTitle), label: d.label },
    scenario,
    comparison,
    adoption: assessAdoption(comparison),
  };
}

/** Every historical review, in HISTORICAL_IDS order. */
export const historicalReviews = () => HISTORICAL_IDS.map((id) => historicalReview(id));

const AMENDMENTS = {
  'airline-refunds': {
    slug: 'airline-refunds',
    title: 'Airline refunds: unused standard fares',
    prior: airlineBaseline,
    broad: { label: 'Broad: every unused standard fare is refunded in full', book: airlineBroad },
    scoped: { label: 'Narrow: an unused standard fare on a short delay is refunded in full', book: airlineNarrow },
    scenario: SCENARIOS['airline-refunds'],
  },
  'kiro-workspace-demo': {
    slug: 'kiro-workspace-demo',
    title: 'Kiro workspace setting: allow documentation edits',
    prior: kiroBaseline,
    broad: { label: 'Broad: documentation edits and workspace settings are allowed', book: kiroBroad },
    scoped: { label: 'Narrow: only documentation edits are allowed', book: kiroNarrow },
    scenario: SCENARIOS['kiro-workspace-demo'],
  },
};

function amendmentDef(slug) {
  if (!Object.hasOwn(AMENDMENTS, slug)) throw new RangeError(`no historical amendment ${JSON.stringify(slug)}; known: ${HISTORICAL_AMENDMENT_SLUGS.join(', ')}`);
  const d = AMENDMENTS[slug];
  const prior = d.prior();
  return { slug, title: d.title, prior, broad: { label: d.broad.label, book: d.broad.book() }, scoped: { label: d.scoped.label, book: d.scoped.book() }, scenario: d.scenario() };
}

/** Sealed prior, broad and scoped books and the scenario, in the released amendment layout. Never records an approval. */
export function historicalAmendment(slug) {
  const def = amendmentDef(slug);
  return {
    format: HISTORICAL_FORMAT,
    kind: 'amendment',
    slug,
    title: def.title,
    approvals: { recorded: false, approvedBy: null },
    prior: sealBook(def.prior),
    broad: { label: def.broad.label, ...sealBook(def.broad.book) },
    scoped: { label: def.scoped.label, ...sealBook(def.scoped.book) },
    scenario: def.scenario,
  };
}

/** Prior-versus-proposed exhibit (catalog-exhibit/1) for a historical amendment, built by the exhibit generator. */
export function historicalExhibit(slug, { notice = NOTICE } = {}) {
  return buildExhibit(amendmentDef(slug), { notice });
}
