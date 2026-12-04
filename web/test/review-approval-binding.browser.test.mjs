// An approval on /review in the real app (web/server.mjs, the shell, the review API, the public checker) in a headless browser, at 1440px
// and 390px: it is authority only for the exact, currently passing review it was given for. The two negative journeys that used to
// record a name and a time, the valid-change-valid and fast-edit cases, and the positive journey down to the signed file on disk.
// Every name typed here is fictional and lives in a throw-away profile. Skipped with a reason when no Chromium is available.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as audit from '../../src/audit.mjs';
import { findBrowser, launch } from './cdp.mjs';
import { createApp } from '../server.mjs';
import { handleReviewApi } from '../features/review-api.mjs';
import { historicalReview } from '../../catalog/src/historical.mjs';
import * as V from '../public/js/features/replay-compat-verify.mjs';
import { portableEngine } from '../public/js/features/replay-compat-engine.mjs';
import { createReviewSession } from '../public/js/features/review-workbench/session.mjs';
import { verifyReceipt } from '../public/js/features/review-workbench/receipt.mjs';
import { canonical } from '../public/js/features/review-workbench/book.mjs';
import { sha256Hex } from '../public/js/lib/sha256.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
let server; let base; let browser; let tmp; let dl;

before(async () => {
  if (skip) return;
  server = createApp({ allowedHosts: ['127.0.0.1', 'localhost'] });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await launch(exe);
  tmp = mkdtempSync(join(tmpdir(), 'loom-rw-appr-files-'));
  dl = mkdtempSync(join(tmpdir(), 'loom-rw-appr-dl-'));
  await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
});
after(async () => {
  if (skip) return;
  await release(
    () => browser?.close(),
    () => closeServer(server),
    () => tmp && rmSync(tmp, { recursive: true, force: true }),
    () => dl && rmSync(dl, { recursive: true, force: true }),
  );
});

// ---- the shipping amendment, its failing twin and their files ----------------------------------------------------------------
const clone = (v) => structuredClone(v);
const text = (book) => `${JSON.stringify(book, null, 2)}\n`;
const review = historicalReview('shipping');
const baseDoc = { book: review.baseline.book, source: review.baseline.source };
const good = { book: review.proposal.book, source: review.proposal.source };
const PROTECTED = 'late-priority-remote';
const failing = clone(good);
failing.book.precedents.find((p) => p.id === PROTECTED).expected = 'changed_outcome';
const firstFacts = (doc) => portableEngine.factsAt(portableEngine.compile(doc.book), 0);
const failingReceipt = V.rcSealReview({
  verifier: V.RC_REVIEW_VERIFIER, kind: 'amendment', base: baseDoc, baseId: V.rcVersionId(baseDoc), candidate: failing, candidateId: V.rcVersionId(failing),
  selected: firstFacts(failing), evidence: V.rcComputeEvidence(portableEngine, baseDoc, failing, firstFacts(failing)),
});
// A second valid version: one rule's wording changed in the book and in the Markdown together.
const second = clone(good);
second.book.rules.at(-1).source = 'Late local shipments earn a service credit as well.';
second.source = good.source.replace('Late local shipments earn a service credit.', second.book.rules.at(-1).source);
assert.notEqual(second.source, good.source);

const fetchJson = async (path) => handleReviewApi({ path }).body;
const reseal = (r, mut) => { const x = clone(r); mut(x); const { sha256, ...rest } = x; x.sha256 = sha256Hex(canonical(rest)); return x; };

// ---- driving the page --------------------------------------------------------------------------------------------------------
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const click = (p, sel) => p.eval(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error('nothing matches ${sel}'); e.click(); })()`);
const text_ = (p, sel) => p.eval(`document.querySelector(${J(sel)})?.innerText ?? ''`);
const setValue = (p, sel, v) => p.eval(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error('nothing matches ${sel}'); e.value = ${J(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const reviewReady = (p) => p.waitFor(`document.body.dataset.ready === 'true' && document.getElementById('main').dataset.reviewReady === 'true'`, 'review mounted', 15000);
const open = async (width) => {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
  await p.goto(`${base}/#/review`);
  await reviewReady(p);
  await p.eval(`localStorage.clear()`);
  return p;
};
const upload = async (p, testid, name, content) => {
  const file = join(tmp, name);
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  await p.setFiles(`[data-testid=${testid}]`, [file]);
  await sleep(250); // the file is read asynchronously and the page repaints its inputs afterwards
};
/** A real pointer press at the centre of the element (a disabled button swallows it). */
async function mouse(p, sel) {
  const pt = await p.eval(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error('nothing matches ${sel}'); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await p.s('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
  await p.s('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
  await p.s('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
}
const typeName = async (p, name) => {
  await p.eval(`(() => { const e = document.querySelector('[data-testid=approver]'); e.focus(); e.select(); })()`);
  await p.s('Input.insertText', { text: name });
  await p.waitFor(`document.querySelector('[data-testid=approver]').value === ${J(name)}`, 'name typed');
};
const approveState = (p) => p.eval(`(() => { const b = document.querySelector('[data-testid=approve]'); const r = document.querySelector('[data-testid=approval-record]'); return { label: b.textContent, disabled: b.disabled, record: r?.dataset.state, digest: r?.dataset.digest ?? null, msg: document.getElementById('rw-msg').innerText }; })()`);
async function takeDownload(p, testid, suffix) {
  for (const f of readdirSync(dl)) rmSync(join(dl, f), { force: true });
  await mouse(p, `[data-testid=${testid}]`);
  let file;
  for (let i = 0; i < 100 && !file; i++) { file = readdirSync(dl).find((n) => n.endsWith(suffix)); if (!file) await sleep(100); }
  assert.ok(file, `${testid}: a ${suffix} file was downloaded`);
  await sleep(150);
  return readFileSync(join(dl, file), 'utf8');
}
const loadGood = async (p, doc = good) => {
  await upload(p, 'baseline-json', 'shipping.baseline.json', text(baseDoc.book));
  await upload(p, 'baseline-md', 'shipping.baseline.md', baseDoc.source);
  await upload(p, 'proposal-json', 'shipping.proposal.json', text(doc.book));
  await upload(p, 'proposal-md', 'shipping.proposal.md', doc.source);
  await p.waitFor(`document.querySelector('[data-testid=ready]')`, 'the valid proposal is ready', 10000);
};
const toNewReview = async (p) => {
  await upload(p, 'receipt-file', 'failing.receipt.json', failingReceipt);
  await p.waitFor(`document.querySelector('[data-testid=denial-panel]')`, 'the failing amendment is a verified denial');
  assert.match(await text_(p, '[data-testid=denial-panel]'), new RegExp(`Case ${PROTECTED} expects changed outcome`));
};
const noOverflow = async (p, width, label) => { if (width < 600) assert.ok(await p.eval(`document.documentElement.scrollWidth - document.documentElement.clientWidth`) <= 0, `${label}: no horizontal overflow`); };
const NOT_RECORDED = { recorded: false, by: null, at: null };

for (const width of [1440, 390]) {
  test(`journey 1 @${width}: a new review with "Build a proposal first" cannot take a name or a time, and the later saved receipt carries none`, { skip }, async () => {
    const p = await open(width);
    await toNewReview(p);
    await mouse(p, '[data-testid=start-new-review]');
    await p.waitFor(`document.querySelector('[data-testid=denial-panel]') === null`, 'new review');
    assert.match(await text_(p, '[data-testid=blockers]'), /Build a proposal first/);
    await typeName(p, 'Shipping owner');
    let st = await approveState(p);
    assert.equal(st.disabled, true, 'Approve is off with no proposal');
    assert.equal(st.label, 'Approve');
    await mouse(p, '[data-testid=approve]'); // a real press on a disabled button
    // Keyboard: Enter in the name field is the other way to approve. It is refused with a visible reason.
    await p.eval(`document.querySelector('[data-testid=approver]').focus()`);
    await p.key('Enter', 'Enter', 13);
    await p.waitFor(`/Approval not recorded: Build a proposal first/.test(document.getElementById('rw-msg').innerText)`, 'Enter is refused');
    // Tab never lands on the disabled button.
    await p.eval(`document.querySelector('[data-testid=approver]').focus()`);
    for (let i = 0; i < 3; i++) { await p.key('Tab', 'Tab', 9); assert.notEqual(await p.eval(`document.activeElement?.dataset?.testid`), 'approve'); }
    st = await approveState(p);
    assert.equal(st.record, 'none');
    assert.doesNotMatch(st.label, /Approved by/);
    assert.doesNotMatch(await text_(p, '#rw-msg'), /Approval recorded/);
    // The valid shipping proposal replaces it, and Save carries no new approval.
    await upload(p, 'proposal-json', 'good.proposal.json', text(good.book));
    await upload(p, 'proposal-md', 'good.proposal.md', good.source);
    await p.waitFor(`document.querySelector('[data-testid=ready]')`, 'ready');
    st = await approveState(p);
    assert.equal(st.disabled, false, 'a passing review can be approved by choice');
    assert.equal(st.record, 'none', 'but nothing is approved');
    await mouse(p, '[data-testid=save]');
    await p.waitFor(`/Saved\\./.test(document.getElementById('rw-msg').innerText)`, 'saved');
    assert.match(await text_(p, '#rw-msg'), /records no approval/);
    assert.match(await text_(p, '[data-testid=approval-record]'), /records no approval/);
    const file = JSON.parse(await takeDownload(p, 'download-receipt', '.receipt.json'));
    assert.equal(file.status, 'saved');
    assert.deepEqual(file.approval, NOT_RECORDED, 'the sealed receipt has no name and no time');
    assert.equal(verifyReceipt(file, { checker: audit }).ok, true);
    await noOverflow(p, width, 'journey 1');
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  test(`journey 2 @${width}: re-importing the same failing proposal cannot be approved while the failure shows, from a new review and from the denial itself`, { skip }, async () => {
    // (a) a new review, then the failing proposal book and Markdown again
    const p = await open(width);
    await toNewReview(p);
    await mouse(p, '[data-testid=start-new-review]');
    await p.waitFor(`document.querySelector('[data-testid=denial-panel]') === null`);
    await upload(p, 'proposal-json', 'failing.proposal.json', text(failing.book));
    await upload(p, 'proposal-md', 'failing.proposal.md', failing.source);
    await p.waitFor(`/Not ready to save/.test(document.querySelector('[data-testid=blockers]')?.innerText ?? '')`, 'the failure is visible');
    assert.match(await text_(p, '[data-testid=blockers]'), new RegExp(PROTECTED));
    await typeName(p, 'Shipping owner');
    await mouse(p, '[data-testid=approve]');
    await p.eval(`document.querySelector('[data-testid=approver]').focus()`);
    await p.key('Enter', 'Enter', 13);
    await p.waitFor(`/Approval not recorded: This review does not pass/.test(document.getElementById('rw-msg').innerText)`, 'refused with the reason');
    let st = await approveState(p);
    assert.deepEqual([st.disabled, st.record, /Approved by/.test(st.label)], [true, 'none', false]);
    assert.equal(await p.eval(`document.querySelector('[data-testid=save]').disabled`), true);
    // the valid shipping proposal replaces it; save carries no approval
    await upload(p, 'proposal-json', 'good.proposal.json', text(good.book));
    await upload(p, 'proposal-md', 'good.proposal.md', good.source);
    await p.waitFor(`document.querySelector('[data-testid=ready]')`, 'ready again');
    assert.equal((await approveState(p)).record, 'none');
    await mouse(p, '[data-testid=save]');
    await p.waitFor(`/Saved\\./.test(document.getElementById('rw-msg').innerText)`, 'saved');
    const file = JSON.parse(await takeDownload(p, 'download-receipt', '.receipt.json'));
    assert.deepEqual(file.approval, NOT_RECORDED);
    await noOverflow(p, width, 'journey 2a');
    assert.deepEqual(p.errors, []);
    await p.close();

    // (b) from the denial itself: re-import the failing Markdown, which lifts the denial and checks every promise again
    const q = await open(width);
    await toNewReview(q);
    await upload(q, 'proposal-md', 'failing.proposal.md', failing.source);
    await q.waitFor(`document.querySelector('[data-testid=denial-panel]') === null`, 'denial lifted by the import');
    await q.waitFor(`/Not ready to save/.test(document.querySelector('[data-testid=blockers]')?.innerText ?? '')`, 'the failure is still visible');
    assert.match(await text_(q, '[data-testid=blockers]'), new RegExp(`Saved promise ${PROTECTED} is not in the proposal unchanged`));
    await typeName(q, 'Shipping owner');
    await mouse(q, '[data-testid=approve]');
    await q.eval(`document.querySelector('[data-testid=approver]').focus()`);
    await q.key('Enter', 'Enter', 13);
    await q.waitFor(`/Approval not recorded/.test(document.getElementById('rw-msg').innerText)`);
    st = await approveState(q);
    assert.deepEqual([st.disabled, st.record], [true, 'none']);
    assert.deepEqual(q.errors, []);
    await q.close();
  });

  test(`valid, change, valid @${width}: fast edits and restores never keep or revive an approval; a fresh named approval, Save, download and fresh reopen name the approver`, { skip }, async () => {
    const t0 = Date.now();
    const p = await open(width);
    await loadGood(p);
    await typeName(p, 'Shipping owner');
    await mouse(p, '[data-testid=approve]');
    await p.waitFor(`document.querySelector('[data-testid=approve]').textContent === 'Approved by Shipping owner'`, 'approved');
    const v1 = await approveState(p);
    assert.equal(v1.record, 'approved');
    assert.match(v1.digest, /^[0-9a-f]{64}$/);
    assert.match(await text_(p, '[data-testid=approval-record]'), /bound to this exact version/);

    // Fast consecutive edits followed at once by Save: the edit is applied first, so the old approval is not sealed into the new version.
    await p.eval(`(() => {
      const set = (sel, v) => { const e = document.querySelector(sel); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); };
      set('[data-testid=proposal-editor]', ${J(text(second.book))}); set('[data-testid=source-editor]', ${J(second.source)});
      document.querySelector('[data-testid=save]').click();
    })()`);
    await p.waitFor(`/Saved\\./.test(document.getElementById('rw-msg').innerText)`, 'saved the second version');
    let st = await approveState(p);
    assert.equal(st.record, 'withdrawn');
    assert.equal(st.label, 'Approve');
    const savedSecond = JSON.parse(await takeDownload(p, 'download-receipt', '.receipt.json'));
    assert.deepEqual(savedSecond.approval, NOT_RECORDED, 'the name and time of the earlier version are not in the new receipt');
    assert.notEqual(savedSecond.proposal.sourceSha256, undefined);
    assert.match(await text_(p, '[data-testid=approval-record]'), /Shipping owner was withdrawn/);

    // Fast edit then Approve at once: it approves the text on screen (the second version), not the one before.
    await p.eval(`(() => {
      const set = (sel, v) => { const e = document.querySelector(sel); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); };
      set('[data-testid=proposal-editor]', ${J(text(good.book))}); set('[data-testid=source-editor]', ${J(good.source)});
      document.querySelector('[data-testid=approve]').click();
    })()`);
    await p.waitFor(`document.querySelector('[data-testid=approve]').textContent === 'Approved by Shipping owner'`, 'approved on the restored text');
    st = await approveState(p);
    assert.equal(st.digest, v1.digest, 'the restored text is the same real version, so the same identity');
    // A fast edit to a broken proposal and then Approve: nothing is approved.
    await p.eval(`(() => {
      const e = document.querySelector('[data-testid=proposal-editor]'); e.value = '{ not json'; e.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid=approve]').click();
    })()`);
    await p.waitFor(`document.querySelector('[data-testid=approve]').disabled`, 'the broken edit is applied');
    st = await approveState(p);
    assert.notEqual(st.record, 'approved');
    assert.equal(st.label, 'Approve');
    assert.equal(await p.eval(`document.querySelector('[data-testid=save]').disabled`), true);
    // Out and back to the very same version: the approval does not come back by itself.
    await setValue(p, '[data-testid=proposal-editor]', text(good.book));
    await p.waitFor(`document.querySelector('[data-testid=ready]')`, 'valid again');
    st = await approveState(p);
    assert.deepEqual([st.record, st.label, st.disabled], ['withdrawn', 'Approve', false]);
    await mouse(p, '[data-testid=save]');
    await p.waitFor(`/Saved\\./.test(document.getElementById('rw-msg').innerText)`, 'saved with no new approval');
    assert.deepEqual(JSON.parse(await takeDownload(p, 'download-receipt', '.receipt.json')).approval, NOT_RECORDED);

    // A fresh explicit, named approval, then Save, then the downloaded signed document.
    await typeName(p, 'Shipping owner');
    await mouse(p, '[data-testid=approve]');
    await p.waitFor(`document.querySelector('[data-testid=approve]').textContent === 'Approved by Shipping owner'`, 'fresh approval');
    st = await approveState(p);
    assert.equal(st.digest, v1.digest);
    const shownAt = /Approved by Shipping owner at (\S+Z)\./.exec(await text_(p, '[data-testid=approval-record]'))?.[1];
    assert.match(shownAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    await mouse(p, '[data-testid=save]');
    await p.waitFor(`/an approval by Shipping owner/.test(document.getElementById('rw-msg').innerText)`, 'saved with the approval');
    assert.match(await text_(p, '[data-testid=sealed-approval]'), /sealed receipt records the approval by Shipping owner/);
    const signedText = await takeDownload(p, 'download-receipt', '.receipt.json');
    const signed = JSON.parse(signedText);
    assert.equal(signed.status, 'saved');
    assert.equal(signed.approval.recorded, true);
    assert.equal(signed.approval.by, 'Shipping owner', 'the approver in the downloaded signed document');
    assert.equal(signed.approval.at, shownAt, 'the time in the downloaded signed document is the one shown');
    assert.ok(Date.parse(signed.approval.at) >= t0 - 1000 && Date.parse(signed.approval.at) <= Date.now() + 1000, 'a real time of this session');
    assert.equal(signed.approval.digest, v1.digest);
    const ver = verifyReceipt(signed, { checker: audit });
    assert.equal(ver.ok, true, JSON.stringify(ver.checks));
    assert.equal(ver.approval.bound, true);
    // The other outputs of a successful save are still there: candidate, Markdown and the offline page.
    assert.equal(JSON.parse(await takeDownload(p, 'download-candidate', '.candidate.json')).book.rules.length, good.book.rules.length);
    assert.equal(await takeDownload(p, 'download-source', '.candidate.md'), good.source);
    const offline = await takeDownload(p, 'download-offline', '.review.html');
    assert.ok(offline.includes('loom-data') && offline.includes('Shipping owner'), 'the offline page carries the signed receipt');
    await noOverflow(p, width, 'positive journey');
    assert.deepEqual(p.errors, []);
    await p.close();

    // A fresh page reopens the downloaded file: it names who approved that sealed version. A new edit starts a new review.
    const q = await open(width);
    await upload(q, 'receipt-file', 'signed.receipt.json', signedText);
    await q.waitFor(`document.querySelector('[data-testid=approval-record]')?.dataset.state === 'approved'`, 'reopened approved');
    assert.match(await text_(q, '[data-testid=approval-record]'), new RegExp(`Approved by Shipping owner at ${shownAt.replace(/\./g, '\\.')}\\.`));
    assert.match(await text_(q, '[data-testid=sealed-approval]'), /sealed receipt records the approval by Shipping owner/);
    assert.equal((await approveState(q)).label, 'Approved by Shipping owner');
    assert.equal((await approveState(q)).digest, v1.digest);
    assert.match(await text_(q, '[data-testid=reopen-checks]'), /Passed: approval\. An approval by Shipping owner[\s\S]*bound to this exact version/);
    await setValue(q, '[data-testid=source-editor]', `${good.source}\nExtra. Added after the approval.\n`);
    await q.waitFor(`document.querySelector('[data-testid=approval-record]')?.dataset.state === 'withdrawn'`, 'the edit starts a new review');
    st = await approveState(q);
    assert.equal(st.label, 'Approve');
    assert.doesNotMatch(await text_(q, '[data-testid=sealed-approval]') || '', /records the approval by/);
    assert.equal(await q.eval(`document.querySelector('[data-testid=download-receipt]').textContent`), 'Download finding receipt', 'the sealed version is no longer what is on screen');
    await noOverflow(q, width, 'reopen');
    assert.deepEqual(q.errors, []);
    await q.close();
  });

  test(`signed negative receipts @${width}: a blocked native receipt and an unbound approval reopen authentic but never as approvals`, { skip }, async () => {
    // A blocked finding that somebody signed with a name, and a passing receipt whose approval has no version behind it (older files).
    const s = createReviewSession({ fetchJson, checker: audit, storage: null, now: () => '2025-01-01T00:00:00.000Z' });
    s.importBaseline(text(baseDoc.book), 'b.json'); s.importBaselineSource(baseDoc.source);
    s.importProposal(text(failing.book)); s.importProposalSource(failing.source);
    const finding = s.findingReceipt().receipt;
    assert.equal(finding.status, 'blocked');
    const signedNegative = reseal(finding, (x) => { x.approval = { recorded: true, by: 'Shipping owner', at: '2025-01-01T00:00:00.000Z', digest: 'a'.repeat(64) }; });
    s.importProposal(text(good.book)); s.importProposalSource(good.source);
    s.approve('Shipping owner');
    const legacy = reseal(s.save().receipt, (x) => { delete x.approval.digest; });
    for (const [label, doc] of [['signed negative', signedNegative], ['unbound', legacy]]) {
      const p = await open(width);
      await upload(p, 'receipt-file', `${label.replace(/ /g, '-')}.json`, doc);
      await p.waitFor(`document.querySelector('[data-testid=reopen-checks]')`, `${label}: reopened`);
      assert.match(await text_(p, '[data-testid=reopen-checks]'), /Passed: seal/, `${label}: authentic`);
      assert.match(await text_(p, '[data-testid=reopen-checks]'), /not authority for this version/, label);
      const st = await approveState(p);
      assert.notEqual(st.record, 'approved', label);
      assert.doesNotMatch(st.label, /Approved by/, label);
      assert.match(await text_(p, '[data-testid=approval-record]'), /not authority for this version/, label);
      if (label === 'signed negative') assert.equal(st.disabled, true, 'a blocked review cannot be approved');
      else {
        assert.equal(st.disabled, false, 'a passing review can be approved afresh');
        await typeName(p, 'Shipping owner');
        await mouse(p, '[data-testid=approve]');
        await p.waitFor(`document.querySelector('[data-testid=approve]').textContent === 'Approved by Shipping owner'`, 'a fresh approval of the passing version');
        assert.equal((await approveState(p)).record, 'approved');
      }
      await noOverflow(p, width, label);
      assert.deepEqual(p.errors, [], label);
      await p.close();
    }
  });
}

// An owner review of an unchanged, previously saved protected case that the proposal removes or renames. The saved promise is
// not carried, so the review cannot pass: Approve stays off, Enter in the name field is refused, and Save is off.
// Nothing is saved or downloaded.
for (const [label, mutate] of [
  ['renamed', (book) => { book.precedents.find((c) => c.id === PROTECTED).id = 'late-priority-remote-renamed'; }],
  ['removed', (book) => { book.precedents = book.precedents.filter((c) => c.id !== PROTECTED); }],
]) {
  test(`owner review: a saved protected case that the proposal ${label} blocks Approve and Save, and Enter cannot approve`, { skip }, async () => {
    const p = await open(1440);
    const edited = clone(good);
    mutate(edited.book);
    await upload(p, 'baseline-json', 'shipping.baseline.json', text(baseDoc.book));
    await upload(p, 'baseline-md', 'shipping.baseline.md', baseDoc.source);
    await upload(p, 'proposal-json', `${label}.proposal.json`, text(edited.book));
    await upload(p, 'proposal-md', `${label}.proposal.md`, edited.source);
    await p.waitFor(`/is not in the proposal unchanged/.test(document.querySelector('[data-testid=blockers]')?.innerText ?? '')`, 'the carried-promise blocker');
    assert.equal(await p.eval(`document.querySelector('[data-testid=ready]')`), null, 'the review does not pass');
    assert.match(await text_(p, '[data-testid=blockers]'), new RegExp(`Saved promise ${PROTECTED} is not in the proposal unchanged`));
    assert.equal((await approveState(p)).disabled, true, 'Approve is off');
    assert.equal(await p.eval(`document.querySelector('[data-testid=save]').disabled`), true, 'Save is off');
    await typeName(p, 'Shipping owner');
    await p.eval(`document.querySelector('[data-testid=approver]').focus()`);
    await p.key('Enter', 'Enter', 13);
    await p.waitFor(`/Approval not recorded/.test(document.getElementById('rw-msg').innerText)`, 'Enter is refused');
    const st = await approveState(p);
    assert.equal(st.record, 'none', 'nothing was approved');
    assert.doesNotMatch(await text_(p, '#rw-msg'), /Approval recorded|Saved\./);
    assert.deepEqual(p.errors, []);
    await p.close();
  });
}
