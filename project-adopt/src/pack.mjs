// init-pack: write a standalone starter into a destination that does not exist yet.
// Two forms share the same refusals and rollback:
//   initPack(slug, dir)     the native pack catalog (shipping-credit, and its older name parcel-credit).
//   initStarter(slug, dir)  the public starter for any valid slug: the checked book, source, app and tests carry that slug.
// Neither overwrites, merges or deletes anything that was already there.
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const PACKS_DIR = join(HERE, '..', 'packs');
// The canonical promise checker, copied byte for byte into the starter as lib/audit.mjs.
export const AUDIT_PATH = join(HERE, '..', '..', 'src', 'audit.mjs');
// The public starter embeds the dependency-free engine used by offline policy replay.
const ENGINE_PATH = new URL('../../web/public/js/features/replay-compat-engine.mjs', import.meta.url);
const TEMPLATES = join(HERE, '..', 'templates');
const APP_TEMPLATE = join(TEMPLATES, 'pack-app.mjs');
const TEST_TEMPLATE = join(TEMPLATES, 'pack-test.txt');
const README_TEMPLATE = join(TEMPLATES, 'pack-readme.md');
const APP_IMPORT = "import { rcCompileBook, rcDecide, rcErrorsOf, rcValidateBook } from '../../web/public/js/features/replay-compat-engine.mjs';";
/** The licence the starter ships with its runtime, copied from the checkout's LICENSE. */
export const LICENSE_PATH = join(HERE, '..', '..', 'LICENSE');
/** The policy the public starter is built from: the native shipping-credit rulebook, renamed for each starter. */
const SOURCE_RULEBOOK = 'shipping-credit';

export const PACKS = Object.freeze({
  'shipping-credit': Object.freeze({
    name: 'shipping-credit',
    title: 'Shipping credit rules: eight starter scenarios and two protected examples',
    dir: join(PACKS_DIR, 'shipping-credit'),
  }),
});
/** Older names that still resolve to a pack. */
export const ALIASES = Object.freeze({ 'parcel-credit': 'shipping-credit' });
/** A pack name is a slug: lowercase letters, digits and single hyphens, at most 64 characters. */
export const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

export class PackError extends Error {
  constructor(code, message) { super(message); this.name = 'PackError'; this.code = code; }
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function walk(root, rel = '') {
  const out = [];
  for (const entry of readdirSync(join(root, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walk(root, r));
    else if (entry.isFile()) out.push(r);
    else throw new PackError('bad-pack', `pack contains a non-file entry: ${r}`);
  }
  return out.sort();
}

/** Resolve a slug to a pack. Throws PackError('bad-slug') for a malformed name, 'unknown-pack' for a valid one that is not offered. */
export function resolvePack(slug) {
  if (typeof slug !== 'string' || !SLUG.test(slug)) throw new PackError('bad-slug', `${JSON.stringify(slug)} is not a valid pack name; use lowercase letters, digits and hyphens (for example shipping-credit)`);
  const name = Object.hasOwn(ALIASES, slug) ? ALIASES[slug] : slug;
  if (!Object.hasOwn(PACKS, name)) throw new PackError('unknown-pack', `unknown pack ${JSON.stringify(slug)}; available: ${Object.keys(PACKS).join(', ')}`);
  return PACKS[name];
}

/** The files a pack would write, as [{path, bytes}]. Pure read. */
export function packFiles(slug) {
  const pack = resolvePack(slug);
  const files = walk(pack.dir).map((p) => ({ path: p, bytes: readFileSync(join(pack.dir, p)) }));
  files.push({ path: 'lib/audit.mjs', bytes: readFileSync(AUDIT_PATH) });
  return files.sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** Refuse a destination inside the native pack sources. */
function refuseInsidePacks(target) {
  const packRoot = resolve(PACKS_DIR);
  if (target === packRoot || target.startsWith(packRoot + sep)) throw new PackError('bad-target', 'the destination may not be inside the pack sources');
}

/** Refuse a path that exists (file, directory, symbolic link) or cannot be created below a file. Writes nothing. */
function freshTarget(target) {
  let existing = null;
  try { existing = lstatSync(target); } catch (e) {
    if (e.code === 'ENOTDIR') throw new PackError('refused', `${target} cannot be created: a parent of it is a file; nothing was written`);
    if (e.code !== 'ENOENT') throw e;
  }
  if (existing) {
    throw new PackError('refused', `${target} already exists${existing.isSymbolicLink() ? ' (a symbolic link)' : existing.isDirectory() ? ' (a directory)' : ''}; nothing was written. Choose a destination that does not exist`);
  }
}

/**
 * Write {path, bytes} files under a new `target`, exclusively. If a write fails part-way, only the highest directory
 * this call created is removed.
 */
function writeNewTree(target, files) {
  // The highest directory this call will create, so a failed run removes exactly that and nothing else.
  let firstNew = null;
  for (let d = target; ; d = dirname(d)) {
    try { lstatSync(d); break; } catch (e) { if (e.code !== 'ENOENT') throw e; firstNew = d; }
    if (dirname(d) === d) break;
  }
  try {
    for (const f of files) {
      const dest = join(target, ...f.path.split('/'));
      if (relative(target, dest).startsWith('..')) throw new PackError('bad-pack', `unsafe path in pack: ${f.path}`);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, f.bytes, { flag: 'wx' });
    }
  } catch (e) {
    if (firstNew) rmSync(firstNew, { recursive: true, force: true });
    if (e instanceof PackError) throw e;
    if (e.code === 'EEXIST') throw new PackError('refused', `a file appeared at ${e.path} while writing; rolled back what this run created`);
    throw e;
  }
}

/**
 * Create the native pack at `dir`. The destination must not exist: an existing file, directory (even an empty one)
 * or symbolic link is refused and nothing is written. If a write fails part-way, only what this call created is
 * removed.
 */
export function initPack(slug, dir) {
  if (typeof dir !== 'string' || dir === '') throw new PackError('bad-target', 'init-pack needs a destination that does not exist yet');
  const pack = resolvePack(slug);
  const files = packFiles(slug);
  const target = resolve(dir);
  refuseInsidePacks(target);
  freshTarget(target);
  writeNewTree(target, files);
  return { pack: pack.name, dir: target, files: files.map((f) => f.path), auditSha256: sha256(files.find((f) => f.path === 'lib/audit.mjs').bytes) };
}

function assertStarterSlug(slug) {
  if (typeof slug !== 'string' || !SLUG.test(slug)) {
    throw new PackError('bad-slug', `${JSON.stringify(slug)} is not a valid starter name; use lowercase letters, digits and hyphens (for example parcel-credit)`);
  }
}

/** Embed the portable engine while keeping queryPack and createPackApp as the only public exports. */
function starterApp() {
  const template = readFileSync(APP_TEMPLATE, 'utf8');
  if (template.split(APP_IMPORT).length !== 2) throw new PackError('bad-pack', 'the starter app must import the portable engine exactly once');
  const engine = readFileSync(ENGINE_PATH, 'utf8');
  if (/^\s*import\s/m.test(engine)) throw new PackError('bad-pack', 'the portable engine must not import anything');
  return template.replace(APP_IMPORT, () => engine.replace(/^export (?=(?:const|function|class) )/gm, ''));
}

/** The starter's files for one slug, as [{path, bytes}] sorted by path. Pure read. */
export function starterFiles(slug) {
  assertStarterSlug(slug);
  const source = JSON.parse(readFileSync(join(PACKS[SOURCE_RULEBOOK].dir, 'rulebooks', `${SOURCE_RULEBOOK}.json`), 'utf8')).book;
  const book = { ...source, name: slug };
  const fill = (text, value) => text.split('__SLUG__').join(value);
  const pretty = (value) => `${JSON.stringify(value, null, 2)}\n`;
  const contents = [
    ['app.mjs', starterApp()],
    ['LICENSE-As-Promised.txt', readFileSync(LICENSE_PATH, 'utf8')],
    ['package.json', pretty({ name: slug, version: '0.1.0', private: true, type: 'module', scripts: { start: 'node app.mjs', test: 'node --test tests/shipping.test.mjs' } })],
    ['README.md', fill(readFileSync(README_TEMPLATE, 'utf8'), slug)],
    [`policies/${slug}.md`, `# ${slug}\n\n${book.rules.map((r) => `${r.id}. ${r.source}`).join('\n\n')}\n`],
    [`rulebooks/${slug}.json`, pretty({ sha256: sha256(JSON.stringify(book)), book })],
    ['tests/shipping.test.mjs', fill(readFileSync(TEST_TEMPLATE, 'utf8'), JSON.stringify(slug))],
  ];
  return contents
    .map(([path, text]) => ({ path, bytes: Buffer.from(text, 'utf8') }))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
}

/**
 * Create the public starter at `dir`, a folder that must not exist. Same refusals and rollback as initPack.
 * Returns the paths the caller reports: { name, directory, book, source, tests, app, project }.
 */
export function initStarter(slug, dir) {
  const files = starterFiles(slug);
  if (typeof dir !== 'string' || dir === '') throw new PackError('bad-target', 'init-pack needs a destination folder');
  const target = resolve(dir);
  refuseInsidePacks(target);
  freshTarget(target);
  writeNewTree(target, files);
  return {
    name: slug,
    directory: target,
    book: join(target, 'rulebooks', `${slug}.json`),
    source: join(target, 'policies', `${slug}.md`),
    tests: join(target, 'tests', 'shipping.test.mjs'),
    app: join(target, 'app.mjs'),
    project: basename(target),
  };
}
