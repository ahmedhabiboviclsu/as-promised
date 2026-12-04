import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync, cpSync, utimesSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { request } from 'node:http';

let ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
if (!existsSync(join(ROOT, 'lib', 'audit.mjs'))) {
  const { initPack } = await import('../../../src/pack.mjs');
  const staging = mkdtempSync(join(tmpdir(), 'shipping-credit-assembled-'));
  after(() => rmSync(staging, { recursive: true, force: true }));
  ROOT = join(staging, 'project');
  initPack('shipping-credit', ROOT);
}
const library = name => import(pathToFileURL(join(ROOT, 'lib', name)).href);
const { discover, readRulebook, coverage, checkPromises, allCases, bookChecksum, parseSource } = await library('rulebook.mjs');
const { consult } = await library('consult.mjs');
const { parseMatrix, checkMatrix, exportMatrix, importMatrix } = await library('matrix.mjs');
const { startConsultServer } = await library('server.mjs');

const NAME = 'shipping-credit';
const S1 = 'A shipment earns no service credit unless a listed exception applies.';
const S2 = 'A late priority shipment earns a service credit in either zone.';
const book = () => readRulebook(ROOT, NAME);
const cli = (args, cwd = ROOT, root = ROOT) => spawnSync(process.execPath, [join(root, 'cli.mjs'), ...args], { cwd, encoding: 'utf8' });

async function withCopy(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'shipping-credit-test-'));
  try { cpSync(ROOT, dir, { recursive: true }); return await fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}
async function withServer(root, fn) {
  const { server, url } = await startConsultServer({ port: 0, root });
  try { return await fn(url.replace(/\/$/, ''), server); } finally { await new Promise((res) => server.close(res)); }
}
const seal = (b) => `${JSON.stringify({ sha256: bookChecksum(b), book: b }, null, 2)}\n`;
const edit = (root, rel, fn) => { const f = join(root, rel); writeFileSync(f, fn(readFileSync(f, 'utf8'))); };

test('the starter is the shipping rulebook: three questions, S1 and S2 quoted exactly', () => {
  const r = book();
  assert.equal(r.state, 'ok', JSON.stringify(r.problems));
  assert.deepEqual(r.doc.book.inputs, { service: ['standard', 'priority'], arrival: ['on_time', 'late'], zone: ['local', 'remote'] });
  assert.equal(Object.hasOwn(r.doc.book.inputs, 'carrier_fault'), false);
  assert.deepEqual(r.doc.book.rules.map((x) => [x.id, x.source]), [['S1', S1], ['S2', S2]]);
  assert.deepEqual(parseSource(readFileSync(join(ROOT, 'policies', `${NAME}.md`), 'utf8')).entries, [{ id: 'S1', text: S1 }, { id: 'S2', text: S2 }]);
});

test('all eight scenarios: priority and late earns service_credit by S2 in either zone, the rest no_credit by S1', () => {
  const cases = allCases(book().doc);
  assert.equal(cases.length, 8);
  assert.equal(new Set(cases.map((c) => JSON.stringify(c.facts))).size, 8);
  for (const c of cases) {
    const credit = c.facts.service === 'priority' && c.facts.arrival === 'late';
    assert.deepEqual([c.outcome, c.decision, c.deciding], ['decision', credit ? 'service_credit' : 'no_credit', [credit ? 'S2' : 'S1']], JSON.stringify(c.facts));
  }
  assert.equal(cases.filter((c) => c.decision === 'service_credit').length, 2);
  const cov = coverage(book().doc);
  assert.deepEqual([cov.combinations, cov.decided, cov.undecided, cov.conflict], [8, 8, [], []]);
});

test('two protected examples hold', () => {
  const r = book();
  const rows = checkPromises(r.doc, r.promises);
  assert.deepEqual(rows.map((x) => [x.id, x.facts, x.expected, x.holds]), [
    ['late-priority-remote', { service: 'priority', arrival: 'late', zone: 'remote' }, 'service_credit', true],
    ['on-time-standard-local', { service: 'standard', arrival: 'on_time', zone: 'local' }, 'no_credit', true],
  ]);
});

test('consult: known facts, all completions, and the next question', () => {
  const r = book();
  assert.deepEqual(consult(r, { arrival: 'on_time' }).decision, 'no_credit');
  const ask = consult(r, { service: 'priority' });
  assert.equal(ask.status, 'needs-fact');
  assert.equal(ask.question.fact, 'arrival');
  const full = consult(r, { service: 'priority', arrival: 'late' });
  assert.deepEqual([full.status, full.decision, full.basis, full.completions], ['decided', 'service_credit', 'all-completions', 2]);
  assert.throws(() => consult(r, { carrier_fault: 'yes' }), RangeError);
  assert.throws(() => consult(r, { zone: 'moon' }), RangeError);
});

test('a quote that differs from the Markdown is drift, including a same-length edit', () => withCopy((root) => {
  edit(root, 'policies/shipping-credit.md', (t) => t.replace('either zone', 'either zonf'));
  const r = readRulebook(root, NAME);
  assert.equal(r.state, 'drift');
  assert.equal(r.problems[0].code, 'source-drift');
  assert.equal(r.problems[0].rule, 'S2');
}));

test('missing Markdown, extra Markdown sentence and wrong heading are drift', () => withCopy((root) => {
  edit(root, 'policies/shipping-credit.md', (t) => `${t}\nS3. Extra.\n`);
  assert.equal(readRulebook(root, NAME).problems[0].code, 'source-extra');
  edit(root, 'policies/shipping-credit.md', (t) => t.replace('# shipping-credit', '# other'));
  assert.ok(readRulebook(root, NAME).problems.some((p) => p.code === 'source-title'));
  rmSync(join(root, 'policies', 'shipping-credit.md'));
  assert.equal(readRulebook(root, NAME).problems[0].code, 'source-missing');
}));

test('an edited book with a stale checksum is altered; an invalid book is invalid', () => withCopy((root) => {
  edit(root, 'rulebooks/shipping-credit.json', (t) => t.replace('"no_credit"', '"service_credit"'));
  assert.equal(readRulebook(root, NAME).state, 'altered');
  const doc = JSON.parse(readFileSync(join(ROOT, 'rulebooks', 'shipping-credit.json'), 'utf8')).book;
  doc.rules[1].when = { colour: 'red' };
  writeFileSync(join(root, 'rulebooks', 'shipping-credit.json'), seal(doc));
  assert.equal(readRulebook(root, NAME).state, 'invalid');
  writeFileSync(join(root, 'rulebooks', 'shipping-credit.json'), '{nope');
  assert.equal(readRulebook(root, NAME).state, 'invalid');
}));

test('a gap and a conflict are both found', () => {
  const r = book();
  const gap = structuredClone(r.doc);
  gap.book.rules[0].status = 'draft';
  assert.ok(coverage(gap).undecided.length > 0);
  const clash = structuredClone(r.doc);
  clash.book.rules.push({ id: 'X', source: 'x', when: { arrival: 'late' }, then: { decide: 'service_credit' }, overrides: [], status: 'approved' });
  assert.ok(coverage(clash).conflict.length > 0);
});

test('server: discovers a second checked rulebook while running and offers it in the selector', () => withCopy((root) => withServer(root, async (base) => {
  const first = await (await fetch(`${base}/api/rulebooks`)).json();
  assert.deepEqual(first.rulebooks.map((r) => [r.name, r.state]), [[NAME, 'ok']]);
  const second = { name: 'returns-window', inputs: { item: ['new', 'used'] }, derived: {}, rules: [
    { id: 'R1', source: 'A used item cannot be returned.', when: {}, then: { decide: 'refuse' }, overrides: [], status: 'approved' },
    { id: 'R2', source: 'A new item can be returned.', when: { item: 'new' }, then: { decide: 'accept' }, overrides: ['R1'], status: 'approved' }],
  precedents: [{ id: 'new-item', facts: { item: 'new' }, expected: 'accept' }] };
  writeFileSync(join(root, 'rulebooks', 'returns-window.json'), seal(second));
  writeFileSync(join(root, 'policies', 'returns-window.md'), '# returns-window\n\nR1. A used item cannot be returned.\n\nR2. A new item can be returned.\n');
  const now = await (await fetch(`${base}/api/rulebooks`)).json();
  assert.deepEqual(now.rulebooks.map((r) => [r.name, r.state]), [['returns-window', 'ok'], [NAME, 'ok']]);
  const view = await (await fetch(`${base}/api/rulebook?name=returns-window`)).json();
  assert.deepEqual(view.inputs, { item: ['new', 'used'] });
  const post = await fetch(`${base}/api/consult`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'returns-window', facts: { item: 'new' } }) });
  assert.equal((await post.json()).decision, 'accept');
  assert.equal((await fetch(`${base}/api/rulebook?name=nope`)).status, 404);
  assert.equal((await fetch(`${base}/api/rulebook?name=..%2Fx`)).status, 400);
})));

test('server: quote drift is refused with 409 on the very next request, even with equal size and restored time', () => withCopy((root) => withServer(root, async (base) => {
  const md = join(root, 'policies', 'shipping-credit.md');
  const before = statSync(md);
  const original = readFileSync(md, 'utf8');
  const consultNow = () => fetch(`${base}/api/consult`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: NAME, facts: { service: 'priority', arrival: 'late' } }) });
  assert.equal((await consultNow()).status, 200);
  assert.equal((await fetch(`${base}/api/rulebook?name=${NAME}`)).status, 200);

  writeFileSync(md, original.replace('either zone', 'either zonf'));
  utimesSync(md, before.atime, before.mtime);
  assert.equal(statSync(md).size, before.size);
  assert.ok(Math.abs(statSync(md).mtimeMs - before.mtimeMs) < 2, 'timestamp restored');
  for (const r of [await consultNow(), await fetch(`${base}/api/rulebook?name=${NAME}`), await fetch(`${base}/api/cases?name=${NAME}`)]) {
    assert.equal(r.status, 409);
    const body = await r.json();
    assert.equal(body.error.code, 'source-drift');
    assert.equal(body.error.problems[0].rule, 'S2');
  }
  const listed = await (await fetch(`${base}/api/rulebooks`)).json();
  assert.equal(listed.rulebooks[0].state, 'drift');

  writeFileSync(md, original);
  utimesSync(md, before.atime, before.mtime);
  assert.equal((await consultNow()).status, 200);
})));

test('server: a changed checksum is 409 and a broken file is 422', () => withCopy((root) => withServer(root, async (base) => {
  const f = join(root, 'rulebooks', 'shipping-credit.json');
  const original = readFileSync(f, 'utf8');
  writeFileSync(f, original.replace('"no_credit"', '"service_credit"'));
  const r = await fetch(`${base}/api/rulebook?name=${NAME}`);
  assert.equal(r.status, 409);
  assert.equal((await r.json()).error.code, 'rulebook-altered');
  writeFileSync(f, '{nope');
  assert.equal((await fetch(`${base}/api/rulebook?name=${NAME}`)).status, 422);
})));

test('CLI and server give the same answer for all eight scenarios, with no stale answer after an edit', () => withCopy((root) => withServer(root, async (base) => {
  const cases = JSON.parse(cli(['cases'], root, root).stdout).cases;
  assert.equal(cases.length, 8);
  for (const c of cases) {
    const args = Object.entries(c.facts).flatMap(([k, v]) => ['--set', `${k}=${v}`]);
    const viaCli = JSON.parse(cli(['consult', ...args], root, root).stdout);
    const viaServer = await (await fetch(`${base}/api/consult`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: NAME, facts: c.facts }) })).json();
    assert.deepEqual([viaServer.status, viaServer.decision, viaServer.deciding.map((x) => x.id)], [viaCli.status, viaCli.decision, viaCli.deciding.map((x) => x.id)]);
    assert.equal(viaServer.decision, c.decision);
    assert.equal(viaServer.digest, viaCli.digest);
  }
  // An approved edit to the rulebook is visible to the next request and to the CLI.
  const facts = { service: 'standard', arrival: 'late', zone: 'local' };
  const ask = async () => (await (await fetch(`${base}/api/consult`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: NAME, facts }) })).json());
  const first = await ask();
  assert.equal(first.decision, 'no_credit');
  const b = JSON.parse(readFileSync(join(root, 'rulebooks', 'shipping-credit.json'), 'utf8')).book;
  b.rules[1].when = { arrival: 'late' };
  writeFileSync(join(root, 'rulebooks', 'shipping-credit.json'), seal(b));
  const second = await ask();
  assert.equal(second.decision, 'service_credit');
  assert.notEqual(second.digest, first.digest);
  assert.equal(JSON.parse(cli(['consult', ...Object.entries(facts).flatMap(([k, v]) => ['--set', `${k}=${v}`])], root, root).stdout).decision, 'service_credit');
})));

test('server: serves the page, refuses a foreign host, origin, type and size, never writes', () => withCopy((root) => withServer(root, async (base, server) => {
  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  assert.doesNotMatch(await page.text(), /https?:\/\//);
  const post = (body, headers = {}) => fetch(`${base}/api/consult`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
  assert.equal((await post(JSON.stringify({ facts: { zone: 'moon' } }))).status, 422);
  assert.equal((await post('{nope')).status, 400);
  assert.equal((await post('[]')).status, 400);
  assert.equal((await post('{}', { origin: 'http://evil.example' })).status, 403);
  assert.equal((await post('{}', { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await post(JSON.stringify({ facts: {}, pad: 'x'.repeat(5000) }))).status, 413);
  assert.equal((await fetch(`${base}/api/consult`)).status, 405);
  assert.equal((await fetch(`${base}/nope`)).status, 404);
  assert.equal((await fetch(`${base}/../cli.mjs`)).status, 404);
  const status = await new Promise((resolve, reject) => {
    const q = request({ host: '127.0.0.1', port: server.address().port, path: '/', headers: { host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); });
    q.on('error', reject); q.end();
  });
  assert.equal(status, 403);
})));

test('matrix: check agrees, edits differ, gaps show, export round-trips', () => {
  const r = book();
  const csv = readFileSync(join(ROOT, 'matrix', 'service-by-arrival.csv'), 'utf8');
  const m = parseMatrix(csv);
  assert.deepEqual(m.problems, []);
  const ok = checkMatrix(r, m, { zone: 'remote' });
  assert.deepEqual([ok.ok, ok.summary.agree], [true, 4]);
  const bad = checkMatrix(r, parseMatrix(csv.replace('priority,no_credit,service_credit', 'priority,no_credit,no_credit')), {});
  assert.equal(bad.cells.find((c) => c.result === 'differs').claim, 'no_credit');
  assert.equal(checkMatrix(r, parseMatrix('service\\arrival,on_time,late\nstandard,no_credit,\n'), {}).summary.gap, 1);
  assert.equal(parseMatrix('a,b\n1,2').ok, false);
  const exported = exportMatrix(r, { rowAxis: 'service', colAxis: 'arrival', context: { zone: 'local' } });
  assert.match(exported, /^service\\arrival,on_time,late\n/);
  assert.equal(checkMatrix(r, parseMatrix(exported), { zone: 'local' }).ok, true);
  assert.throws(() => exportMatrix(r, { rowAxis: 'nope', colAxis: 'service' }), RangeError);
});

test('CSV import drafts rules, and adoption is a separate explicit step that never overwrites', () => withCopy((root) => {
  const m = parseMatrix(readFileSync(join(root, 'matrix', 'service-by-arrival.csv'), 'utf8'));
  const drafted = importMatrix(m);
  assert.equal(drafted.ok, true);
  assert.equal(drafted.rules.length, 4);
  assert.ok(drafted.rules.every((x) => x.status === 'draft'));
  assert.equal(importMatrix(parseMatrix('service\\arrival,on_time\nstandard,no_credit\n')).ok, false);

  const draft = join(root, 'draft.json');
  const args = ['matrix', 'import', join(root, 'matrix', 'service-by-arrival.csv'), '--out', draft];
  assert.equal(cli(args, root, root).status, 0);
  const again = cli(args, root, root);
  assert.equal(again.status, 2);
  assert.match(again.stderr, /already exists/);
  assert.equal(discover(root).length, 1, 'import alone adopts nothing');

  const adopt = cli(['matrix', 'adopt', draft, '--name', 'imported'], root, root);
  assert.equal(adopt.status, 0, adopt.stderr);
  const names = discover(root).map((r) => [r.name, r.state]);
  assert.deepEqual(names, [['imported', 'ok'], [NAME, 'ok']]);
  assert.ok(JSON.parse(readFileSync(join(root, 'rulebooks', 'imported.json'), 'utf8')).book.rules.every((x) => x.status === 'draft'));
  const second = cli(['matrix', 'adopt', draft, '--name', 'imported'], root, root);
  assert.equal(second.status, 2);
  assert.equal(cli(['matrix', 'adopt', draft, '--name', '../evil'], root, root).status, 1);
  assert.equal(cli(['check', '--rulebook', 'imported'], root, root).status, 1, 'draft rules decide nothing, so the check flags the gaps');
}));

test('CLI: check passes, bad input exits 2, a broken rule exits 1 and names the reversed example', () => withCopy((root) => {
  const check = cli(['check'], root, root);
  assert.equal(check.status, 0, check.stderr);
  assert.equal(JSON.parse(check.stdout).ok, true);
  assert.equal(cli(['consult', '--set', 'zone=moon'], root, root).status, 2);
  assert.equal(cli(['consult', '--rulebook', 'nope'], root, root).status, 2);
  assert.equal(cli(['nope'], root, root).status, 2);
  const b = JSON.parse(readFileSync(join(root, 'rulebooks', 'shipping-credit.json'), 'utf8')).book;
  b.rules[1].then.decide = 'no_credit';
  writeFileSync(join(root, 'rulebooks', 'shipping-credit.json'), seal(b));
  const broken = cli(['check'], root, root);
  assert.equal(broken.status, 1);
  assert.deepEqual(JSON.parse(broken.stdout).promises.filter((p) => !p.holds).map((p) => p.id), ['late-priority-remote']);
}));

test('CLI: drift is exit 1 with the problems, and the sealed output matches the file', () => withCopy((root) => {
  const sealed = cli(['seal', join(root, 'rulebooks', 'shipping-credit.json')], root, root);
  assert.equal(sealed.status, 0);
  assert.equal(sealed.stdout, readFileSync(join(root, 'rulebooks', 'shipping-credit.json'), 'utf8'));
  edit(root, 'policies/shipping-credit.md', (t) => t.replace('S1.', 'S1 '));
  const r = cli(['consult'], root, root);
  assert.equal(r.status, 1);
  assert.equal(JSON.parse(r.stdout).state, 'drift');
  assert.equal(existsSync(root), true);
}));
