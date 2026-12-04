// Test helper: a fresh, user-created compact catalog in a private temp directory, holding one sealed edition.
// The consult API serves it like any catalog (index entry + sealed rulebook with matching SHA-256).
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

/** The default compact edition: two fields, three rules, a gap when nothing applies. */
export function compactBook(name = 'lab-returns', note = '') {
  return {
    name,
    inputs: { item: ['book', 'gift_card', 'perishable'], opened: [false, true] },
    derived: {},
    rules: [
      { id: 'R1', source: `Unopened items may be returned.${note}`, when: { opened: false }, then: { decide: 'accept' }, overrides: [], status: 'approved' },
      { id: 'R2', source: 'Gift cards are never returned.', when: { item: 'gift_card' }, then: { decide: 'refuse' }, overrides: ['R1'], status: 'approved' },
      { id: 'R3', source: 'Opened perishable items are refused.', when: { item: 'perishable', opened: true }, then: { decide: 'refuse' }, overrides: [], status: 'approved' },
    ],
    precedents: [{ id: 'p1', facts: { item: 'gift_card', opened: false }, expected: 'refuse' }],
  };
}

/** Write (or rewrite) the one-book catalog in `dir`. Returns the book's revision. */
export function writeEdition(dir, book = compactBook(), slug = book.name) {
  const revision = sha(JSON.stringify(book));
  mkdirSync(join(dir, 'rulebooks'), { recursive: true });
  writeFileSync(join(dir, 'rulebooks', `${slug}.json`), JSON.stringify({ sha256: revision, book }, null, 2));
  writeFileSync(join(dir, 'index.json'), JSON.stringify({ format: 'catalog-index/1', total: 1, policies: [{ slug, title: `User edition ${slug}`, notice: 'Created by a test. No approval by a person is recorded.', sha256: revision, rulebook: `rulebooks/${slug}.json`, rules: book.rules.length }] }, null, 2));
  return revision;
}

/** A new private catalog directory with one edition. `remove()` deletes only that directory. */
export function freshCatalog(book = compactBook()) {
  const dir = mkdtempSync(join(tmpdir(), 'pc-edition-'));
  const revision = writeEdition(dir, book);
  return { dir, revision, slug: book.name, remove: () => rmSync(dir, { recursive: true, force: true }) };
}
