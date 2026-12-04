// Real-browser checks of the paired probe in the Probe section of /calculations: the before and after policies run on the same
// probes; a witness is opened in Consult; the owner types an expected value and saves it as a named case in the working review.
// A wrong expectation is saved as typed and the review reports it as lost. Runs through the real server and the real shell.
// Skips with a reason when no automation Chromium is available (LOOM_BROWSER).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findBrowser, launch } from './cdp.mjs';
import { listen } from '../server.mjs';
import { loadArchivedPublicExample } from '../../typed/examples-public/archived.mjs';
import { loadPublicExample } from '../../typed/examples-public/index.mjs';
import { prepareExploreTyped, probeOrderedTyped } from '../../typed/public-explore.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found (set LOOM_BROWSER)';
let server, base, browser, scratch;
before(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'pair-probe-test-'));
  server = await listen({ host: '127.0.0.1', port: 0 });
  base = `http://127.0.0.1:${server.address().port}`;
  if (!skip) {
    browser = await launch(exe);
    await browser.send('Browser.setDownloadBehavior', { behavior: 'deny' });
  }
});
after(async () => {
  await release(
    () => browser?.close(),
    () => closeServer(server),
    () => scratch && rmSync(scratch, { recursive: true, force: true }),
  );
});

const READY = `document.getElementById('main').dataset.pcReady === 'true'`;
const q = (sel) => JSON.stringify(sel);
const text = (p, sel) => p.eval(`document.querySelector(${q(sel)})?.textContent ?? null`);
const exists = (p, sel) => p.eval(`document.querySelector(${q(sel)}) !== null`);
const click = (p, sel) => p.eval(`document.querySelector(${q(sel)}).click()`);
const setValue = (p, sel, v) => p.eval(`(() => { const e = document.querySelector(${q(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const navigate = async (p, hash, ready = READY) => { await p.eval(`location.hash = ${JSON.stringify(hash)}`); await p.waitFor(`${ready} && location.hash === ${JSON.stringify(hash)}`, `${hash}`); };
const noOverflow = (p) => p.eval(`document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`);
const draftKey = 'loom.publicCalculation.draft/1';
const capture = (p) => p.eval(`window.__blobs = []; const orig = URL.createObjectURL.bind(URL); URL.createObjectURL = (b) => { window.__blobs.push(b); return orig(b); }; true`);
const lastBlob = (p) => p.eval(`window.__blobs.at(-1).text()`);

// What the engine gives, computed in this process: the same probe the page runs, on the example's own Consult case.
const archived = loadArchivedPublicExample('library');
const seed = loadPublicExample('library').facts;
const reviewCases = loadPublicExample('library').profile.cases;
const CASE = { kind: 'book', due: '2026-04-01', returned: '2026-04-03' };
function probeOf(policy) {
  const bp = prepareExploreTyped(structuredClone(archived.before));
  const ap = prepareExploreTyped(structuredClone(policy));
  return probeOrderedTyped(bp, ap, { ...seed }, { pairs: true, limit: 96 });
}
// the example's review already names some probes; a save needs a probe it does not cover
const covered = (facts) => reviewCases.some((c) => Object.keys(seed).every((k) => c.facts?.[k] === facts[k]));
const amountText = (minor) => (minor / 100).toFixed(2);

async function consultCase(p, facts) {
  await setValue(p, '[data-input=kind] select', facts.kind);
  await setValue(p, '[data-input=due] input', facts.due);
  await setValue(p, '[data-input=returned] input', facts.returned);
  await click(p, '[data-testid=pc-apply]');
  await p.waitFor(`document.querySelector('[data-testid=pc-finished]')`, 'finished');
}

async function runPairs(p, pairs = true) {
  const checked = await p.eval(`document.querySelector('[data-testid=pc-pp-pairs]').checked`);
  if (checked !== pairs) await click(p, '[data-testid=pc-pp-pairs]');
  await click(p, '[data-testid=pc-pp-run]');
  await p.waitFor(`document.querySelector('[data-testid=pc-pp-summary]')`, 'paired probe summary');
}

// The witness's save form, opened, with the output, the typed expectation and the name.
async function fillSave(p, i, { output = 'feeCents', expected, name }) {
  const form = `li[data-witness="${i}"] [data-testid=pc-pp-save-form]`;
  await p.eval(`(() => { const f = document.querySelector(${q(form)}); f.closest('details').open = true; f.querySelector('select').value = ${q(output)}; f.querySelector('select').dispatchEvent(new Event('change', { bubbles: true })); f.querySelector('[data-testid=pc-pp-expected]').value = ${q(expected)}; f.querySelector('[data-testid=pc-pp-name]').value = ${q(name)}; })()`);
  await p.eval(`document.querySelector(${q(`li[data-witness="${i}"] [data-testid=pc-pp-save]`)}).click()`);
}

test('the paired probe runs both policies on the same probes, shows the engine\'s numbers and opens a witness in Consult', { skip }, async () => {
  const p = await browser.page(`${base}/calculations#consultation/library/after`);
  await p.waitFor(READY, 'the public calculator');
  await consultCase(p, CASE);
  await click(p, '[data-section=probe]');
  await p.waitFor(`document.querySelector('[data-testid=pc-pair]')`, 'the paired probe section');
  assert.equal(await text(p, '#pc-pp-h'), 'Probe before and after together');
  assert.equal(await p.eval(`document.querySelector('[data-testid=pc-pp-run]').disabled`), false);

  await runPairs(p, true);
  const r = probeOf(archived.after);
  assert.equal(await text(p, '[data-testid=pc-pp-summary]'), `${r.tested} probes · ${r.changed} changed · ${r.unchanged} unchanged · ${r.invalid} evaluation errors.`);
  assert.equal(await p.eval(`document.querySelectorAll('[data-testid=pc-pp-witness]').length`), Math.min(6, r.witnesses.length));
  assert.match(await text(p, 'li[data-witness="0"] p'), /^Probe 1: /);
  assert.match(await text(p, 'li[data-witness="0"] [data-testid=pc-pp-changed] li'), /^feeCents: \d+\.\d\d USD \u2192 \d+\.\d\d USD$/);
  assert.ok(await exists(p, 'li[data-witness="0"] [data-testid=pc-pp-deciding] li'));

  // open the first witness: Consult shows that probe's facts
  const w = r.witnesses[0];
  await click(p, 'li[data-witness="0"] [data-testid=pc-pp-open]');
  await p.waitFor(`location.hash.includes('consultation/library/after')`, 'consult opened');
  await p.waitFor(`document.querySelector('[data-input=returned] input')?.value === ${q(w.facts.returned)}`, 'the witness facts in Consult');
  assert.equal(await p.eval(`document.querySelector('[data-input=kind] select').value`), w.facts.kind);
  assert.equal(await p.eval(`document.querySelector('[data-input=due] input').value`), w.facts.due);
  await p.close();
});

test('the owner saves a typed expectation as a named case: a wrong one is kept and reported as lost, a correct one holds', { skip }, async () => {
  // library/broad: two of its witnesses are outside the review's named cases
  const p = await browser.page(`${base}/calculations#consultation/library/broad`);
  await p.waitFor(READY, 'the public calculator');
  await consultCase(p, CASE);
  await click(p, '[data-section=probe]');
  await p.waitFor(`document.querySelector('[data-testid=pc-pair]')`, 'the paired probe section');
  await runPairs(p, true);
  const r = probeOf(archived.broad);
  const free = r.witnesses.map((w, i) => [w, i]).filter(([w]) => !covered(w.facts));
  assert.ok(free.length >= 2, 'two witnesses outside the review');
  const [denied, di] = free[0];
  const [holds, hi] = free[1];

  // a wrong expectation: saved as typed; the example opens as the working policy
  const wrong = denied.after.feeCents === 999 ? 998 : 999;
  await fillSave(p, di, { expected: amountText(wrong), name: 'owner-denied' });
  await p.waitFor(`document.querySelector('[data-testid=pc-status]')?.textContent.includes('Saved')`, 'the save message');
  assert.match(await text(p, '[data-testid=pc-status]'), /Saved "owner-denied" in the review: feeCents expected \d+\.\d\d USD\. The working policy gives \d+\.\d\d USD for these facts, so the review will report this expectation as lost/);
  await p.waitFor(`location.hash.includes('consultation/tools/probe/draft/current')`, 'the working policy opens in Probe');
  // the working policy has no facts yet: Consult them again, as the working policy is a different subject
  await navigate(p, '#/calculations#consultation/draft/current');
  await p.waitFor(`document.querySelector('[data-input=kind] select')`, 'consult of the working policy');
  await consultCase(p, CASE);
  await click(p, '[data-section=probe]');
  await p.waitFor(`document.querySelector('[data-testid=pc-pair]')`, 'the paired probe for the working policy');
  assert.equal(await p.eval(`document.querySelector('[data-testid=pc-pp-export]') !== null`), true, 'the working review can be downloaded');

  const stored = JSON.parse(await p.eval(`localStorage.getItem('${draftKey}')`));
  const saved = stored.profile.cases.find((c) => c.id === 'owner-denied');
  assert.deepEqual(saved.expected, { feeCents: wrong }, 'the typed value is stored as typed');
  assert.deepEqual(saved.facts, denied.facts, 'the named case has the probe facts');
  assert.ok(stored.profile.cases.length > reviewCases.length, 'the review keeps its own cases');

  // the review of the working policy reports it as lost (a subnav click keeps the facts of this page)
  await click(p, '[data-section=review]');
  await p.waitFor(`document.querySelector('[data-testid=pc-verdict]')`, 'the review verdict');
  assert.match(await text(p, '[data-testid=pc-verdict]'), /^Review failed/);
  assert.equal(await p.eval(`document.querySelector('[data-testid=pc-loss] li[data-case="owner-denied"]')?.dataset.code ?? null`), 'EXPECTATION_FAILED');

  // a correct expectation for the second free witness: the save says it holds, and the review does not report it
  await click(p, '[data-section=probe]');
  await p.waitFor(`document.querySelector('[data-testid=pc-pair]')`, 'the paired probe for the working policy');
  await runPairs(p, true);
  await fillSave(p, hi, { expected: amountText(holds.after.feeCents), name: 'owner-holds' });
  await p.waitFor(`document.querySelector('[data-testid=pc-pp-saved]')`, 'the saved message');
  assert.match(await text(p, '[data-testid=pc-pp-saved]'), /gives the same value for these facts/);
  const again = JSON.parse(await p.eval(`localStorage.getItem('${draftKey}')`));
  assert.deepEqual(again.profile.cases.find((c) => c.id === 'owner-denied').expected, { feeCents: wrong }, 'an earlier expectation is not rewritten');
  assert.deepEqual(again.profile.cases.find((c) => c.id === 'owner-holds').expected, { feeCents: holds.after.feeCents });

  // the saved working policy survives a reload, and the review still names both cases
  await p.eval('location.reload()');
  await p.waitFor(READY, 'the reloaded calculator');
  await navigate(p, '#/calculations#consultation/tools/review/draft/current');
  await p.waitFor(`document.querySelector('[data-testid=pc-verdict]')`, 'the review after reload');
  assert.equal(await p.eval(`document.querySelector('[data-testid=pc-loss] li[data-case="owner-denied"]') !== null`), true);
  assert.equal(await p.eval(`document.querySelector('[data-testid=pc-loss] li[data-case="owner-holds"]') !== null`), false);

  // the working review downloads as the workspace file the Author section reads back
  await navigate(p, '#/calculations#consultation/tools/probe/draft/current');
  await p.waitFor(`document.querySelector('[data-testid=pc-pp-export]')`, 'the download button');
  await capture(p);
  await click(p, '[data-testid=pc-pp-export]');
  const ws = JSON.parse(await lastBlob(p));
  const names = ws.profile.cases.map((c) => c.id);
  assert.ok(names.includes('owner-denied') && names.includes('owner-holds'), 'the export has both named cases');
  assert.deepEqual(ws.profile.cases.find((c) => c.id === 'owner-holds').expected, { feeCents: holds.after.feeCents });
  await p.close();
});

test('with no working policy base, or with facts still missing, the paired probe says why and does not run', { skip }, async () => {
  const p = await browser.page(`${base}/calculations#consultation/library/after`);
  await p.waitFor(READY, 'the public calculator');
  await p.eval(`localStorage.setItem('${draftKey}', JSON.stringify({ policy: ${JSON.stringify(archived.after)} }))`);
  await p.eval('location.reload()');
  await p.waitFor(READY, 'reloaded');
  await navigate(p, '#/calculations#consultation/tools/probe/draft/current');
  await p.waitFor(`document.querySelector('[data-testid=pc-pp-unavailable]')`, 'the unavailable message');
  assert.match(await text(p, '[data-testid=pc-pp-unavailable]'), /no base to compare with/);

  await p.eval(`localStorage.setItem('${draftKey}', JSON.stringify({ policy: ${JSON.stringify(archived.after)}, base: ${JSON.stringify(archived.before)} }))`);
  await p.eval('location.reload()');
  await p.waitFor(READY, 'reloaded with a base');
  await navigate(p, '#/calculations#consultation/tools/probe/draft/current');
  await p.waitFor(`document.querySelector('[data-testid=pc-pp-need]')?.textContent.length > 0`, 'the facts message');
  assert.match(await text(p, '[data-testid=pc-pp-need]'), /Answer kind, due, returned in Consult first/);
  assert.equal(await p.eval(`document.querySelector('[data-testid=pc-pp-run]').disabled`), true);
  await p.close();
});

test('keyboard and small screens: the paired probe runs from the keyboard with named controls and no horizontal overflow', { skip }, async () => {
  const p = await browser.page(`${base}/calculations#consultation/library/after`);
  await p.waitFor(READY, 'the public calculator');
  await consultCase(p, CASE);
  await click(p, '[data-section=probe]');
  await p.waitFor(`document.querySelector('[data-testid=pc-pair]')`, 'the paired probe section');
  await p.s('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: true });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(await noOverflow(p), true, 'the probe section at 390px');
  // the checkbox and the run button are real controls with labels; Space toggles, Enter runs
  await p.eval(`document.querySelector('[data-testid=pc-pp-pairs]').focus()`);
  await p.key(' ', 'Space', 32);
  assert.equal(await p.eval(`document.querySelector('[data-testid=pc-pp-pairs]').checked`), true);
  await p.eval(`document.querySelector('[data-testid=pc-pp-run]').focus()`);
  await p.key('Enter', 'Enter', 13);
  await p.waitFor(`document.querySelector('[data-testid=pc-pp-summary]')`, 'summary after Enter');
  assert.equal(await exists(p, '[data-testid=pc-pp-witnesses]'), true);
  assert.equal(await noOverflow(p), true, 'the witnesses at 390px');
  // every control in the paired probe has an accessible name
  const unnamed = await p.eval(`[...document.querySelectorAll('[data-testid=pc-pair] input, [data-testid=pc-pair] select, [data-testid=pc-pair] button')].filter((e) => {
    const name = e.getAttribute('aria-label') || (e.id && document.querySelector('label[for="' + e.id + '"]')) || e.closest('label') || (e.tagName === 'BUTTON' && e.textContent.trim());
    return !name;
  }).map((e) => e.outerHTML.slice(0, 80))`);
  assert.deepEqual(unnamed, []);
  await p.close();
});
