// Historical edit reviews: exact fixture wording, structural differences, computed comparisons and the adoption gate.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  HISTORICAL_BOOKS, HISTORICAL_FORMAT, HISTORICAL_IDS, assessAdoption, airlineBaseline, airlineBroad, airlineNarrow, compareHistorical,
  explainAssignment, historicalAmendment, historicalBook, historicalExhibit, historicalReview, historicalReviews, kiroBaseline, kiroBroad,
  kiroNarrow, shippingBaseline, shippingCandidate,
} from '../src/historical.mjs';
import { CATALOG_DIR, checkCatalog, diffRules, digestBook, enumerateFacts, evaluate, loadCatalog, parsePolicyMarkdown, renderExhibitHtml, renderPolicyMarkdown, verifyEntry } from '../src/index.mjs';

const cat = loadCatalog();
const released = (slug) => cat.policies.find((p) => p.slug === slug).entry.book;
const rule = (book, id) => book.rules.find((r) => r.id === id);
const reviews = Object.fromEntries(historicalReviews().map((r) => [r.id, r]));

const AIRLINE_CLAUSES = [
  'Basic fares are non-refundable.',
  'Standard fares are refunded as travel credit if the ticket is unused.',
  'Flex fares are refunded in full if the ticket is unused.',
  'Award tickets have their points returned if the ticket is unused.',
  'Any booking cancelled within 24 hours of purchase is refunded in full.',
  'If we cancel your flight, you get a full refund on any fare.',
  'If your flight is delayed three hours or more and you choose not to travel, you get a full refund.',
  'A delay of under three hours does not change the terms of your fare.',
  'If we cancel a flight on a partly used ticket, we refund the unused part.',
  'Customers who do not show up for their flight forfeit the fare.',
  'Refer any request without a specified refund to a human reviewer.',
];

describe('the four public edit reviews and the registry', () => {
  test('the reviews are the four public edit reviews, in order, in the historical format', () => {
    assert.deepEqual(historicalReviews().map((r) => r.id), [...HISTORICAL_IDS]);
    assert.deepEqual(HISTORICAL_IDS, ['shipping', 'airline-broad', 'airline-narrow', 'kiro-narrow']);
    for (const r of historicalReviews()) assert.equal(r.format, HISTORICAL_FORMAT);
  });

  test('unknown names are refused with RangeError', () => {
    assert.throws(() => historicalReview('airline-other'), RangeError);
    assert.throws(() => historicalBook('__proto__'), RangeError);
    assert.throws(() => historicalAmendment('shipping-credit'), RangeError);
    assert.throws(() => historicalExhibit('shipping-credit'), RangeError);
    assert.deepEqual(HISTORICAL_BOOKS.length, 8);
  });

  test('every book is a fresh copy: changing one result does not change the next call', () => {
    const a = airlineBroad();
    a.rules[0].source = 'changed';
    assert.notEqual(airlineBroad().rules[0].source, 'changed');
  });
});

describe('airline baseline', () => {
  const base = airlineBaseline();

  test('it is the released active book without precedents, except R8 is the historical derivation in the public key `set`', () => {
    assert.deepEqual(Object.keys(base), ['name', 'inputs', 'derived', 'rules']);
    const active = released('airline-refunds');
    assert.deepEqual(base.inputs, active.inputs);
    assert.deepEqual(base.derived, active.derived);
    assert.deepEqual(base.rules.filter((r) => r.id !== 'R8'), active.rules.filter((r) => r.id !== 'R8'));
    assert.deepEqual(rule(base, 'R8'), {
      id: 'R8',
      source: 'A delay of under three hours does not change the terms of your fare.',
      when: { disruption: 'delay_under_3h' },
      then: { set: { fare_terms: 'unchanged' } },
      overrides: [],
      status: 'approved',
    });
  });

  test('its source is "# airline refunds", one blank line between clauses, one final newline', () => {
    const md = reviews['airline-narrow'].baseline.source;
    assert.equal(md, `# airline refunds\n\n${AIRLINE_CLAUSES.map((c, i) => `R${i + 1}. ${c}`).join('\n\n')}\n`);
    assert.ok(!md.includes('\n\n\n') && md.endsWith('\n') && !md.endsWith('\n\n'));
  });
});

describe('airline broad: R2 only, retains the old R8', () => {
  const broad = airlineBroad();
  const cmp = reviews['airline-broad'].comparison;

  test('only R2 differs from the baseline, with the exact clause and the released overrides', () => {
    const d = diffRules(airlineBaseline(), broad);
    assert.deepEqual(d, { added: [], removed: [], changed: ['R2'] });
    assert.deepEqual(rule(broad, 'R2'), {
      id: 'R2',
      source: 'Standard fares are refunded in full if the ticket is unused.',
      when: { fare: 'standard', ticket_state: 'unused' },
      then: { decide: 'full_refund' },
      overrides: ['R11'],
      status: 'approved',
    });
    assert.deepEqual(rule(broad, 'R8'), rule(airlineBaseline(), 'R8'));
  });

  test('it saves the fix and preserve cases in released field order', () => {
    assert.deepEqual(broad.precedents.map((c) => c.id), ['fix', 'preserve']);
    assert.deepEqual(Object.keys(broad.precedents[0].facts), ['fare', 'ticket_state', 'cancelled_within_24h', 'disruption']);
    assert.deepEqual(broad.precedents, released('airline-refunds').precedents);
  });

  test('2 of 96 outcomes change, 6 are explanation-only, and the protected preserve case is reversed', () => {
    assert.deepEqual(cmp.counts, { total: 96, outcomeChanges: 2, explanationOnly: 6, reversedProtected: 1, misleadingDerived: 1 });
    assert.deepEqual(cmp.reversedProtected, ['preserve']);
    assert.deepEqual(cmp.outcomeChanges.map((c) => [c.facts.disruption, c.from.outcome, c.to.outcome]), [['none', 'travel_credit', 'full_refund'], ['delay_under_3h', 'travel_credit', 'full_refund']]);
    assert.equal(cmp.repair.met, true);
  });

  test('derived evidence is flagged: fare_terms unchanged is still reported where the outcome now changes', () => {
    assert.deepEqual(cmp.misleadingDerived, [{
      facts: { fare: 'standard', disruption: 'delay_under_3h', cancelled_within_24h: false, ticket_state: 'unused' },
      outcome: 'full_refund',
      derived: { fare_terms: 'unchanged' },
    }]);
  });

  test('adoption is refused because of the reversal; the flags are reported too', () => {
    const a = reviews['airline-broad'].adoption;
    assert.equal(a.adoptable, false);
    assert.deepEqual(a.reasons, ['protected case preserve is reversed']);
    assert.ok(a.flags.some((f) => f.startsWith('misleading derived evidence')));
    assert.ok(a.flags.some((f) => f.includes('preserve')));
  });
});

describe('airline narrow: R8 only, the released active clause', () => {
  const narrow = airlineNarrow();
  const cmp = reviews['airline-narrow'].comparison;

  test('only R8 differs, and it is exactly the released active R8', () => {
    assert.deepEqual(diffRules(airlineBaseline(), narrow), { added: [], removed: [], changed: ['R8'] });
    assert.deepEqual(rule(narrow, 'R8'), rule(released('airline-refunds'), 'R8'));
    assert.equal(rule(narrow, 'R8').source, 'For delays under three hours, unused standard tickets receive a full refund; all other tickets retain their fare terms.');
  });

  test('no stale derivation: nothing is derived in any assignment', () => {
    const rows = enumerateFacts(narrow);
    assert.equal(rows.length, 96);
    for (const facts of rows) assert.deepEqual(evaluate(narrow, facts).derived, {}, JSON.stringify(facts));
  });

  test('1 of 96 outcomes changes, 23 are explanation-only and no protected case is reversed', () => {
    assert.deepEqual(cmp.counts, { total: 96, outcomeChanges: 1, explanationOnly: 23, reversedProtected: 0, misleadingDerived: 0 });
    assert.deepEqual(cmp.outcomeChanges[0].facts, { fare: 'standard', disruption: 'delay_under_3h', cancelled_within_24h: false, ticket_state: 'unused' });
    assert.deepEqual([cmp.outcomeChanges[0].from, cmp.outcomeChanges[0].to], [{ outcome: 'travel_credit', deciding: ['R2'] }, { outcome: 'full_refund', deciding: ['R8'] }]);
    assert.equal(cmp.repair.met, true);
  });

  test('it is adoptable, with no reasons and no flags', () => {
    assert.deepEqual(reviews['airline-narrow'].adoption, { adoptable: true, reasons: [], flags: [] });
  });

  test('the proposal source is titled "# airline-refunds" and the same precedents are saved', () => {
    const p = reviews['airline-narrow'].proposal;
    assert.ok(p.source.startsWith('# airline-refunds\n\nR1. Basic fares are non-refundable.\n\n'));
    assert.deepEqual(narrow.precedents.map((c) => c.id), ['fix', 'preserve']);
    assert.equal(p.sha256, digestBook(narrow));
  });
});

describe('Kiro workspace demo', () => {
  test('the baseline is the released book (same digest as the catalog index)', () => {
    const index = cat.index.policies.find((p) => p.slug === 'kiro-workspace-demo');
    assert.equal(digestBook(kiroBaseline()), index.sha256);
    assert.deepEqual(kiroBaseline().precedents.map((c) => c.id), ['preserve']);
  });

  test('narrow changes K1 in place and keeps K2; fix and preserve are saved', () => {
    assert.deepEqual(diffRules(kiroBaseline(), kiroNarrow()), { added: [], removed: [], changed: ['K1'] });
    assert.equal(rule(kiroNarrow(), 'K1').source, 'The fictional project permits documentation edits.');
    assert.equal(rule(kiroNarrow(), 'K1').then.decide, 'allow');
    assert.deepEqual(kiroNarrow().precedents.map((c) => [c.id, c.expected]), [['fix', 'allow'], ['preserve', 'deny']]);
    const cmp = reviews['kiro-narrow'].comparison;
    assert.deepEqual(cmp.counts, { total: 2, outcomeChanges: 1, explanationOnly: 0, reversedProtected: 0, misleadingDerived: 0 });
    assert.deepEqual(reviews['kiro-narrow'].adoption, { adoptable: true, reasons: [], flags: [] });
  });

  test('broad also changes K2 in place, reverses the preserve case, and is refused', () => {
    assert.deepEqual(diffRules(kiroNarrow(), kiroBroad()), { added: [], removed: [], changed: ['K2'] });
    assert.equal(rule(kiroBroad(), 'K2').source, 'The proposed project rule permits edits to workspace settings.');
    const cmp = compareHistorical(kiroBaseline(), kiroBroad(), reviews['kiro-narrow'].scenario);
    assert.deepEqual(cmp.counts, { total: 2, outcomeChanges: 2, explanationOnly: 0, reversedProtected: 1, misleadingDerived: 0 });
    assert.deepEqual(cmp.reversedProtected, ['preserve']);
    assert.equal(assessAdoption(cmp).adoptable, false);
  });

  test('the built-in example source is clause-only with one final newline; the installed companion adds the footer', () => {
    const src = reviews['kiro-narrow'].baseline.source;
    assert.equal(src, '# kiro-workspace-demo\n\nK1. The fictional project currently denies documentation edits.\n\nK2. Keep Kiro workspace settings protected from agent writes.\n');
    const installed = cat.policies.find((p) => p.slug === 'kiro-workspace-demo').markdown;
    assert.equal(installed, `${src}\nProject simulation. K2 models the documented settings protection. https://kiro.dev/docs/permissions/\n`);
  });
});

describe('shipping credit', () => {
  const base = shippingBaseline();

  test('the baseline sources are exact, S2 overrides S1, and the two promises are kept', () => {
    assert.equal(reviews.shipping.baseline.source, '# shipping-credit\n\nS1. A shipment earns no service credit unless a listed exception applies.\n\nS2. A late priority shipment earns a service credit in either zone.\n');
    assert.deepEqual(rule(base, 'S2').overrides, ['S1']);
    assert.deepEqual(base.precedents.map((c) => [c.id, c.expected]), [['late-priority-remote', 'service_credit'], ['on-time-standard-local', 'no_credit']]);
  });

  test('the proposed change adds the clause named Exception only, overriding S1 for late local shipments', () => {
    const cand = shippingCandidate();
    assert.deepEqual(diffRules(base, cand), { added: ['Exception'], removed: [], changed: [] });
    assert.deepEqual(rule(cand, 'Exception'), {
      id: 'Exception', source: 'Late local shipments earn a service credit.', when: { arrival: 'late', zone: 'local' }, then: { decide: 'service_credit' }, overrides: ['S1'], status: 'approved',
    });
    assert.deepEqual(cand.rules.map((r) => r.id), ['S1', 'S2', 'Exception'], 'the third winning clause comes after S2');
    assert.deepEqual(cand.precedents.map((c) => c.id), ['late-priority-remote', 'on-time-standard-local', 'repair'], 'the protected new case is named repair');
    assert.equal(reviews.shipping.proposal.source, '# shipping-credit\n\nS1. A shipment earns no service credit unless a listed exception applies.\n\nS2. A late priority shipment earns a service credit in either zone.\n\nException. Late local shipments earn a service credit.\n');
    assert.deepEqual(reviews.shipping.scenario.repair, { id: 'repair', facts: { service: 'standard', arrival: 'late', zone: 'local' }, expected: 'service_credit' });
  });

  test('one outcome changes (late local standard), one is explanation-only (late local priority), no reversal', () => {
    const cmp = reviews.shipping.comparison;
    assert.deepEqual(cmp.counts, { total: 8, outcomeChanges: 1, explanationOnly: 1, reversedProtected: 0, misleadingDerived: 0 });
    assert.deepEqual(cmp.outcomeChanges[0].facts, { service: 'standard', arrival: 'late', zone: 'local' });
    assert.deepEqual(cmp.explanationOnly, [{ service: 'priority', arrival: 'late', zone: 'local' }]);
    assert.equal(reviews.shipping.adoption.adoptable, true);
  });
});

describe('explanation and adoption rules', () => {
  test('explainAssignment lists matching rules with their source text and the deciding rules', () => {
    const e = explainAssignment(airlineBroad(), { fare: 'standard', ticket_state: 'unused', cancelled_within_24h: false, disruption: 'none' });
    assert.equal(e.outcome, 'full_refund');
    assert.deepEqual(e.deciding, [{ id: 'R2', source: 'Standard fares are refunded in full if the ticket is unused.' }]);
    assert.deepEqual(e.matching.map((r) => r.id), ['R2', 'R11']);
  });

  test('a reversed protected case blocks adoption and a kept one does not', () => {
    const cmp = compareHistorical(airlineBaseline(), airlineNarrow(), reviews['airline-narrow'].scenario);
    assert.equal(assessAdoption({ ...cmp, reversedProtected: ['preserve'] }).adoptable, false);
    assert.equal(assessAdoption(cmp).adoptable, true);
  });

  test('a candidate that misses the disputed case is refused even with no reversal', () => {
    const cmp = compareHistorical(airlineBaseline(), airlineBaseline(), reviews['airline-narrow'].scenario);
    assert.equal(cmp.repair.met, false);
    assert.deepEqual(assessAdoption(cmp).reasons, ['disputed case fix is not met']);
  });
});

describe('exports and exhibits', () => {
  test('sealed amendment documents verify and record no approval', () => {
    for (const slug of ['airline-refunds', 'kiro-workspace-demo']) {
      const a = historicalAmendment(slug);
      assert.deepEqual(a.approvals, { recorded: false, approvedBy: null });
      for (const k of ['prior', 'broad', 'scoped']) assert.deepEqual(verifyEntry({ sha256: a[k].sha256, book: a[k].book }), { ok: true, problems: [] }, `${slug} ${k}`);
    }
    assert.equal(historicalAmendment('airline-refunds').prior.book.precedents, undefined);
  });

  test('the airline exhibit reports the same results as the comparisons', () => {
    const ex = historicalExhibit('airline-refunds');
    assert.equal(ex.format, 'catalog-exhibit/1');
    assert.equal(ex.summary.assignments, 96);
    assert.equal(ex.summary.proposedOutcomeChanges, 1);
    assert.equal(ex.summary.broadOutcomeChanges, 2);
    assert.equal(ex.summary.proposedRepairsDisputedCase, true);
    assert.deepEqual(ex.summary.broadReversedProtected, ['preserve']);
    assert.deepEqual(ex.summary.proposedReversedProtected, []);
    assert.deepEqual(ex.approvals.recorded, false);
  });

  test('the Kiro exhibit reverses only in the broad candidate', () => {
    const ex = historicalExhibit('kiro-workspace-demo');
    assert.equal(ex.summary.assignments, 2);
    assert.deepEqual(ex.summary.broadReversedProtected, ['preserve']);
    assert.deepEqual(ex.summary.proposedReversedProtected, []);
  });

  test('the exhibit HTML has no script and escapes its text', () => {
    const html = renderExhibitHtml(historicalExhibit('kiro-workspace-demo'));
    assert.ok(!/<script/i.test(html));
    assert.match(html, /documentation edits/);
  });

  test('the exhibit generator tolerates a prior book without precedents', () => {
    assert.equal(historicalExhibit('airline-refunds').prior.protectedCases.length, 1);
  });

  test('historical sources parse back to exactly their rules', () => {
    for (const r of historicalReviews()) {
      for (const side of [r.baseline, r.proposal]) {
        const parsed = parsePolicyMarkdown(side.source);
        assert.deepEqual(parsed.stray, []);
        assert.deepEqual(parsed.entries, side.book.rules.map((x) => ({ id: x.id, text: x.source })), `${r.id} ${side.book.name}`);
        assert.equal(side.source, renderPolicyMarkdown(side.book, { title: parsed.title }));
      }
    }
  });

  test('the released catalog is unchanged: every book digest equals the index and the drift check is clean', () => {
    for (const p of cat.index.policies) assert.equal(digestBook(released(p.slug)), p.sha256, p.slug);
    assert.equal(checkCatalog(CATALOG_DIR).ok, true);
  });
});
