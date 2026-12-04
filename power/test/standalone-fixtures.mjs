// Fixtures for the tests that run a PACKED copy of the Power (scripts/pack.mjs) in a project that has nothing to do with
// this checkout. Everything lives under one temporary directory that the caller removes with `cleanup()`.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pack } from '../scripts/pack.mjs';

export const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const repoRoot = resolve(pluginRoot, '..');
export const sha256 = (text) => createHash('sha256').update(text).digest('hex');
export const json = (v) => JSON.stringify(v);

const rule = (id, source, when, then, overrides = [], status = 'approved') => ({ id, source, when, then, overrides, status });

/** A small shop book with a protected promise, and its labeled Markdown. */
export const SHOP = {
  name: 'shop',
  inputs: { size: ['s', 'l'], member: [true, false] },
  derived: {},
  rules: [
    rule('S1', 'Orders ship standard.', {}, { decide: 'standard' }),
    rule('S2', 'Members ship free.', { member: true }, { decide: 'free' }, ['S1']),
  ],
  precedents: [{ id: 'member', facts: { size: 's', member: true }, expected: 'free' }],
};
export const shopMarkdown = (book = SHOP) => `# ${book.name}\n\n${book.rules.map((r) => `${r.id}. ${r.source}`).join('\n\n')}\n`;
/** The historical checked envelope { sha256, book }: no embedded source, so it is trusted only beside its companion. */
export const checked = (book) => ({ sha256: sha256(JSON.stringify(book)), book });

/** Write a project: rulebooks/<name>.json and, with `markdown`, policies/<name>.md. `form`: checked | book | raw | book-source. */
export function writeBook(dir, book, { form = 'checked', markdown = true } = {}) {
  mkdirSync(join(dir, 'rulebooks'), { recursive: true });
  const doc = form === 'checked' ? checked(book) : form === 'book' ? { book } : form === 'book-source' ? { book, source: shopMarkdown(book) } : book;
  writeFileSync(join(dir, 'rulebooks', `${book.name}.json`), `${json(doc)}\n`);
  if (markdown) {
    mkdirSync(join(dir, 'policies'), { recursive: true });
    writeFileSync(join(dir, 'policies', `${book.name}.md`), shopMarkdown(book));
  }
}

/**
 * A temporary world: <tmp>/anywhere/loom-rebuild-review (a packed Power, a path with a space in a parent), <tmp>/project (an
 * unrelated project), and decoys of the developer checkout that a lookup by the old rules would have found.
 */
export function makeWorld({ decoys = true } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'loom-standalone-'));
  const power = join(tmp, 'any where', 'loom-rebuild-review');
  const packed = pack(power);
  const project = join(tmp, 'project');
  mkdirSync(project, { recursive: true });
  const marker = join(tmp, 'DECOY-WAS-LOADED');
  if (decoys) {
    // A "as-promised" package in every place the earlier search path looked: beside the Power's parent, above it, and in the
    // project's node_modules. Loading any module from one of them writes the marker and throws.
    const poison = `import { writeFileSync } from 'node:fs'; writeFileSync(${json(marker)}, 'loaded'); throw new Error('a decoy checkout was loaded');\n`;
    for (const root of [join(tmp, 'any where'), tmp, join(project, 'node_modules', 'as-promised')]) {
      for (const [rel, text] of [['package.json', json({ name: 'as-promised', version: '0.0.0', type: 'module' })], ['workspace/src/workspace.mjs', poison], ['finite/scope-fast.mjs', poison], ['typed/public-runtime.mjs', poison], ['replay-compat/src/replay.mjs', poison], ['catalog/rulebooks/decoy.json', '{}']]) {
        mkdirSync(dirname(join(root, rel)), { recursive: true });
        writeFileSync(join(root, rel), text);
      }
    }
  }
  return {
    tmp, power, project, packed, marker,
    server: join(power, 'server', 'index.mjs'),
    decoyLoaded: () => existsSync(marker),
    cleanup: () => rmSync(tmp, { recursive: true, force: true }),
  };
}

/** Environment for a server process: nothing that points at a checkout. */
export function cleanEnv(extra = {}) {
  const e = { ...process.env };
  for (const k of ['LOOM_PROJECT_DIR', 'LOOM_POWER_DIR', 'LOOM_POWER_UNDER_TEST', 'PRECEDENT_LOOM_RULEBOOKS', 'LOOM_WORKSPACE_DIR', 'LOOM_CATALOG_DIR', 'LOOM_DRAFTS_DIR', 'PRECEDENT_LOOM_DRAFTS', 'NODE_TEST_CONTEXT']) delete e[k];
  return { ...e, ...extra };
}

export const readText = (file) => readFileSync(file, 'utf8');
export { cpSync, existsSync };
