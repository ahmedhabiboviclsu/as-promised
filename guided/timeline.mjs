// Airline policy changes over time: three evaluated views of the historical airline policy and one temporary
// precedence choice. Every outcome, count and trace here is computed by the shared catalog checker
// (catalog/src/core.mjs evaluate and enumerateFacts, catalog/src/historical.mjs explainAssignment and the registered
// `airline-broad` review, the same fixture /review?fixture=airline-broad opens). Nothing is written to a file and no
// text of a result is typed in: this module only builds books in memory and formats what the checker returned.
//
//   original   the ten original clauses R1..R10 with no adjudicated precedence and no catch-all (R8 only records that
//              fare terms are unchanged). Every complete fact set is counted: decided, conflicting, uncovered.
//   reviewed   the existing historical baseline: precedence between clauses, and R11 sends uncovered cases to a human.
//   amendment  the separate early R2 proposal (airline-broad): outcome changes with before, after, winner and citations,
//              and any protected case it reverses, reported apart.
//   dispute    one booking (LA-204) where R1 and R6 both apply. The owner may try each precedence; both are evaluated
//              here and the original stays untouched.
import { enumerateFacts, evaluate } from '../catalog/src/core.mjs';
import { airlineBaseline, explainAssignment, historicalReview } from '../catalog/src/historical.mjs';
import { BOOKINGS } from '../catalog/src/released-data.mjs';
import { compareIds, outcomeLabel } from './public.mjs';

export const TIMELINE_FORMAT = 'policy-timeline/1';
export const DISPUTE_BOOKING = 'LA-204';
export const CHOICES = ['R1', 'R6'];
export const STAGES = ['original', 'reviewed', 'amendment'];
export const AMENDMENT_FIXTURE = 'airline-broad';

const clone = (v) => structuredClone(v);
const sortCites = (list) => [...list].sort((a, b) => compareIds(a.id, b.id));

/** The ten original clauses: the reviewed baseline without R11 and without any override. */
export function originalBook() {
  const reviewed = airlineBaseline();
  return { ...reviewed, rules: reviewed.rules.filter((r) => r.id !== 'R11').map((r) => ({ ...clone(r), overrides: [] })) };
}

/** The original book with one temporary precedence: `winner` overrides the other of R1 and R6. In memory only. */
export function withPrecedence(book, winner) {
  if (!CHOICES.includes(winner)) throw new RangeError(`choice must be one of ${CHOICES.join(', ')}`);
  const loser = winner === 'R1' ? 'R6' : 'R1';
  return { ...book, rules: book.rules.map((r) => (r.id === winner ? { ...clone(r), overrides: [...r.overrides, loser] } : clone(r))) };
}

function tally(book) {
  const all = enumerateFacts(book);
  const counts = { total: all.length, decided: 0, conflict: 0, undecided: 0 };
  const conflicts = [];
  for (const facts of all) {
    const r = evaluate(book, facts);
    if (r.kind === 'conflict') { counts.conflict += 1; conflicts.push(facts); } else if (r.kind === 'undecided') counts.undecided += 1;
    else counts.decided += 1;
  }
  return { counts, conflicts };
}

const sameFacts = (a, b) => Object.keys(a).every((k) => a[k] === b[k]);

/** Outcome, citations in public id order, and the rule-by-rule trace for one complete fact set. */
export function resolve(book, facts) {
  const r = evaluate(book, facts);
  const values = { ...facts, ...r.derived };
  const matching = book.rules.filter((x) => Object.entries(x.when).every(([k, v]) => values[k] === v));
  const ids = new Set(matching.map((x) => x.id));
  const decidingIds = new Set(r.deciding.map((d) => d.id));
  const trace = [...matching].sort((a, b) => compareIds(a.id, b.id)).map((x) => {
    const overriddenBy = matching.filter((y) => y.id !== x.id && y.overrides.includes(x.id)).map((y) => y.id).sort(compareIds);
    const effect = 'decide' in x.then ? { decide: x.then.decide } : { set: { ...(x.then.set ?? x.then.derive) } };
    let role = 'matches';
    if (decidingIds.has(x.id)) role = r.kind === 'conflict' ? 'conflicts' : 'decides';
    else if (overriddenBy.length) role = 'overridden';
    else if ('set' in effect) role = 'derives';
    return { id: x.id, source: x.source, effect, overriddenBy, role };
  });
  return {
    kind: r.kind,
    outcome: r.outcome ?? null,
    label: r.outcome ? outcomeLabel(r.outcome) : r.kind === 'conflict' ? 'Conflict: two rules disagree' : 'No rule decides',
    citations: sortCites(r.deciding),
    derived: r.derived,
    trace,
    matched: ids.size,
  };
}

const clauses = (book) => book.rules.map((r) => ({ id: r.id, source: r.source, overrides: [...r.overrides], effect: 'decide' in r.then ? { decide: r.then.decide } : { set: { ...(r.then.set ?? r.then.derive) } } }));

function disputeFacts() {
  const booking = BOOKINGS.find((b) => b.id === DISPUTE_BOOKING);
  return { id: booking.id, route: booking.route, facts: clone(booking.facts) };
}

export function buildTimeline() {
  const original = originalBook();
  const reviewed = airlineBaseline();
  const review = historicalReview(AMENDMENT_FIXTURE);
  const amended = review.proposal.book;
  const booking = disputeFacts();

  const originalTally = tally(original);
  const reviewedTally = tally(reviewed);
  const amendedTally = tally(amended);
  const uncovered = enumerateFacts(original).filter((f) => evaluate(original, f).kind === 'undecided');
  const sentToReviewer = uncovered.filter((f) => evaluate(reviewed, f).outcome === 'escalate').length;
  const clause = (id) => { const r = original.rules.find((x) => x.id === id); return { id: r.id, source: r.source, decides: r.then.decide, when: { ...r.when } }; };

  const before = resolve(original, booking.facts);
  const options = Object.fromEntries(CHOICES.map((choice) => {
    const book = withPrecedence(original, choice);
    const t = tally(book);
    const after = resolve(book, booking.facts);
    return [choice, {
      choice,
      overrides: choice === 'R1' ? 'R6' : 'R1',
      after,
      counts: t.counts,
      // Cases other than the booking itself that still have two disagreeing rules.
      otherConflicts: t.conflicts.filter((f) => !sameFacts(f, booking.facts)).length,
    }];
  }));

  // Amendment: every outcome change, evaluated by the checker, with citations before and after.
  const changes = review.comparison.outcomeChanges.map((c) => {
    const b = explainAssignment(reviewed, c.facts);
    const a = explainAssignment(amended, c.facts);
    const afterCites = sortCites(a.deciding);
    return {
      facts: clone(c.facts),
      before: { outcome: c.from.outcome, label: outcomeLabel(c.from.outcome), citations: sortCites(b.deciding) },
      after: { outcome: c.to.outcome, label: outcomeLabel(c.to.outcome), citations: afterCites },
      winner: afterCites[0] ?? null,
      citations: [...afterCites, ...sortCites(b.deciding)],
    };
  });
  const known = [review.scenario.repair, review.scenario.protect];
  const reversals = review.comparison.reversedProtected.map((id) => {
    const p = review.comparison.protectedCases.find((c) => c.id === id);
    const facts = known.find((k) => k.id === id)?.facts ?? null;
    return { id, facts: clone(facts), expected: p.expected, outcome: p.outcome, kept: p.kept, wasKept: p.wasKept };
  });
  const r2 = amended.rules.find((r) => r.id === 'R2');

  return {
    format: TIMELINE_FORMAT,
    notice: 'Fictional airline. Every number is evaluated now by the shared checker. Nothing is edited and no approval by a person is recorded.',
    approvals: { recorded: false, approvedBy: null },
    booking,
    stages: {
      original: {
        id: 'original', title: 'Original: ten clauses, no precedence',
        summary: 'The first ten clauses had no adjudicated precedence. R8 recorded that fare terms are unchanged and decides nothing.',
        clauses: clauses(original), counts: originalTally.counts, uncovered: originalTally.counts.undecided, conflicting: originalTally.counts.conflict,
        booking: resolve(original, booking.facts),
      },
      reviewed: {
        id: 'reviewed', title: 'Reviewed: precedence and a human reviewer',
        summary: 'Review added overrides between clauses and R11, which refers any request without a specified refund to a human reviewer.',
        clauses: clauses(reviewed), counts: reviewedTally.counts, covered: reviewedTally.counts.decided, total: reviewedTally.counts.total,
        sentToReviewer, uncoveredBefore: uncovered.length,
        booking: resolve(reviewed, booking.facts),
      },
      amendment: {
        id: 'amendment', title: 'Early R2 amendment (proposal)',
        summary: 'A separate proposal, not active. It replaces R2 with a broader sentence.',
        fixture: AMENDMENT_FIXTURE,
        review: `#/review?fixture=${AMENDMENT_FIXTURE}`,
        clause: { id: 'R2', before: reviewed.rules.find((r) => r.id === 'R2').source, after: r2.source },
        counts: amendedTally.counts, changeCount: changes.length, changes,
        protectedReversals: reversals,
        repair: { id: review.comparison.repair.id, met: review.comparison.repair.met },
        booking: resolve(amended, booking.facts),
      },
    },
    dispute: {
      booking, clauses: { R1: clause('R1'), R6: clause('R6') },
      before, counts: originalTally.counts, options,
    },
  };
}
