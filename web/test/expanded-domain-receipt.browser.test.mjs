// The real app (web/server.mjs, the review desk and the replay-compat panel) in a headless browser, for a receipt of an amendment
// that extends a finite field's domain. A genuine sealed receipt that selects a value only the proposal has ("online") is
// uploaded through the normal public file input and pasted into the public check page, once approved and once denied for want
// of the new case. A forged one is refused. The names and facts are fictional; nothing is approved for a person.
// Run one file at a time with LOOM_BROWSER set to an isolated automation Chromium.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findBrowser, launch } from './cdp.mjs';
import { createApp } from '../server.mjs';
import { warehouseIntake, withoutCase, amendmentReceipt, resealed } from '../../replay-compat/test/expanded-domain-fixtures.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
let server; let base; let browser; let tmp;

before(async () => {
  if (skip) return;
  server = createApp({ allowedHosts: ['127.0.0.1', 'localhost'] });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await launch(exe);
  tmp = mkdtempSync(join(tmpdir(), 'loom-expanded-domain-'));
});
after(async () => {
  if (skip) return;
  await release(
    () => browser?.close(),
    () => closeServer(server),
    () => tmp && rmSync(tmp, { recursive: true, force: true }),
  );
});

const J = JSON.stringify;
const text = (p, sel) => p.eval(`document.querySelector(${J(sel)})?.innerText ?? ''`);
const reviewReady = (p) => p.waitFor(`document.body.dataset.ready === 'true' && document.getElementById('main').dataset.reviewReady === 'true'`, 'review mounted', 15000);
const upload = async (p, name, content) => {
  const file = join(tmp, name);
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  await p.setFiles('[data-testid=receipt-file]', [file]);
};

const product = warehouseIntake();
const lacking = withoutCase(product, 'online-express');
const receipts = () => ({
  'approved, selected walk-in': { receipt: amendmentReceipt(product.base, product.candidate, { channel: 'walk-in' }), denied: false, before: 'manual' },
  'approved, selected online': { receipt: amendmentReceipt(product.base, product.candidate, { channel: 'online' }), denied: false, before: 'outside previous domain' },
  'denied, selected walk-in': { receipt: amendmentReceipt(lacking.base, lacking.candidate, { channel: 'walk-in' }), denied: true, before: 'manual' },
  'denied, selected online': { receipt: amendmentReceipt(lacking.base, lacking.candidate, { channel: 'online' }), denied: true, before: 'outside previous domain' },
});

test('the review desk reopens each of the four receipts from a real file upload, and shows what the baseline said for the selected facts', { skip }, async () => {
  for (const [name, { receipt, denied, before }] of Object.entries(receipts())) {
    const p = await browser.page();
    await p.s('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await p.goto(`${base}/#/review`);
    await reviewReady(p);
    await p.eval('localStorage.clear()');
    await upload(p, `${name.replace(/\W+/g, '-')}.json`, receipt);
    if (denied) {
      await p.waitFor(`document.querySelector('[data-testid=denial-panel]')`, `${name}: the denial is shown`);
      const list = await text(p, '[data-testid=denial-unadjudicated]');
      assert.match(list, /outside the previous domain/, name);
      assert.match(list, /no case of the proposal names these facts/, name);
      assert.match(list, /express/i, `${name}: what the proposal would decide there`);
      assert.match(await text(p, '[data-testid=denial-summary]'), /nothing was approved, and nothing can be saved/, name);
      assert.equal(await p.eval(`document.querySelector('[data-testid=approve]').disabled`), true, `${name}: no approval`);
      assert.equal(await p.eval(`document.querySelector('[data-testid=save]').disabled`), true, `${name}: no save`);
    } else {
      await p.waitFor(`document.querySelector('[data-testid=reopen-checks]')`, `${name}: the receipt checks are shown`);
      assert.equal(await p.eval(`document.querySelector('[data-testid=denial-panel]') === null`, ), true, `${name}: not a denial`);
      assert.equal(await p.eval(`document.querySelector('[data-testid=reopen-denial]') === null`), true, name);
      assert.match(await text(p, '.rw-msg'), /Its evidence was recalculated and matches\./, name);
    }
    const checks = await text(p, '[data-testid=reopen-checks]');
    assert.doesNotMatch(checks, /Failed:/, `${name}: every receipt check passed`);
    assert.match(checks, /Passed: evidence\./, name);
    assert.match(checks, /Passed: selected\./, name);
    // The amendment desk's live Why opens on the receipt's own selected facts, before any Explain click.
    await p.waitFor(`document.querySelector('[data-testid=explain-panel]')`, `${name}: the live Why is open`);
    const whyHeading = await p.eval(`document.querySelector('[data-testid=explain-panel]').previousElementSibling.textContent`);
    assert.match(whyHeading, new RegExp(`^Why: .*${receipt.selected.channel.replace('-', '[- ]')}`), `${name}: the live Why opens on the selected facts`);
    assert.match(await text(p, '[data-testid=explain-before-result]'), new RegExp(before, 'i'), `${name}: the live Why shows the baseline's answer`);
    if (receipt.selected.channel === 'online') {
      assert.match(await text(p, '[data-testid=explain-after]'), /Online/, `${name}: the Online override source is named`);
      assert.match(await text(p, '[data-testid=explain-after-result]'), /express/i, name);
    }
    // The verdict desk shows the receipt's own selection, and the baseline's answer for it.
    await p.eval(`document.querySelector('[data-testid=mode-verdict]').click()`);
    await p.waitFor(`document.querySelector('[data-testid="verdict:channel"]')`, `${name}: verdict desk`);
    assert.equal(await p.eval(`document.querySelector('[data-testid="verdict:channel"]').value`), receipt.selected.channel, `${name}: the selected facts`);
    assert.match(await text(p, '[data-testid=explain-before-result]'), new RegExp(before, 'i'), `${name}: the baseline's answer`);
    assert.match(await text(p, '[data-testid=explain-after-result]'), /manual|express/i, name);
    assert.deepEqual(p.errors, [], name);
    await p.close();
  }
});

test('the review desk refuses an uploaded receipt whose evidence was changed and sealed again, and restores nothing from it', { skip }, async () => {
  const { receipt } = receipts()['approved, selected online'];
  const forgeries = {
    'a base decision invented for the new value': resealed(receipt, (r) => { r.evidence.before = { kind: 'decision', outcome: 'manual', deciding: ['Normal'], trace: [] }; }),
    'a denial turned green': resealed(amendmentReceipt(lacking.base, lacking.candidate, { channel: 'online' }), (r) => { r.evidence.passed = true; }),
  };
  for (const [name, forged] of Object.entries(forgeries)) {
    const p = await browser.page();
    await p.goto(`${base}/#/review`);
    await reviewReady(p);
    await upload(p, `${name.replace(/\W+/g, '-')}.json`, forged);
    await p.waitFor(`/does not recalculate/.test(document.querySelector('.rw-msg')?.textContent ?? '')`, `${name}: refused`);
    assert.equal(await p.eval(`document.querySelector('[data-testid=denial-panel]') === null`), true, name);
    assert.equal(await p.eval(`document.querySelector('[data-testid=approve]') === null || document.querySelector('[data-testid=approve]').disabled`), true, name);
    assert.match(await text(p, '[data-testid=reopen-checks]'), /Failed: evidence\./, name);
    assert.deepEqual(p.errors, [], name);
    await p.close();
  }
});

test('the public check page verifies the four receipts by recomputation, names the denial, and refuses a forgery', { skip }, async () => {
  const p = await browser.page(`${base}/consult/check`);
  await p.waitFor(`document.getElementById('rc-input')`, 'the replay-compat input');
  const paste = async (doc) => {
    await p.eval(`document.getElementById('rc-out').replaceChildren(); document.getElementById('rc-input').value = ${J(J(doc))}; document.getElementById('rc-verify').click(); true`);
    await p.waitFor(`document.querySelector('#rc-out .rc-status')`, 'the status');
    return p.eval(`document.querySelector('#rc-out .rc-status').textContent`);
  };
  for (const [name, { receipt, denied }] of Object.entries(receipts())) {
    const status = await paste(receipt);
    if (denied) assert.match(status, /^Verified denial: the receipt is authentic .* not eligible for adoption\./, name);
    else assert.match(status, /^Verified: the amendment receipt matches a fresh recomputation\./, name);
    const evidence = JSON.parse(await p.eval(`document.querySelector('#rc-out details pre').textContent`));
    assert.deepEqual(evidence, receipt.evidence, `${name}: the evidence on screen is the recomputation`);
    assert.equal(evidence.passed, !denied, name);
    assert.equal(evidence.before === null, receipt.selected.channel === 'online', `${name}: null exactly where the baseline has no value`);
    const described = await p.eval(`document.querySelector('#rc-out [data-testid=rc-before]')?.textContent ?? ''`);
    assert.equal(/outside previous domain/.test(described), receipt.selected.channel === 'online', `${name}: the page says in words what the earlier edition did not decide`);
  }
  const forged = resealed(receipts()['approved, selected online'].receipt, (r) => { r.evidence.changed = 0; });
  assert.match(await paste(forged), /^Refused: .*evidence/);
  assert.deepEqual(p.errors, []);
  await p.close();
});
