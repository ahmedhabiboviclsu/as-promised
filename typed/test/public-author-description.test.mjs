// A saved workspace may carry an optional `description` (a historic typed-author export writes one). typed-author and
// typed-init keep it, refuse an unknown or mistyped member, and typed-init still prints the summary members consumers read.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { authorInput, authorRates, authorWorkspace, sealWorkspace } from '../public-author.mjs';
import { handlers } from '../public-author-cli.mjs';
import { replayTypedReceipt } from '../public-review.mjs';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'rates');
const made = [];
const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), 'p34-desc-')); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

const DESCRIPTION = 'Kuwait archive storage: fee per box in dinars (3 decimals), revised from 1 July 2026.';
function kwdWorkspaceWithDescription() {
  const csv = readFileSync(path.join(FIXTURES, 'kwd-archive.csv'), 'utf8');
  const { title, before, after: proposed, profile, facts } = authorRates(csv);
  return { title, description: DESCRIPTION, before, after: proposed, profile, facts };
}
const writeJson = (cwd, name, doc) => { writeFileSync(path.join(cwd, name), JSON.stringify(doc, null, 2)); return name; };

test('a KWD workspace with a description is read, keeps the description in place and reopens the same two cases', async () => {
  const doc = kwdWorkspaceWithDescription();
  const r = authorInput(JSON.stringify(doc));
  assert.equal(r.kind, 'workspace');
  assert.deepEqual(Object.keys(r.workspace), ['title', 'description', 'before', 'after', 'profile', 'facts']);
  assert.equal(r.workspace.description, DESCRIPTION);
  assert.equal(r.report.total, 2);
  assert.equal(r.report.passed, true);
  // the description is not part of the review: the receipt equals the one of the same workspace without it
  const { description, ...plain } = doc;
  assert.equal(sealWorkspace(r.workspace).fingerprint, sealWorkspace(authorWorkspace(plain)).fingerprint);
  assert.equal(sealWorkspace(r.workspace).fingerprint, JSON.parse(readFileSync(path.join(FIXTURES, 'kwd-archive.receipt.json'), 'utf8')).fingerprint);

  const cwd = tmp();
  const file = writeJson(cwd, 'saved.workspace.json', doc);
  const authored = await handlers['typed-author']({ cwd }, [file]);
  assert.equal(authored.exit, 0, authored.stderr);
  assert.deepEqual(JSON.parse(authored.stdout), doc);
  const init = await handlers['typed-init']({ cwd }, [file, 'kwd']);
  assert.equal(init.exit, 0, init.stderr);
  const summary = JSON.parse(init.stdout);
  assert.equal(summary.cases, 2);
  assert.equal(summary.passed, true);
  assert.equal(summary.fingerprint, sealWorkspace(r.workspace).fingerprint);
  assert.deepEqual(JSON.parse(readFileSync(path.join(cwd, 'kwd', 'workspace.json'), 'utf8')), doc);
  const receipt = JSON.parse(readFileSync(path.join(cwd, 'kwd', 'review.receipt.json'), 'utf8'));
  assert.equal(replayTypedReceipt(receipt).ok, true);
  assert.equal(receipt.fingerprint, summary.fingerprint);
});

test('typed-init prints the members consumers read, with the verified receipt file and digest, next to the newer ones', async () => {
  const cwd = tmp();
  writeFileSync(path.join(cwd, 'rates.csv'), readFileSync(path.join(FIXTURES, 'kwd-archive.csv')));
  const init = await handlers['typed-init']({ cwd }, ['rates.csv', 'site']);
  assert.equal(init.exit, 0, init.stderr);
  const s = JSON.parse(init.stdout);
  assert.equal(s.dir, 'site');
  assert.equal(s.open, path.join(cwd, 'site', 'index.html'));
  assert.equal(s.passed, true);
  assert.equal(s.cases, 2);
  assert.match(s.fingerprint, /^[0-9a-f]{64}$/);
  const receiptBytes = readFileSync(path.join(cwd, 'site', 'review.receipt.json'));
  assert.deepEqual(s.verified, { ok: true, file: 'review.receipt.json', sha256: s.files.find((f) => f.name === 'review.receipt.json').sha256, digest: JSON.parse(receiptBytes).evidenceDigest });
  // the newer members are still there
  assert.equal(s.review.total, 2);
  assert.equal(s.receipt.fingerprint, s.fingerprint);
  assert.equal(s.input.kind, 'csv');
  assert.ok(Array.isArray(s.files) && Array.isArray(s.warnings));
});

test('a workspace without a description is the control: an arbitrary invoice workspace still reads and gets no description', async () => {
  const doc = kwdWorkspaceWithDescription();
  delete doc.description;
  const ws = authorWorkspace(doc);
  assert.equal('description' in ws, false);
  const cwd = tmp();
  const file = writeJson(cwd, 'plain.json', doc);
  const init = await handlers['typed-init']({ cwd }, [file, 'plain']);
  assert.equal(init.exit, 0, init.stderr);
  assert.equal('description' in JSON.parse(readFileSync(path.join(cwd, 'plain', 'workspace.json'), 'utf8')), false);
});

test('an unknown member and a mistyped description are still BAD_WORKSPACE', async () => {
  const doc = kwdWorkspaceWithDescription();
  const bad = { ...doc, notes: 'x' };
  assert.throws(() => authorWorkspace(bad), (e) => e.code === 'BAD_WORKSPACE' && e.detail.member === 'notes');
  for (const description of [7, null, true, ['a'], { text: 'x' }, 'x'.repeat(10_001)]) {
    assert.throws(() => authorWorkspace({ ...doc, description }), (e) => e.code === 'BAD_WORKSPACE' && e.detail.member === 'description', JSON.stringify(description)?.slice(0, 30));
  }
  assert.equal(authorWorkspace({ ...doc, description: '' }).description, '');
  const cwd = tmp();
  const file = writeJson(cwd, 'bad.json', { ...doc, description: 7 });
  const r = await handlers['typed-author']({ cwd }, [file]);
  assert.equal(r.exit, 2);
  assert.equal(JSON.parse(r.stderr).error.code, 'BAD_WORKSPACE');
  const r2 = await handlers['typed-init']({ cwd }, [file, 'never']);
  assert.equal(r2.exit, 2);
  assert.throws(() => readFileSync(path.join(cwd, 'never', 'index.html')));
});
