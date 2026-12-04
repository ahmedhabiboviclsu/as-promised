import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { assignments, checkPrecedents, compareBooks, diffRules, editBook, enumerateFacts, evaluate, loadCatalog, renderExhibitHtml, verifyEntry } from '../src/index.mjs';
import { airline } from './oracles.mjs';

const cat = loadCatalog();
const pol = (slug) => cat.policies.find((p) => p.slug === slug);
const pick = (book, facts) => { const r = evaluate(book, facts); return { outcome: r.outcome, deciding: r.deciding.map((d) => d.id) }; };

describe('stored amendment documents', () => {
  for (const slug of ['airline-refunds', 'kiro-workspace-demo']) {
    test(`${slug}: sealed books verify, scoped equals the catalog default for airline, no approval recorded`, () => {
      const a = pol(slug).amendmentDoc;
      assert.equal(a.format, 'catalog-amendment/1');
      assert.deepEqual(a.approvals, { recorded: false, approvedBy: null });
      for (const k of ['prior', 'broad', 'scoped']) assert.deepEqual(verifyEntry({ sha256: a[k].sha256, book: a[k].book }), { ok: true, problems: [] }, k);
      if (slug === 'airline-refunds') assert.equal(a.scoped.sha256, pol(slug).entry.sha256);
      if (slug === 'kiro-workspace-demo') assert.equal(a.prior.sha256, pol(slug).entry.sha256);
    });
  }
});

describe('airline: prior versus proposed', () => {
  const a = pol('airline-refunds').amendmentDoc;
  const prior = a.prior.book;
  const scoped = a.scoped.book;
  const broad = a.broad.book;
  const fixFacts = scoped.precedents.find((c) => c.id === 'fix').facts;

  test('the prior R8 only derives fare_terms unchanged; the reviewed and broad R8 leave no derivation active', () => {
    const r8 = prior.rules.find((r) => r.id === 'R8');
    assert.equal(r8.source, 'A delay of under three hours does not change the terms of your fare.');
    assert.deepEqual(r8.then, { derive: { fare_terms: 'unchanged' } });
    assert.deepEqual(prior.derived, { fare_terms: ['unchanged'] });
    assert.deepEqual(prior.precedents.map((c) => c.id), ['preserve']);
    const res = evaluate(prior, fixFacts);
    assert.deepEqual([res.outcome, res.deciding.map((d) => d.id), res.derived], ['travel_credit', ['R2'], { fare_terms: 'unchanged' }]);
    for (const [name, b] of [['scoped', scoped], ['broad', broad]]) {
      assert.ok(b.rules.every((r) => !('derive' in r.then)), name);
      for (const row of assignments(b)) assert.deepEqual(evaluate(b, row.facts).derived, {}, `${name} ${JSON.stringify(row.facts)}`);
    }
    // In the prior book the derivation is active exactly on short delays.
    for (const row of enumerateFacts(prior)) assert.deepEqual(evaluate(prior, row).derived, row.disruption === 'delay_under_3h' ? { fare_terms: 'unchanged' } : {});
  });

  test('prior matches the clause oracle for all 96 cases with R8 inert; scoped matches it amended', () => {
    for (const row of assignments(prior)) assert.deepEqual([row.outcome, row.deciding], Object.values(airline(row.facts, { amended: false })), JSON.stringify(row.facts));
    for (const row of assignments(scoped)) assert.deepEqual([row.outcome, row.deciding], Object.values(airline(row.facts)), JSON.stringify(row.facts));
  });

  test('the scoped amendment changes only unused standard short-delay tickets (travel_credit to full_refund)', () => {
    const cmp = compareBooks(prior, scoped);
    const changed = cmp.rows.filter((r) => r.outcomeChanged);
    assert.equal(cmp.total, 96);
    assert.equal(changed.length, 1);
    assert.deepEqual(changed[0].facts, { fare: 'standard', disruption: 'delay_under_3h', cancelled_within_24h: false, ticket_state: 'unused' });
    assert.deepEqual([changed[0].a, changed[0].b], [{ outcome: 'travel_credit', deciding: ['R2'] }, { outcome: 'full_refund', deciding: ['R8'] }]);
    // Where R5 already refunds in full, R8 only adds a second deciding clause.
    assert.deepEqual(cmp.rows.filter((r) => r.decidingChanged && !r.outcomeChanged).map((r) => [r.a.deciding, r.b.deciding]), [[['R5'], ['R5', 'R8']]]);
    assert.deepEqual(diffRules(prior, scoped), { added: [], removed: [], changed: ['R8'] });
  });

  test('the broad amendment also repairs the disputed case but changes basic and award short-delay tickets too', () => {
    assert.ok(checkPrecedents(scoped.precedents, scoped).every((c) => c.upheld));
    assert.equal(evaluate(broad, fixFacts).outcome, 'full_refund');
    // The approved promises do not cover those tickets, so no promise is reversed.
    assert.ok(checkPrecedents(prior.precedents, broad).every((c) => c.upheld));
    const changed = compareBooks(prior, broad).rows.filter((r) => r.outcomeChanged);
    assert.deepEqual(changed.map((r) => [r.facts.fare, r.a.outcome, r.b.outcome]), [['basic', 'no_refund', 'full_refund'], ['standard', 'travel_credit', 'full_refund'], ['award', 'points_returned', 'full_refund']]);
  });

  test('the exhibit document states the comparison, decides the registered bookings and records no approval', () => {
    const ex = pol('airline-refunds').exhibitDoc;
    assert.equal(ex.format, 'catalog-exhibit/1');
    assert.deepEqual(ex.approvals.recorded, false);
    assert.deepEqual(ex.summary, {
      assignments: 96,
      proposedOutcomeChanges: 1,
      broadOutcomeChanges: 3,
      proposedRepairsDisputedCase: true,
      broadRepairsDisputedCase: true,
      proposedReversedProtected: [],
      broadReversedProtected: [],
    });
    assert.equal(ex.prior.repairMet, false);
    assert.equal(ex.prior.sha256, a.prior.sha256);
    assert.equal(ex.proposed.sha256, a.scoped.sha256);
    assert.equal(ex.broad.sha256, a.broad.sha256);
    assert.deepEqual(ex.prior.protectedCases.map((c) => [c.id, c.upheld]), [['preserve', true]]);
    assert.deepEqual([ex.scenario.repair.id, ex.scenario.protect.id], ['fix', 'preserve']);
    assert.deepEqual(ex.proposed.changes.map((c) => [c.prior.outcome, c.now.outcome]), [['travel_credit', 'full_refund']]);
    assert.deepEqual(ex.bookings, a.bookings.map((b) => ({ ...b, prior: pick(prior, b.facts), proposed: pick(scoped, b.facts), broad: pick(broad, b.facts) })));
    assert.deepEqual(ex.bookings.map((b) => [b.id, b.prior.outcome, b.proposed.outcome, b.broad.outcome]), [
      ['LA-204', 'full_refund', 'full_refund', 'full_refund'], ['LA-317', 'no_refund', 'no_refund', 'no_refund'],
      ['LA-482', 'travel_credit', 'full_refund', 'full_refund'], ['LA-516', 'points_returned', 'points_returned', 'points_returned'],
      ['LA-629', 'partial_refund', 'partial_refund', 'partial_refund'],
    ]);
  });
});
describe('kiro-workspace-demo: baseline versus narrow amendment', () => {
  const a = pol('kiro-workspace-demo').amendmentDoc;

  test('narrow amendment allows only documentation; broad one also allows workspace_settings', () => {
    const out = (b, target) => { const r = evaluate(b, { target }); return [r.outcome, r.deciding.map((d) => d.id)]; };
    assert.deepEqual(out(a.prior.book, 'documentation'), ['deny', ['K1']]);
    assert.deepEqual(out(a.scoped.book, 'documentation'), ['allow', ['K3']]);
    assert.deepEqual(out(a.scoped.book, 'workspace_settings'), ['deny', ['K2']]);
    assert.deepEqual(out(a.broad.book, 'workspace_settings'), ['allow', ['K3']]);
    assert.deepEqual(a.scoped.book.rules.map((r) => r.id), ['K1', 'K2', 'K3']);
  });

  test('exhibit: narrow keeps the protected settings denial, broad reverses it', () => {
    const ex = pol('kiro-workspace-demo').exhibitDoc;
    assert.equal(ex.summary.proposedRepairsDisputedCase, true);
    assert.deepEqual(ex.summary.proposedReversedProtected, []);
    assert.deepEqual(ex.summary.broadReversedProtected, ['preserve']);
    assert.equal(ex.summary.proposedOutcomeChanges, 1);
    assert.equal(ex.summary.broadOutcomeChanges, 2);
    assert.equal(ex.approvals.recorded, false);
  });
});

describe('HTML exhibits', () => {
  for (const slug of ['airline-refunds', 'kiro-workspace-demo']) {
    test(`${slug}: stored HTML is the rendering of the stored JSON, static and approval-free`, () => {
      const p = pol(slug);
      assert.equal(p.exhibitHtml, renderExhibitHtml(p.exhibitDoc));
      assert.ok(p.exhibitHtml.startsWith('<!doctype html>'));
      assert.ok(!/<script|<link|https?:\/\//i.test(p.exhibitHtml));
      if (p.exhibitDoc.bookings) for (const b of p.exhibitDoc.bookings) assert.ok(p.exhibitHtml.includes(b.id) && p.exhibitHtml.includes(b.route), b.id);
      assert.match(p.exhibitHtml, /No person has approved this amendment/);
      for (const rule of p.exhibitDoc.proposed.rules) assert.ok(p.exhibitHtml.includes(rule.id));
    });
  }

  test('rendering escapes markup in titles and rule text', () => {
    const ex = structuredClone(pol('kiro-workspace-demo').exhibitDoc);
    ex.title = '<img src=x onerror=alert(1)>';
    ex.proposed.rules[0].source = 'a & b "<b>"';
    const html = renderExhibitHtml(ex);
    assert.ok(!html.includes('<img'));
    assert.ok(!html.includes('<b>'));
    assert.ok(html.includes('a &amp; b &quot;&lt;b&gt;&quot;'));
  });
});

describe('demonstrating edits on copies of the catalog books', () => {
  test('adding a scoped override changes only its target; the protected promises still hold', () => {
    const base = pol('engineering').entry.book;
    const edited = editBook(base, {
      rule: { id: 'E8', source: 'A forced push to a scratch branch is allowed.', when: { action: 'force_push' }, then: { decide: 'allow' }, overrides: ['E5'], status: 'approved' },
    });
    const cmp = compareBooks(base, edited);
    assert.deepEqual(cmp.rows.filter((r) => r.outcomeChanged).map((r) => r.facts.action), ['force_push']);
    assert.ok(checkPrecedents([{ id: 'secret', facts: { action: 'secret_edit' }, expected: 'deny' }], edited)[0].upheld);
  });

  test('a rule with no override produces a visible conflict, not a silent pick', () => {
    const base = pol('engineering').entry.book;
    const edited = editBook(base, { rule: { id: 'E8', source: 'x', when: { action: 'force_push' }, then: { decide: 'allow' }, overrides: [], status: 'approved' } });
    const r = evaluate(edited, { action: 'force_push' });
    assert.equal(r.kind, 'conflict');
    assert.deepEqual(r.deciding.map((d) => d.id), ['E5', 'E8']);
  });

  test('removing R8 from the airline book falls back to fare terms, and the removal is listed', () => {
    const base = pol('airline-refunds').entry.book;
    const edited = editBook(base, { remove: 'R8' });
    assert.deepEqual(diffRules(base, edited).removed, ['R8']);
    assert.equal(evaluate(edited, base.precedents.find((c) => c.id === 'fix').facts).outcome, 'travel_credit');
  });

  test('editing a prize rule changes only the intended assignments', () => {
    const base = pol('kiroween-prizes').entry.book;
    const p1 = base.rules.find((r) => r.id === 'P1');
    const edited = editBook(base, { rule: { ...p1, when: {} } });
    // P1 then also matches every request by a project that holds a main prize; P2 still matches, so they conflict.
    const rows = assignments(edited).filter((r, i) => r.kind !== assignments(base)[i].kind);
    assert.ok(rows.length > 0);
    assert.ok(rows.every((r) => r.kind === 'conflict' && r.facts.holds_main === true && ['overall', 'category'].includes(r.facts.requested) && r.deciding.join() === 'P1,P2'));
  });
});
