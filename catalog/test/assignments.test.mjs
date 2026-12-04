import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { describe, test } from 'node:test';
import { assignments, checkPrecedents, evaluate, loadCatalog } from '../src/index.mjs';
import * as oracle from './oracles.mjs';

const cat = loadCatalog();
const book = (slug) => cat.policies.find((p) => p.slug === slug).entry.book;
const stored = (slug) => cat.assignments.assignments.filter((a) => a.slug === slug);

function exhaustive(slug, fn) {
  const rows = assignments(book(slug));
  for (const row of rows) {
    const want = fn(row.facts, row.n);
    const label = `${slug} #${row.n} ${JSON.stringify(row.facts)}`;
    assert.equal(row.kind, 'decided', label);
    assert.equal(row.outcome, want.outcome, label);
    assert.deepEqual(row.deciding, want.deciding, label);
  }
  // The stored assignments file says the same, in the same order.
  assert.deepEqual(stored(slug).map(({ slug: _s, ...rest }) => rest), rows);
  return rows;
}

describe('every assignment of every policy', () => {
  test('airline-refunds: 96 cases, outcome and exact deciding rules', () => {
    const rows = exhaustive('airline-refunds', oracle.airline);
    assert.equal(rows.length, 96);
    const tally = {};
    for (const r of rows) tally[r.outcome] = (tally[r.outcome] ?? 0) + 1;
    assert.deepEqual(tally, { no_refund: 28, full_refund: 51, partial_refund: 8, travel_credit: 1, escalate: 6, points_returned: 2 });
    assert.equal(Object.values(tally).reduce((a, b) => a + b, 0), 96);
  });

  test('engineering: row-major in the released value order, each action decided by its own rule', () => {
    const rows = exhaustive('engineering', oracle.engineering);
    assert.deepEqual(rows.map((r) => [r.deciding[0], r.outcome]), [['E2', 'allow'], ['E1', 'allow'], ['E3', 'deny'], ['E4', 'deny'], ['E5', 'deny'], ['E6', 'deny'], ['E7', 'allow']]);
  });

  test('kiro-workspace-demo baseline denies documentation (K1) and workspace_settings (K2)', () => {
    const rows = exhaustive('kiro-workspace-demo', oracle.kiro);
    assert.deepEqual(rows.map((r) => [r.facts.target, r.outcome, r.deciding]), [['documentation', 'deny', ['K1']], ['workspace_settings', 'deny', ['K2']]]);
  });

  test('kiroween-prizes: 16 cases, main prize once, bonuses stack, student bonus needs all students', () => {
    const rows = exhaustive('kiroween-prizes', oracle.prizes);
    assert.equal(rows.filter((r) => r.outcome === 'eligible').length, 10);
    assert.equal(rows.filter((r) => r.outcome === 'ineligible').length, 6);
  });

  test('png-1997: T1..T25 row-major, 15 allowed and 10 invalid', () => {
    const rows = exhaustive('png-1997', oracle.png);
    assert.equal(rows.filter((r) => r.outcome === 'allowed').length, 15);
    assert.equal(rows.filter((r) => r.outcome === 'invalid').length, 10);
    assert.deepEqual(rows.map((r) => r.n), Array.from({ length: 25 }, (_, i) => i + 1));
    assert.equal(rows.map((r) => (r.outcome === 'allowed' ? 'A' : 'x')).join(''), 'AAAAA' + 'xxxAA' + 'AAAAx' + 'xxxAA' + 'xxxAA');
  });

  test('the PNG oracle itself agrees with the colour-type flag prose (palette 1, colour 2, alpha 4)', () => {
    for (const [name, code] of Object.entries(oracle.PNG_CODES)) {
      const palette = code & 1; const colour = code & 2; const alpha = code & 4;
      for (const d of [1, 2, 4, 8, 16]) {
        const prose = palette ? d <= 8 : colour || alpha ? d >= 8 : true;
        assert.equal(oracle.PNG_ROWS[code].includes(d), prose, `${name} ${d}`);
      }
    }
  });
});

describe('cross-check with the repository promise checker (src/audit.mjs), when present', () => {
  const auditPath = new URL('../../src/audit.mjs', import.meta.url);
  const skip = existsSync(auditPath) ? false : 'src/audit.mjs not present';
  for (const p of ['airline-refunds', 'engineering', 'kiro-workspace-demo', 'kiroween-prizes', 'png-1997']) {
    test(`${p}: same outcome and same set of deciding rule IDs for every assignment`, { skip }, async () => {
      const { preparePolicy } = await import(auditPath.href);
      const b = book(p);
      const rows = assignments(b);
      const policy = preparePolicy({ book: b });
      const review = { candidate: { book: { precedents: rows.map((r) => ({ id: `c${r.n}`, facts: r.facts, expected: r.outcome })) } } };
      const { cases } = policy.audit(review);
      assert.equal(cases.length, rows.length);
      cases.forEach((c, i) => {
        assert.equal(c.status, 'upheld', c.id);
        assert.deepEqual(c.deciding.map((d) => d.id).sort(), [...rows[i].deciding].sort(), c.id);
      });
    });
  }
});

describe('airline-refunds clauses', () => {
  const b = book('airline-refunds');
  const f = (fare, disruption, within, state) => ({ fare, disruption, cancelled_within_24h: within, ticket_state: state });
  const ids = (x) => evaluate(b, x).deciding.map((d) => d.id);
  const out = (x) => evaluate(b, x).outcome;
  const both = (x) => [out(x), ids(x)];

  test('fare terms R1..R4 for an undisturbed unused ticket', () => {
    assert.deepEqual(both(f('basic', 'none', false, 'unused')), ['no_refund', ['R1']]);
    assert.deepEqual(both(f('standard', 'none', false, 'unused')), ['travel_credit', ['R2']]);
    assert.deepEqual(both(f('flex', 'none', false, 'unused')), ['full_refund', ['R3']]);
    assert.deepEqual(both(f('award', 'none', false, 'unused')), ['points_returned', ['R4']]);
  });

  test('R5, R6 and R7 outrank fare terms and may agree: all agreeing clauses are cited', () => {
    assert.deepEqual(ids(f('flex', 'cancelled', true, 'unused')), ['R5', 'R6']);
    assert.deepEqual(ids(f('basic', 'delay_3h_plus', true, 'unused')), ['R5', 'R7']);
    assert.deepEqual(ids(f('award', 'delay_3h_plus', false, 'unused')), ['R7']);
    assert.deepEqual(ids(f('basic', 'cancelled', false, 'unused')), ['R6']);
    assert.deepEqual(ids(f('basic', 'none', true, 'partly_used')), ['R5']);
  });

  test('R10 forfeits a no-show fare and outranks R5 and R7; only R6 outranks R10', () => {
    assert.deepEqual(both(f('flex', 'none', false, 'no_show')), ['no_refund', ['R10']]);
    assert.deepEqual(both(f('basic', 'none', true, 'no_show')), ['no_refund', ['R10']]);
    assert.deepEqual(both(f('basic', 'delay_3h_plus', false, 'no_show')), ['no_refund', ['R10']]);
    assert.deepEqual(both(f('basic', 'cancelled', true, 'no_show')), ['full_refund', ['R6']]);
  });

  test('R7 refunds a delay of three hours or more for any ticket state except no-show', () => {
    assert.deepEqual(both(f('standard', 'delay_3h_plus', false, 'partly_used')), ['full_refund', ['R7']]);
    assert.deepEqual(both(f('flex', 'delay_3h_plus', false, 'unused')), ['full_refund', ['R7']]);
  });

  test('R8 refunds an unused standard ticket on a short delay; every other short delay keeps fare terms', () => {
    assert.deepEqual(both(f('standard', 'delay_under_3h', false, 'unused')), ['full_refund', ['R8']]);
    assert.deepEqual(ids(f('standard', 'delay_under_3h', true, 'unused')), ['R5', 'R8']);
    assert.deepEqual(both(f('basic', 'delay_under_3h', false, 'unused')), ['no_refund', ['R1']]);
    assert.deepEqual(both(f('flex', 'delay_under_3h', false, 'unused')), ['full_refund', ['R3']]);
    assert.deepEqual(both(f('award', 'delay_under_3h', false, 'unused')), ['points_returned', ['R4']]);
    assert.equal(out(f('standard', 'delay_under_3h', false, 'partly_used')), 'escalate');
  });

  test('R9 gives a partial refund for a cancelled partly used ticket and outranks R5 and R6; R11 closes the rest', () => {
    for (const fare of ['basic', 'standard', 'flex', 'award']) {
      assert.deepEqual(both(f(fare, 'cancelled', false, 'partly_used')), ['partial_refund', ['R9']]);
      assert.deepEqual(both(f(fare, 'cancelled', true, 'partly_used')), ['partial_refund', ['R9']]);
    }
    assert.deepEqual(both(f('flex', 'none', false, 'partly_used')), ['escalate', ['R11']]);
  });

  test('no assignment is undecided or in conflict, and R11 decides exactly the escalations', () => {
    for (const r of assignments(b)) {
      assert.equal(r.kind, 'decided');
      assert.equal(r.deciding.includes('R11'), r.outcome === 'escalate');
      if (r.deciding.includes('R11')) assert.deepEqual(r.deciding, ['R11']);
    }
  });

  test('the approved fix and preserve promises hold, each decided by the expected rule', () => {
    const checks = checkPrecedents(b.precedents, b);
    assert.ok(checks.every((c) => c.upheld));
    assert.deepEqual(checks.map((c) => [c.id, c.outcome, c.deciding]), [['fix', 'full_refund', ['R8']], ['preserve', 'travel_credit', ['R2']]]);
  });

  test('the five registered bookings are decided as the clauses say', () => {
    const { bookings } = cat.policies.find((p) => p.slug === 'airline-refunds').amendmentDoc;
    assert.deepEqual(bookings.map((x) => [x.id, ...both(x.facts)]), [
      ['LA-204', 'full_refund', ['R6']], ['LA-317', 'no_refund', ['R1']], ['LA-482', 'full_refund', ['R8']],
      ['LA-516', 'points_returned', ['R4']], ['LA-629', 'partial_refund', ['R9']],
    ]);
  });

  test('every decision of every assignment matches the clause oracle, including each citation', () => {
    for (const r of assignments(b)) {
      const want = oracle.airline(r.facts);
      assert.deepEqual([r.outcome, r.deciding], [want.outcome, want.deciding], JSON.stringify(r.facts));
    }
  });
});

describe('other policies', () => {
  test('prizes: a second main prize is ineligible, bonuses stack, student bonus needs all students', () => {
    const b = book('kiroween-prizes');
    const d = (requested, holds_main, all_students) => { const r = evaluate(b, { requested, holds_main, all_students }); return [r.outcome, r.deciding.map((x) => x.id).join()]; };
    assert.deepEqual(d('overall', false, false), ['eligible', 'P1']);
    assert.deepEqual(d('category', false, true), ['eligible', 'P1']);
    assert.deepEqual(d('overall', true, true), ['ineligible', 'P2']);
    assert.deepEqual(d('category', true, false), ['ineligible', 'P2']);
    assert.deepEqual(d('bonus', true, false), ['eligible', 'P3']);
    assert.deepEqual(d('bonus', false, true), ['eligible', 'P3']);
    assert.deepEqual(d('student_bonus', true, true), ['eligible', 'P5']);
    assert.deepEqual(d('student_bonus', false, true), ['eligible', 'P5']);
    assert.deepEqual(d('student_bonus', false, false), ['ineligible', 'P4']);
    assert.deepEqual(d('student_bonus', true, false), ['ineligible', 'P4']);
  });

  test('engineering and kiro promises hold', () => {
    for (const slug of ['engineering', 'kiro-workspace-demo']) {
      const b = book(slug);
      assert.ok(checkPrecedents(b.precedents, b).every((c) => c.upheld), slug);
    }
  });
  test('evaluate reports missing or out-of-domain inputs instead of guessing', () => {
    const b = book('engineering');
    assert.equal(evaluate(b, {}).kind, 'missing-input');
    assert.deepEqual(evaluate(b, { action: 'rm_rf' }).missing, ['action']);
    assert.equal(evaluate(book('png-1997'), { colour_type: 'indexed', bit_depth: 8 }).kind, 'missing-input');
  });
});
