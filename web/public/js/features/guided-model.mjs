// Pure helpers for the guided desk panel and command finder. No DOM, no network, no policy logic:
// they only format what /api/guided/* returned and rank finder destinations.

export const MAX_MESSAGE_CHARS = 1000;

const DECISION_LABELS = {
  full_refund: 'Full refund',
  no_refund: 'No refund',
  travel_credit: 'Travel credit',
  points_returned: 'Points returned',
  partial_refund: 'Partial refund',
  unused_part_refunded: 'Partial refund',
  escalate: 'Refer to a human reviewer',
};

export function decisionLabel(decision) {
  if (decision == null) return 'No single decision';
  return DECISION_LABELS[decision] ?? String(decision).replaceAll('_', ' ');
}

/** Explanatory wording kept next to the published label (the label itself is never replaced by it). */
const DECISION_EXPLANATIONS = {
  partial_refund: 'Unused part refunded: the part of the ticket that was not used is refunded.',
  unused_part_refunded: 'Unused part refunded: the part of the ticket that was not used is refunded.',
};
export const decisionExplanation = (decision) => DECISION_EXPLANATIONS[decision] ?? null;


const STATUS = {
  kept: { label: 'Kept', tone: 'good', text: 'Same as the owner-approved expectation.' },
  fixed: { label: 'Fixed', tone: 'good', text: 'Now matches the owner-approved expectation.' },
  unfixed: { label: 'Needs repair', tone: 'warn', text: 'Does not yet match the owner-approved expectation.' },
  reversed: { label: 'Reversed', tone: 'bad', text: 'Differs from the owner-approved expectation.' },
  conflict: { label: 'Conflict', tone: 'bad', text: 'Two rules disagree, so there is no single decision.' },
  undecided: { label: 'Undecided', tone: 'warn', text: 'No rule gives a decision.' },
};
export const statusInfo = (s) => STATUS[s] ?? { label: String(s), tone: 'warn', text: '' };

const FACT_LABELS = { fare: 'Fare', disruption: 'Flight', usage: 'Ticket', ticket_state: 'Ticket', window: 'Window', cancelled_within_24h: 'Cancelled within 24 hours' };
const VALUE_LABELS = { outside_24h: 'outside the 24-hour window', delay_under_3h: 'delayed under 3 hours', delay_3h_plus: 'delayed 3 hours or more', on_time: 'on time', none: 'on time (no disruption)', partly_used: 'partly used', no_show: 'no-show' };
const valueText = (v) => (typeof v === 'boolean' ? (v ? 'yes' : 'no') : VALUE_LABELS[v] ?? String(v).replaceAll('_', ' '));
export function factRows(facts) {
  return Object.entries(facts).map(([k, v]) => ({ label: FACT_LABELS[k] ?? k, value: valueText(v) }));
}

export function ruleWhen(when) {
  const parts = Object.entries(when ?? {}).map(([k, v]) => `${(FACT_LABELS[k] ?? k).toLowerCase()} is ${valueText(v)}`);
  return parts.length ? parts.join(' and ') : 'always';
}

export function effectLabel(effect) {
  return ({ applies: 'Applies', overridden: 'Matches, overridden', 'no match': 'Does not match', inactive: 'Inactive' })[effect] ?? effect;
}

/** Returns an error sentence, or null when the chat text is acceptable. */
export function messageProblem(text) {
  const t = String(text ?? '');
  if (t.trim().length === 0) return 'Type a question first.';
  if (t.length > MAX_MESSAGE_CHARS) return `Shorten the question by ${t.length - MAX_MESSAGE_CHARS} characters (limit ${MAX_MESSAGE_CHARS}).`;
  return null;
}

/** Booking id from "#/guided?booking=LA-204" when it is one of `ids`, else null. */
export function bookingFromHash(hash, ids) {
  const q = new URLSearchParams(String(hash).split('?')[1] ?? '');
  const id = q.get('booking');
  return id && ids.includes(id) ? id : null;
}

/** Finder ranking: every query word must appear in title, keywords or group. Earlier and title matches rank higher. */
export function filterDestinations(destinations, query) {
  const words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...destinations];
  const scored = [];
  destinations.forEach((d, index) => {
    const title = d.title.toLowerCase();
    const rest = `${d.group ?? ''} ${(d.keywords ?? []).join(' ')} ${d.description ?? ''}`.toLowerCase();
    let score = 0;
    // An exact phrase is the strongest signal: the whole query in the title, or equal to one of the entry's own key phrases.
    const phrase = words.join(' ');
    if (words.length > 1) {
      if (title.includes(phrase)) score += 10;
      else if ((d.keywords ?? []).some((k) => String(k).toLowerCase() === phrase)) score += 8;
    }
    for (const w of words) {
      const t = title.indexOf(w);
      if (t === 0) score += 4;
      else if (t > 0) score += title[t - 1] === ' ' ? 3 : 2;
      else if (rest.includes(w)) score += 1;
      else return;
    }
    scored.push({ d, score, index });
  });
  return scored.sort((a, b) => b.score - a.score || a.index - b.index).map((s) => s.d);
}

/** What a rule does, in words. effect is a trace row's effect: {decide} or {set}. */
export function effectText(effect) {
  if (effect && typeof effect === 'object' && 'decide' in effect) return decisionLabel(effect.decide).toLowerCase();
  const set = Object.entries(effect?.set ?? {}).map(([k, v]) => `${k} = ${v}`).join(', ');
  return set ? `sets ${set}` : 'no effect';
}

/** One word for a trace row: the rule that decides, a rule that was overridden, or a rule that matched and only sets a fact. */
export function traceVerdict(row, deciding) {
  if (deciding.includes(row.id)) return 'Decides';
  if (row.overriddenBy.length) return `Overridden by ${row.overriddenBy.join(', ')}`;
  return 'Matches';
}

/** Display text for the public chat mode. The failure kind of a model is kept out of this text on purpose. */
export const CHAT_MODE_TEXT = {
  form: 'Answered by the built-in form. No language model chose this answer.',
  live: 'A language model chose the kind of answer. The decision still comes from the policy.',
};
export const CHAT_DEGRADED_TEXT = 'A language model was configured but did not give a usable reply, so the form answered.';
