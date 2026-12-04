// Parity between the starter's command line and its page in a real browser: the automation Chromium named by LOOM_BROWSER.
// Skipped, and reported as skipped, when LOOM_BROWSER is not set to an existing file. No desktop browser is ever started.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { initPack } from '../src/pack.mjs';
import { tmp, sealed, markdownOf } from './helpers.mjs';

import { findBrowser, launch } from '../../web/test/cdp.mjs';

const exe = findBrowser();
const skip = exe ? false : 'LOOM_BROWSER is not set to an existing automation Chromium';
let browser;
before(async () => { if (exe) browser = await launch(exe); });
after(async () => { await browser?.close(); });

async function dom(url) {
  const page = await browser.page(url);
  try {
    await page.waitFor("document.getElementById('result')?.dataset.status", 'the starter consultation');
    return await page.eval('document.documentElement.outerHTML');
  } finally {
    await page.close();
  }
}

const attrAny = (html, name) => { const m = /<div id="result"([^>]*)>/.exec(html); return m ? new RegExp(`${name}="([^"]*)"`).exec(m[1])?.[1] : undefined; };

test('the page and the CLI agree on all eight scenarios in a normal browser', { skip }, async () => {
  const t = tmp();
  let server;
  try {
    const app = join(t.dir, 'app');
    initPack('shipping-credit', app);
    const { startConsultServer } = await import(pathToFileURL(join(app, 'lib', 'server.mjs')).href);
    const started = await startConsultServer({ port: 0, root: app });
    server = started.server;
    const base = started.url;
    const cases = JSON.parse(spawnSync(process.execPath, [join(app, 'cli.mjs'), 'cases'], { encoding: 'utf8' }).stdout).cases;
    assert.equal(cases.length, 8);
    const seen = [];
    for (const c of cases) {
      const q = new URLSearchParams({ rulebook: 'shipping-credit', ...c.facts });
      const html = await dom(`${base}?${q}`);
      const got = { decision: attrAny(html, 'data-decision'), clauses: attrAny(html, 'data-clauses'), status: attrAny(html, 'data-status') };
      assert.deepEqual(got, { decision: c.decision, clauses: c.deciding.join(','), status: 'decided' }, JSON.stringify(c.facts));
      assert.match(html, new RegExp(`Decision: ${c.decision}`));
      seen.push(`${c.facts.service}/${c.facts.arrival}/${c.facts.zone}=${c.decision}`);
    }
    assert.equal(new Set(seen).size, 8);
    assert.equal(seen.filter((s) => s.endsWith('service_credit')).length, 2);
  } finally { if (server) await new Promise((res) => server.close(res)); t.done(); }
});

test('the page offers a second rulebook found while the server runs, and shows a 409 for quote drift at once', { skip }, async () => {
  const t = tmp();
  let server;
  try {
    const app = join(t.dir, 'app');
    initPack('shipping-credit', app);
    const { startConsultServer } = await import(pathToFileURL(join(app, 'lib', 'server.mjs')).href);
    const started = await startConsultServer({ port: 0, root: app });
    server = started.server;

    const second = { name: 'second-book', inputs: { item: ['new', 'used'] }, derived: {}, rules: [{ id: 'R1', source: 'Every item is accepted.', when: {}, then: { decide: 'accept' }, overrides: [], status: 'approved' }], precedents: [] };
    writeFileSync(join(app, 'rulebooks', 'second-book.json'), sealed(second));
    writeFileSync(join(app, 'policies', 'second-book.md'), markdownOf(second));
    const listed = await dom(started.url);
    assert.match(listed, /<option[^>]*value="second-book"/);
    assert.match(listed, /<option[^>]*value="shipping-credit"/);
    assert.equal(attrAny(await dom(`${started.url}?rulebook=second-book&item=new`), 'data-decision'), 'accept');

    const md = join(app, 'policies', 'shipping-credit.md');
    writeFileSync(md, readFileSync(md, 'utf8').replace('either zone', 'either zonf'));
    const drift = await dom(`${started.url}?rulebook=shipping-credit&service=priority&arrival=late&zone=remote`);
    assert.equal(attrAny(drift, 'data-status'), 'error');
    assert.equal(attrAny(drift, 'data-decision'), '');
    assert.match(drift, /Error 409/);
    assert.match(drift, /rule S2 quotes/);
  } finally { if (server) await new Promise((res) => server.close(res)); t.done(); }
});
