// The rate authoring verbs through the real root process (bin/as-promised.mjs), from a synthetic directory, with the
// inherited environment. Nothing here touches Git, the network or a browser.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = path.join(ROOT, 'bin', 'as-promised.mjs');
const made = [];
const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), 'p34-root-')); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

function run(argv, { cwd = tmp(), input } = {}) {
  const r = spawnSync(process.execPath, [ENTRY, ...argv], { cwd, encoding: 'utf8', input });
  return { cwd, status: r.status, stdout: r.stdout, stderr: r.stderr, out: () => JSON.parse(r.stdout), error: () => JSON.parse(r.stderr).error };
}
const put = (cwd, name, data) => { writeFileSync(path.join(cwd, name), data); return name; };
const HEADER = 'type,name,category,from,through,current,proposed,date,expected,currency,categoryField,dateField,source';

test('typed-template prints the CSV: default, named, listed, and to a file without overwriting', () => {
  const cwd = tmp();
  const def = run(['typed-template'], { cwd });
  assert.equal(def.status, 0, def.stderr);
  assert.equal(def.stderr, '');
  assert.equal(def.stdout.split(/\r?\n/)[0], HEADER);
  assert.match(def.stdout, /^policy,Fulfillment rates,,,,,,,,USD,service,serviceDate,\r$/m);
  assert.equal(def.stdout, run(['typed-template', 'fulfillment'], { cwd }).stdout);
  assert.match(run(['typed-template', 'museum'], { cwd }).stdout, /^policy,Museum admission,/m);
  assert.deepEqual(run(['typed-template', '--list'], { cwd }).out().templates.map((t) => t.name), ['conservation', 'museum', 'minimal', 'fulfillment']);
  assert.equal(run(['typed-template', 'museum', '--out', 'm.csv'], { cwd }).out().written, 'm.csv');
  assert.equal(readFileSync(path.join(cwd, 'm.csv'), 'utf8'), run(['typed-template', 'museum'], { cwd }).stdout);
  const clash = run(['typed-template', '--out', 'm.csv'], { cwd });
  assert.equal(clash.status, 2);
  assert.equal(clash.error().code, 'FILE_EXISTS');
  assert.equal(run(['public', 'typed-template'], { cwd }).stdout, def.stdout);
});

test('typed-author -> typed-review: the authored policies pass the public review through the root process', () => {
  const cwd = tmp();
  put(cwd, 'rates.csv', run(['typed-template', 'conservation']).stdout);
  const ws = run(['typed-author', 'rates.csv'], { cwd });
  assert.equal(ws.status, 0, ws.stderr);
  const doc = ws.out();
  assert.equal(doc.title, 'Conservation charges');
  put(cwd, 'before.json', JSON.stringify(doc.before));
  put(cwd, 'after.json', JSON.stringify(doc.after));
  put(cwd, 'profile.json', JSON.stringify(doc.profile));
  const review = run(['typed-review', 'before.json', 'after.json', 'profile.json'], { cwd });
  assert.equal(review.status, 0, review.stderr);
  assert.equal(review.out().passed, true);
  assert.equal(review.out().total, 6);
  put(cwd, 'facts.json', JSON.stringify(doc.facts));
  const b = run(['typed-eval', 'before.json', 'facts.json', '--evidence', 'result'], { cwd }).out();
  const a = run(['typed-eval', 'after.json', 'facts.json', '--evidence', 'result'], { cwd }).out();
  assert.deepEqual([b.outputs.rate, a.outputs.rate], [600, 725]);
});

test('typed-init: the receipt is retrievable through typed-replay, and nothing is overwritten', () => {
  const cwd = tmp();
  put(cwd, 'rates.csv', run(['typed-template', 'conservation']).stdout);
  const init = run(['typed-init', 'rates.csv', 'site'], { cwd });
  assert.equal(init.status, 0, init.stderr);
  assert.deepEqual(readdirSync(path.join(cwd, 'site')).sort(), ['index.html', 'rates.csv', 'review.receipt.json', 'workspace.json']);
  assert.equal(init.out().receipt.fingerprint, JSON.parse(readFileSync(path.join(cwd, 'site', 'review.receipt.json'), 'utf8')).fingerprint);
  const replay = run(['typed-replay', path.join('site', 'review.receipt.json')], { cwd });
  assert.equal(replay.status, 0, replay.stderr);
  assert.equal(replay.out().verified, true);
  assert.equal(replay.out().report.passed, true);
  // the same workspace.json the page offers for download starts a second project
  const second = run(['typed-init', path.join('site', 'workspace.json'), 'site2'], { cwd });
  assert.equal(second.status, 0, second.stderr);
  assert.equal(readFileSync(path.join(cwd, 'site2', 'workspace.json'), 'utf8'), readFileSync(path.join(cwd, 'site', 'workspace.json'), 'utf8'));
  const before = readFileSync(path.join(cwd, 'site', 'index.html'));
  const clash = run(['typed-init', 'rates.csv', 'site'], { cwd });
  assert.equal(clash.status, 2);
  assert.equal(clash.stdout, '');
  assert.equal(clash.error().code, 'DIR_EXISTS');
  assert.ok(readFileSync(path.join(cwd, 'site', 'index.html')).equals(before));
  assert.deepEqual(readdirSync(cwd).sort(), ['rates.csv', 'site', 'site2']);
});

test('typed-init <DIR> starts from the conservation sample; typed-author reads stdin; positional mistakes are usage errors', () => {
  const cwd = tmp();
  const s = run(['typed-init', 'sample'], { cwd });
  assert.equal(s.status, 0, s.stderr);
  assert.equal(readFileSync(path.join(cwd, 'sample', 'rates.csv'), 'utf8'), run(['typed-template', 'conservation']).stdout);
  const viaStdin = run(['typed-author', '-'], { cwd, input: run(['typed-template', 'minimal']).stdout });
  assert.equal(viaStdin.status, 0, viaStdin.stderr);
  assert.equal(viaStdin.out().title, 'Flat fee schedule');
  for (const argv of [['typed-init'], ['typed-init', 'a', 'b', 'c'], ['typed-author'], ['typed-author', 'a', 'b'], ['typed-template', 'a', 'b'], ['typed-init', '--force', 'x', 'y']]) {
    const r = run(argv, { cwd });
    assert.equal(r.status, 2, argv.join(' '));
    assert.equal(r.error().code, 'usage', argv.join(' '));
  }
  assert.deepEqual(readdirSync(cwd).sort(), ['sample']);
});

test('a bad CSV is refused with its issues and writes nothing; a Windows UTF-16 redirect is read', () => {
  const cwd = tmp();
  const good = run(['typed-template', 'conservation']).stdout;
  put(cwd, 'bad.csv', good.replace('2025-12-31', '2025-12-30'));
  const r = run(['typed-init', 'bad.csv', path.join('new', 'dir')], { cwd });
  assert.equal(r.status, 2);
  const e = r.error();
  assert.equal(e.code, 'RATES_INVALID');
  assert.ok(e.details.issues.some((i) => i.code === 'GAP' && /2025-12-31/.test(i.message)));
  assert.equal(existsSync(path.join(cwd, 'new')), false);
  put(cwd, 'u16.csv', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(good, 'utf16le')]));
  const ok = run(['typed-author', 'u16.csv'], { cwd });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.out().title, 'Conservation charges');
});

test('the native forms are untouched: native typed-template, typed-workflows template and the native typed-init', () => {
  const cwd = tmp();
  assert.deepEqual(run(['native', 'typed-template', '--list'], { cwd }).out().forms, ['fixed', 'percentage', 'capped', 'variants', 'schedule']);
  assert.deepEqual(run(['typed-workflows', 'template', '--list'], { cwd }).out().forms, ['fixed', 'percentage', 'capped', 'variants', 'schedule']);
  const init = run(['native', 'typed-init', 'starter'], { cwd });
  assert.equal(init.status, 0, init.stderr);
  assert.deepEqual(readdirSync(path.join(cwd, 'starter')).sort(), ['README.txt', 'facts.json', 'policy.typed.json']);
});
