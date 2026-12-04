// `approve candidate.json source.md --reviewed` through the real root command, from a new private client directory.
// A replacement must carry every case the live checked book already protects (by id, same facts, same expected value);
// otherwise approval is refused (exit 1) and the live file, its policy source and the approvals folder keep their bytes.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = path.join(ROOT, 'bin', 'as-promised.mjs');
const made = [];
const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), 'pe-protect-')); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

const run = (argv, cwd) => {
  const r = spawnSync(process.execPath, [ENTRY, ...argv], { cwd, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, out: () => JSON.parse(r.stdout), error: () => JSON.parse(r.stderr).error };
};
const rule = (id, when, then, overrides = []) => ({ id, source: `${id} clause.`, when, then, overrides, status: 'approved' });
const markdown = (book) => `# ${book.name}\n\n${book.rules.map((r) => `${r.id}. ${r.source}`).join('\n\n')}\n`;
const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const seal = (book) => ({ sha256: sha(JSON.stringify(book)), book });

const BASE = {
  name: 'warehouse-intake',
  inputs: { channel: ['walk-in'], vip: [false, true] },
  derived: {},
  rules: [rule('Normal', {}, { decide: 'manual' })],
  precedents: [{ id: 'retain-walk-in', facts: { channel: 'walk-in', vip: false }, expected: 'manual' }],
};
const PHONE_CASE = { id: 'phone-express', facts: { vip: false, channel: 'phone' }, expected: 'express' }; // key order differs on purpose
// The phone rule also reaches vip=true, so that fact set needs its own named case before the change can be approved.
const PHONE_CASE_VIP = { id: 'phone-express-vip', facts: { channel: 'phone', vip: true }, expected: 'express' };
const WITH_PHONE = {
  ...BASE,
  inputs: { channel: ['walk-in', 'phone'], vip: [false, true] },
  rules: [rule('Normal', {}, { decide: 'manual' }), rule('Phone', { channel: 'phone' }, { decide: 'express' }, ['Normal'])],
  precedents: [...BASE.precedents, PHONE_CASE, PHONE_CASE_VIP],
};

/** A private client directory with the checked live book and its matching policy source. */
function client(book = BASE) {
  const cwd = tmp();
  mkdirSync(path.join(cwd, 'rulebooks'));
  mkdirSync(path.join(cwd, 'policies'));
  writeFileSync(path.join(cwd, 'rulebooks', 'warehouse-intake.json'), `${JSON.stringify(seal(book), null, 2)}\n`);
  writeFileSync(path.join(cwd, 'policies', 'warehouse-intake.md'), markdown(book));
  return cwd;
}
const stage = (cwd, name, book) => {
  writeFileSync(path.join(cwd, `${name}.json`), `${JSON.stringify(book, null, 2)}\n`);
  writeFileSync(path.join(cwd, `${name}.md`), markdown(book));
};
const LIVE = (cwd) => path.join(cwd, 'rulebooks', 'warehouse-intake.json');
/** Every file below the client directory except the staged candidates, as { relative path: bytes } (folders as '<dir>'). */
function state(cwd) {
  const out = {};
  for (const rel of readdirSync(cwd, { recursive: true }).map(String).sort()) {
    if (/^(cand|dropped|rewritten|renamed|reordered)\./.test(rel)) continue;
    const abs = path.join(cwd, rel);
    out[rel.replaceAll('\\', '/')] = statSync(abs).isDirectory() ? '<dir>' : readFileSync(abs, 'utf8');
  }
  return out;
}
test('a valid promotion replaces the checked book and answers {name, sha256} bound to the new file', () => {
  const cwd = client();
  stage(cwd, 'cand', WITH_PHONE);
  const r = run(['approve', 'cand.json', 'cand.md', '--reviewed'], cwd);
  assert.equal(r.status, 0, r.stderr);
  const out = r.out();
  assert.equal(out.status, 'applied');
  assert.equal(out.name, 'warehouse-intake');
  const file = JSON.parse(readFileSync(LIVE(cwd), 'utf8'));
  assert.equal(out.sha256, file.sha256);
  assert.equal(out.sha256, sha(JSON.stringify(file.book)), 'the digest binds the accepted book');
  assert.deepEqual(file.book, WITH_PHONE);
  assert.notEqual(out.sha256, '2c48fba204b40fbd7086afba423e6c355b19f7497d33ebcf04d37b1cd17f3d0f', 'the digest is computed, not fixed');
  assert.equal(readFileSync(path.join(cwd, 'policies', 'warehouse-intake.md'), 'utf8'), markdown(WITH_PHONE));
  // A retry is safe and answers the same name and digest.
  const again = run(['approve', 'cand.json', 'cand.md', '--reviewed'], cwd);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.out().status, 'already-applied');
  assert.deepEqual([again.out().name, again.out().sha256], [out.name, out.sha256]);
});

test('dropping only the newly protected case is refused with exit 1 and nothing changes, also after an earlier legitimate addition', () => {
  const cwd = client();
  stage(cwd, 'cand', WITH_PHONE);
  assert.equal(run(['approve', 'cand.json', 'cand.md', '--reviewed'], cwd).status, 0);

  const dropped = { ...WITH_PHONE, precedents: BASE.precedents }; // decisions all still match; the promise is gone
  stage(cwd, 'dropped', dropped);
  const before = state(cwd);
  const bytes = readFileSync(LIVE(cwd), 'utf8');
  for (const argv of [['approve', 'dropped.json', 'dropped.md', '--reviewed'], ['approve', 'dropped.json', 'dropped.md', '--reviewed', 'Ahmed']]) {
    const r = run(argv, cwd);
    assert.equal(r.status, 1, r.stderr);
    const out = r.out();
    assert.equal(out.status, 'refused');
    assert.ok(out.blockers.some((b) => b.code === 'protected-case-removed' && b.precedent === 'phone-express'), JSON.stringify(out.blockers));
    assert.equal(out.sha256, undefined);
  }
  assert.equal(readFileSync(LIVE(cwd), 'utf8'), bytes);
  assert.deepEqual(state(cwd), before, 'no file, policy source or approval record changed');
  assert.ok(JSON.parse(bytes).book.precedents.some((p) => p.id === 'phone-express'));
});

test('a rewritten expectation, rewritten facts, or a renamed id is refused even when today\'s decisions match', () => {
  const cwd = client();
  stage(cwd, 'cand', WITH_PHONE);
  assert.equal(run(['approve', 'cand.json', 'cand.md', '--reviewed'], cwd).status, 0);
  const before = state(cwd);
  const variants = {
    rewritten: [{ ...BASE.precedents[0], expected: 'express' }, 'protected-case-expectation-changed'],
    renamed: [{ ...BASE.precedents[0], id: 'retain-walk-in-2' }, 'protected-case-removed'],
  };
  for (const [name, [replacement, code]] of Object.entries(variants)) {
    // `rewritten` also changes what the book decides, so keep the rule set equal to the live one and only edit the case.
    stage(cwd, name, { ...WITH_PHONE, precedents: [replacement, PHONE_CASE] });
    const r = run(['approve', `${name}.json`, `${name}.md`, '--reviewed'], cwd);
    assert.equal(r.status, 1, `${name}: ${r.stderr}`);
    assert.ok(r.out().blockers.some((b) => b.code === code), `${name}: ${JSON.stringify(r.out().blockers)}`);
    assert.deepEqual(state(cwd), before, name);
  }
  // Same expected value, but different facts under the same id (the candidate decides the new facts identically).
  stage(cwd, 'rewritten', { ...WITH_PHONE, precedents: [{ ...PHONE_CASE, facts: { channel: 'phone', vip: true } }, BASE.precedents[0]] });
  const facts = run(['approve', 'rewritten.json', 'rewritten.md', '--reviewed'], cwd);
  assert.equal(facts.status, 1, facts.stderr);
  assert.ok(facts.out().blockers.some((b) => b.code === 'protected-case-facts-changed' && b.precedent === 'phone-express'));
  assert.deepEqual(state(cwd), before);
});

test('case facts are compared as values: a different key order carries the case and is approved', () => {
  const cwd = client();
  stage(cwd, 'cand', WITH_PHONE);
  assert.equal(run(['approve', 'cand.json', 'cand.md', '--reviewed'], cwd).status, 0);
  const reordered = {
    ...WITH_PHONE,
    rules: [rule('Normal', {}, { decide: 'manual' }), rule('Phone', { channel: 'phone' }, { decide: 'express' }, ['Normal']), rule('Vip', { channel: 'phone', vip: true }, { decide: 'express' }, ['Normal'])],
    precedents: [{ id: 'phone-express', expected: 'express', facts: { channel: 'phone', vip: false } }, { id: 'phone-express-vip', expected: 'express', facts: { vip: true, channel: 'phone' } }, { expected: 'manual', facts: { vip: false, channel: 'walk-in' }, id: 'retain-walk-in' }],
  };
  stage(cwd, 'reordered', reordered);
  const r = run(['approve', 'reordered.json', 'reordered.md', '--reviewed'], cwd);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.out().sha256, JSON.parse(readFileSync(LIVE(cwd), 'utf8')).sha256);
});

test('the historical file form answers a missing --reviewed with exit 1 and writes nothing', () => {
  const cwd = client();
  stage(cwd, 'cand', WITH_PHONE);
  const before = state(cwd);
  const r = run(['approve', 'cand.json', 'cand.md'], cwd);
  assert.equal(r.status, 1);
  assert.equal(r.error().code, 'needs-approval');
  assert.deepEqual(state(cwd), before);
});

test('a candidate that breaks a protected promise is still refused (exit 1) and a wrong digest still fails', () => {
  const cwd = client();
  stage(cwd, 'cand', { ...BASE, precedents: [{ ...BASE.precedents[0], expected: 'express' }] });
  const before = state(cwd);
  const r = run(['approve', 'cand.json', 'cand.md', '--reviewed'], cwd);
  assert.equal(r.status, 1);
  assert.equal(r.out().status, 'refused');
  const wrong = run(['approve', 'cand.json', 'cand.md', '0'.repeat(64), '--reviewed'], cwd);
  assert.equal(wrong.status, 2);
  assert.equal(wrong.error().code, 'digest-mismatch');
  assert.deepEqual(state(cwd), before);
});
