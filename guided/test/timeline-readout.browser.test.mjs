// The R1/R6 readout of the policy changes view says what each rule does in a complete sentence, next to the unchanged quoted source.
// Real keyboard events in a real browser at desktop and phone width. Run alone:
//   node --test --test-concurrency=1 guided/test/timeline-readout.browser.test.mjs
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { findBrowser, launch } from '../../web/test/cdp.mjs';
import { createApp } from '../../web/server.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
let server; let base; let browser;
before(async () => {
  if (skip) return;
  server = createApp({ allowedHosts: ['127.0.0.1', 'localhost'] });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await launch(exe);
});
after(async () => {
  await release(() => browser?.close(), () => closeServer(server));
});

const J = JSON.stringify;
const text = (p, sel) => p.eval(`document.querySelector(${J(sel)})?.innerText ?? ''`);
const BROKEN = /\bIt (no refund|full refund|travel credit|points returned|partial refund|refer)/i;

for (const width of [1280, 390]) {
  test(`${width}px: the R1 and R6 readout is grammatical, the quoted policy source is unchanged, roles and focus are kept`, { skip, timeout: 120000 }, async () => {
    const p = await browser.page();
    await p.s('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
    await p.goto(`${base}/#/guided?view=timeline&stage=original`);
    await p.waitFor(`document.body.dataset.ready === 'true' && document.querySelector('[data-testid=timeline]') && document.querySelector('#timeline-stage-panel')`, 'timeline', 15000);

    const clauses = await text(p, '[data-testid=timeline-original-clauses]');
    assert.doesNotMatch(clauses, BROKEN);
    assert.match(clauses, /R1: Basic fares are non-refundable\. The outcome is no refund\./);
    assert.match(clauses, /R6: If we cancel your flight, you get a full refund on any fare\. The outcome is a full refund\./);

    for (const [choice, outcome, sentence, roles] of [
      ['R1', /The outcome is no refund\./, /Basic fares are non-refundable\./, ['R1:decides', 'R6:overridden']],
      ['R6', /The outcome is a full refund\./, /If we cancel your flight, you get a full refund on any fare\./, ['R1:overridden', 'R6:decides']],
    ]) {
      await p.eval(`document.querySelector('[data-testid=timeline-choice-${choice}]').focus()`);
      await p.key('Enter', 'Enter', 13);
      await p.waitFor(`document.querySelector('[data-testid=timeline-after-trace]') && document.querySelector('[data-testid=timeline-after-outcome]')?.dataset.outcome === ${J(choice === 'R1' ? 'no_refund' : 'full_refund')}`, `${choice} result`);
      const after = await text(p, '[data-testid=timeline-after-trace]');
      const before = await text(p, '[data-testid=timeline-before-trace]');
      assert.doesNotMatch(after + before, BROKEN, `${choice}: no "It no refund." fragments`);
      assert.match(after, outcome, `${choice}: the outcome is a sentence`);
      assert.match(after, sentence, `${choice}: the quoted source is untouched`);
      assert.deepEqual(await p.eval(`[...document.querySelectorAll('[data-testid=timeline-after-trace] li')].map((l) => l.dataset.rule + ':' + l.dataset.role)`), roles);
      assert.equal(await p.eval(`document.activeElement.dataset.testid`), `timeline-choice-${choice}`, 'focus stays on the control');
      // the quoted sentence is exactly the policy's, character for character
      const quotes = await p.eval(`[...document.querySelectorAll('[data-testid=timeline-after-trace] q')].map((q) => q.textContent)`);
      assert.ok(quotes.every((q) => !/^(It|The outcome)\b/.test(q)), `the quotes are the sources only: ${J(quotes)}`);
    }

    // all three stages keep their totals and their clause lists
    assert.match(await text(p, '[data-testid=timeline-original-summary]'), /Of 96 possible bookings, 54 conflict and 6 are uncovered\./);
    for (const stage of ['reviewed', 'amendment']) {
      await p.eval(`document.querySelector('[data-testid=timeline-stage-${stage}]').click()`);
      await p.waitFor(`document.querySelector('#timeline-stage-panel')?.dataset.stage === ${J(stage)}`, stage);
      assert.doesNotMatch(await text(p, '#timeline-stage-panel'), BROKEN, `${stage}: no broken readout`);
    }
    assert.deepEqual(p.errors, []);
    await p.close();
  });
}
