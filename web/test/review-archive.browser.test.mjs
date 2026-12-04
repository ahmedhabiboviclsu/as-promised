// Archive links and legacy bookmarks in a real headless browser, through the real app: web/server.mjs (shell, review API,
// public checker) and web/public/js/app.mjs routing, not the review harness. Skipped with a reason when no
// Chromium-family browser is installed. Nothing here approves anything for the owner: the approval typed below is a
// fictional test name in a throw-away browser profile.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { findBrowser, launch } from './cdp.mjs';
import { createApp } from '../server.mjs';
import { handleReviewApi } from '../features/review-api.mjs';
import { historicalReview } from '../../catalog/src/historical.mjs';
import { independentReceipt } from './archive-oracle.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
let server; let base; let browser;
const FIXTURES = ['shipping', 'airline-broad', 'airline-narrow', 'kiro-narrow', 'airline-active'];
const archive = (id) => handleReviewApi({ path: `/api/review/archive/${id}` }).body;

before(async () => {
  if (skip) return;
  server = createApp({ allowedHosts: ['127.0.0.1', 'localhost'] });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await launch(exe);
});
after(async () => {
  if (skip) return;
  await release(
    () => browser?.close(),
    () => closeServer(server),
  );
});

const J = JSON.stringify;
const click = (p, sel) => p.eval(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error('nothing matches ${sel}'); e.click(); })()`);
const text = (p, sel) => p.eval(`document.querySelector(${J(sel)})?.innerText ?? ''`);
const setValue = (p, sel, v, ev = 'input') => p.eval(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error('nothing matches ${sel}'); e.value = ${J(v)}; e.dispatchEvent(new Event(${J(ev)}, { bubbles: true })); })()`);
const reviewReady = (p) => p.waitFor(`document.body.dataset.ready === 'true' && document.getElementById('main').dataset.reviewReady === 'true'`, 'review mounted', 15000);
const open = async (url, { width = 1280 } = {}) => {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
  await p.goto(`${base}${url}`);
  return p;
};

// ---- legacy bookmarks: the fixture is selected and the teach interaction is open, with no click --------------------------

for (const form of ['path', 'hash']) {
  test(`/${form === 'path' ? 'review' : '#/review'}?fixture=<id>&teach=1 selects the edition and opens the teach interaction for every fixture`, { skip }, async () => {
    for (const id of FIXTURES) {
      const p = await open(form === 'path' ? `/review?fixture=${id}&teach=1` : `/#/review?fixture=${id}&teach=1`);
      await reviewReady(p);
      await p.waitFor(`document.querySelector('[data-section=scopes][data-teach=open]')`, `${id}: teach interaction open`);
      assert.equal(await p.eval(`location.hash`), `#/review?fixture=${id}&teach=1`, 'the path form becomes the hash route and keeps its query');
      const r = handleReviewApi({ path: `/api/review/example/${id}` }).body;
      assert.match(await text(p, '[data-testid=baseline-info]'), new RegExp(`Baseline: ${r.baseline.book.name}`), id);
      assert.match(await text(p, '[data-testid=example-summary]'), new RegExp(r.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), id);
      assert.equal(await p.eval(`document.getElementById('main').dataset.teach`), 'open');
      assert.equal(await p.eval(`document.activeElement?.id`), 'rw-h-scopes', 'focus is on the teach heading, not on a button the owner had to press');
      assert.equal(await p.eval(`document.querySelector('[data-section=scopes]').closest('.rw-slot').hidden`), false, 'the section is shown');
      if (id !== 'airline-active') {
        assert.equal(await p.eval(`document.querySelector('[data-testid=scope-list]').open`), true, 'every candidate scope is listed');
        assert.ok(await p.eval(`document.querySelectorAll('[data-scope-row]').length`) >= 1, `${id}: the chooser has its questions`);
      }
      // The fixture's own cases are filled in, never defaulted by the tool.
      assert.equal(await p.eval(`document.querySelector('[data-testid=repair-expected]').value`), r.scenario.repair.expected);
      assert.equal(await p.eval(`document.querySelector('[data-testid=protect-0-expected]').value`), r.scenario.protect.expected);
      assert.deepEqual(p.errors, [], id);
      await p.close();
    }
  });
}

test('without teach the fixture opens but the teach interaction stays closed; an unknown fixture says so; other URLs are untouched', { skip }, async () => {
  const p = await open('/review?fixture=shipping');
  await reviewReady(p);
  await p.waitFor(`document.querySelector('[data-testid=baseline-info]')`, 'fixture loaded');
  assert.equal(await p.eval(`document.querySelector('[data-section=scopes]').hasAttribute('data-teach')`), false);
  assert.equal(await p.eval(`document.querySelector('[data-testid=scope-list]').open`), false);
  await p.close();

  const bad = await open('/review?fixture=nope&teach=1');
  await reviewReady(bad);
  assert.match(await text(bad, '#rw-msg'), /There is no fixture "nope"/);
  assert.equal(await bad.eval(`document.querySelector('[data-testid=baseline-info]') === null`), true);
  await bad.close();

  const plain = await open('/review');
  await reviewReady(plain);
  assert.equal(await plain.eval(`document.querySelectorAll('[data-testid^=example-]:not([data-testid=example-summary])').length`), 4);
  assert.equal(await plain.eval(`document.querySelector('[data-testid=baseline-info]') === null`), true, 'nothing is opened by itself');
  await plain.close();

  const builder = await open('/#/review/new');
  await builder.waitFor(`document.getElementById('main').dataset.builderReady === 'true'`, 'builder mounted', 15000);
  await builder.close();

  const clicked = await open('/#/review?fixture=airline-narrow');
  await reviewReady(clicked);
  await click(clicked, '[data-testid=example-kiro-narrow]');
  await clicked.waitFor(`/kiro-workspace-demo/.test(document.querySelector('[data-testid=baseline-info]')?.innerText ?? '')`, 'another example replaces it');
  assert.equal(await clicked.eval(`document.querySelector('[data-section=scopes]')?.hasAttribute('data-teach') ?? false`), false, 'choosing something else closes the teach interaction');
  await clicked.close();
});

// ---- owner totals ---------------------------------------------------------------------------------------------------------

test('the impact panel shows the real owner totals and keeps the winner-change subset apart from all explanation-only changes', { skip }, async () => {
  const want = { shipping: 1, 'airline-broad': 2, 'airline-narrow': 1, 'kiro-narrow': 1 };
  for (const [id, changed] of Object.entries(want)) {
    const c = historicalReview(id).comparison.counts;
    const p = await open(`/#/review?fixture=${id}`);
    await reviewReady(p);
    if (id === 'shipping') { // a repair fixture has no proposal until the owner teaches it; the archive link carries the historical one
      await p.close();
      continue;
    }
    await p.waitFor(`document.querySelector('[data-testid=impact-summary]')?.dataset.total`, `${id} impact`);
    const d = await p.eval(`({ ...document.querySelector('[data-testid=impact-summary]').dataset })`);
    assert.deepEqual([Number(d.total), Number(d.changed), Number(d.explanationOnly), Number(d.reversed)], [c.total, changed, c.explanationOnly, c.reversedProtected], id);
    assert.equal(Number(d.changed), c.outcomeChanges);
    assert.match(await text(p, '[data-testid=impact-summary]'), new RegExp(`${c.outcomeChanges} of ${c.total} modeled decisions change\\. ${c.explanationOnly} more keep the result but are explained differently, and ${d.winnerChanged} of those have a different winning rule`));
    const rows = await p.eval(`document.querySelectorAll('[data-testid=explanation-only-table] tbody tr').length`);
    assert.equal(rows, c.explanationOnly, `${id}: every explanation-only assignment is listed, not only the changed winners`);
    if (c.explanationOnly) {
      const wins = await p.eval(`[...document.querySelectorAll('[data-testid=explanation-only-table] tbody tr')].filter((r) => !/same winner/.test(r.lastElementChild.textContent)).length`);
      assert.equal(wins, Number(d.winnerChanged), `${id}: the winner-change subset`);
      assert.ok(Number(d.winnerChanged) < c.explanationOnly || c.explanationOnly === 0);
    }
    assert.deepEqual(p.errors, [], id);
    await p.close();
  }
  // Exact figures the originating archive confirmed.
  const broad = historicalReview('airline-broad').comparison.counts;
  const narrow = historicalReview('airline-narrow').comparison.counts;
  assert.deepEqual([broad.outcomeChanges, broad.explanationOnly, broad.reversedProtected, broad.total], [2, 6, 1, 96]);
  assert.deepEqual([narrow.outcomeChanges, narrow.explanationOnly, narrow.reversedProtected, narrow.total], [1, 23, 0, 96]);
});

// ---- approval through the main UI ----------------------------------------------------------------------------------------

test('save is disabled for the broad airline amendment and allowed for the narrow one; approval needs a typed name', { skip }, async () => {
  const broad = await open('/review?fixture=airline-broad');
  await reviewReady(broad);
  await broad.waitFor(`document.querySelector('[data-testid=blockers]')`, 'broad blocked');
  assert.equal(await broad.eval(`document.querySelector('[data-testid=save]').disabled`), true);
  assert.match(await text(broad, '[data-testid=blockers]'), /Promise preserve expected travel_credit/);
  assert.match(await text(broad, '[data-testid=promises-table]'), /preserve[\s\S]*reversed/);
  // A blocked review has nothing to approve: the button is off, and a click or Enter in the name field records nothing.
  assert.equal(await broad.eval(`document.querySelector('[data-testid=approve]').disabled`), true);
  await setValue(broad, '[data-testid=approver]', 'Test Reviewer');
  await click(broad, '[data-testid=approve]');
  assert.doesNotMatch(await text(broad, '[data-testid=approve]'), /Approved by/);
  assert.equal(await broad.eval(`document.querySelector('[data-testid=save]').disabled`), true, 'a name does not unblock a reversed promise');
  assert.equal(await broad.eval(`document.querySelector('[data-testid=download-candidate]').disabled`), true);
  assert.deepEqual(broad.errors, []);
  await broad.close();

  for (const id of ['airline-narrow', 'kiro-narrow']) {
    const p = await open(`/#/review?fixture=${id}`);
    await reviewReady(p);
    await p.waitFor(`document.querySelector('[data-testid=ready]')`, `${id} ready`);
    assert.equal(await p.eval(`document.querySelector('[data-testid=save]').disabled`), false, id);
    await click(p, '[data-testid=save]');
    await p.waitFor(`!document.querySelector('[data-testid=download-receipt]').disabled && /Saved/.test(document.querySelector('#rw-msg').innerText)`, `${id} saved`);
    assert.match(await text(p, '#rw-msg'), /records no approval/, 'saving alone approves nothing');
    await setValue(p, '[data-testid=approver]', 'Test Reviewer');
    await click(p, '[data-testid=approve]');
    await p.waitFor(`document.querySelector('[data-testid=approve]')?.textContent.includes('Approved by Test Reviewer')`, 'approved');
    await click(p, '[data-testid=save]');
    await p.waitFor(`/an approval by Test Reviewer/.test(document.querySelector('#rw-msg').innerText)`, 'approval in the receipt');
    assert.deepEqual(p.errors, [], id);
    await p.close();
  }
});

// ---- links in the real shell ----------------------------------------------------------------------------------------------

test('links made outside the page reopen verified in the shell; changed, shifted and unknown ones are refused', { skip }, async () => {
  for (const id of FIXTURES) {
    const ar = archive(id);
    for (const kind of ['verdict', 'amendment']) {
      const index = Math.floor(Object.values(ar.verdict.book.inputs).reduce((n, d) => n * d.length, 1) / 2);
      const fp = independentReceipt(ar, kind, index).fingerprint;
      for (const form of [`/review#loom/${id}/${kind}/${index}/${fp}`, `/#/review?loom=${id}%2F${kind}%2F${index}%2F${fp}`]) {
        const p = await open(form);
        await reviewReady(p);
        await p.waitFor(`document.querySelector('[data-testid=replay-verified]')`, `${form} verified`);
        assert.match(await text(p, '[data-testid=replay-checks]'), /Passed: fingerprint\./);
        assert.match(await text(p, '[data-testid=replay-result]'), kind === 'verdict' ? new RegExp(`Assignment ${index} \\(public index, zero-based\\) of ${id}`) : /changes from/);
        assert.deepEqual(p.errors, [], form);
        await p.close();
      }
    }
  }
  const ar = archive('airline-broad');
  const fp = independentReceipt(ar, 'amendment', 0).fingerprint;
  const refused = async (url, code) => {
    const p = await open(url);
    await reviewReady(p);
    await p.waitFor(`document.querySelector('[data-testid=replay-refused]')`, `${url} refused`);
    assert.match(await text(p, '[data-testid=replay-refused]'), new RegExp(code), url);
    assert.equal(await p.eval(`document.querySelector('[data-testid=replay-verified]') === null`), true);
    await p.close();
  };
  await refused(`/review#loom/airline-broad/amendment/0/${(fp[0] === '0' ? '1' : '0') + fp.slice(1)}`, 'link-changed');
  await refused(`/review#loom/airline-broad/amendment/1/${fp}`, 'link-changed');
  await refused(`/review#loom/airline-broad/verdict/0/${fp}`, 'link-changed');
  await refused(`/review#loom/airline-broad/amendment/96/${fp}`, 'bad-index');
  await refused(`/review#loom/airline-broad/amendment/0/${archive('airline-broad').amendment.candidate.sha256}`, 'link-changed');
  await refused(`/review#loom/airline-gone/amendment/1/${fp}`, 'unknown-edition');
  await refused(`/review#loom/airline-gone/amendment/0/${fp}`, 'bad-link');
  await refused(`/review#loom/airline-broad/amendment/x/${fp}`, 'bad-link');
});

test('the desk\'s own share links reopen in a new page, and earlier edition links still work', { skip }, async () => {
  const p = await open('/#/review?fixture=airline-narrow');
  await reviewReady(p);
  await p.waitFor(`document.querySelector('[data-testid=ready]')`, 'ready');
  await click(p, '[data-testid=show-links]');
  await p.waitFor(`document.querySelector('[data-testid=share-link-amendment]') && document.querySelector('[data-testid=share-link-verdict]')`, 'links shown');
  const links = await p.eval(`({ amendment: document.querySelector('[data-testid=share-link-amendment]').value, verdict: document.querySelector('[data-testid=share-link-verdict]').value })`);
  const ar = archive('airline-narrow');
  const m = /^\/review#loom\/airline-narrow\/amendment\/(\d+)\/([0-9a-f]{64})$/.exec(links.amendment);
  assert.ok(m, links.amendment);
  assert.equal(m[2], independentReceipt(ar, 'amendment', Number(m[1])).fingerprint, 'the page and the oracle agree on the fingerprint');
  for (const l of Object.values(links)) {
    const q = await open(l);
    await reviewReady(q);
    await q.waitFor(`document.querySelector('[data-testid=replay-verified]')`, `${l} verified`);
    await q.close();
  }
  // Pasting a link into the desk replays it too.
  await setValue(p, '[data-testid=link-input]', links.verdict);
  await click(p, '[data-testid=replay-link]');
  await p.waitFor(`document.querySelector('[data-testid=replay-verified]')`, 'pasted link verified');
  await p.close();

  const ed = handleReviewApi({ path: '/api/review/edition/airline-refunds' }).body;
  const old = await open(`/review#loom/airline-refunds/verdict/17/${ed.rulebook.sha256}`);
  await reviewReady(old);
  await old.waitFor(`document.querySelector('[data-testid=replay-verified]')`, 'edition link verified');
  assert.match(await text(old, '[data-testid=replay-result]'), /Assignment 17 of airline-refunds/);
  await old.close();
});

test('the wire keeps the public effect key `set`, as the browser receives it', { skip }, async () => {
  const p = await open('/review');
  await reviewReady(p);
  const body = await p.eval(`fetch('/api/review/archive/airline-broad').then((r) => r.text())`);
  assert.ok(body.includes('"then":{"set":{"fare_terms":"unchanged"}}'));
  assert.ok(!body.includes('"derive"'));
  const parsed = await p.eval(`fetch('/api/review/example/airline-broad').then((r) => r.json()).then((j) => JSON.stringify(j.baseline.book.rules.find((r) => r.id === 'R8').then))`);
  assert.equal(parsed, '{"set":{"fare_terms":"unchanged"}}');
  await p.close();
});
