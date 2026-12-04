// Public vocabulary shared by the desk view, the chat answer and the browser contract.
//
//   Ids and trace rows are in plain lexicographic order (R1, R10, R11, R2 ... R9), the order the public CLI
//   `as-promised decide` prints. There is no numeric collation: R11 comes before R6.
//   Labels are the published names of a decision. Explanatory wording is kept apart in `explanation`.
//   The public index of facts is the zero-based Cartesian position used by /review#loom/... share links:
//   inputs in declaration order, the last input varying fastest.

const COLLATOR = new Intl.Collator('en');

/** The same order as bin/public-common.mjs compareIds. */
export const compareIds = (a, b) => COLLATOR.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
export const sortIds = (ids) => [...(ids ?? [])].sort(compareIds);

/** Published top-level labels. */
export const OUTCOME_LABELS = {
  full_refund: 'Full refund',
  no_refund: 'No refund',
  partial_refund: 'Partial refund',
  points_returned: 'Points returned',
  travel_credit: 'Travel credit',
  escalate: 'Refer to a human reviewer',
};

/** Explanatory wording for a published label. Shown next to the label, never in place of it. */
const OUTCOME_EXPLANATIONS = {
  partial_refund: 'Unused part refunded: the part of the ticket that was not used is refunded.',
};

export function outcomeLabel(outcome) {
  if (outcome == null) return 'No single decision';
  if (OUTCOME_LABELS[outcome]) return OUTCOME_LABELS[outcome];
  const words = String(outcome).replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export const outcomeExplanation = (outcome) => OUTCOME_EXPLANATIONS[outcome] ?? null;

/** Trace rows in public order, each exactly {id, source, matched, effect, overriddenBy}, overriddenBy sorted. */
export function publicTrace(rows) {
  return [...rows]
    .sort((a, b) => compareIds(a.id, b.id))
    .map((r) => ({ id: r.id, source: r.source, matched: { ...r.matched }, effect: { ...r.effect }, overriddenBy: sortIds(r.overriddenBy) }));
}

/** Every clause of a book, in public order, with its full source sentence. */
export function clausesOf(book) {
  return [...book.rules]
    .sort((a, b) => compareIds(a.id, b.id))
    .map((r) => ({
      id: r.id,
      status: r.status,
      source: r.source,
      when: { ...(r.when ?? {}) },
      decides: typeof r.then?.decide === 'string' ? r.then.decide : null,
      sets: r.then?.set ?? r.then?.derive ?? null,
      overrides: sortIds(r.overrides),
    }));
}

/** Zero-based public index of complete facts under `inputs` (declaration order, last input fastest), or null. */
export function publicIndex(inputs, facts) {
  let at = 0;
  for (const [name, domain] of Object.entries(inputs)) {
    const i = domain.indexOf(facts?.[name]);
    if (i < 0) return null;
    at = at * domain.length + i;
  }
  return at;
}
