// Public rate authoring on the file system: typed-init projects, all-or-nothing creation, and the three CLI handlers.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compilePublicTyped } from '../public-runtime.mjs';
import { replayTypedReceipt } from '../public-review.mjs';
import { authorRates, formatRatesCsv, ratesTemplate, templateModel } from '../public-author.mjs';
import { createProject, initProject, readInputFile } from '../public-author-node.mjs';
import { handlers, typedAuthor, typedInit, typedTemplate } from '../public-author-cli.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const made = [];
const FS = { mkdirSync, writeFileSync, renameSync };
const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), 'p34-author-')); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const put = (cwd, name, data) => { writeFileSync(path.join(cwd, name), data); return name; };
const listing = (dir) => readdirSync(dir).sort();
const sha = (b) => createHash('sha256').update(b).digest('hex');
const parseErr = (r) => JSON.parse(r.stderr).error;
const rejects = async (p, code) => assert.rejects(p, (e) => e.code === code, `expected ${code}`);

// ---- typed-init --------------------------------------------------------------------------------------------------

test('typed-init from a CSV writes index.html, workspace.json, review.receipt.json and the original rates.csv', async () => {
  const cwd = tmp();
  const csvBytes = Buffer.from(`\uFEFF${formatRatesCsv({ ...templateModel('museum'), title: 'Musée, "été"' })}`, 'utf8');
  put(cwd, 'rates.csv', csvBytes);
  const r = await initProject('rates.csv', 'out/proj', { cwd });
  assert.deepEqual(listing(path.join(cwd, 'out', 'proj')), ['index.html', 'rates.csv', 'review.receipt.json', 'workspace.json']);
  assert.deepEqual(r.files.map((f) => f.name), ['index.html', 'workspace.json', 'review.receipt.json', 'rates.csv']);
  for (const f of r.files) {
    const bytes = readFileSync(path.join(cwd, 'out', 'proj', f.name));
    assert.equal(bytes.length, f.bytes, f.name);
    assert.equal(sha(bytes), f.sha256, f.name);
  }
  assert.ok(readFileSync(path.join(cwd, 'out', 'proj', 'rates.csv')).equals(csvBytes), 'rates.csv is the input, byte for byte');
  const ws = JSON.parse(readFileSync(path.join(cwd, 'out', 'proj', 'workspace.json'), 'utf8'));
  assert.deepEqual(Object.keys(ws), ['title', 'before', 'after', 'profile', 'facts']);
  assert.equal(ws.title, 'Musée, "été"');
  assert.deepEqual(ws, authorRates(csvBytes.toString('utf8')));
  // the receipt is retrievable and verifiable through typed/public-review
  const receipt = JSON.parse(readFileSync(path.join(cwd, 'out', 'proj', 'review.receipt.json'), 'utf8'));
  const replay = replayTypedReceipt(receipt);
  assert.equal(replay.ok, true);
  assert.equal(replay.passed, true);
  assert.deepEqual([receipt.before, receipt.after, receipt.profile], [ws.before, ws.after, ws.profile]);
  assert.equal(r.receipt.fingerprint, receipt.fingerprint);
  assert.deepEqual(r.review, { passed: true, total: 4, changed: 2, explanationOnly: 2, unchanged: 0, failures: 0 });
  // the calculator is one self-contained file
  const html = readFileSync(path.join(cwd, 'out', 'proj', 'index.html'), 'utf8');
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /Content-Security-Policy[^>]*default-src 'none'/);
  assert.doesNotMatch(html, /<(?:script|link|img|iframe)\b[^>]*\b(?:src|href)=/i);
  assert.doesNotMatch(html, /https?:\/\/[^"' <)]*\.(?:js|css)/i);
  assert.match(html, /<input id="file" type="file"/);
  // the page embeds the prebuilt runtime exactly as offline-runtime/build.mjs wrote it, with no module registry and no blob: script policy
  const runtime = readFileSync(path.join(ROOT, 'typed', 'generated', 'worksheet-runtime.js'), 'utf8');
  assert.ok(html.includes(runtime), 'the prebuilt runtime is embedded byte for byte');
  assert.doesNotMatch(html, /id="loom-modules"/);
  assert.doesNotMatch(html, /script-src[^;"]*blob:/);
  assert.equal(html.match(/<\/script/gi).length, 3, 'only the three script elements close');
  // workspace.json is accepted again as input
  const again = await initProject(path.join('out', 'proj', 'workspace.json'), 'second', { cwd });
  assert.deepEqual(listing(path.join(cwd, 'second')), ['index.html', 'review.receipt.json', 'workspace.json']);
  assert.equal(again.input.kind, 'workspace');
  assert.equal(readFileSync(path.join(cwd, 'second', 'workspace.json'), 'utf8'), readFileSync(path.join(cwd, 'out', 'proj', 'workspace.json'), 'utf8'));
});

test('typed-init never overwrites: an existing directory or file is refused and left exactly as it was', async () => {
  const cwd = tmp();
  put(cwd, 'rates.csv', ratesTemplate());
  mkdirSync(path.join(cwd, 'full'));
  put(path.join(cwd, 'full'), 'keep.txt', 'mine');
  mkdirSync(path.join(cwd, 'empty'));
  put(cwd, 'afile', 'x');
  for (const dir of ['full', 'empty', 'afile']) {
    await rejects(initProject('rates.csv', dir, { cwd }), 'DIR_EXISTS');
  }
  assert.equal(readFileSync(path.join(cwd, 'full', 'keep.txt'), 'utf8'), 'mine');
  assert.deepEqual(listing(path.join(cwd, 'full')), ['keep.txt']);
  assert.deepEqual(listing(path.join(cwd, 'empty')), []);
  assert.equal(readFileSync(path.join(cwd, 'afile'), 'utf8'), 'x');
  assert.deepEqual(listing(cwd), ['afile', 'empty', 'full', 'rates.csv']);
});

test('typed-init leaves nothing behind when the input is bad', async () => {
  const cwd = tmp();
  put(cwd, 'bad.csv', 'type,name\npolicy,\n');
  put(cwd, 'bad.json', '{"title":"x"}');
  put(cwd, 'latin1.csv', Buffer.from([0x74, 0x79, 0x70, 0x65, 0x2c, 0xe9, 0x0a]));
  for (const [file, code] of [['bad.csv', 'RATES_INVALID'], ['bad.json', 'BAD_WORKSPACE'], ['nope.csv', 'FILE_NOT_FOUND'], ['latin1.csv', 'BAD_ENCODING']]) {
    await rejects(initProject(file, path.join('new', 'deep', 'dir'), { cwd }), code);
  }
  assert.deepEqual(listing(cwd), ['bad.csv', 'bad.json', 'latin1.csv']);
});

test('a UTF-16 file (a Windows shell redirect) is read as text and rates.csv is written as UTF-8', async () => {
  const cwd = tmp();
  const text = ratesTemplate('museum');
  put(cwd, 'u16.csv', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]));
  const r = await initProject('u16.csv', 'proj', { cwd });
  assert.equal(readFileSync(path.join(cwd, 'proj', 'rates.csv'), 'utf8'), text);
  assert.equal(r.title, 'Museum admission');
  const input = readInputFile('u16.csv', { cwd });
  assert.equal(input.text, text);
});

// ---- all or nothing ------------------------------------------------------------------------------------------------

test('a failure at any step removes the staging directory and every directory it had to create', () => {
  const files = [{ name: 'a.txt', data: 'a' }, { name: 'b.txt', data: 'b' }, { name: 'c.txt', data: 'c' }];
  const real = {};
  for (const step of ['mkdir-parent', 'mkdir-stage', 'write-1', 'write-2', 'write-3', 'rename']) {
    const cwd = tmp();
    put(cwd, 'sentinel', 'x');
    let writes = 0, mkdirs = 0;
    const boom = (code) => Object.assign(new Error(`injected ${step}`), { code });
    const fs = FS;
    const ops = {
      mkdir: (p, o) => { mkdirs++; if ((step === 'mkdir-parent' && mkdirs === 2) || (step === 'mkdir-stage' && mkdirs === 3)) throw boom('EACCES'); return fs.mkdirSync(p, o); },
      write: (p, d, o) => { writes++; if (step === `write-${writes}`) throw boom('ENOSPC'); return fs.writeFileSync(p, d, o); },
      rename: (a, b) => { if (step === 'rename') throw boom('EPERM'); return fs.renameSync(a, b); },
    };
    assert.throws(() => createProject(path.join('p', 'q', 'proj'), files, { cwd, ops }), (e) => e.code === 'WRITE_FAILED' && /removed/.test(e.message) && !e.detail.left, step);
    assert.deepEqual(listing(cwd), ['sentinel'], `${step}: nothing is left`);
    real[step] = true;
  }
  assert.equal(Object.keys(real).length, 6);
});

test('a parent that already exists is kept when the write fails; a rollback that cannot finish says what is left', () => {
  const cwd = tmp();
  mkdirSync(path.join(cwd, 'exists'));
  const fs = FS;
  let n = 0;
  const failing = { write: (p, d, o) => { if (++n === 2) throw Object.assign(new Error('x'), { code: 'EIO' }); return fs.writeFileSync(p, d, o); } };
  assert.throws(() => createProject('exists/proj', [{ name: 'a', data: '1' }, { name: 'b', data: '2' }], { cwd, ops: failing }), { code: 'WRITE_FAILED' });
  assert.deepEqual(listing(path.join(cwd, 'exists')), []);
  const stuck = { write: () => { throw Object.assign(new Error('x'), { code: 'EIO' }); }, rm: () => { throw new Error('locked'); } };
  assert.throws(() => createProject('exists/proj2', [{ name: 'a', data: '1' }], { cwd, ops: stuck }), (e) => e.code === 'WRITE_FAILED' && e.detail.left.length === 1);
  for (const f of listing(path.join(cwd, 'exists'))) assert.match(f, /^\.proj2\.loom-/);
});

test('createProject checks again just before the rename and refuses bad names', () => {
  const cwd = tmp();
  const fs = FS;
  const ops = { write: (p, d, o) => { fs.writeFileSync(p, d, o); mkdirSync(path.join(cwd, 'raced')); } };
  assert.throws(() => createProject('raced', [{ name: 'a', data: '1' }], { cwd, ops }), { code: 'DIR_EXISTS' });
  assert.deepEqual(listing(cwd), ['raced']);
  assert.deepEqual(listing(path.join(cwd, 'raced')), []);
  assert.throws(() => createProject('x', [{ name: '../escape', data: '1' }], { cwd }), { code: 'BAD_ARGUMENT' });
  assert.throws(() => createProject('  ', [], { cwd }), { code: 'BAD_ARGUMENT' });
});

// ---- the command handlers --------------------------------------------------------------------------------------

test('typed-template: the CSV on stdout, a list, a name, --out without overwriting, and usage errors', async () => {
  const cwd = tmp();
  const def = await typedTemplate({ cwd }, []);
  assert.equal(def.exit, 0);
  assert.equal(def.stdout, ratesTemplate('fulfillment'));
  assert.equal(def.stderr, '');
  assert.equal((await typedTemplate({ cwd }, ['museum'])).stdout, ratesTemplate('museum'));
  assert.equal((await typedTemplate({ cwd }, ['--json'])).stdout, ratesTemplate('fulfillment'));
  const list = JSON.parse((await typedTemplate({ cwd }, ['--list'])).stdout);
  assert.equal(list.default, 'fulfillment');
  assert.deepEqual(list.templates.map((t) => t.name), ['conservation', 'museum', 'minimal', 'fulfillment']);
  const unknown = await typedTemplate({ cwd }, ['nope']);
  assert.equal(unknown.exit, 2);
  assert.equal(parseErr(unknown).code, 'UNKNOWN_TEMPLATE');
  assert.equal((await typedTemplate({ cwd }, ['a', 'b'])).exit, 2);
  assert.equal((await typedTemplate({ cwd }, ['--wat'])).exit, 2);
  assert.equal((await typedTemplate({ cwd }, ['--out'])).exit, 2);
  const w = await typedTemplate({ cwd }, ['--out', 'sub/rates.csv']);
  assert.equal(w.exit, 0);
  assert.equal(readFileSync(path.join(cwd, 'sub', 'rates.csv'), 'utf8'), ratesTemplate('fulfillment'));
  assert.equal(JSON.parse(w.stdout).written, 'sub/rates.csv');
  const again = await typedTemplate({ cwd }, ['museum', '--out=sub/rates.csv']);
  assert.equal(again.exit, 2);
  assert.equal(parseErr(again).code, 'FILE_EXISTS');
  assert.equal(readFileSync(path.join(cwd, 'sub', 'rates.csv'), 'utf8'), ratesTemplate('fulfillment'));
});

test('typed-author: a CSV or a workspace.json (or stdin) gives { title, before, after, profile, facts }', async () => {
  const cwd = tmp();
  put(cwd, 'rates.csv', ratesTemplate());
  const r = await typedAuthor({ cwd }, ['rates.csv']);
  assert.equal(r.exit, 0, r.stderr);
  const ws = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(ws), ['title', 'before', 'after', 'profile', 'facts']);
  assert.deepEqual(ws, authorRates(ratesTemplate()));
  assert.equal(compilePublicTyped(ws.after).evaluate(ws.facts).outputs.rate, 725);
  put(cwd, 'workspace.json', r.stdout);
  assert.equal((await typedAuthor({ cwd }, ['workspace.json'])).stdout, r.stdout);
  const viaStdin = await typedAuthor({ cwd, stdin: [Buffer.from(ratesTemplate())] }, ['-']);
  assert.equal(viaStdin.stdout, r.stdout);
  const out = await typedAuthor({ cwd }, ['rates.csv', '--out', 'made.json']);
  assert.equal(JSON.parse(out.stdout).written, 'made.json');
  assert.equal(readFileSync(path.join(cwd, 'made.json'), 'utf8'), r.stdout);
  const clash = await typedAuthor({ cwd }, ['rates.csv', '--out', 'made.json']);
  assert.equal(parseErr(clash).code, 'FILE_EXISTS');
});

test('typed-author refuses a bad file with a coded error, and the old --form shape with usage', async () => {
  const cwd = tmp();
  put(cwd, 'bad.csv', `${ratesTemplate().replace('2026-09-01', '2026-02-30')}`);
  const r = await typedAuthor({ cwd }, ['bad.csv']);
  assert.equal(r.exit, 2);
  assert.equal(r.stdout, '');
  const e = parseErr(r);
  assert.equal(e.code, 'RATES_INVALID');
  assert.ok(e.details.issues.some((i) => i.code === 'BAD_DATE' && i.line === 5));
  assert.equal(parseErr(await typedAuthor({ cwd }, ['missing.csv'])).code, 'FILE_NOT_FOUND');
  assert.equal(parseErr(await typedAuthor({ cwd }, [])).code, 'usage');
  assert.equal(parseErr(await typedAuthor({ cwd }, ['a', 'b'])).code, 'usage');
  const form = await typedAuthor({ cwd }, ['--form', 'form.json', '--out', 'x.json']);
  assert.equal(form.exit, 2);
  assert.equal(parseErr(form).code, 'usage');
  assert.deepEqual(listing(cwd), ['bad.csv']);
});

test('typed-init <input> <DIR> and typed-init <DIR>: positional behavior, refusal and the summary', async () => {
  const cwd = tmp();
  put(cwd, 'rates.csv', ratesTemplate());
  const r = await typedInit({ cwd }, ['rates.csv', 'proj']);
  assert.equal(r.exit, 0, r.stderr);
  const s = JSON.parse(r.stdout);
  assert.equal(s.dir, 'proj');
  assert.equal(s.input.kind, 'csv');
  assert.deepEqual(s.review, { passed: true, total: 6, changed: 1, explanationOnly: 5, unchanged: 0, failures: 0 });
  assert.deepEqual(s.facts, { category: 'press', serviceDate: '2026-09-16' });
  assert.deepEqual(listing(path.join(cwd, 'proj')), ['index.html', 'rates.csv', 'review.receipt.json', 'workspace.json']);
  const sample = await typedInit({ cwd }, ['fromsample']);
  assert.equal(sample.exit, 0, sample.stderr);
  assert.equal(readFileSync(path.join(cwd, 'fromsample', 'rates.csv'), 'utf8'), ratesTemplate());
  const clash = await typedInit({ cwd }, ['rates.csv', 'proj']);
  assert.equal(clash.exit, 2);
  assert.equal(parseErr(clash).code, 'DIR_EXISTS');
  assert.equal((await typedInit({ cwd }, ['fromsample'])).exit, 2);
  assert.equal(parseErr(await typedInit({ cwd }, [])).code, 'usage');
  assert.equal(parseErr(await typedInit({ cwd }, ['a', 'b', 'c'])).code, 'usage');
  assert.equal(parseErr(await typedInit({ cwd }, ['--force', 'x'])).code, 'usage');
  const viaStdin = await typedInit({ cwd, stdin: [ratesTemplate('minimal')] }, ['-', 'fromstdin']);
  assert.equal(viaStdin.exit, 0, viaStdin.stderr);
  assert.equal(JSON.parse(viaStdin.stdout).title, 'Flat fee schedule');
  assert.equal(existsSync(path.join(cwd, 'x')), false);
});

test('the handler table is the three public verbs', () => {
  assert.deepEqual(Object.keys(handlers).sort(), ['typed-author', 'typed-init', 'typed-template']);
  for (const f of Object.values(handlers)) assert.equal(typeof f, 'function');
});
