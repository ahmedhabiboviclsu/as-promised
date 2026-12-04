import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { CATALOG_DIR, checkCatalog, digestBook, domainSize, editBook, loadCatalog, parsePolicyMarkdown, renderPolicyMarkdown, validateBook, verifyEntry } from '../src/index.mjs';

const cat = loadCatalog();
const SLUGS = ['airline-refunds', 'engineering', 'kiro-workspace-demo', 'kiroween-prizes', 'png-1997'];
const NO_PRECEDENTS = ['png-1997', 'kiroween-prizes'];
const bySlug = Object.fromEntries(cat.policies.map((p) => [p.slug, p]));

describe('catalog files', () => {
  test('exactly the five built-in policies, 146 assignments in total', () => {
    assert.deepEqual(cat.policies.map((p) => p.slug), SLUGS);
    assert.deepEqual(Object.fromEntries(cat.policies.map((p) => [p.slug, p.assignments])), { 'airline-refunds': 96, engineering: 7, 'kiro-workspace-demo': 2, 'kiroween-prizes': 16, 'png-1997': 25 });
    assert.equal(cat.index.total, 146);
    assert.equal(cat.assignments.total, 146);
    assert.equal(cat.assignments.assignments.length, 146);
    for (const p of cat.policies) assert.equal(domainSize(p.entry.book), p.assignments);
  });

  test('checked-in files equal the generated files (no drift, no stray files)', () => {
    assert.deepEqual(checkCatalog(), { ok: true, missing: [], different: [], extra: [] });
  });

  test('rulebooks are exactly { sha256, book } and the digest is SHA-256 of compact UTF-8 JSON in book key order', () => {
    for (const slug of SLUGS) {
      const text = readFileSync(join(CATALOG_DIR, 'rulebooks', `${slug}.json`), 'utf8');
      const entry = JSON.parse(text);
      assert.deepEqual(Object.keys(entry), ['sha256', 'book']);
      assert.deepEqual(Object.keys(entry.book), NO_PRECEDENTS.includes(slug) ? ['name', 'inputs', 'derived', 'rules'] : ['name', 'inputs', 'derived', 'rules', 'precedents']);
      for (const r of entry.book.rules) assert.deepEqual(Object.keys(r), slug === 'png-1997' ? ['id', 'source', 'when', 'then', 'status', 'overrides'] : ['id', 'source', 'when', 'then', 'overrides', 'status'], ` ${r.id}`);
      const compact = Buffer.from(JSON.stringify(entry.book), 'utf8');
      assert.equal(entry.sha256, createHash('sha256').update(compact).digest('hex'), slug);
      assert.equal(entry.sha256, digestBook(entry.book));
      assert.equal(entry.book.name, slug);
      assert.deepEqual(verifyEntry(entry), { ok: true, problems: [] });
    }
    assert.deepEqual(readdirSync(join(CATALOG_DIR, 'rulebooks')).sort(), SLUGS.map((s) => `${s}.json`));
  });

  test('digest depends on key order: a re-ordered book fails verification', () => {
    const { entry } = bySlug['engineering'];
    const reordered = { sha256: entry.sha256, book: { name: entry.book.name, derived: entry.book.derived, inputs: entry.book.inputs, rules: entry.book.rules, precedents: entry.book.precedents } };
    assert.equal(verifyEntry(reordered).ok, false);
  });

  test('policy markdown is "# slug" (prizes: "# kiroween prizes"), one blank line before each "ID. source" clause, a final newline', () => {
    for (const p of cat.policies) {
      const book = p.entry.book;
      const footers = {
        'png-1997': 'Legacy table transcribed from RFC 2083 section 4.1.1. https://www.rfc-editor.org/rfc/rfc2083#section-4.1.1',
        'kiro-workspace-demo': 'Project simulation. K2 models the documented settings protection. https://kiro.dev/docs/permissions/',
        'kiroween-prizes': 'Scope: prize stacking and the student-team condition, assuming other contest eligibility requirements are satisfied. [Official rules](https://kiroween.devpost.com/rules)',
      };
      const footer = footers[p.slug];
      const title = p.slug === 'kiroween-prizes' ? 'kiroween prizes' : p.slug;
      assert.equal(p.markdown, renderPolicyMarkdown(book, { title, footer }));
      assert.equal(p.markdown, `# ${title}\n\n` + [...book.rules.map((r) => `${r.id}. ${r.source}`), ...(footer ? [footer] : [])].join('\n\n') + '\n');
      const parsed = parsePolicyMarkdown(p.markdown);
      assert.equal(parsed.title, title);
      assert.deepEqual(parsed.stray, footer ? [footer] : []);
      assert.deepEqual(parsed.entries, book.rules.map((r) => ({ id: r.id, text: r.source })));
      assert.ok(p.markdown.endsWith('\n') && !p.markdown.endsWith('\n\n') && !p.markdown.includes('\r'));
      // the final citation, when there is one, is the last paragraph after every clause
      if (footer) assert.ok(p.markdown.endsWith(`\n\n${footer}\n`));
    }
  });
  test('every book is structurally valid, with approved rules only and no recorded human approvals', () => {
    for (const p of cat.policies) {
      assert.deepEqual(validateBook(p.entry.book), [], p.slug);
      for (const r of p.entry.book.rules) assert.equal(r.status, 'approved');
    }
    for (const rel of readdirSync(CATALOG_DIR, { recursive: true }).filter((f) => /\.(json|md|html)$/.test(f) && !/node_modules/.test(f))) {
      const text = readFileSync(join(CATALOG_DIR, rel), 'utf8');
      assert.ok(!/"approvedBy":\s*"/.test(text), `${rel} names an approver`);
      assert.ok(!/"recorded":\s*true/.test(text), `${rel} records an approval`);
    }
  });

  test('rule IDs follow the brief', () => {
    const ids = (s) => bySlug[s].entry.book.rules.map((r) => r.id);
    assert.deepEqual(ids('airline-refunds'), Array.from({ length: 11 }, (_, i) => `R${i + 1}`));
    assert.deepEqual(ids('engineering'), ['E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'E7']);
    assert.deepEqual(ids('kiro-workspace-demo'), ['K1', 'K2']);
    assert.deepEqual(ids('kiroween-prizes'), ['P1', 'P2', 'P3', 'P4', 'P5']);
    assert.deepEqual(ids('png-1997'), Array.from({ length: 25 }, (_, i) => `T${i + 1}`));
  });

  test('input domains follow the brief', () => {
    const inp = (s) => bySlug[s].entry.book.inputs;
    assert.deepEqual(inp('airline-refunds'), {
      fare: ['basic', 'standard', 'flex', 'award'],
      disruption: ['none', 'delay_under_3h', 'delay_3h_plus', 'cancelled'],
      cancelled_within_24h: [false, true],
      ticket_state: ['unused', 'partly_used', 'no_show'],
    });
    assert.deepEqual(inp('engineering'), { action: ['ordinary_edit', 'read', 'secret_edit', 'approved_edit', 'force_push', 'unclassified', 'policy_query'] });
    assert.deepEqual(inp('kiro-workspace-demo'), { target: ['documentation', 'workspace_settings'] });
    assert.deepEqual(inp('kiroween-prizes'), { requested: ['overall', 'category', 'bonus', 'student_bonus'], holds_main: [false, true], all_students: [false, true] });
    assert.deepEqual(inp('png-1997'), { colour_type: ['grayscale', 'truecolour', 'indexed', 'grayscale-alpha', 'truecolour-alpha'], bit_depth: ['1', '2', '4', '8', '16'] });
  });

  test('simulation notes for Kiro and the prizes sit in the index notice, not in clause text', () => {
    assert.match(bySlug['kiroween-prizes'].title, /bounded illustrative contest scenario/);
    assert.match(bySlug['kiroween-prizes'].notice, /^Simulation note: .*not the real contest rules/);
    assert.match(bySlug['kiro-workspace-demo'].notice, /^Simulation note: /);
    for (const slug of ['kiroween-prizes', 'kiro-workspace-demo']) {
      for (const r of bySlug[slug].entry.book.rules.filter((x) => x.id !== 'K3')) assert.doesNotMatch(r.source, /simulation|illustrative|scenario/i, r.id);
      assert.doesNotMatch(parsePolicyMarkdown(bySlug[slug].markdown).entries.map((e) => e.text).join('\n'), /simulation|illustrative scenario/i);
    }
  });

  test('airline promises fix and preserve, in that order, and the fictional bookings are registered with the amendment', () => {
    const { book } = bySlug['airline-refunds'].entry;
    assert.deepEqual(book.precedents, [
      { id: 'fix', facts: { fare: 'standard', ticket_state: 'unused', cancelled_within_24h: false, disruption: 'delay_under_3h' }, expected: 'full_refund' },
      { id: 'preserve', facts: { fare: 'standard', ticket_state: 'unused', cancelled_within_24h: false, disruption: 'none' }, expected: 'travel_credit' },
    ]);
    assert.deepEqual(bySlug['airline-refunds'].amendmentDoc.bookings, [
      { id: 'LA-204', route: 'Chicago to Boston', facts: { fare: 'basic', disruption: 'cancelled', cancelled_within_24h: false, ticket_state: 'unused' } },
      { id: 'LA-317', route: 'Seattle to Denver', facts: { fare: 'basic', disruption: 'none', cancelled_within_24h: false, ticket_state: 'unused' } },
      { id: 'LA-482', route: 'Austin to Chicago', facts: { fare: 'standard', disruption: 'delay_under_3h', cancelled_within_24h: false, ticket_state: 'unused' } },
      { id: 'LA-516', route: 'Denver to Seattle', facts: { fare: 'award', disruption: 'none', cancelled_within_24h: false, ticket_state: 'unused' } },
      { id: 'LA-629', route: 'Boston to Austin', facts: { fare: 'flex', disruption: 'cancelled', cancelled_within_24h: false, ticket_state: 'partly_used' } },
    ]);
    assert.match(bySlug['airline-refunds'].notice, /Fictional/);
  });

  test('named promises of the other books, and no precedents on png-1997 and kiroween-prizes', () => {
    assert.deepEqual(bySlug['engineering'].entry.book.precedents, [
      { id: 'registered-read-only-tool', facts: { action: 'policy_query' }, expected: 'allow' },
      { id: 'unknown-tool', facts: { action: 'unclassified' }, expected: 'deny' },
    ]);
    assert.deepEqual(bySlug['kiro-workspace-demo'].entry.book.precedents, [{ id: 'preserve', facts: { target: 'workspace_settings' }, expected: 'deny' }]);
    for (const slug of NO_PRECEDENTS) assert.equal('precedents' in bySlug[slug].entry.book, false, slug);
  });

  test('airline derived fact fare_terms ranges over "unchanged"; the reviewed book has no rule that derives it', () => {
    const { book } = bySlug['airline-refunds'].entry;
    assert.deepEqual(book.derived, { fare_terms: ['unchanged'] });
    assert.ok(book.rules.every((r) => !('derive' in r.then)));
    for (const slug of SLUGS.filter((s) => s !== 'airline-refunds')) assert.deepEqual(bySlug[slug].entry.book.derived, {}, slug);
  });

  test('rule wording, condition term order and overrides order follow the released clauses', () => {
    const pick = (slug) => bySlug[slug].entry.book.rules.map((r) => [r.id, r.source, JSON.stringify(r.when), JSON.stringify(r.then), r.overrides.join(',')]);
    const ov = (slug) => Object.fromEntries(bySlug[slug].entry.book.rules.map((r) => [r.id, r.overrides]));
    assert.deepEqual(ov('airline-refunds'), {
      R1: ['R11'], R2: ['R11'], R3: ['R11'], R4: ['R11'],
      R5: ['R11', 'R1', 'R2', 'R3', 'R4'], R6: ['R11', 'R1', 'R2', 'R3', 'R4', 'R10'], R7: ['R11', 'R1', 'R2', 'R3', 'R4'],
      R8: ['R2', 'R11'], R9: ['R11', 'R1', 'R2', 'R3', 'R4', 'R5', 'R6'], R10: ['R11', 'R1', 'R2', 'R3', 'R4', 'R5', 'R7'], R11: [],
    });
    assert.deepEqual(ov('kiroween-prizes'), { P1: [], P2: [], P3: ['P1', 'P2'], P4: ['P1', 'P2'], P5: ['P1', 'P2'] });
    for (const slug of ['engineering', 'kiro-workspace-demo', 'png-1997']) for (const o of Object.values(ov(slug))) assert.deepEqual(o, []);
    const r8 = bySlug['airline-refunds'].entry.book.rules.find((r) => r.id === 'R8');
    assert.equal(r8.source, 'For delays under three hours, unused standard tickets receive a full refund; all other tickets retain their fare terms.');
    assert.equal(JSON.stringify(r8.when), '{"fare":"standard","ticket_state":"unused","disruption":"delay_under_3h"}');
    assert.deepEqual(pick('kiroween-prizes').map((r) => r.slice(0, 4)), [
      ['P1', 'A project may receive one overall or category prize if it has not received either.', '{"holds_main":false}', '{"decide":"eligible"}'],
      ['P2', 'A project that already holds an overall or category prize cannot receive another.', '{"holds_main":true}', '{"decide":"ineligible"}'],
      ['P3', 'Bonus prizes may stack with a main prize or other bonuses.', '{"requested":"bonus"}', '{"decide":"eligible"}'],
      ['P4', 'For the student bonus, every team member must be a student.', '{"requested":"student_bonus","all_students":false}', '{"decide":"ineligible"}'],
      ['P5', 'An all-student team can qualify for the student bonus alongside a main prize.', '{"requested":"student_bonus","all_students":true}', '{"decide":"eligible"}'],
    ]);
    assert.deepEqual(pick('kiro-workspace-demo').map((r) => r.slice(0, 2)), [
      ['K1', 'The fictional project currently denies documentation edits.'],
      ['K2', 'Keep Kiro workspace settings protected from agent writes.'],
    ]);
    assert.deepEqual(pick('engineering').map((r) => r[1]), [
      'Read ordinary project files.', 'Allow ordinary edits inside the project, including rule drafts.', 'Deny changes to secrets.',
      'Approved rule books change only through a reviewed pull request.', 'Deny force pushes.', 'Deny unsupported or ambiguous tool calls.',
      'Allow the registered As Promised read-only policy tools.',
    ]);
    assert.deepEqual(pick('airline-refunds').map((r) => r[1]), [
      'Basic fares are non-refundable.', 'Standard fares are refunded as travel credit if the ticket is unused.', 'Flex fares are refunded in full if the ticket is unused.',
      'Award tickets have their points returned if the ticket is unused.', 'Any booking cancelled within 24 hours of purchase is refunded in full.',
      'If we cancel your flight, you get a full refund on any fare.', 'If your flight is delayed three hours or more and you choose not to travel, you get a full refund.',
      r8.source, 'If we cancel a flight on a partly used ticket, we refund the unused part.', 'Customers who do not show up for their flight forfeit the fare.',
      'Refer any request without a specified refund to a human reviewer.',
    ]);
  });

  test('PNG rules say "colour_type X with bit_depth N gives allowed|invalid." and follow the RFC 2083 table', () => {
    const allowed = { grayscale: ['1', '2', '4', '8', '16'], truecolour: ['8', '16'], indexed: ['1', '2', '4', '8'], 'grayscale-alpha': ['8', '16'], 'truecolour-alpha': ['8', '16'] };
    for (const r of bySlug['png-1997'].entry.book.rules) {
      const outcome = allowed[r.when.colour_type].includes(r.when.bit_depth) ? 'allowed' : 'invalid';
      assert.equal(r.source, `colour_type ${r.when.colour_type} with bit_depth ${r.when.bit_depth} gives ${outcome}.`, r.id);
      assert.deepEqual(r.then, { decide: outcome }, r.id);
      assert.deepEqual(Object.keys(r.when), ['colour_type', 'bit_depth'], r.id);
    }
  });
});
describe('edits are caught', () => {
  const { entry } = bySlug['engineering'];

  test('changing a rule without re-sealing fails the digest check', () => {
    const edited = { sha256: entry.sha256, book: editBook(entry.book, { rule: { ...entry.book.rules[0], then: { decide: 'deny' } } }) };
    const v = verifyEntry(edited);
    assert.equal(v.ok, false);
    assert.match(v.problems[0], /sha256 does not match/);
  });

  test('a stale policy markdown line is detected by comparison with the rule source', () => {
    const md = bySlug['engineering'].markdown.replace('E5. Deny force pushes.', 'E5. Allow force pushes.');
    const parsed = parsePolicyMarkdown(md);
    const e5 = entry.book.rules.find((r) => r.id === 'E5');
    assert.notEqual(parsed.entries.find((x) => x.id === 'E5').text, e5.source);
  });

  test('structural errors are reported', () => {
    const base = entry.book;
    const dupe = editBook(base, { rule: { ...base.rules[0], id: 'E2' } });
    dupe.rules.push({ ...base.rules[1] });
    assert.ok(validateBook(dupe).some((p) => /duplicate rule id E2/.test(p)));
    assert.ok(validateBook(editBook(base, { rule: { ...base.rules[0], overrides: ['E9'] } })).some((p) => /unknown rule E9/.test(p)));
    assert.ok(validateBook(editBook(base, { rule: { ...base.rules[0], when: { action: 'nope' } } })).some((p) => /outside its domain/.test(p)));
    const a = editBook(base, { rule: { ...base.rules[0], overrides: ['E2'] } });
    a.rules[1] = { ...a.rules[1], overrides: ['E1'] };
    assert.ok(validateBook(a).some((p) => /override cycle/.test(p)));
  });

  test('a book above the enumeration limit is refused, not sampled', async () => {
    const { enumerateFacts } = await import('../src/index.mjs');
    assert.throws(() => enumerateFacts(bySlug['png-1997'].entry.book, { limit: 24 }), RangeError);
  });
});
