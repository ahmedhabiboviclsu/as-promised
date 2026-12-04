// `approve` through the real root command, from a new private client directory. A changed decision is promoted only when a
// protected case of the replacement names exactly those facts with the new result. Otherwise the command exits 1 and the live
// checked book, its policy source and the approvals folder keep their bytes. A named change, a wording-only change and an
// unchanged book are still approved. Fixtures use the warehouse example: `phone` orders change from manual to express.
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
const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), 'pe-adjudicate-')); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

const run = (argv, cwd) => {
  const r = spawnSync(process.execPath, [ENTRY, ...argv], { cwd, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, out: () => JSON.parse(r.stdout) };
};
const rule = (id, when, then, overrides = [], source = `${id} clause.`) => ({ id, source, when, then, overrides, status: 'approved' });
const markdown = (book) => `# ${book.name}\n\n${book.rules.map((r) => `${r.id}. ${r.source}`).join('\n\n')}\n`;
const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const seal = (book) => ({ sha256: sha(JSON.stringify(book)), book });

const WALK_IN = { channel: 'walk-in', vip: false };
const BASE = {
  name: 'warehouse-intake',
  inputs: { channel: ['walk-in', 'phone'], vip: [false, true] },
  derived: {},
  rules: [rule('Normal', {}, { decide: 'manual' })],
  precedents: [{ id: 'retain-walk-in', facts: WALK_IN, expected: 'manual' }],
};
// The phone override changes both phone fact sets from manual to express.
const PHONE_RULE = rule('Phone', { channel: 'phone' }, { decide: 'express' }, ['Normal']);
const PHONE_CASES = [
  { id: 'phone-standard', facts: { vip: false, channel: 'phone' }, expected: 'express' },
  { id: 'phone-vip', facts: { channel: 'phone', vip: true }, expected: 'express' },
];
const UNNAMED = { ...BASE, rules: [...BASE.rules, PHONE_RULE] };
const NAMED = { ...UNNAMED, precedents: [...BASE.precedents, ...PHONE_CASES] };

/** A private client directory holding the live checked book and its policy source. */
function client(book = BASE) {
  const cwd = tmp();
  mkdirSync(path.join(cwd, 'rulebooks'));
  mkdirSync(path.join(cwd, 'policies'));
  writeFileSync(path.join(cwd, 'rulebooks', 'warehouse-intake.json'), `${JSON.stringify(seal(book), null, 2)}\n`);
  writeFileSync(path.join(cwd, 'policies', 'warehouse-intake.md'), markdown(book));
  return cwd;
}
const stage = (cwd, name, book, text = markdown(book)) => {
  writeFileSync(path.join(cwd, `${name}.json`), `${JSON.stringify(book, null, 2)}\n`);
  writeFileSync(path.join(cwd, `${name}.md`), text);
};
const LIVE = (cwd) => path.join(cwd, 'rulebooks', 'warehouse-intake.json');
/** Every file below the client directory except the staged candidates, as { relative path: bytes } (folders as '<dir>'). */
function state(cwd) {
  const out = {};
  for (const rel of readdirSync(cwd, { recursive: true }).map(String).sort()) {
    if (/^cand\./.test(rel)) continue;
    const abs = path.join(cwd, rel);
    out[rel.replaceAll('\\', '/')] = statSync(abs).isDirectory() ? '<dir>' : readFileSync(abs, 'utf8');
  }
  return out;
}

test('an unnamed phone override that changes manual to express is refused with exit 1; the live bytes stay', () => {
  const cwd = client();
  stage(cwd, 'cand', UNNAMED);
  const before = state(cwd);
  const r = run(['approve', 'cand.json', 'cand.md', '--reviewed'], cwd);
  assert.equal(r.status, 1, r.stdout);
  const out = r.out();
  assert.equal(out.status, 'refused');
  const block = out.blockers.find((b) => b.code === 'unadjudicated-change');
  assert.ok(block, JSON.stringify(out.blockers));
  assert.equal(block.changes.length, 2);
  assert.ok(block.changes.every((c) => c.facts.channel === 'phone' && c.before === 'decision:manual' && c.after === 'decision:express'), JSON.stringify(block.changes));
  assert.deepEqual(state(cwd), before, 'nothing was written: the book, its source and the approvals folder are unchanged');
  assert.equal(JSON.parse(readFileSync(LIVE(cwd), 'utf8')).book.rules.length, 1);
});

test('the same phone override with both changed fact sets named as protected cases is approved and those cases are stored', () => {
  const cwd = client();
  stage(cwd, 'cand', NAMED);
  const r = run(['approve', 'cand.json', 'cand.md', '--reviewed'], cwd);
  assert.equal(r.status, 0, r.stdout || r.stderr);
  assert.equal(r.out().status, 'applied');
  const live = JSON.parse(readFileSync(LIVE(cwd), 'utf8'));
  assert.deepEqual(live.book, NAMED);
  for (const c of PHONE_CASES) assert.deepEqual(live.book.precedents.find((p) => p.id === c.id), c, `${c.id} is stored`);
  assert.equal(live.sha256, sha(JSON.stringify(NAMED)));
});

test('a wording-only amendment (same decisions, reworded rule text) is approved and its Markdown is replaced', () => {
  const cwd = client();
  const reworded = { ...BASE, rules: [rule('Normal', {}, { decide: 'manual' }, [], 'Walk-in and other orders are manual.')] };
  stage(cwd, 'cand', reworded);
  const r = run(['approve', 'cand.json', 'cand.md', '--reviewed'], cwd);
  assert.equal(r.status, 0, r.stdout || r.stderr);
  assert.equal(r.out().status, 'applied');
  assert.equal(readFileSync(path.join(cwd, 'policies', 'warehouse-intake.md'), 'utf8'), markdown(reworded));
});
