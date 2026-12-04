// Real-browser checks of the expense desk:
//   - the real web/server.mjs shell at /expenses shows the four cited public ledger lines, with the native eight-clause
//     diagnostics in a separate section;
//   - a public #loom-case/v1/expense/... link is made, verified and reopened, and a changed one is refused;
//   - a receipt edit leaves the portfolio, the schedule facts and the user's focus alone, and a schedule edit refreshes them.
// Needs a Chromium-family browser (LOOM_BROWSER). Skipped with a reason otherwise. Run it as its own file.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { findBrowser, launch } from '../../web/test/cdp.mjs';
import * as core from '../src/index.mjs';
import { buildPublicLink } from '../../web/public/js/features/expense-public-link.mjs';
import { startHarness, startShell, openPage, tid, ledgerRows, changedRows, expectedRows, signed } from './panel-harness.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
let shell; let harness; let browser;
const sha = (t) => createHash('sha256').update(t, 'utf8').digest('hex');
const BASE_DIGEST = '0febeee5042968b1a5fcd0a380295aea686d79e8b1df1b59d369996c49310e72';
const SHELL_READY = 'document.body.dataset.ready === "true" && document.querySelector(\'[data-testid="one"]\') !== null';

before(async () => {
  if (skip) return;
  shell = await startShell();
  harness = await startHarness();
  browser = await launch(exe);
});
after(async () => {
  if (skip) return;
  await release(
    () => browser?.close(),
    () => closeServer(shell?.server),
    () => closeServer(harness?.server),
  );
});

const openShell = () => openPage(browser, `${shell.url}/expenses`, { ready: SHELL_READY });
const openHarness = (hash = '', width) => openPage(browser, `${harness.url}/${hash}`, { width });
const receiptOf = (o) => ({ ...core.SAMPLE_RECEIPT, ...o });

async function setReceipt(p, r) {
  await p.set(tid('receipt-disruption'), r.disruption);
  await p.set(tid('receipt-type'), r.expenseType);
  await p.set(tid('receipt-claimed'), String(r.claimedCents));
  await p.set(tid('receipt-voucher'), String(r.voucherCents));
}

test('shell /expenses: the four cited public lines per receipt match the library, W1-W3 / W4-W5 / W6-W7 / W8', { skip }, async () => {
  const p = await openShell();
  assert.equal(await p.eval('document.querySelectorAll("h1").length'), 1);
  const cases = [
    receiptOf({}),
    receiptOf({ disruption: 'cancelled', expenseType: 'lodging', claimedCents: 22501, voucherCents: 2500 }),
    receiptOf({ disruption: 'on_time', expenseType: 'meals', claimedCents: 5001, voucherCents: 0 }),
    receiptOf({ disruption: 'delay', expenseType: 'lodging', claimedCents: 4999, voucherCents: 7500 }),
    receiptOf({ disruption: 'cancelled', expenseType: 'meals', claimedCents: 7501, voucherCents: 7500 }),
  ];
  const seen = new Set();
  for (const r of cases) {
    await setReceipt(p, r);
    const c = core.compareReimbursements(core.BASE_SCHEDULE, core.REVISED_SCHEDULE, r);
    assert.deepEqual(await ledgerRows(p, tid('public-ledger-base')), expectedRows(c.before), JSON.stringify(r));
    assert.deepEqual(await ledgerRows(p, tid('public-ledger-proposed')), expectedRows(c.after), JSON.stringify(r));
    assert.deepEqual(await changedRows(p, tid('public-ledger-proposed')), c.changedClauses);
    assert.deepEqual(await changedRows(p, tid('public-ledger-base')), c.changedClauses);
    assert.match(await p.text(tid('one-payable')), new RegExp(`${core.formatCents(c.before.payableCents).replace(/[$.]/g, '\\$&')} under WL-2026\\.1 → ${core.formatCents(c.after.payableCents).replace(/[$.]/g, '\\$&')} under WL-2026\\.2`));
    for (const l of c.after.lines) seen.add(l.id);
  }
  assert.deepEqual([...seen].sort(), ['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'W8'], 'every public clause was shown for some receipt');
  // exact dynamic source text from the proposed schedule
  await setReceipt(p, receiptOf({}));
  await p.set(tid('proposed-version'), 'WL-2026.3');
  await p.set(tid('proposed-meals-rate'), '8750');
  await p.set(tid('proposed-meals-cap'), '123456');
  const rows = await ledgerRows(p, tid('public-ledger-proposed'));
  assert.equal(rows[1][5], 'Cover 87.5% of eligible meals expenses. Round half cents up to a whole cent.');
  assert.equal(rows[2][5], 'Cap the meals reimbursement at $1,234.56 per receipt.');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('shell /expenses: the native eight-clause ledger is a separate, labelled section; the public tables hold four lines', { skip }, async () => {
  const p = await openShell();
  const shape = await p.eval(`({
    publicRows: [...document.querySelectorAll('[data-ledger="public"]')].map((t) => t.querySelectorAll('tbody tr').length),
    nativeRows: [...document.querySelectorAll('[data-ledger="native"]')].map((t) => t.querySelectorAll('tbody tr').length),
    publicInNative: document.querySelectorAll('[data-testid="native-diagnostics"] [data-ledger="public"]').length,
    nativeOutside: document.querySelectorAll('[data-ledger="native"]:not([data-testid="native-diagnostics"] *)').length,
    nativeHeading: document.querySelector('#ex-native-h')?.textContent,
    nativeLabel: document.querySelector('[data-testid="native-diagnostics"]').getAttribute('aria-labelledby'),
    nativeHelp: document.querySelector('[data-testid="native-diagnostics"] .help').textContent,
    oneSectionNative: document.querySelectorAll('[data-testid="one"] [data-ledger="native"]').length,
    portfolioNative: document.querySelectorAll('[data-testid="portfolio"] [data-testid="pf-explanation"]').length,
  })`);
  assert.deepEqual(shape.publicRows, [4, 4]);
  assert.deepEqual(shape.nativeRows, [8, 8]);
  assert.equal(shape.publicInNative, 0);
  assert.equal(shape.nativeOutside, 0);
  assert.equal(shape.oneSectionNative, 0);
  assert.equal(shape.portfolioNative, 0, 'native portfolio facts are not in the public portfolio section');
  assert.match(shape.nativeHeading, /Native diagnostics: extended eight-clause ledger/);
  assert.equal(shape.nativeLabel, 'ex-native-h');
  assert.match(shape.nativeHelp, /not the four cited public lines/);
  // the old labels stay: native tables keep their test ids, the portfolio keeps its totals
  assert.equal(await p.text(tid('pf-amount')), '24');
  assert.equal(await p.text(tid('pf-eligibility')), '0');
  assert.match(await p.text(tid('portfolio')), /Portfolio of 180 receipts/);
  assert.match(await p.text(tid('portfolio')), /Declared receipt examples/);
  assert.equal(await p.text(tid('pf-unchanged-payout')), '156');
  assert.match(await p.text(tid('one-payable')), /\$75\.00 under WL-2026\.1 → \$50\.00 under WL-2026\.2/);
  assert.match(await p.text(tid('one-diverges')), /first differ at W6 \(Expense cap\)/);
  assert.match(await p.text(tid('native-diverges')), /native clause W6 \(Category cap\)/);
  assert.equal(await p.eval('document.querySelectorAll(\'[data-testid="ledger-base"] tbody tr\').length'), 8);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('shell /expenses: a review link made on the page still opens, and a public link is made from the same inputs', { skip }, async () => {
  const p = await openShell();
  await p.set(tid('receipt-claimed'), '7501');
  await p.click(tid('make-link'));
  assert.match(await p.value(tid('share-link')), /#\/expenses\?review=exp1\./);
  await p.click(tid('make-public-link'));
  const url = await p.value(tid('share-link'));
  const want = buildPublicLink(core, { base: core.BASE_SCHEDULE, proposed: core.REVISED_SCHEDULE, receipt: receiptOf({ claimedCents: 7501 }) }, { origin: shell.url });
  assert.equal(url, want.url);
  assert.ok(url.startsWith(`${shell.url}/expenses#loom-case/v1/expense/%7B%22baseline%22%3A%22${BASE_DIGEST}%22`));
  assert.match(await p.text(tid('share-ok')), /Public link ready: \$75\.00 → \$50\.00 against released WL-2026\.1\. Digest [0-9a-f]{12}/);
  // a base that is not a released schedule cannot be a public baseline
  await p.set(tid('base-meals-cap'), '7000');
  await p.click(tid('make-public-link'));
  assert.match(await p.text(tid('share-bad')), /needs a released schedule as its base/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

async function reopen(hash) {
  const p = await openHarness(hash);
  await p.waitFor(`document.querySelector(${JSON.stringify(tid('share-ok'))}) || document.querySelector(${JSON.stringify(tid('share-bad'))})`, 'verdict');
  return p;
}
const publicLink = (receipt, proposed = core.REVISED_SCHEDULE) => buildPublicLink(core, { base: core.BASE_SCHEDULE, proposed, receipt });

test('a saved #loom-case/v1/expense link is read as a public link, verified and reopened into the forms', { skip }, async () => {
  const proposed = { version: 'WL-2026.9', terms: { meals: { rateBps: 9000, capCents: 6000 }, lodging: { rateBps: 8000, capCents: 18000 } } };
  const receipt = receiptOf({ expenseType: 'lodging', disruption: 'cancelled', claimedCents: 22501, voucherCents: 2500 });
  // written by hand from the documented format, not through the helper
  const payloadText = JSON.stringify({ baseline: sha(JSON.stringify(core.BASE_SCHEDULE)), schedule: proposed, expense: receipt });
  const compare = core.compareReimbursements(core.BASE_SCHEDULE, proposed, receipt);
  const saved = `#loom-case/v1/expense/${encodeURIComponent(payloadText)}/${sha(JSON.stringify(['v1', 'expense', payloadText, compare]))}`;
  assert.ok(saved.startsWith(`#loom-case/v1/expense/%7B%22baseline%22%3A%22${BASE_DIGEST}%22`));
  const p = await reopen(saved);
  assert.match(await p.text(tid('share-ok')), /^Verified public link\. The digest [0-9a-f]{12} matches the recomputed four-line comparison against released WL-2026\.1: \$155\.00 → \$155\.00\.$/);
  assert.equal(await p.value(tid('receipt-claimed')), '22501');
  assert.equal(await p.value(tid('receipt-voucher')), '2500');
  assert.equal(await p.value(tid('receipt-disruption')), 'cancelled');
  assert.equal(await p.value(tid('receipt-type')), 'lodging');
  assert.equal(await p.value(tid('base-version')), 'WL-2026.1');
  assert.equal(await p.value(tid('proposed-version')), 'WL-2026.9');
  assert.equal(await p.value(tid('proposed-meals-cap')), '6000');
  assert.deepEqual(await ledgerRows(p, tid('public-ledger-proposed')), expectedRows(compare.after));
  assert.deepEqual(['W2', 'W5', 'W7', 'W8'], compare.after.lines.map((l) => l.id));
  assert.equal(await p.eval('document.querySelectorAll("h1").length'), 1);
  assert.deepEqual(p.errors, []);
  await p.close();
  // Opening it again by paste, and the shell-style form "#/expenses#loom-case/..." both work
  const q = await openHarness('');
  await q.set(tid('open-text'), `https://loom.example/expenses${saved}`);
  await q.click(tid('open-link'));
  assert.match(await q.text(tid('share-ok')), /^Verified public link/);
  assert.equal(await q.value(tid('receipt-claimed')), '22501');
  await q.close();
  const r = await reopen(`#/expenses${saved}`);
  assert.match(await r.text(tid('share-ok')), /^Verified public link/);
  await r.close();
});

test('a changed public link is refused and nothing is loaded from it', { skip }, async () => {
  const r = receiptOf({ claimedCents: 7501 });
  const good = publicLink(r);
  const head = good.link.slice(0, good.link.lastIndexOf('/'));
  const flip = good.digest.slice(0, -1) + (good.digest.endsWith('0') ? '1' : '0');
  const variants = [
    ['digest flipped', `#${head}/${flip}`, /digest/],
    ['receipt edited', `#${head.replace('7501', '9999')}/${good.digest}`, /digest.*changed after it was made/],
    ['schedule edited', `#${head.replace('5000', '4000')}/${good.digest}`, /digest/],
    ['unknown baseline', `#${head.replace(BASE_DIGEST, sha('{}'))}/${good.digest}`, /baseline.*no released schedule/],
    ['not compact', `#loom-case/v1/expense/${encodeURIComponent(JSON.stringify(JSON.parse(good.payloadText), null, 1))}/${good.digest}`, /link.*not compact/],
    ['no digest', `#${head}`, /link/],
  ];
  for (const [name, hash, why] of variants) {
    const p = await reopen(hash);
    const text = await p.text(tid('share-bad'));
    assert.match(text, /^This public link was refused/, name);
    assert.match(text, why, name);
    assert.equal(await p.eval(`document.querySelector(${JSON.stringify(tid('share-ok'))})`), null, name);
    assert.equal(await p.value(tid('receipt-claimed')), '10000', `${name}: the receipt was not loaded`);
    assert.equal(await p.value(tid('proposed-meals-cap')), '5000', `${name}: the schedule was not loaded`);
    assert.deepEqual(p.errors, [], name);
    await p.close();
  }
  // a link for other inputs than the form shows: after opening, the form is the link's, not the old one
  const p = await openHarness('');
  await p.set(tid('receipt-claimed'), '1');
  await p.set(tid('open-text'), good.fragment);
  await p.click(tid('open-link'));
  assert.equal(await p.value(tid('receipt-claimed')), '7501');
  await p.set(tid('open-text'), `#${head}/${flip}`);
  await p.click(tid('open-link'));
  assert.match(await p.text(tid('share-bad')), /refused/);
  assert.equal(await p.value(tid('receipt-claimed')), '7501', 'a refused link leaves the verified inputs in place');
  await p.close();
});

test('a case package link on this page is handed to the case checker, not read as an expense link', { skip }, async () => {
  const p = await openPage(browser, `${harness.url}/#loom-case/v1/e30`, { ready: 'document.querySelector("h1") !== null && document.body.dataset.ready !== undefined' });
  await p.waitFor('document.querySelector("#rc-out")?.innerText.length > 0', 'checker verdict');
  assert.match(await p.text('h1'), /Check a shared case/);
  assert.equal(await p.eval('document.querySelector(\'[data-testid="one"]\')'), null);
  await p.close();
});

test('receipt edits rewrite only the receipt slots: portfolio, schedule facts and focus stay put; a schedule edit refreshes them', { skip }, async () => {
  const p = await openHarness('');
  const claimed = tid('receipt-claimed');
  // open the receipts list and remember the nodes
  await p.eval(`document.querySelector(${JSON.stringify(tid('pf-details'))}).open = true`);
  await p.eval(`(() => {
    const q = (s) => document.querySelector(s);
    window.__keep = {
      schedule: q('#ex-sch-h').parentElement, portfolio: q(${JSON.stringify(tid('portfolio'))}), nativePf: q(${JSON.stringify(tid('native-portfolio'))}),
      details: q(${JSON.stringify(tid('pf-details'))}), pfTable: q(${JSON.stringify(`${tid('pf-details')} table`)}), receipt: q(${JSON.stringify(tid('one'))}),
      pub: q(${JSON.stringify(tid('public-ledger-proposed'))}), nat: q(${JSON.stringify(tid('ledger-proposed'))}), form: q(${JSON.stringify(claimed)}),
    };
    window.__mutations = { portfolio: 0, schedule: 0, nativePf: 0, forms: 0, receipt: 0 };
    const watch = (el, key) => new MutationObserver((r) => { window.__mutations[key] += r.length; }).observe(el, { subtree: true, childList: true, attributes: true, characterData: true });
    watch(window.__keep.portfolio, 'portfolio'); watch(window.__keep.schedule, 'schedule'); watch(window.__keep.nativePf, 'nativePf');
    watch(q('.ex-grid'), 'forms'); watch(window.__keep.receipt, 'receipt');
    window.__churn = 0;
    new MutationObserver((r) => { for (const m of r) window.__churn += m.addedNodes.length + m.removedNodes.length; }).observe(q('main'), { subtree: true, childList: true });
    return true;
  })()`);
  const before = await p.eval('window.__desk.stats()');
  assert.equal(before.portfolios, 1);

  // five edits typed the way a keyboard user types: the field keeps focus, its caret and its text
  await p.eval(`(() => { const e = document.querySelector(${JSON.stringify(claimed)}); e.focus(); e.setSelectionRange(0, e.value.length); return true; })()`);
  const chars = ['9', '0', '0', '0', '1'];
  let typed = '';
  for (const ch of chars) {
    await p.s('Input.insertText', { text: ch });
    typed += ch;
    const sel = await p.eval(`(() => { const e = document.querySelector(${JSON.stringify(claimed)}); return { value: e.value, focused: document.activeElement === e, caret: e.selectionStart }; })()`);
    assert.equal(sel.focused, true, `focus kept while typing ${typed}`);
    assert.equal(sel.value, typed);
    assert.equal(sel.caret, typed.length, 'caret stays at the end of what was typed');
    const m = core.compareReimbursements(core.BASE_SCHEDULE, core.REVISED_SCHEDULE, receiptOf({ claimedCents: Number(typed) }));
    assert.deepEqual(await ledgerRows(p, tid('public-ledger-proposed')), expectedRows(m.after), `claim ${typed}`);
    assert.match(await p.text(tid('one-payable')), new RegExp(`${core.formatCents(m.after.payableCents).replace(/[$.]/g, '\\$&')} under WL-2026\\.2`));
  }  const kept = await p.eval(`(() => { const k = window.__keep; const q = (s) => document.querySelector(s); return {
    portfolio: q(${JSON.stringify(tid('portfolio'))}) === k.portfolio, schedule: q('#ex-sch-h').parentElement === k.schedule, nativePf: q(${JSON.stringify(tid('native-portfolio'))}) === k.nativePf,
    details: q(${JSON.stringify(tid('pf-details'))}) === k.details, pfTable: q(${JSON.stringify(`${tid('pf-details')} table`)}) === k.pfTable, receipt: q(${JSON.stringify(tid('one'))}) === k.receipt,
    pub: q(${JSON.stringify(tid('public-ledger-proposed'))}) === k.pub, nat: q(${JSON.stringify(tid('ledger-proposed'))}) === k.nat, form: q(${JSON.stringify(claimed)}) === k.form,
    open: q(${JSON.stringify(tid('pf-details'))}).open, active: document.activeElement === k.form }; })()`);
  assert.deepEqual(kept, { portfolio: true, schedule: true, nativePf: true, details: true, pfTable: true, receipt: true, pub: true, nat: true, form: true, open: true, active: true });
  const mutations = await p.eval('window.__mutations');
  assert.equal(mutations.portfolio, 0, 'portfolio DOM untouched by receipt edits');
  assert.equal(mutations.schedule, 0, 'schedule facts untouched by receipt edits');
  assert.equal(mutations.nativePf, 0, 'native portfolio untouched by receipt edits');
  assert.equal(mutations.forms, 0, 'the forms are not rebuilt or rewritten');
  assert.ok(mutations.receipt > 0, 'the receipt slot did change');
  const churn = await p.eval('window.__churn');
  assert.ok(churn <= 8, `five edits replace only the two "first differ" list items when their wording changes shape, never a table or a section (saw ${churn})`);
  const after = await p.eval('window.__desk.stats()');
  assert.equal(after.portfolios, 1, 'the 180-receipt portfolio was not recomputed');
  assert.equal(after.schedules, 1);
  assert.equal(after.receipts - before.receipts, chars.length, 'one receipt pricing per edit');

  // a schedule edit is a new pricing schedule: the portfolio refreshes, the open list stays open
  await p.eval('window.__mutations.portfolio = 0');
  await p.set(tid('proposed-version'), 'WL-2026.3');
  await p.set(tid('proposed-meals-cap'), '6000');
  const next = { ...core.REVISED_SCHEDULE, version: 'WL-2026.3', terms: { ...core.REVISED_SCHEDULE.terms, meals: { rateBps: 10000, capCents: 6000 } } };
  const pf = core.compareReimbursementPortfolio(core.BASE_SCHEDULE, next);
  assert.equal(await p.text(tid('pf-amount')), String(pf.amountOnly));
  assert.notEqual(pf.amountOnly, 24, 'a different pricing schedule changes the totals');
  assert.equal(await p.text(tid('pf-unchanged-payout')), String(pf.total - pf.changes.length));
  assert.equal(await p.eval(`document.querySelectorAll(${JSON.stringify(`${tid('pf-details')} tbody tr`)}).length`), pf.changes.length);
  assert.ok((await p.eval('window.__mutations.portfolio')) > 0);
  assert.equal(await p.eval(`document.querySelector(${JSON.stringify(tid('pf-details'))}).open`), true, 'the opened list stays open');
  assert.equal(await p.eval(`document.querySelector(${JSON.stringify(tid('portfolio'))}) === window.__keep.portfolio`), true);
  assert.match(await p.text(tid('term-changes')), /terms\.meals\.capCents: 7500 → 6000/);
  assert.equal((await p.eval('window.__desk.stats()')).portfolios, 3, 'one per typed schedule value: the version, then the cap');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('a bad receipt value hides the results and a fixed one brings the same nodes back', { skip }, async () => {
  const p = await openHarness('');
  await p.eval(`document.querySelector(${JSON.stringify(tid('pf-details'))}).open = true; window.__pf = document.querySelector(${JSON.stringify(tid('portfolio'))}); true`);
  const before = (await p.eval('window.__desk.stats()')).portfolios;
  await p.set(tid('receipt-claimed'), '12.5');
  assert.match(await p.text(tid('problems')), /claimedCents: must be an integer from 0 to 1000000/);
  assert.equal(await p.eval(`document.querySelector(${JSON.stringify(tid('results'))}).children.length`), 0);
  await p.set(tid('receipt-claimed'), '12.55');
  await p.set(tid('receipt-claimed'), '10000');
  assert.equal(await p.eval(`document.querySelector(${JSON.stringify(tid('results'))}).children.length`), 4);
  assert.equal(await p.eval(`document.querySelector(${JSON.stringify(tid('portfolio'))}) === window.__pf && window.__pf.querySelector('details').open`), true);
  assert.equal((await p.eval('window.__desk.stats()')).portfolios, before, 'nothing was repriced for the portfolio');
  assert.equal(await p.eval(`document.querySelector(${JSON.stringify(tid('problems'))}).children.length`), 0, 'the problem message is gone');
  await p.close();
});

test('labels and structure: one h1, labelled tables with column headers, 390 px without overflow', { skip }, async () => {
  const p = await openPage(browser, `${shell.url}/expenses`, { ready: SHELL_READY, width: 390 });
  const a = await p.eval(`({
    h1: document.querySelectorAll('h1').length,
    sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth,
    tables: [...document.querySelectorAll('table[data-ledger]')].map((t) => ({ caption: !!t.querySelector('caption')?.textContent, headers: t.querySelectorAll('thead th[scope="col"]').length, rowHeads: t.querySelectorAll('tbody th[scope="row"]').length })),
    labelless: [...document.querySelectorAll('main input:not([type=hidden]), main select, main textarea')].filter((e) => !(e.labels?.length || e.getAttribute('aria-label'))).length,
    sections: [...document.querySelectorAll('main section[aria-labelledby]')].filter((s) => !document.getElementById(s.getAttribute('aria-labelledby'))).length,
    headings: [...document.querySelectorAll('main h1, main h2, main h3')].map((e) => e.id),
  })`);
  assert.equal(a.h1, 1);
  assert.ok(a.sw <= a.cw, `overflow ${a.sw} > ${a.cw}`);
  for (const t of a.tables) assert.ok(t.caption && t.headers > 0 && t.rowHeads > 0, JSON.stringify(t));
  assert.equal(a.labelless, 0);
  assert.equal(a.sections, 0, 'every labelled section points at a heading that exists');
  assert.ok(a.headings.includes('ex-public-h') && a.headings.includes('ex-native-h'));
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('signed amounts: a line that lowers the amount shows a minus, one that raises it a plus', { skip }, async () => {
  const p = await openHarness('');
  await p.set(tid('receipt-voucher'), '2500');
  const c = core.compareReimbursements(core.BASE_SCHEDULE, core.REVISED_SCHEDULE, receiptOf({ voucherCents: 2500 }));
  const rows = await ledgerRows(p, tid('public-ledger-proposed'));
  assert.deepEqual(rows.map((r) => r[3]), c.after.lines.map((l) => signed(l.deltaCents)));
  assert.equal(rows[0][3], '+10000');
  assert.equal(rows[2][3], '-5000');
  assert.equal(rows[3][3], '-2500');
  await p.close();
});
