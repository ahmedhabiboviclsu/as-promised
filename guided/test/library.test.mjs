// Rule library, without a browser: the address, the pure helpers, the published source endpoint and the whole library read from the
// real registry through the same snapshot and local consult the page uses. Expected results come from the stored catalog files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './helpers.mjs';
import {
  isLibraryHash, libraryHash, readLibraryState, orderBooks, firstFacts, carryFacts, factsFor, describeCase, humanize, valueLabel, outcomeLabel,
} from '../../web/public/js/features/rule-library.mjs';
import { createClient } from '../../web/public/js/features/public-consult-model.mjs';
import { handleConsultApi, noteParts, resetConsultApiCache } from '../../web/features/public-consult-api.mjs';
import { allDestinations, isGuidedDeskHash } from '../../web/public/js/features/guided-nav.mjs';
import { filterDestinations } from '../../web/public/js/features/guided-model.mjs';

const stored = JSON.parse(readFileSync(join(ROOT, 'catalog', 'assignments.json'), 'utf8')).assignments;
const rulebook = (slug) => JSON.parse(readFileSync(join(ROOT, 'catalog', 'rulebooks', `${slug}.json`), 'utf8')).book;

/** The page's client, with fetch answered by the real consult API in this process. */
function client() {
  resetConsultApiCache();
  const fetch = async (url, init = {}) => {
    const r = handleConsultApi({ method: init.method ?? 'GET', path: String(url), body: init.body ? JSON.parse(init.body) : undefined });
    return { ok: r.status < 300, status: r.status, json: async () => r.body };
  };
  return { c: createClient({ fetch, base: '/api/consult' }), fetch };
}

test('the address: library view, book and facts, and the view is not the desk', () => {
  assert.equal(isLibraryHash('#/guided?view=library'), true);
  assert.equal(isLibraryHash('#/guided?view=library&book=png-1997&fact.colour_type=indexed'), true);
  assert.equal(isLibraryHash('#/guided?view=timeline'), false);
  assert.equal(isLibraryHash('#/guided'), false);
  assert.equal(isGuidedDeskHash('#/guided?view=library'), false, 'the desk sections are not offered on the library');
  assert.equal(isGuidedDeskHash('#/guided?booking=LA-204'), true);
  const h = libraryHash({ book: 'kiroween-prizes', facts: { requested: 'bonus', holds_main: true } });
  assert.equal(h, '#/guided?view=library&book=kiroween-prizes&fact.requested=bonus&fact.holds_main=true');
  assert.deepEqual(readLibraryState(h), { book: 'kiroween-prizes', facts: { requested: 'bonus', holds_main: 'true' } });
});

test('first values, carried facts and the address are matched to what the book really lists', async () => {
  const { c } = client();
  const books = orderBooks((await c.loadBooks()).books);
  assert.deepEqual(books.map((b) => b.slug), ['engineering', 'airline-refunds', 'kiro-workspace-demo', 'kiroween-prizes', 'png-1997'], 'Engineering first, then the registry order');
  const by = Object.fromEntries(books.map((b) => [b.slug, b]));
  assert.deepEqual(firstFacts(by.engineering), { action: 'ordinary_edit' });
  assert.deepEqual(firstFacts(by['kiroween-prizes']), { requested: 'overall', holds_main: false, all_students: false });
  assert.deepEqual(firstFacts(by['png-1997']), { colour_type: 'grayscale', bit_depth: '1' });
  // a fact stays only for a field the new book has, with a value it lists; everything else starts at the first value
  assert.deepEqual(carryFacts(by['png-1997'], { action: 'read' }), { colour_type: 'grayscale', bit_depth: '1' });
  assert.deepEqual(carryFacts(by.engineering, { colour_type: 'indexed', bit_depth: '8' }), { action: 'ordinary_edit' });
  assert.deepEqual(carryFacts(by.engineering, { action: 'read' }), { action: 'read' }, 'a compatible fact is kept');
  assert.deepEqual(carryFacts(by.engineering, { action: 'rebase' }), { action: 'ordinary_edit' }, 'a value the book does not list is not kept');
  // address text becomes real values, a yes/no value is a boolean
  assert.deepEqual(factsFor(by['kiroween-prizes'], { requested: 'bonus', holds_main: 'true', all_students: 'maybe', nope: 'x' }), { requested: 'bonus', holds_main: true, all_students: false });
});

test('labels: the words an owner reads, never the raw value', () => {
  assert.deepEqual(['ordinary_edit', 'force_push', 'grayscale-alpha', '16'].map(humanize), ['Ordinary edit', 'Force push', 'Grayscale-alpha', '16']);
  assert.deepEqual([true, false].map(valueLabel), ['Yes', 'No']);
  assert.deepEqual(['allow', 'allowed', 'full_refund', 'partial_refund', 'escalate', 'no_refund'].map(outcomeLabel), ['Allow', 'Allowed', 'Full refund', 'Partial refund', 'Refer to a human reviewer', 'No refund']);
});

test('every case of every registered book: the library reads the stored catalog (outcome, deciding rules, cited sentences) with no further request', async () => {
  const { c } = client();
  const books = (await c.loadBooks()).books;
  let cases = 0;
  for (const book of books) {
    assert.ok(await c.loadSnapshot(book), `${book.slug} has a checked snapshot`);
    const after = c.stats.requests;
    const rules = rulebook(book.slug).rules;
    for (const row of stored.filter((a) => a.slug === book.slug)) {
      const view = describeCase(c.consultLocal(book, 'trace', row.facts));
      assert.equal(view.kind, row.kind === 'decided' ? 'decision' : row.kind, `${book.slug} #${row.n}`);
      assert.equal(view.outcome, row.outcome ?? null, `${book.slug} #${row.n}`);
      assert.deepEqual(view.deciding, row.deciding, `${book.slug} #${row.n}`);
      for (const r of view.rows) assert.equal(r.source, rules.find((x) => x.id === r.id).source, 'the quoted sentence is the stored rule text');
      assert.deepEqual(view.rows.filter((r) => r.role === 'decides').map((r) => r.id), row.deciding.filter((id) => view.rows.some((r) => r.id === id && r.role === 'decides')), 'the deciding rows');
      cases++;
    }
    assert.equal(c.stats.requests, after, `${book.slug}: the whole book is read with no request`);
  }
  assert.equal(cases, 146);
});

test('roles: R6 over R1 for a cancelled basic fare, with the overridden rows named', async () => {
  const { c } = client();
  const airline = (await c.loadBooks()).books.find((b) => b.slug === 'airline-refunds');
  await c.loadSnapshot(airline);
  const v = describeCase(c.consultLocal(airline, 'trace', { fare: 'basic', disruption: 'cancelled', cancelled_within_24h: false, ticket_state: 'unused' }));
  const role = Object.fromEntries(v.rows.map((r) => [r.id, r.role]));
  assert.equal(v.label, 'Full refund');
  assert.deepEqual(v.deciding, ['R6']);
  assert.equal(role.R6, 'decides');
  assert.equal(role.R1, 'overridden');
  assert.deepEqual(v.rows.find((r) => r.id === 'R1').overriddenBy.includes('R6'), true);
  assert.ok(v.rows.find((r) => r.id === 'R6').overrides.includes('R1'), 'R6 names what it overrides');
  assert.equal(role.R11, 'overridden', 'the reviewer fallback is suppressed');
});

test('published source: clauses equal the sealed rules; notes and links are the published ones; drift and unknown books are refused', () => {
  resetConsultApiCache();
  const listed = handleConsultApi({ path: '/api/consult/books' }).body.books;
  const src = (slug, revision) => handleConsultApi({ path: `/api/consult/source/${slug}/${revision}` });
  for (const b of listed) {
    const r = src(b.slug, b.revision);
    assert.equal(r.status, 200, b.slug);
    assert.equal(r.body.format, 'public-consult-source/1');
    assert.deepEqual(r.body.clauses, rulebook(b.slug).rules.map((x) => ({ id: x.id, text: x.source })), `${b.slug}: the published clauses are the rules`);
  }
  const prizes = listed.find((b) => b.slug === 'kiroween-prizes');
  const notes = src('kiroween-prizes', prizes.revision).body.notes;
  assert.deepEqual(notes, [{ parts: [{ text: 'Scope: prize stacking and the student-team condition, assuming other contest eligibility requirements are satisfied. ' }, { text: 'Official rules', href: 'https://kiroween.devpost.com/rules' }] }]);
  const png = listed.find((b) => b.slug === 'png-1997');
  assert.deepEqual(src('png-1997', png.revision).body.notes[0].parts.at(-1), { text: 'https://www.rfc-editor.org/rfc/rfc2083#section-4.1.1', href: 'https://www.rfc-editor.org/rfc/rfc2083#section-4.1.1' });
  assert.equal(src('png-1997', '0'.repeat(64)).status, 409);
  assert.equal(src('nope', prizes.revision).status, 404);
  assert.equal(src('png-1997', 'zz').status, 400);
  assert.equal(handleConsultApi({ method: 'POST', path: `/api/consult/source/png-1997/${png.revision}`, body: {} }).status, 405);
});

test('the trace lists deciding rules first, then overridden rules, keeping the engine order in each group', async () => {
  const { c } = client();
  const books = (await c.loadBooks()).books;
  const bookOf = (slug) => books.find((b) => b.slug === slug);
  for (const slug of ['airline-refunds', 'kiroween-prizes']) await c.loadSnapshot(bookOf(slug));
  const rank = { decides: 0, overridden: 1 };
  const group = (v) => v.rows.map((r) => rank[r.role] ?? 2);
  for (const a of stored.filter((x) => x.slug === 'airline-refunds' || x.slug === 'kiroween-prizes')) {
    const raw = c.consultLocal(bookOf(a.slug), 'trace', a.facts);
    const v = describeCase(raw);
    assert.deepEqual(group(v), [...group(v)].sort((x, y) => x - y), `${a.slug} #${a.n}: groups in order`);
    assert.deepEqual(v.order, raw.trace.map((t) => t.id), `${a.slug} #${a.n}: the engine's order is kept`);
    assert.deepEqual([...v.rows.map((r) => r.id)].sort(), [...v.order].sort(), `${a.slug} #${a.n}: the same rows`);
  }
  const ids = (slug, n) => describeCase(c.consultLocal(bookOf(slug), 'trace', stored.find((x) => x.slug === slug && x.n === n).facts)).rows.map((r) => r.id);
  const before = (list, a, b) => list.indexOf(a) < list.indexOf(b);
  assert.ok(before(ids('airline-refunds', 4), 'R5', 'R11'), 'R5 before R11');
  const r6 = ids('airline-refunds', 24);
  assert.deepEqual(r6, ['R6', 'R1', 'R10', 'R11', 'R5'], 'R6 before R10, R11, R5');
  assert.ok(before(ids('kiroween-prizes', 16), 'P5', 'P2'), 'P5 before P2');
});


test('note parts: markdown links and bare links become real links; trailing punctuation and other schemes are not links', () => {
  assert.deepEqual(noteParts('See [rules](https://a.example/r) now.'), [{ text: 'See ' }, { text: 'rules', href: 'https://a.example/r' }, { text: ' now.' }]);
  assert.deepEqual(noteParts('Cited at https://b.example/x#y.'), [{ text: 'Cited at ' }, { text: 'https://b.example/x#y', href: 'https://b.example/x#y' }, { text: '.' }]);
  assert.deepEqual(noteParts('Click [me](javascript:alert(1)) or ftp://c.example'), [{ text: 'Click [me](javascript:alert(1)) or ftp://c.example' }]);
});

test('finder: the exact library search ranks the library first and the teaching and timeline destinations are unchanged', () => {
  const d = allDestinations({ onGuidedPage: false });
  const first = (q) => filterDestinations(d, q)[0]?.id;
  for (const q of ['rule library', 'Rule Library', 'rule  library', 'RULE LIBRARY']) assert.equal(first(q), 'rule-library', q);
  assert.equal(filterDestinations(d, 'rule library').some((x) => x.id === 'teach-shipping'), false);
  assert.equal(first('teach shipping'), 'teach-shipping');
  assert.equal(first('shipping'), 'teach-shipping');
  assert.equal(first('policy changes'), 'policy-changes');
  assert.equal(d.find((x) => x.id === 'rule-library').href, '#/guided?view=library');
});
