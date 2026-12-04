// Wiring and contract checks for the router, the server mounts and every
// feature panel that exists. A panel that has not been delivered is reported
// as such (a test note), never counted as passing its own checks.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { findBrowser, launch } from './cdp.mjs';
import { listen, resolveCore, SHELL_ROUTES } from '../server.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const ROUTES = [
  { path: '/tables', title: 'Tables and repair', file: 'web/public/js/features/table-panel.mjs' },
  { path: '/calculations', title: 'Calculations and expenses', file: 'web/public/js/features/calculation-panel.mjs' },
  { path: '/imports', title: 'Import and preflight', file: 'web/public/js/features/import-panel.mjs' },
];
const delivered = (r) => existsSync(root + r.file);

let server; let base; let browser;
const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
before(async () => {
  server = await listen({ host: '127.0.0.1', port: 0 });
  base = `http://127.0.0.1:${server.address().port}`;
  if (!skip) browser = await launch(exe);
});
after(async () => {
  await release(
    () => browser?.close(),
    () => closeServer(server),
  );
});

// ---- server mounts (no browser needed) ----

test('core mounts: allowed files are served with a JavaScript type', async () => {
  const allowed = ['audit.mjs', 'calculations/src/engine.js', 'interchange/src/index.js', 'interchange/fixtures/png-1.0-ihdr.csv', 'calculations/examples/booking.json'];
  for (const rel of allowed) {
    if (!existsSync(root + (rel === 'audit.mjs' ? 'src/audit.mjs' : rel))) continue;
    const r = await fetch(`${base}/core/${rel}`);
    assert.equal(r.status, 200, rel);
    assert.match(r.headers.get('content-type'), /javascript|json|csv/, rel);
  }
  const finite = ['engine.mjs', 'table.mjs'].filter((f) => existsSync(`${root}finite/${f}`));
  for (const f of finite) assert.equal((await fetch(`${base}/core/finite/${f}`)).status, 200, f);
});

test('core mounts: tests, manifests, docs and escapes are not served', () => {
  const denied = [
    'calculations/package.json', 'calculations/README.md', 'calculations/test/engine.test.js', 'calculations/cli.js',
    'interchange/bin/interchange.js', 'interchange/test/cli.test.js', 'interchange/package.json', 'interchange/README.md',
    'interchange/src/../test/cli.test.js', 'interchange/src/../../package.json', 'finite/../package.json', 'finite/%2e%2e/package.json',
    'finite/test/x.mjs', 'finite/node_modules/x.mjs', 'finite/.hidden.mjs', 'finite/', 'finite', 'calculations/src/', 'calculations/src//engine.js',
    'calculations/src/engine.js%00.json', 'calculations/src\\engine.js', 'calculations/examples/booking.json.exe', 'bin/promise-audit.mjs', 'src/index.mjs', 'src/../package.json', '../package.json',
    'finite/package.json', 'finite/PACKAGE.JSON', 'finite/exhibits/package.json', 'finite/engine.mjs/', 'interchange/fixtures/shipping-base.mjs', 'calculations/examples/x.js',
  ];
  for (const rel of denied) assert.equal(resolveCore(rel), null, rel);
  assert.ok(resolveCore('calculations/src/engine.js').endsWith('engine.js'));
  assert.ok(resolveCore('finite/engine.mjs').endsWith('engine.mjs'));
  // finite/audit-bridge.mjs imports ../src/audit.mjs; both URLs are the one public checker.
  assert.equal(resolveCore('src/audit.mjs'), resolveCore('audit.mjs'));
});

test('deep links to each area are served as the shell; look-alikes are not', async () => {
  for (const p of SHELL_ROUTES) {
    for (const suffix of ['', '/sub', '?x=1']) {
      const r = await fetch(`${base}${p}${suffix}`);
      assert.equal(r.status, 200, p + suffix);
      assert.match(await r.text(), /id="main"/);
    }
  }
  assert.equal((await fetch(`${base}/tablesx`)).status, 404);
  assert.equal((await fetch(`${base}/imports.html`)).status, 404);
});

test('import-api: mounted through the documented handleNodeRequest contract', async (t) => {
  const caps = await (await fetch(`${base}/api/capabilities`)).json();
  assert.equal(caps.importApi, existsSync(`${root}web/features/import-api.mjs`));
  assert.equal((await fetch(`${base}/api/capabilities`, { method: 'POST', body: '{}' })).status, 405, 'POST is limited to /api/import/');
  if (!caps.importApi) return t.skip('web/features/import-api.mjs not delivered yet');
  const ex = await fetch(`${base}/api/import/example`);
  assert.equal(ex.status, 200);
  const example = await ex.json();
  assert.equal(typeof example.csv, 'string');
  const post = (body, headers = {}) => fetch(`${base}/api/import/matrix`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const ok = await post({ csv: example.csv, name: 'png' });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).ok, true);
  assert.equal((await fetch(`${base}/api/import/matrix`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'x' })).status, 415);
  assert.equal((await post({ csv: example.csv }, { Origin: 'http://evil.example' })).status, 403);
  const unknown = await fetch(`${base}/api/import/__unknown__`);
  assert.ok([400, 404].includes(unknown.status), `unknown path gave ${unknown.status}`);
});
test('capabilities report panel delivery from the filesystem', async () => {
  const caps = await (await fetch(`${base}/api/capabilities`)).json();
  const byId = Object.fromEntries(caps.areas.map((a) => [a.id, a]));
  assert.equal(byId['promise-checker'].panel, true);
  assert.equal(byId.finite.panel, existsSync(`${root}web/public/js/features/table-panel.mjs`));
  assert.equal(byId.calculations.panel, existsSync(`${root}web/public/js/features/calculation-panel.mjs`));
  assert.equal(byId.interchange.panel, existsSync(`${root}web/public/js/features/import-panel.mjs`));
});

// ---- import-graph contract for delivered panels ----

async function crawl(url, seen = new Map()) {
  if (seen.has(url)) return seen;
  const r = await fetch(url);
  const text = r.status === 200 ? await r.text() : '';
  seen.set(url, { status: r.status, type: r.headers.get('content-type') ?? '', text });
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const specs = [...code.matchAll(/^\s*(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/gm)].map((m) => m[1] ?? m[2] ?? m[3]);
  for (const s of specs) {
    if (s.startsWith('node:') || !/^(\.|\/)/.test(s)) { seen.set(`${url} -> ${s}`, { status: 'bad-specifier', type: '', text: '' }); continue; }
    await crawl(new URL(s, url).href, seen);
  }
  return seen;
}

for (const r of ROUTES) {
  test(`${r.path}: delivered panel imports only reachable browser modules`, async (t) => {
    if (!delivered(r)) return t.skip(`${r.file} not delivered yet`);
    const graph = await crawl(`${base}/${r.file.replace('web/public/', '')}`);
    const bad = [...graph].filter(([, v]) => v.status !== 200).map(([k, v]) => `${k} (${v.status})`);
    assert.deepEqual(bad, [], 'every import must be served as a browser module');
    for (const [k, v] of graph) assert.match(v.type, /javascript|json/, k);
  });
}

// ---- router behaviour in a real browser ----

test('each area opens by link and by pasted path, with title, focus and no errors', { skip }, async (t) => {
  for (const r of ROUTES) {
    for (const how of ['hash', 'path']) {
      const p = await browser.page(how === 'hash' ? `${base}/#${r.path}` : `${base}${r.path}`);
      await p.waitFor(`document.body.dataset.ready === 'true' && document.body.dataset.route === location.hash`, `${r.path} via ${how}`, 15000);
      assert.equal(await p.eval(`location.hash`), `#${r.path}`, 'path form becomes the hash route');
      assert.equal(await p.eval(`location.pathname`), '/');
      assert.equal(await p.eval(`document.querySelector('#nav a[aria-current=page]').textContent.startsWith(${JSON.stringify(r.title)})`), true);
      assert.equal(await p.eval(`document.querySelectorAll('main h1').length`), 1, 'exactly one h1');
      const text = await p.eval(`document.getElementById('main').innerText`);
      if (delivered(r)) {
        assert.doesNotMatch(text, /has not been delivered/, `${r.path} is delivered, so it must not say otherwise`);
        assert.deepEqual(p.errors, [], `${r.path} console errors`);
      } else {
        assert.match(text, /has not been delivered to this workspace yet/);
        assert.match(await p.eval(`document.querySelector('#nav a[aria-current=page]').textContent`), /not delivered yet/);
        t.diagnostic(`${r.file} not delivered; checked the transient notice only`);
      }
      await p.close();
    }
  }
});

test('keyboard: Tab to a nav link, Enter, focus moves to the new page heading, Back returns', { skip }, async () => {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 2, mobile: true });
  await p.goto(`${base}/`);
  await p.waitFor(`document.querySelectorAll('[data-case]').length === 4`);
  await p.eval(`document.querySelector('#nav a[href="#/calculations"]').focus()`);
  await p.key('Enter', 'Enter', 13);
  await p.waitFor(`location.hash === '#/calculations' && document.body.dataset.ready === 'true' && document.body.dataset.route === location.hash`);
  assert.equal(await p.eval(`document.activeElement === document.querySelector('main h1')`), true, 'focus on heading');
  await p.waitFor(`/opened/.test(document.getElementById('announce').textContent)`, 'route announcement');
  assert.match(await p.eval(`document.getElementById('announce').textContent`), /opened/);
  assert.equal(await p.eval(`document.documentElement.scrollWidth <= window.innerWidth`), true, 'no sideways scroll at 390px');
  await p.eval(`history.back()`);
  await p.waitFor(`document.body.dataset.ready === 'true' && document.body.dataset.route === location.hash && document.querySelectorAll('[data-case]').length === 4`);
  assert.equal(await p.eval(`document.querySelector('#nav a[aria-current=page]').textContent.startsWith('Promise check')`), true);
  await p.close();
});

test('start blank, switch areas and return; unknown routes and rapid switching are safe', { skip }, async () => {
  const p = await browser.page(`${base}/`);
  await p.waitFor(`document.querySelectorAll('[data-case]').length === 4`);
  await p.eval(`document.querySelector('[data-testid=start-blank]').click()`);
  await p.waitFor(`document.querySelectorAll('[data-case]').length === 0 && document.getElementById('f-prev')`, 'blank form');
  assert.match(await p.eval(`document.getElementById('main').innerText`), /No review is open/);
  await p.eval(`location.hash = '#/tables'`);
  await p.waitFor(`location.hash === '#/tables' && document.body.dataset.ready === 'true' && document.body.dataset.route === location.hash`);
  await p.eval(`location.hash = '#/promises'`);
  await p.waitFor(`document.body.dataset.ready === 'true' && document.body.dataset.route === location.hash && document.getElementById('f-prev')`);
  assert.equal(await p.eval(`document.querySelectorAll('[data-case]').length`), 0, 'blank choice survives switching');
  await p.eval(`document.querySelector('[data-testid=load-samples]').click()`);
  await p.waitFor(`document.querySelectorAll('[data-case]').length === 4`);

  await p.eval(`location.hash = '#/nowhere'`);
  await p.waitFor(`document.querySelector('main h1')?.textContent === 'Page not found'`);
  await p.eval(`(async () => { for (const h of ['#/tables', '#/imports', '#/calculations', '#/promises']) { location.hash = h; await new Promise(r => setTimeout(r, 5)); } })()`);
  await p.waitFor(`document.body.dataset.ready === 'true' && document.body.dataset.route === location.hash && location.hash === '#/promises' && document.querySelector('#nav a[aria-current=page]').textContent.startsWith('Promise check') && document.querySelectorAll('[data-case]').length === 4`, 'settles on last route');
  await p.eval(`location.hash = '#/promises?blank=1'`);
  await p.waitFor(`document.querySelectorAll('[data-case]').length === 0 && document.getElementById('f-prev')`, '?blank=1 deep link');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('delivered panels fit a 390px screen and expose labelled controls', { skip }, async (t) => {
  for (const r of ROUTES.filter(delivered)) {
    const p = await browser.page();
    await p.s('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 2, mobile: true });
    await p.goto(`${base}/#${r.path}`);
    await p.waitFor(`document.body.dataset.ready === 'true' && document.body.dataset.route === location.hash`, r.path, 15000);
    assert.equal(await p.eval(`document.documentElement.scrollWidth <= window.innerWidth + 1`), true, `${r.path} overflows at 390px`);
    const unlabelled = await p.eval(`[...document.querySelectorAll('main input:not([type=hidden]), main select, main textarea')].filter(e => !(e.labels && e.labels.length) && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby')).map(e => e.outerHTML.slice(0, 80))`);
    assert.deepEqual(unlabelled, [], `${r.path} controls without a label`);
    await p.close();
  }
  if (!ROUTES.some(delivered)) t.skip('no panel delivered yet');
});
