// The airline policy timeline: three evaluated views and the temporary R1/R6 precedence. Every expected number is
// recomputed here with the catalog checker directly, so a hard-coded page could not pass.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { compareBooks, enumerateFacts, evaluate } from '../../catalog/src/core.mjs';
import { airlineBaseline, historicalReview } from '../../catalog/src/historical.mjs';
import { createApp } from '../../web/server.mjs';
import { handleTimelineApi } from '../../web/features/policy-timeline-api.mjs';
import { buildTimeline, originalBook, withPrecedence } from '../timeline.mjs';
import { ROOT, outbound } from './helpers.mjs';

const servers = [];
after(async () => {
  for (const s of servers) await new Promise((ok) => { s.closeAllConnections?.(); s.close(ok); });
  assert.deepEqual(outbound.blocked, []);
});

const tally = (book) => {
  const t = { total: 0, decided: 0, conflict: 0, undecided: 0 };
  for (const f of enumerateFacts(book)) { t.total += 1; t[{ decided: 'decided', conflict: 'conflict', undecided: 'undecided' }[evaluate(book, f).kind]] += 1; }
  return t;
};

function snapshot(dirs) {
  const h = createHash('sha256');
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      if (name === 'node_modules' || name === '.runtime') continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p); else h.update(p).update(readFileSync(p));
    }
  };
  for (const d of dirs) walk(join(ROOT, d));
  return h.digest('hex');
}

test('original: 96 possible bookings, 54 conflicting and 6 uncovered, from the ten clauses with no precedence', () => {
  const t = buildTimeline();
  const o = originalBook();
  assert.deepEqual(o.rules.map((r) => r.id), ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9', 'R10']);
  assert.ok(o.rules.every((r) => r.overrides.length === 0));
  assert.deepEqual(t.stages.original.counts, { total: 96, decided: 36, conflict: 54, undecided: 6 });
  assert.deepEqual(t.stages.original.counts, tally(o));
  assert.equal(t.stages.original.conflicting, 54);
  assert.equal(t.stages.original.uncovered, 6);
  assert.equal(o.rules.find((r) => r.id === 'R8').source, 'A delay of under three hours does not change the terms of your fare.', 'R8 only records unchanged fare terms');
});

test('reviewed: the existing historical baseline covers 96/96 and R11 sends the six earlier uncovered cases to a reviewer', () => {
  const t = buildTimeline();
  const r = airlineBaseline();
  assert.deepEqual(t.stages.reviewed.counts, tally(r));
  assert.equal(t.stages.reviewed.covered, 96);
  assert.equal(t.stages.reviewed.sentToReviewer, 6);
  const uncovered = enumerateFacts(originalBook()).filter((f) => evaluate(originalBook(), f).kind === 'undecided');
  assert.equal(uncovered.length, 6);
  for (const f of uncovered) assert.equal(evaluate(r, f).outcome, 'escalate');
  const la = t.stages.reviewed.booking;
  assert.equal(la.outcome, 'full_refund');
  assert.deepEqual(la.citations.map((c) => c.id), ['R6']);
  assert.deepEqual(la.trace.map((x) => [x.id, x.role]), [['R1', 'overridden'], ['R11', 'overridden'], ['R6', 'decides']]);
});

test('LA-204 under the original: R1 and R6 conflict with their exact source; each temporary precedence is evaluated', () => {
  const t = buildTimeline();
  const d = t.dispute;
  assert.equal(d.booking.id, 'LA-204');
  assert.deepEqual(d.booking.facts, { fare: 'basic', disruption: 'cancelled', cancelled_within_24h: false, ticket_state: 'unused' });
  assert.equal(d.clauses.R1.source, 'Basic fares are non-refundable.');
  assert.equal(d.clauses.R6.source, 'If we cancel your flight, you get a full refund on any fare.');
  assert.equal(d.before.kind, 'conflict');
  assert.deepEqual(d.before.citations.map((c) => c.id), ['R1', 'R6']);
  assert.equal(d.options.R1.after.outcome, 'no_refund');
  assert.equal(d.options.R6.after.outcome, 'full_refund');
  assert.deepEqual(d.options.R1.after.trace.map((x) => [x.id, x.role, x.overriddenBy]), [['R1', 'decides', []], ['R6', 'overridden', ['R1']]]);
  assert.deepEqual(d.options.R6.after.trace.map((x) => [x.id, x.role, x.overriddenBy]), [['R1', 'overridden', ['R6']], ['R6', 'decides', []]]);
  for (const choice of ['R1', 'R6']) {
    const book = withPrecedence(originalBook(), choice);
    assert.deepEqual(d.options[choice].counts, tally(book));
    assert.equal(d.options[choice].otherConflicts, 52, `${choice}: 52 other cases still conflict`);
    const still = enumerateFacts(book).filter((f) => evaluate(book, f).kind === 'conflict');
    assert.equal(still.length, 52);
    assert.ok(!still.some((f) => Object.keys(d.booking.facts).every((k) => f[k] === d.booking.facts[k])), 'the booking itself is resolved');
  }
});

test('trying a precedence never changes the original book or any file', () => {
  const before = JSON.stringify(originalBook());
  const files = snapshot(['catalog', 'guided', 'web/features', 'web/public']);
  buildTimeline();
  withPrecedence(originalBook(), 'R1');
  withPrecedence(originalBook(), 'R6');
  assert.equal(JSON.stringify(originalBook()), before);
  assert.deepEqual(buildTimeline().stages.original.counts, { total: 96, decided: 36, conflict: 54, undecided: 6 });
  assert.equal(snapshot(['catalog', 'guided', 'web/features', 'web/public']), files, 'no repository file changed');
  assert.throws(() => withPrecedence(originalBook(), 'R2'), RangeError);
});

test('early R2 amendment: two decisions move travel_credit to full_refund, evaluated from the airline-broad fixture', () => {
  const t = buildTimeline();
  const a = t.stages.amendment;
  const review = historicalReview('airline-broad');
  assert.equal(a.clause.after, 'Standard fares are refunded in full if the ticket is unused.');
  assert.equal(a.clause.before, 'Standard fares are refunded as travel credit if the ticket is unused.');
  assert.equal(a.changeCount, 2);
  const independent = compareBooks(airlineBaseline(), review.proposal.book);
  assert.equal(independent.outcomeChanges, 2);
  assert.deepEqual(a.changes.map((c) => c.facts), independent.rows.filter((r) => r.outcomeChanged).map((r) => r.facts));
  const moved = a.changes.map((c) => ({ ...c.facts }));
  assert.deepEqual(moved, [
    { fare: 'standard', disruption: 'none', cancelled_within_24h: false, ticket_state: 'unused' },
    { fare: 'standard', disruption: 'delay_under_3h', cancelled_within_24h: false, ticket_state: 'unused' },
  ]);
  for (const c of a.changes) {
    assert.equal(c.before.outcome, 'travel_credit');
    assert.equal(c.after.outcome, 'full_refund');
    assert.equal(c.winner.id, 'R2');
    assert.equal(c.winner.source, 'Standard fares are refunded in full if the ticket is unused.');
    assert.deepEqual(c.citations.map((x) => x.source), ['Standard fares are refunded in full if the ticket is unused.', 'Standard fares are refunded as travel credit if the ticket is unused.']);
    assert.equal(evaluate(airlineBaseline(), c.facts).outcome, 'travel_credit');
    assert.equal(evaluate(review.proposal.book, c.facts).outcome, 'full_refund');
  }
  assert.deepEqual(a.counts, tally(review.proposal.book));
  assert.deepEqual(a.protectedReversals.map((r) => [r.id, r.expected, r.outcome]), [['preserve', 'travel_credit', 'full_refund']]);
  assert.deepEqual(a.protectedReversals[0].facts, { fare: 'standard', ticket_state: 'unused', cancelled_within_24h: false, disruption: 'none' });
  assert.equal(a.review, '#/review?fixture=airline-broad');
});

test('the early amendment and active R8 are not replaced: the released airline book keeps its R8', () => {
  const live = JSON.parse(readFileSync(join(ROOT, 'catalog', 'rulebooks', 'airline-refunds.json'), 'utf8')).book;
  assert.equal(live.rules.find((r) => r.id === 'R8').source, 'For delays under three hours, unused standard tickets receive a full refund; all other tickets retain their fare terms.');
  assert.equal(live.rules.find((r) => r.id === 'R2').source, 'Standard fares are refunded as travel credit if the ticket is unused.');
});

test('the API is mounted by the shared server, read-only, and refuses other methods', async () => {
  const app = createApp({ allowedHosts: ['127.0.0.1', 'localhost'] });
  await new Promise((ok) => app.listen(0, '127.0.0.1', ok));
  servers.push(app);
  const base = `http://127.0.0.1:${app.address().port}`;
  const res = await fetch(`${base}/api/policy-timeline/view`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.format, 'policy-timeline/1');
  assert.deepEqual(body.approvals, { recorded: false, approvedBy: null });
  assert.equal(body.stages.original.counts.conflict, 54);
  assert.equal((await fetch(`${base}/api/policy-timeline/view`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 405);
  assert.equal((await fetch(`${base}/api/policy-timeline/other`)).status, 404);
  assert.equal(handleTimelineApi({ method: 'DELETE', path: '/api/policy-timeline/view' }).status, 405);
  // The independent guided public contract is untouched.
  const chat = await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ booking: 'LA-317', message: 'why?' }) });
  assert.equal(chat.status, 200);
  assert.deepEqual(Object.keys(await chat.json()), ['booking', 'decision', 'outcome', 'label', 'mode', 'note']);
});
