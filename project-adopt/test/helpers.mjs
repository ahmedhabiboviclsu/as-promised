import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureRevisionSource } from '../src/sources.mjs';
import { runReport } from '../src/report.mjs';

export const MODULE = join(dirname(fileURLToPath(import.meta.url)), '..');
export const PACK = join(MODULE, 'packs', 'shipping-credit');

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const pretty = (v) => `${JSON.stringify(v, null, 2)}\n`;

/** The starter's own rulebook, as the test fixture for a legacy checked finite document. */
export const shippingBook = () => structuredClone(JSON.parse(readFileSync(join(PACK, 'rulebooks', 'shipping-credit.json'), 'utf8')).book);
export const sealed = (book) => pretty({ sha256: sha256(JSON.stringify(book)), book });
export const rawBook = (book) => pretty(book);
export const markdownOf = (book) => `# ${book.name}\n\n${book.rules.map((r) => `${r.id}. ${r.source}\n`).join('\n')}`;

/** Files of one revision holding a checked finite rulebook with its companion Markdown. */
export const finiteFiles = (book = shippingBook(), { raw = false, name = book.name } = {}) => ({
  [`rulebooks/${name}.json`]: raw ? rawBook(book) : sealed(book),
  [`policies/${name}.md`]: markdownOf(book),
  'README.md': 'unrelated\n',
});

/** Run the report on two in-memory file maps. */
export async function review(baseFiles, headFiles, profile = 'legacy') {
  return runReport({
    profile, base: 'base', head: 'head',
    sources: { base: fixtureRevisionSource({ commit: 'base', files: baseFiles }), head: fixtureRevisionSource({ commit: 'head', files: headFiles }) },
  });
}

export const errorsOf = (r) => (r.result ? r.result.findings.filter((f) => f.level === 'error').map((f) => f.code) : []);

/** A temp folder removed by `done()`. */
export function tmp(prefix = 'project-adopt-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}

export function writeTree(root, files) {
  for (const [p, text] of Object.entries(files)) {
    const full = join(root, ...p.split('/'));
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
}

/** A small public typed policy: fee = days * rate. Inputs are finite, so exhaustive review works. */
export const typedPolicy = (rate, extra = {}) => ({
  format: 'loom-typed-1', name: 'late-fee', primaryGoal: 'fee',
  inputs: { band: { type: 'enum', values: ['a', 'b'] }, days: { type: 'integer', min: 0, max: 3 } },
  steps: [{ id: 'Fee', source: 'The fee is the rate times the days late.', expr: { op: 'mul', args: [{ ref: 'days' }, rate] } }],
  outputs: { fee: 'Fee' },
  ...extra,
});
export const typedFiles = (policy, review) => ({
  'calculation-policies/late-fee.json': pretty(policy),
  ...(review === undefined ? {} : { 'calculation-policies/late-fee.review.json': pretty(review) }),
});
