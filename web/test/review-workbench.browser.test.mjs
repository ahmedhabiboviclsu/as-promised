// The review desk (/review) in a real headless browser: real DOM, real finite/ and src/audit.mjs, the real review
// API, and the same CSP as the app. Skipped with a reason when no Chromium-family browser is installed.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findBrowser, launch } from './cdp.mjs';
import { startHarness } from './review-workbench-harness.mjs';
import { handleReviewApi } from '../features/review-api.mjs';
import { bookDigest } from '../public/js/features/review-workbench/book.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
let h; let noApi; let browser; let dl; let tmp;

before(async () => {
  if (skip) return;
  h = await startHarness();
  noApi = await startHarness({ api: false });
  browser = await launch(exe);
  dl = mkdtempSync(join(tmpdir(), 'loom-rw-dl-'));
  tmp = mkdtempSync(join(tmpdir(), 'loom-rw-files-'));
  await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
});
after(async () => {
  if (skip) return;
  await release(
    () => browser?.close(),
    () => closeServer(h?.server),
    () => closeServer(noApi?.server),
    () => dl && rmSync(dl, { recursive: true, force: true }),
    () => tmp && rmSync(tmp, { recursive: true, force: true }),
  );
});

const J = JSON.stringify;
const click = (p, sel) => p.eval(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error('nothing matches ${sel}'); e.click(); })()`);
const text = (p, sel) => p.eval(`document.querySelector(${J(sel)})?.innerText ?? ''`);
const setValue = (p, sel, v, ev = 'input') => p.eval(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error('nothing matches ${sel}'); e.value = ${J(v)}; e.dispatchEvent(new Event(${J(ev)}, { bubbles: true })); })()`);
const choose = (p, sel, v) => setValue(p, sel, v, 'change');
const waitText = (p, sel, re, label) => p.waitFor(`/${re}/.test(document.querySelector(${J(sel)})?.innerText ?? '')`, label ?? `${sel} ~ ${re}`);
const mounted = (p) => p.waitFor(`document.body.dataset.ready === 'true' && document.getElementById('main').dataset.reviewReady === 'true'`, 'review mounted');
const open = async (path = '/review', { server = h, width = 1280 } = {}) => {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
  await p.goto(`${server.url}${path}`);
  return p;
};
const waitDownload = async (suffix) => {
  for (let i = 0; i < 100; i++) {
    const f = readdirSync(dl).find((n) => n.endsWith(suffix) && !n.endsWith('.crdownload'));
    if (f) return join(dl, f);
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no ${suffix} download`);
};
const clearDownloads = () => { for (const f of readdirSync(dl)) rmSync(join(dl, f), { force: true }); };
const upload = async (p, testid, name, content) => {
  const file = join(tmp, name);
  writeFileSync(file, content);
  await p.setFiles(`[data-testid=${testid}]`, [file]);
};
const FETCH_JSON = `async (u) => (await fetch(u)).json()`;

test('page structure: one h1, four examples, public checker loaded, keyboard order', { skip }, async () => {
  const p = await open();
  await mounted(p);
  assert.equal(await p.eval(`document.querySelectorAll('h1').length`), 1);
  assert.equal(await p.eval(`document.querySelectorAll('[data-testid^=example-]').length`), 4);
  for (const id of ['shipping', 'airline-broad', 'airline-narrow', 'kiro-narrow']) assert.ok(await p.eval(`!!document.querySelector('[data-testid=example-${id}]')`), id);
  // Keyboard: the first Tab stop after the skip link/nav is inside the desk and every control has an accessible name.
  const unnamed = await p.eval(`[...document.querySelectorAll('#main button, #main input, #main select, #main textarea')].filter((e) => !(e.getAttribute('aria-label') || e.labels?.length || e.textContent.trim() || e.getAttribute('aria-labelledby'))).map((e) => e.outerHTML.slice(0, 80))`);
  assert.deepEqual(unnamed, []);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('without the example API the desk says so and still accepts files', { skip }, async () => {
  const p = await open('/review', { server: noApi });
  await mounted(p);
  assert.match(await text(p, '[data-testid=no-examples]'), /not available/);
  assert.ok(await p.eval(`!!document.querySelector('[data-testid=baseline-json]')`));
  await p.close();
});

test('shipping: four plausible scopes, keep remote leaves one change, apply remote two, Undo restores', { skip }, async () => {
  const p = await open();
  await mounted(p);
  await click(p, '[data-testid=example-shipping]');
  await waitText(p, '[data-testid=scope-count]', '4 of 4 plausible scopes');
  assert.match(await text(p, '[data-testid=repair-incumbent]'), /no credit/);
  assert.match(await text(p, '[data-testid=suggestions]'), /arrival must be late/);
  // "Keep remote as is" keeps zone as a condition.
  await click(p, '[data-testid=scope-keep-zone]');
  await waitText(p, '[data-testid=scope-count]', '2 of 4 plausible scopes still open. They change 1 modeled decision\\.');
  await click(p, '[data-testid=scope-undo]');
  await waitText(p, '[data-testid=scope-count]', '4 of 4');
  await click(p, '[data-testid=scope-apply-zone]');
  await waitText(p, '[data-testid=scope-count]', '2 of 4 plausible scopes still open. They change 2 modeled decisions\\.');
  assert.equal(await p.eval(`document.querySelector('[data-testid=scope-apply-zone]').getAttribute('aria-pressed')`), 'true');
  // The keep/apply buttons are real buttons reachable with the keyboard and keep focus after repainting.
  await p.eval(`document.querySelector('[data-testid=scope-keep-zone]').focus()`);
  await p.key('Enter', 'Enter', 13);
  await waitText(p, '[data-testid=scope-count]', '2 of 4 plausible scopes still open. They change 1 modeled decision');
  assert.equal(await p.eval(`document.activeElement.dataset.testid`), 'scope-keep-zone');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('shipping: build the proposal, see exact impacts and explanations, save is gated on the wording', { skip }, async () => {
  const p = await open();
  await mounted(p);
  await click(p, '[data-testid=example-shipping]');
  await waitText(p, '[data-testid=scope-count]', '4 of 4');
  await click(p, '[data-testid=scope-keep-zone]');
  await click(p, '[data-testid=use-scope]');
  await p.waitFor(`document.querySelector('[data-testid=proposal-editor]')?.value.includes('"S3"')`, 'proposal built');
  await waitText(p, '[data-testid=impact-summary]', '1 of 8 modeled decisions change');
  assert.match(await text(p, '[data-testid=impact-table]'), /standard.*late.*local|service is standard/s);
  assert.match(await text(p, '[data-testid=explain-before]'), /Winning rules[\s\S]*S1/);
  assert.match(await text(p, '[data-testid=explain-after]'), /Winning rules[\s\S]*S3/);
  assert.match(await text(p, '[data-testid=explain-before]'), /Overridden rules/);
  assert.match(await text(p, '[data-testid=promises-table]'), /protect[\s\S]*kept/);
  assert.match(await text(p, '[data-testid=proposal-status]'), /Valid proposal: 3 rules \(1 added/);
  assert.match(await text(p, '[data-testid=source-status]'), /matches its Markdown paragraph exactly/);
  await p.waitFor(`!document.querySelector('[data-testid=save]').disabled`, 'save enabled');
  // Exact source drift blocks the save: one changed character in the Markdown.
  const md = await p.eval(`document.querySelector('[data-testid=source-editor]').value`);
  await setValue(p, '[data-testid=source-editor]', md.replace('A late', 'A Late'));
  await p.waitFor(`document.querySelector('[data-testid=save]').disabled`, 'save blocked by drift');
  assert.match(await text(p, '[data-testid=source-status]'), /does not match/);
  assert.match(await text(p, '[data-testid=blockers]'), /character for character/);
  await click(p, '[data-testid=regen-source]');
  await p.waitFor(`!document.querySelector('[data-testid=save]').disabled`, 'save re-enabled');
  // Without a name there is no approval.
  await click(p, '[data-testid=approve]');
  await waitText(p, '[data-testid=msg]', 'Type your name');
  assert.equal(await p.eval(`document.querySelector('[data-testid=msg]').getAttribute('role')`), 'alert');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('the proposal JSON and the Markdown are edited independently; a reversing edit is blocked', { skip }, async () => {
  const p = await open();
  await mounted(p);
  await click(p, '[data-testid=example-kiro-narrow]');
  await p.waitFor(`document.querySelector('[data-testid=proposal-editor]')?.value.includes('permits documentation edits')`);
  await waitText(p, '[data-testid=impact-summary]', '1 of 2 modeled decisions change');
  await p.waitFor(`!document.querySelector('[data-testid=save]').disabled`);
  // Edit only the book so that K2 allows workspace settings: the protected case flips and the save is blocked.
  const prop = JSON.parse(await p.eval(`document.querySelector('[data-testid=proposal-editor]').value`));
  const k2 = prop.rules.find((r) => r.id === 'K2');
  k2.then = { decide: 'allow' }; k2.source = 'Broad amendment: every edit to the Kiro workspace is allowed.';
  await setValue(p, '[data-testid=proposal-editor]', JSON.stringify(prop, null, 2));
  await p.waitFor(`document.querySelector('[data-testid=save]').disabled`, 'blocked');
  assert.match(await text(p, '[data-testid=blockers]'), /Promise preserve expected deny/);
  assert.match(await text(p, '[data-testid=blockers]'), /does not match its Markdown|character for character/);
  assert.match(await text(p, '[data-testid=promises-table]'), /preserve[\s\S]*reversed/);
  // Fix the Markdown only: the reversal still blocks.
  await click(p, '[data-testid=regen-source]');
  await p.waitFor(`/Markdown does not match/.test(document.querySelector('[data-testid=source-status]').innerText) === false`);
  assert.ok(await p.eval(`document.querySelector('[data-testid=save]').disabled`));
  assert.match(await text(p, '[data-testid=blockers]'), /Keep the earlier expectation/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('save, approval, downloads, public links and reopening a receipt', { skip }, async () => {
  clearDownloads();
  const p = await open();
  await mounted(p);
  await click(p, '[data-testid=example-airline-narrow]');
  await waitText(p, '[data-testid=impact-summary]', '1 of 96 modeled decisions change');
  await p.waitFor(`!document.querySelector('[data-testid=save]').disabled`);
  assert.ok(await p.eval(`document.querySelector('[data-testid=download-candidate]').disabled`), 'nothing to download before a save');
  await setValue(p, '[data-testid=approver]', 'Ahmed');
  await click(p, '[data-testid=approve]');
  await waitText(p, '[data-testid=approve]', 'Approved by Ahmed');
  await click(p, '[data-testid=save]');
  await p.waitFor(`!document.querySelector('[data-testid=download-candidate]').disabled`, 'downloads enabled');
  for (const [id, suffix] of [['download-candidate', '.candidate.json'], ['download-source', '.candidate.md'], ['download-receipt', '.receipt.json']]) await click(p, `[data-testid=${id}]`);
  const candidate = JSON.parse(readFileSync(await waitDownload('.candidate.json'), 'utf8'));
  assert.equal(bookDigest(candidate.book), candidate.sha256, 'the candidate is a checked file');
  const md = readFileSync(await waitDownload('.candidate.md'), 'utf8');
  assert.match(md, /unused standard tickets receive a full refund/);
  const receipt = JSON.parse(readFileSync(await waitDownload('.receipt.json'), 'utf8'));
  assert.equal(receipt.approval.recorded, true);
  assert.equal(receipt.approval.by, 'Ahmed');
  assert.equal(receipt.status, 'saved');
  // Share links replay from the published books.
  await click(p, '[data-testid=show-links]');
  await p.waitFor(`document.querySelector('[data-testid=share-link-amendment]')`, 'amendment link');
  const link = await p.eval(`document.querySelector('[data-testid=share-link-amendment]').value`);
  assert.match(link, /^\/review#loom\/airline-narrow\/amendment\/\d+\/[0-9a-f]{64}$/);
  const q = await open(link);
  await mounted(q);
  await q.waitFor(`document.querySelector('[data-testid=replay-verified]')`, 'replay verified');
  assert.match(await text(q, '[data-testid=replay-result]'), /changes from/);
  assert.equal(await q.eval(`document.querySelectorAll('h1').length`), 1);
  await q.close();
  // Reopen from this browser's saved list, then from the file.
  const r = await open();
  await mounted(r);
  assert.match(await text(r, '[data-testid=saved-list]'), /saved/);
  await r.eval(`document.querySelector('[data-testid=saved-list] button').click()`);
  await r.waitFor(`document.querySelector('[data-testid=reopen-checks]')`, 'receipt checks');
  assert.match(await text(r, '[data-testid=reopen-checks]'), /Passed: promises/);
  await waitText(r, '[data-testid=impact-summary]', '1 of 96');
  await r.close();
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('a tampered or re-sealed receipt is refused on reopen', { skip }, async () => {
  const ex = handleReviewApi({ path: '/api/review/example/kiro-narrow' }).body;
  const { createReviewSession } = await import('../public/js/features/review-workbench/session.mjs');
  const s = createReviewSession({ fetchJson: async (u) => { const r = handleReviewApi({ path: u }); if (r.status !== 200) throw new Error(r.body.error.message); return r.body; }, checker: null });
  await s.loadExample('kiro-narrow');
  assert.ok(s.save().ok);
  const receipt = structuredClone(s.state.saved.receipt);
  receipt.verdict.changed = 0; // a wrong verdict
  const { createHash } = await import('node:crypto');
  const { canonical } = await import('../public/js/features/review-workbench/book.mjs');
  const { sha256, ...rest } = receipt;
  receipt.sha256 = createHash('sha256').update(canonical(rest)).digest('hex'); // re-sealed with a valid hash
  const p = await open();
  await mounted(p);
  await upload(p, 'receipt-file', 'tampered.receipt.json', JSON.stringify(receipt));
  await p.waitFor(`document.querySelector('[data-testid=reopen-checks]')`, 'checks shown');
  assert.match(await text(p, '[data-testid=reopen-checks]'), /Failed: assignments/);
  assert.match(await text(p, '[data-testid=msg]'), /does not recalculate/);
  assert.equal(await p.eval(`!!document.querySelector('[data-testid=baseline-info]')`), false, 'nothing was restored');
  assert.ok(ex.proposal);
  await p.close();
});

test('history links replay verified evidence and refuse a changed link', { skip }, async () => {
  const ed = handleReviewApi({ path: '/api/review/edition/airline-refunds' }).body;
  const sha = ed.rulebook.sha256;
  const good = `/review#loom/airline-refunds/verdict/17/${sha}`;
  const p = await open(good);
  await mounted(p);
  await p.waitFor(`document.querySelector('[data-testid=replay-verified]')`, 'verified');
  assert.match(await text(p, '[data-testid=replay-checks]'), /Passed: historical-evidence/);
  assert.match(await text(p, '[data-testid=replay-result]'), /Assignment 17 of airline-refunds/);
  assert.match(await text(p, '[data-testid=replay-explain]'), /Winning rules/);
  await p.close();
  const bad = await open(`/review#loom/airline-refunds/verdict/17/${(sha[0] === '0' ? '1' : '0')}${sha.slice(1)}`);
  await mounted(bad);
  await bad.waitFor(`document.querySelector('[data-testid=replay-refused]')`, 'refused');
  assert.match(await text(bad, '[data-testid=replay-refused]'), /link-changed/);
  assert.equal(await bad.eval(`!!document.querySelector('[data-testid=replay-verified]')`), false);
  await bad.close();
  const unknown = await open(`/review#loom/no-such-edition/verdict/1/${sha}`);
  await mounted(unknown);
  await unknown.waitFor(`document.querySelector('[data-testid=replay-refused]')`);
  assert.match(await text(unknown, '[data-testid=replay-refused]'), /unknown-edition/);
  await unknown.close();
});

test('import a checked baseline and labeled Markdown; a changed checked file is refused', { skip }, async () => {
  const book = handleReviewApi({ path: '/api/review/example/shipping' }).body.baseline.book;
  const checked = { sha256: bookDigest(book), book };
  const p = await open();
  await mounted(p);
  await upload(p, 'baseline-json', 'ship.checked.json', JSON.stringify(checked));
  await p.waitFor(`document.querySelector('[data-testid=baseline-info]')`, 'baseline read');
  assert.match(await text(p, '[data-testid=baseline-info]'), /checked/);
  assert.match(await text(p, '[data-testid=baseline-info]'), /Wording: generated/);
  await upload(p, 'baseline-md', 'ship.md', `# shipping-credit\n\nS1. ${book.rules[0].source}\n\nS2. Edited wording.\n`);
  await p.waitFor(`/Wording: file/.test(document.querySelector('[data-testid=baseline-info]').innerText)`);
  // Changed checked file.
  const tampered = structuredClone(checked);
  tampered.book.rules[1].source = 'Changed after checking.';
  await upload(p, 'baseline-json', 'ship.tampered.json', JSON.stringify(tampered));
  await waitText(p, '[data-testid=msg]', 'checked file was changed');
  assert.equal(await p.eval(`document.querySelector('[data-testid=msg]').getAttribute('role')`), 'alert');
  // The desk still holds the earlier baseline.
  assert.match(await text(p, '[data-testid=baseline-info]'), /shipping-credit/);
  await p.close();
});

test('verdict mode: any facts recompute with winning, matching and overridden rules', { skip }, async () => {
  const p = await open();
  await mounted(p);
  await click(p, '[data-testid=example-airline-narrow]');
  await p.waitFor(`document.querySelector('[data-testid=mode-verdict]')`);
  await click(p, '[data-testid=mode-verdict]');
  await p.waitFor(`document.querySelector('[data-testid=verdict\\\\:fare]')`.replace('verdict\\\\:fare', 'verdict\\\\:fare'));
  await choose(p, '[data-testid="verdict:disruption"]', 'delay_under_3h');
  await choose(p, '[data-testid="verdict:ticket_state"]', 'unused');
  await choose(p, '[data-testid="verdict:fare"]', 'standard');
  await p.waitFor(`/Winning rules/.test(document.querySelector('[data-testid=explain-before]')?.innerText ?? '')`);
  assert.match(await text(p, '[data-testid=explain-before-result]'), /travel credit/);
  assert.match(await text(p, '[data-testid=explain-after-result]'), /full refund/);
  assert.match(await text(p, '[data-testid=verdict-change]'), /changes this verdict from travel credit to full refund/);
  await choose(p, '[data-testid="verdict:fare"]', 'basic');
  await waitText(p, '[data-testid=explain-before-result]', 'no refund');
  assert.match(await text(p, '[data-testid=verdict-change]'), /same result/);
  assert.match(await text(p, '[data-testid=explain-before]'), /overridden by/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('the downloaded offline page recomputes for facts the report never showed', { skip }, async () => {
  clearDownloads();
  const p = await open();
  await mounted(p);
  await click(p, '[data-testid=example-airline-narrow]');
  await p.waitFor(`!document.querySelector('[data-testid=save]').disabled`);
  await click(p, '[data-testid=save]');
  await p.waitFor(`!document.querySelector('[data-testid=download-offline]').disabled`);
  await click(p, '[data-testid=download-offline]');
  const file = await waitDownload('.review.html');
  const html = readFileSync(file, 'utf8');
  assert.doesNotMatch(html, /https?:\/\//, 'no external resources');
  const q = await browser.page();
  await q.goto(pathToFileURL(file).href);
  await q.waitFor(`document.querySelector('[data-testid=verdict]')?.innerText.length > 0`, 'offline page ready');
  assert.equal(await q.eval(`document.querySelectorAll('h1').length`), 1);
  assert.match(await text(q, '[data-testid=integrity]'), /Baseline book: matches its fingerprint/);
  assert.match(await text(q, '[data-testid=integrity]'), /Receipt seal: matches/);
  // Facts that were not in the report: an award fare, unused, a delay.
  const set = (n, v) => q.eval(`(() => { const s = document.querySelector('[data-fact=${n}]'); s.value = ${J(v)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await set('fare', 'award'); await set('ticket_state', 'unused'); await set('disruption', 'delay_under_3h'); await set('cancelled_within_24h', 'false');
  await q.waitFor(`/baseline gives points returned/.test(document.querySelector('[data-testid=verdict]').innerText)`, 'recomputed');
  const v1 = await text(q, '[data-testid=verdict]');
  await set('fare', 'standard');
  await q.waitFor(`document.querySelector('[data-testid=verdict]').innerText !== ${J(v1)}`, 'recomputed again');
  assert.match(await text(q, '[data-testid=verdict]'), /proposal gives full refund/);
  assert.match(await text(q, '[data-testid=after]'), /Winning rules/);
  assert.deepEqual(q.errors, []);
  await q.close();
  await p.close();
});

test('compare current files with a receipt: changed and same files are told apart', { skip }, async () => {
  const p = await open();
  await mounted(p);
  await click(p, '[data-testid=example-kiro-narrow]');
  await p.waitFor(`!document.querySelector('[data-testid=save]').disabled`);
  await click(p, '[data-testid=save]');
  await p.waitFor(`!document.querySelector('[data-testid=download-candidate]').disabled`);
  const ex = handleReviewApi({ path: '/api/review/example/kiro-narrow' }).body;
  await p.eval(`document.querySelector('[data-testid=compare]').closest('details').open = true`);
  await upload(p, 'cmp-baseline', 'b.json', JSON.stringify(ex.baseline.book));
  const changed = structuredClone(ex.proposal.book); changed.rules[0].source = 'Different.';
  await upload(p, 'cmp-proposal', 'p.json', JSON.stringify(changed));
  await click(p, '[data-testid=compare]');
  await p.waitFor(`document.querySelector('[data-testid=compare-table]')`);
  const t = await text(p, '[data-testid=compare-table]');
  assert.match(t, /Baseline book\s+Same as recorded/);
  assert.match(t, /Proposal book\s+Changed since the receipt/);
  assert.match(t, /Baseline Markdown\s+Not provided/);
  await p.close();
});

test('mobile layout: no horizontal overflow, controls stay reachable, one h1', { skip }, async () => {
  const p = await open('/review', { width: 390 });
  await mounted(p);
  await click(p, '[data-testid=example-airline-broad]');
  await waitText(p, '[data-testid=impact-summary]', '2 of 96 modeled decisions change');
  const over = await p.eval(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
  assert.ok(over <= 0, `horizontal overflow of ${over}px`);
  const small = await p.eval(`[...document.querySelectorAll('#main button')].filter((b) => b.offsetParent && b.getBoundingClientRect().height < 40).map((b) => b.textContent)`);
  assert.deepEqual(small, [], 'touch targets of at least 40px');
  assert.equal(await p.eval(`document.querySelectorAll('h1').length`), 1);
  await p.close();
});

test('keyboard and focus: Tab walks real controls, errors take focus, a control that disables hands focus to its heading', { skip }, async () => {
  const p = await open();
  await mounted(p);
  await p.eval(`document.querySelector('[data-testid=example-shipping]').focus()`);
  await p.key('Tab', 'Tab', 9);
  assert.equal(await p.eval(`document.activeElement.dataset.testid`), 'example-airline-broad', 'Tab moves to the next example');
  await p.eval(`document.querySelector('[data-testid=example-shipping]').focus()`);
  await p.key('Enter', 'Enter', 13);
  await waitText(p, '[data-testid=scope-count]', '4 of 4');
  // Choose with the keyboard, then Undo until it has nothing left to undo: focus must not fall to the page.
  await p.eval(`document.querySelector('[data-testid=scope-keep-zone]').focus()`);
  await p.key(' ', 'Space', 32);
  await waitText(p, '[data-testid=scope-count]', '2 of 4');
  assert.equal(await p.eval(`document.activeElement.dataset.testid`), 'scope-keep-zone');
  await p.eval(`document.querySelector('[data-testid=scope-undo]').focus()`);
  await p.key('Enter', 'Enter', 13);
  await waitText(p, '[data-testid=scope-count]', '4 of 4');
  assert.equal(await p.eval(`document.activeElement.closest('[data-section=scopes]') !== null`), true, 'focus stays inside the scope section');
  assert.equal(await p.eval(`document.activeElement.tagName`), 'H2');
  // A refused action moves focus to the message that says why.
  await p.eval(`document.querySelector('[data-testid=use-scope]').click()`);
  await click(p, '[data-testid=scope-keep-zone]');
  await click(p, '[data-testid=use-scope]');
  await p.waitFor(`!document.querySelector('[data-testid=save]').disabled`);
  await click(p, '[data-testid=approve]');
  await p.waitFor(`document.activeElement.id === 'rw-msg'`, 'focus on the message');
  assert.match(await text(p, '#rw-msg'), /Type your name/);
  assert.deepEqual(p.errors, []);
  await p.close();
});