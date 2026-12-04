// Reading, generating, writing and checking the catalog files.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AMENDMENTS, CATALOG } from './definitions.mjs';
import { assignments, domainSize, renderPolicyMarkdown, sealBook } from './core.mjs';
import { buildExhibit, renderExhibitHtml } from './exhibit.mjs';

/** The package-default catalog directory (the parent of src/). */
export const CATALOG_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
export const AMENDMENT_FORMAT = 'catalog-amendment/1';
export const INDEX_FORMAT = 'catalog-index/1';
export const ASSIGNMENTS_FORMAT = 'catalog-assignments/1';

const json = (v) => JSON.stringify(v, null, 2) + '\n';

/** All catalog files as { relativePath: text }, generated from the definitions. */
export function generateFiles() {
  const files = {};
  const index = [];
  const all = [];
  for (const def of CATALOG) {
    const sealed = sealBook(def.book);
    files[`rulebooks/${def.slug}.json`] = json(sealed);
    files[`policies/${def.slug}.md`] = renderPolicyMarkdown(def.book, def.markdown);
    const rows = assignments(def.book);
    for (const r of rows) all.push({ slug: def.slug, ...r });
    index.push({
      slug: def.slug,
      title: def.title,
      notice: def.notice,
      sha256: sealed.sha256,
      rulebook: `rulebooks/${def.slug}.json`,
      policy: `policies/${def.slug}.md`,
      rules: def.book.rules.length,
      assignments: domainSize(def.book),
      amendment: AMENDMENTS.some((a) => a.slug === def.slug) ? `amendments/${def.slug}.json` : null,
      exhibit: AMENDMENTS.some((a) => a.slug === def.slug) ? { json: `exhibits/${def.slug}.json`, html: `exhibits/${def.slug}.html` } : null,
    });
  }
  for (const a of AMENDMENTS) {
    const def = CATALOG.find((d) => d.slug === a.slug);
    files[`amendments/${a.slug}.json`] = json({
      format: AMENDMENT_FORMAT,
      slug: a.slug,
      title: a.title,
      approvals: { recorded: false, approvedBy: null },
      prior: sealBook(a.prior),
      broad: { label: a.broad.label, ...sealBook(a.broad.book) },
      scoped: { label: a.scoped.label, ...sealBook(a.scoped.book) },
      scenario: a.scenario,
      ...(a.bookings ? { bookings: a.bookings } : {}),
    });
    const ex = buildExhibit(a, { notice: def.notice });
    files[`exhibits/${a.slug}.json`] = json(ex);
    files[`exhibits/${a.slug}.html`] = renderExhibitHtml(ex);
  }
  files['assignments.json'] = json({ format: ASSIGNMENTS_FORMAT, total: all.length, assignments: all });
  files['index.json'] = json({ format: INDEX_FORMAT, total: all.length, policies: index });
  return files;
}

/** Write every generated file under `dir`. Overwrites files this module owns. */
export function writeCatalog(dir = CATALOG_DIR) {
  const files = generateFiles();
  for (const [rel, text] of Object.entries(files)) {
    const path = join(dir, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text, 'utf8');
  }
  return Object.keys(files);
}

/** Compare the files in `dir` with the generated ones. Returns { missing, different, extra }. */
export function checkCatalog(dir = CATALOG_DIR) {
  const files = generateFiles();
  const missing = [];
  const different = [];
  for (const [rel, text] of Object.entries(files)) {
    const path = join(dir, rel);
    if (!existsSync(path)) missing.push(rel);
    else if (readFileSync(path, 'utf8') !== text) different.push(rel);
  }
  const extra = [];
  for (const sub of ['rulebooks', 'policies', 'amendments', 'exhibits']) {
    if (!existsSync(join(dir, sub))) continue;
    for (const f of readdirSync(join(dir, sub))) if (!(`${sub}/${f}` in files)) extra.push(`${sub}/${f}`);
  }
  return { ok: !missing.length && !different.length && !extra.length, missing, different, extra };
}

const read = (dir, rel) => JSON.parse(readFileSync(join(dir, rel), 'utf8'));

/** Load the catalog from disk: index, rulebooks (as stored), policy texts, amendments and exhibits. */
export function loadCatalog(dir = CATALOG_DIR) {
  const index = read(dir, 'index.json');
  return {
    index,
    policies: index.policies.map((p) => ({
      ...p,
      entry: read(dir, p.rulebook),
      markdown: readFileSync(join(dir, p.policy), 'utf8'),
      amendmentDoc: p.amendment ? read(dir, p.amendment) : null,
      exhibitDoc: p.exhibit ? read(dir, p.exhibit.json) : null,
      exhibitHtml: p.exhibit ? readFileSync(join(dir, p.exhibit.html), 'utf8') : null,
    })),
    assignments: read(dir, 'assignments.json'),
  };
}
