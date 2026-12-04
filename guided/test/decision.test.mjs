// The complete decision, the nearest one-fact change, signed verdict links and the clause list.
// Every expectation here is the behavior brief's: LA-482 links to index 30 with fingerprint a304acdc…, and each
// nearest change is the one-fact change with the smallest public index whose outcome differs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildDesk } from '../desk.mjs';
import { createSource } from '../source.mjs';
import { decide } from '../../integration/runtime/decide.mjs';
import { replayLink } from '../../web/public/js/features/review-workbench/link.mjs';
import { handleReviewApi } from '../../web/features/review-api.mjs';
import { EXPECTED, REFS, ROOT, copyProject, emptyRoot } from './helpers.mjs';

const real = () => createSource({ root: ROOT, allowFallback: false }).get();

/** The verdict index of each booking's share link, and the index of its nearest one-fact change (the brief's numbering). */
const INDEX = { 'LA-204': [18, 0], 'LA-317': [0, 3], 'LA-482': [30, 6], 'LA-516': [72, 0], 'LA-629': [67, 49] };
/** The nearest one-fact change of each booking: field, from, to, and the outcome it gives. */
const NEAREST = {
  'LA-204': ['disruption', 'cancelled', 'none', 'no_refund'],
  'LA-317': ['cancelled_within_24h', false, true, 'full_refund'],
  'LA-482': ['fare', 'standard', 'basic', 'no_refund'],
  'LA-516': ['fare', 'award', 'basic', 'no_refund'],
  'LA-629': ['disruption', 'cancelled', 'none', 'escalate'],
};

/** What a fresh recipient's review desk would fetch: the archive payload from the review API. */
async function archiveFetch(id) {
  const out = handleReviewApi({ method: 'GET', path: `/api/review/archive/${id}` });
  if (out.status !== 200) throw Object.assign(new Error(out.body.error.message), { code: out.body.error.code });
  return out.body;
}

test('the decision is complete: kind, outcome, label, deciding winners, citations, ordered trace and counterfactual', async () => {
  const model = await real();
  for (const ref of REFS) {
    const d = buildDesk(model, ref);
    const { decision } = d;
    assert.deepEqual(Object.keys(decision), ['kind', 'outcome', 'label', 'explanation', 'deciding', 'winners', 'trace', 'counterfactual'], ref);
    assert.deepEqual([decision.kind, decision.outcome, decision.deciding], ['decision', EXPECTED[ref].outcome, EXPECTED[ref].deciding], ref);
    assert.deepEqual(decision.winners.map((w) => w.id), EXPECTED[ref].deciding, ref);
    assert.equal(decision.winners[0].source.length > 0, true);
    assert.equal(d.label, decision.label);
    assert.deepEqual(decision.trace, d.trace, 'the top-level trace is the decision trace');
    const cf = decision.counterfactual;
    const [field, from, to, outcome] = NEAREST[ref];
    assert.equal(cf.status, 'found', ref);
    assert.deepEqual(cf.change, { field, from, to }, `${ref} nearest change`);
    assert.equal(cf.outcome, outcome, `${ref} nearest outcome`);
    assert.equal(cf.index, INDEX[ref][1], `${ref} nearest index`);
    assert.equal(cf.share.status, 'available', ref);
  }
});

test('labels: the published top-level label is "Partial refund"; the explanation keeps "Unused part refunded"', async () => {
  const model = await real();
  const d = buildDesk(model, 'LA-629');
  assert.equal(d.label, 'Partial refund');
  assert.equal(d.decision.label, 'Partial refund');
  assert.match(d.decision.explanation, /^Unused part refunded:/);
  assert.equal(buildDesk(model, 'LA-482').explanation, null);
});

test('the nearest change is deterministic: every candidate with a different outcome has a larger public index', async () => {
  const model = await real();
  for (const ref of REFS) {
    const d = buildDesk(model, ref);
    const cf = d.decision.counterfactual;
    const scoped = d.facts;
    let best = null;
    for (const field of Object.keys(model.inputs)) {
      for (const value of model.inputs[field]) {
        if (value === scoped[field]) continue;
        const alt = { ...scoped, [field]: value };
        const r = model.evaluate('scoped', alt);
        const idx = Object.keys(model.inputs).reduce((at, f) => at * model.inputs[f].length + model.inputs[f].indexOf(alt[f]), 0);
        if (r.kind === d.kind && r.outcome === d.outcome) continue;
        if (best === null || idx < best) best = idx;
      }
    }
    assert.equal(cf.index, best, `${ref}: smallest differing index`);
  }
});

test('signed links: each booking has the verdict link of its index and fingerprint; LA-482 is the brief\'s', async () => {
  const model = await real();
  for (const ref of REFS) {
    const s = buildDesk(model, ref).share;
    assert.equal(s.status, 'available', ref);
    assert.equal(s.fixture, 'airline-active');
    assert.equal(s.index, INDEX[ref][0], ref);
    assert.match(s.link, new RegExp(`^/review#loom/airline-active/verdict/${INDEX[ref][0]}/[0-9a-f]{64}$`), ref);
  }
  assert.equal(buildDesk(model, 'LA-482').share.link, '/review#loom/airline-active/verdict/30/a304acdc5bbc3922cb232c17fc8e900112ecfbfa8ced9019ef0786fa68de094d');
});

test('a fresh recipient replays every link (selected and nearest alternative) to the same facts, outcome and winning rule', async () => {
  const model = await real();
  for (const ref of REFS) {
    const d = buildDesk(model, ref);
    const own = await replayLink(d.share.link, { fetchArchive: archiveFetch });
    assert.equal(own.ok, true, `${ref}: ${own.refusal?.message}`);
    assert.deepEqual(own.facts, d.facts, `${ref} facts`);
    assert.equal(own.explanation.outcome, d.outcome, `${ref} outcome`);
    assert.deepEqual(own.explanation.winning.map((w) => w.id), d.deciding, `${ref} winning rule`);
    assert.equal(own.index, INDEX[ref][0]);

    const alt = d.decision.counterfactual;
    const other = await replayLink(alt.share.link, { fetchArchive: archiveFetch });
    assert.equal(other.ok, true, `${ref} alternative: ${other.refusal?.message}`);
    assert.equal(other.explanation.outcome, alt.outcome, `${ref} alternative outcome`);
    assert.equal(other.facts[alt.change.field], alt.change.to, `${ref} alternative changes the fact`);
  }
  const r8 = await replayLink(buildDesk(model, 'LA-482').share.link, { fetchArchive: archiveFetch });
  assert.equal(r8.explanation.winning[0].source, 'For delays under three hours, unused standard tickets receive a full refund; all other tickets retain their fare terms.');
});

test('sharing is refused, with a reason, when there is no archived review or the live policy is not the archived one', async () => {
  const e = emptyRoot();
  try {
    const synthetic = await createSource({ root: e.root, helper: { decide } }).get();
    const s = buildDesk(synthetic, 'LA-482');
    assert.equal(s.share.status, 'refused');
    assert.match(s.share.reason, /Synthetic data/);
    assert.equal(s.decision.counterfactual.share.status, 'refused');
  } finally { e.cleanup(); }

  const p = copyProject();
  try {
    // Change one clause and its Markdown together, and reseal the book: a legitimate change, but not the archived policy.
    const B = await import('../../workspace/src/book.mjs');
    const json = join(p.root, 'catalog', 'rulebooks', 'airline-refunds.json');
    const md = join(p.root, 'catalog', 'policies', 'airline-refunds.md');
    const doc = JSON.parse(readFileSync(json, 'utf8'));
    const before = doc.sha256;
    const r1 = doc.book.rules.find((r) => r.id === 'R1');
    r1.source = 'Basic fares are non-refundable, except on a cancelled flight.';
    doc.sha256 = B.bookSha256(doc.book);
    writeFileSync(json, `${JSON.stringify(doc, null, 2)}\n`);
    const mdText = readFileSync(md, 'utf8').replace('R1. Basic fares are non-refundable.', `R1. ${r1.source}`);
    writeFileSync(md, mdText);
    assert.notEqual(doc.sha256, before);
    const changed = buildDesk(await createSource({ root: p.root, allowFallback: false }).get(), 'LA-317');
    assert.equal(changed.share.status, 'refused');
    assert.match(changed.share.reason, /no longer matches the archived review/);
    assert.equal(changed.decision.counterfactual.share.status, 'refused');
    assert.equal(changed.outcome, 'no_refund', 'the decision itself is still computed');
  } finally { p.cleanup(); }
});

test('all eleven live clauses, in public order, with the full text of R8', async () => {
  const d = buildDesk(await real(), 'LA-482');
  assert.deepEqual(d.clauses.map((c) => c.id), ['R1', 'R10', 'R11', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9']);
  const r8 = d.clauses.find((c) => c.id === 'R8');
  assert.equal(r8.source, 'For delays under three hours, unused standard tickets receive a full refund; all other tickets retain their fare terms.');
  assert.equal(r8.decides, 'full_refund');
  assert.deepEqual(r8.overrides, ['R11', 'R2']);
  assert.deepEqual(r8.when, { fare: 'standard', ticket_state: 'unused', disruption: 'delay_under_3h' });
  assert.equal(d.clauses.find((c) => c.id === 'R11').decides, 'escalate');
});
