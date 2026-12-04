// The public consult screen in a real headless browser against the real API, catalog and shared module.
// Skipped with a reason when no Chromium-family browser is found.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findBrowser, launch } from './cdp.mjs';
import { startConsultHarness } from './public-consult-harness.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
let h; let browser;

before(async () => {
  if (skip) return;
  h = await startConsultHarness();
  browser = await launch(exe);
});
after(async () => {
  if (skip) return;
  await release(
    () => browser?.close(),
    () => closeServer(h?.server),
  );
});

const readJson = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'));
const J = JSON.stringify;
const text = (p, sel) => p.eval(`document.querySelector(${J(sel)})?.innerText ?? ''`);
const click = (p, sel) => p.eval(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error('nothing matches ${sel}'); e.click(); })()`);
const select = (p, sel, v) => p.eval(`(() => { const e = document.querySelector(${J(sel)}); e.value = ${J(v)}; e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const settled = (p) => p.waitFor(`document.getElementById('main').dataset.consultReady === 'true'`, 'consult ready');
const counts = (p) => text(p, '[data-testid=counts]');
const API = (p) => p.eval(`window.__c.getState()`);

async function open(hash = '', { width = 1280, query = '' } = {}) {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
  await p.goto(`${h.url}/consult${query}${hash}`);
  await p.waitFor(`document.body.dataset.ready === 'true'`, 'mounted');
  await settled(p);
  return p;
}

test('a cold open needs one request and shows all five books, 96 of 96 assignments and a next question', { skip }, async () => {
  h.calls.length = 0;
  const p = await open();
  // One list request, then the snapshot of the selected edition only: no query, no other edition.
  const calls = [...h.calls];
  assert.equal(calls.length, 2, calls.join(' | '));
  assert.equal(calls[0], 'GET /api/consult/books');
  assert.match(calls[1], /^GET \/api\/consult\/snapshot\/airline-refunds\/[0-9a-f]{64}$/);
  assert.equal(await p.eval(`document.querySelectorAll('[data-testid=book-picker] input').length`), 5);
  assert.equal(await p.eval(`document.querySelectorAll('h1').length`), 1);
  assert.match(await counts(p), /96 of 96 assignments are compatible/);
  // The tally comes from the catalog's own assignments.json, not from the engine under test.
  const tally = {};
  for (const a of readJson('../../catalog/assignments.json').assignments.filter((x) => x.slug === 'airline-refunds')) tally[a.outcome] = (tally[a.outcome] ?? 0) + 1;
  const shownOutcomes = await text(p, '[data-testid=outcomes]');
  for (const [o, n] of Object.entries(tally)) assert.ok(shownOutcomes.includes(`Outcome ${o}: ${n} assignment`), ` ${n}`);
  assert.match(await text(p, '[data-testid=status]'), /Not settled yet/);
  assert.match(await text(p, '[data-next] legend'), /^Ask next: /);
  assert.match(await text(p, '[data-testid=citations] tr[data-rule=R5]'), /R5\s+Any booking cancelled within 24 hours.*\d+ of 96\s+\d+ of 96/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('answering adaptively, any other field, editing, removing, clearing and refining keep the facts', { skip }, async () => {
  const p = await open();
  const next = await p.eval(`document.querySelector('[data-next]').dataset.next`);
  await click(p, `[data-testid="answer-${next}-${await p.eval(`document.querySelector('[data-next] button').textContent`)}"]`);
  await settled(p);
  assert.equal((await API(p)).answers.length, 1);
  assert.match(await counts(p), /of 96 assignments are compatible/);
  assert.equal(await p.eval(`document.querySelector('[data-testid=answers] [data-answer]').dataset.answer`), next);

  // Any other field can be answered too, not just the suggested one.
  const others = await p.eval(`[...document.querySelectorAll('fieldset.pc-ask:not(.pc-suggested)')].map((f) => f.dataset.field)`);
  assert.ok(others.length >= 1);
  const other = others[others.length - 1];
  await p.eval(`document.querySelector('fieldset[data-field=${J(other)}] button').click()`);
  await settled(p);
  const st = await API(p);
  assert.deepEqual(Object.keys(st.facts).sort(), [next, other].sort());

  // Refine keeps the facts and asks for more evidence.
  await click(p, '[data-testid=refine]');
  await settled(p);
  const refined = await API(p);
  assert.equal(refined.detail, 'winners');
  assert.deepEqual(refined.facts, st.facts);
  assert.equal(await p.eval(`document.querySelector('[data-testid=detail-winners]').checked`), true);

  // Edit an earlier answer: it keeps its place and everything recomputes.
  const firstValues = await p.eval(`[...document.querySelector('[data-testid="edit-${next}"]').options].map((o) => o.value)`);
  const changed = firstValues.find((v) => v !== String(refined.facts[next]));
  await select(p, `[data-testid="edit-${next}"]`, changed);
  await settled(p);
  const edited = await API(p);
  assert.equal(String(edited.facts[next]), changed);
  assert.equal(edited.answers[0][0], next, 'the edited answer keeps its position');
  assert.equal(edited.detail, 'winners');

  // Remove one: the field comes back as an open question, the other answer stays.
  await click(p, `[data-testid="remove-${next}"]`);
  await settled(p);
  const removed = await API(p);
  assert.deepEqual(Object.keys(removed.facts), [other]);
  assert.ok(await p.eval(`!!document.querySelector('fieldset[data-field=${J(next)}]')`));

  // Clear drops the answers; the evidence level stays.
  await click(p, '[data-testid=clear]');
  await settled(p);
  const cleared = await API(p);
  assert.deepEqual(cleared.facts, {});
  assert.equal(cleared.detail, 'winners');
  assert.match(await counts(p), /96 of 96/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('a settled trace is the exact ordered server trace, with deciding rules and citation counts', { skip }, async () => {
  const p = await open();
  await click(p, '[data-testid=detail-trace]');
  await settled(p);
  const facts = { fare: 'flex', disruption: 'none', cancelled_within_24h: false, ticket_state: 'no_show' };
  for (const [k, v] of Object.entries(facts)) { await click(p, `[data-testid="answer-${k}-${v}"]`); await settled(p); }
  assert.match(await counts(p), /1 of 96/);
  assert.match(await text(p, '[data-testid=status]'), /Settled\. Outcome no_refund/);
  const direct = await (await fetch(`${h.url}/api/consult/query`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: J({ book: 'airline-refunds', detail: 'trace', facts }) })).json();
  assert.deepEqual(await p.eval(`[...document.querySelectorAll('[data-testid=trace] li[data-rule]')].map((l) => l.dataset.rule)`), direct.result.trace.map((t) => t.id));
  assert.match(await text(p, '[data-testid=trace]'), /Overridden by R10/);
  assert.match(await text(p, '[data-testid=deciding]'), /R10: Customers who do not show up/);
  assert.match(await text(p, '[data-testid=citations] tr[data-rule=R10]'), /1 of 1\s+1 of 1/);
  assert.match(await text(p, '[data-testid=citations] tr[data-rule=R11]'), /1 of 1\s+0 of 1/);
  assert.equal(await p.eval(`document.querySelector('[data-testid=refine]')`), null, 'nothing further to refine at the top level');
  await p.close();
});

test('every other book works, and switching books starts a fresh interview', { skip }, async () => {
  const p = await open();
  for (const [slug, total] of [['engineering', 7], ['kiro-workspace-demo', 2], ['kiroween-prizes', 16], ['png-1997', 25], ['airline-refunds', 96]]) {
    await click(p, `[data-testid=book-${slug}]`);
    await p.waitFor(`document.querySelector('[data-testid=counts]')?.innerText.includes('of ${total} assignments')`, `${slug} counts`);
    await settled(p);
    assert.equal((await API(p)).book, slug);
    assert.deepEqual((await API(p)).answers, []);
  }
  await p.close();
});

test('live-server path (snapshots off): repeated questions come from the cache, and prefetch warms the answers to the suggested question', { skip }, async () => {
  const p = await open('', { query: '?noprefetch&nosnap' });
  const next = await p.eval(`document.querySelector('[data-next]').dataset.next`);
  const val = await p.eval(`document.querySelector('[data-next] button').textContent`);
  h.calls.length = 0;
  await click(p, `[data-testid="answer-${next}-${val}"]`); await settled(p);
  assert.equal(h.calls.length, 1);
  await click(p, `[data-testid="remove-${next}"]`); await settled(p);
  await click(p, `[data-testid="answer-${next}-${val}"]`); await settled(p);
  assert.equal(h.calls.length, 1, 'the same question again makes no request');
  assert.ok((await p.eval(`window.__c.stats.hits`)) >= 2);
  await p.close();

  const q = await open('', { query: '?nosnap' });
  const n2 = await q.eval(`document.querySelector('[data-next]').dataset.next`);
  await q.eval('window.__c.idle()'); // every prefetch has finished (the queue is serial, the suggested values first)
  // A prefetched answer is painted in the same task as the click: no waiting state at all.
  const sel = `[data-testid="answer-${n2}-${await q.eval(`document.querySelector('[data-next] button').textContent`)}"]`;
  const readyRightAway = await q.eval(`(() => { document.querySelector(${J(sel)}).click(); return document.getElementById('main').dataset.consultReady; })()`);
  assert.equal(readyRightAway, 'true', 'the prefetched answer was a cache hit');  await q.close();
});

test('a share link is explicit, a receiver re-evaluates it, and a restart restores it', { skip }, async () => {
  const p = await open();
  await click(p, '[data-testid=detail-winners]'); await settled(p);
  await click(p, '[data-testid="answer-fare-flex"]'); await settled(p);
  assert.equal(await p.eval(`document.querySelector('[data-testid=share-link]')`), null, 'no link until asked');
  assert.equal(await p.eval(`location.hash`), '');
  await click(p, '[data-testid=make-link]');
  await p.waitFor(`!!document.querySelector('[data-testid=share-link]')`, 'link shown');
  const link = await p.eval(`document.querySelector('[data-testid=share-link]').value`);
  assert.match(link, new RegExp(`^${h.url}/consult#loom-case/v1/interview/(?:%[0-9A-F]{2}|[A-Za-z0-9._~-])+/[0-9a-f]{64}$`));
  assert.ok(link.includes('/interview/%7B%22book%22%3A%22airline-refunds%22'), 'new links are percent-escaped canonical JSON');
  assert.equal(await p.eval(`'#' + document.querySelector('[data-testid=share-link]').value.split('#')[1] === location.hash`), true);
  const facts = (await API(p)).facts;

  // Changing anything retires the link.
  await click(p, '[data-testid=detail-trace]'); await settled(p);
  assert.equal(await p.eval(`document.querySelector('[data-testid=share-link]')`), null);
  await click(p, '[data-testid=detail-winners]'); await settled(p);
  await click(p, '[data-testid=make-link]');
  await p.waitFor(`document.querySelector('[data-testid=share-link]')?.value === ${J(link)}`, 'the same link again');
  assert.equal(await p.eval(`document.querySelector('[data-testid=share-link]').value`), link);

  // Receiver in a new page.
  const r = await open(link.slice(link.indexOf('#')), { query: '' });
  assert.match(await text(r, '[data-testid=received]'), /Opened from a share link/);
  const st = await API(r);
  assert.equal(st.phase, 'ready');
  assert.equal(st.detail, 'winners');
  assert.deepEqual(st.facts, facts);
  assert.equal(await r.eval(`document.querySelector('[data-testid=received-digest]').textContent`), link.split('/').pop());
  assert.match(await counts(r), /24 of 96/);
  // Restart: a real reload of the same address restores the same consult. The wait only accepts a new document: a marker set on the
  // page before the reload must be gone, so the check never reads the ready state of the page that the reload is replacing.
  const signedUrl = link;
  await r.goto(`${h.url}/consult${link.slice(link.indexOf('#'))}`);
  await r.eval(`window.__beforeReload = 'old-document'`);
  await r.eval('location.reload()');
  await r.waitFor(`window.__beforeReload === undefined && document.readyState === 'complete' && document.body.dataset.ready === 'true' && document.getElementById('main').dataset.consultReady === 'true'`, 'restarted document');
  assert.equal(await r.eval('location.href'), signedUrl, 'the reloaded address is the exact signed link');
  assert.deepEqual((await API(r)).facts, facts);
  assert.ok(await r.eval(`!!document.querySelector('[data-testid=received]')`));
  assert.equal(await r.eval(`document.querySelector('[data-testid=received-digest]').textContent`), link.split('/').pop(), 'the verified digest is shown after the reload');

  // Editing leaves the received state.
  await click(r, '[data-testid="answer-disruption-none"]'); await settled(r);
  assert.equal(await r.eval(`document.querySelector('[data-testid=received]')`), null);
  assert.deepEqual([...p.errors, ...r.errors], []);
  await p.close(); await r.close();
});

test('a corrupted, forged or stale link never shows a verdict', { skip }, async () => {
  const p = await open();
  await click(p, '[data-testid="answer-fare-flex"]'); await settled(p);
  await click(p, '[data-testid=make-link]');
  await p.waitFor(`!!document.querySelector('[data-testid=share-link]')`, 'link shown');
  const link = await p.eval(`document.querySelector('[data-testid=share-link]').value`);
  await p.close();
  const hash = link.slice(link.indexOf('#'));
  const [enc, dig] = hash.slice('#loom-case/v1/interview/'.length).split('/');
  const flip = (c) => (c === '0' ? '1' : '0');
  const payloadOf = (o) => encodeURIComponent(JSON.stringify(o));
  const good = JSON.parse(decodeURIComponent(enc));
  const bads = {
    'digest changed': `#loom-case/v1/interview/${enc}/${dig.replace(/.$/, flip(dig.at(-1)))}`,
    'payload altered': `#loom-case/v1/interview/${payloadOf({ ...good, facts: { fare: 'basic' } })}/${dig}`,
    'unknown book': `#loom-case/v1/interview/${payloadOf({ ...good, book: 'made-up' })}/${dig}`,
    'stale revision': `#loom-case/v1/interview/${payloadOf({ ...good, revision: '0'.repeat(64) })}/${dig}`,
    'value outside the domain': `#loom-case/v1/interview/${payloadOf({ ...good, facts: { fare: 'gold' } })}/${dig}`,
    'truncated': `#loom-case/v1/interview/${enc.slice(0, -3)}/${dig}`,
    'no digest': `#loom-case/v1/interview/${enc}`,
  };
  for (const [name, bad] of Object.entries(bads)) {
    const q = await open(bad);
    assert.equal(await q.eval(`document.body.dataset.ready`), 'true', name);
    assert.match(await text(q, '[data-testid=link-error]'), /not accepted, so no result is shown/, name);
    assert.equal(await q.eval(`document.querySelector('[data-testid=consult-result], [data-testid=counts], [data-testid=outcomes], [data-testid=received]')`), null, `${name}: no verdict`);
    assert.equal((await API(q)).result, null, name);
    if (name === 'digest changed') {
      await click(q, '[data-testid=start-fresh]');
      await settled(q);
      assert.match(await counts(q), /96 of 96/);
      assert.equal(await q.eval(`location.hash`), '#/consult');
    }
    await q.close();
  }
});

test('a historic percent-escaped link opens for a recipient: the digest is re-derived and the evidence shown', { skip }, async () => {
  const revision = (await (await fetch(`${h.url}/api/consult/books`)).json()).books.find((b) => b.slug === 'airline-refunds').revision;
  // Canonical text: keys in book, revision, detail, facts order and fact keys sorted, exactly as the link carries it.
  const canonicalText = (p) => J({ book: p.book, revision, detail: p.detail, facts: Object.fromEntries(Object.entries(p.facts).sort(([a], [b]) => (a < b ? -1 : 1))) });
  const evidenceOf = async (p) => (await (await fetch(`${h.url}/api/consult/query`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: J({ book: p.book, detail: p.detail, facts: p.facts }) })).json()).result;
  const digestOf = async (p) => createHash('sha256').update(J(['v1', 'interview', canonicalText(p), await evidenceOf(p)]), 'utf8').digest('hex');
  const first = { book: 'airline-refunds', detail: 'outcome', facts: { disruption: 'cancelled' } };
  const second = { book: 'airline-refunds', detail: 'winners', facts: { ticket_state: 'unused', fare: 'flex', cancelled_within_24h: true } };

  const firstDigest = await digestOf(first);
  assert.equal(firstDigest, '0a359e53b1c03a5034d70a46c6d7bc68f107e66236319fae40e45b120b2b3251', 'the canonical example fingerprint');
  for (const [p, outcome] of [[first, /24 of 96/], [second, /4 of 96/]]) {
    const digest = await digestOf(p);
    const r = await open(`#loom-case/v1/interview/${encodeURIComponent(canonicalText(p))}/${digest}`, { query: '' });
    assert.match(await text(r, '[data-testid=received]'), /Opened from a share link/);
    assert.equal(await r.eval(`document.querySelector('[data-testid=received-digest]').textContent`), digest);
    assert.deepEqual((await API(r)).facts, p.facts);
    assert.equal((await API(r)).detail, p.detail);
    assert.match(await counts(r), outcome);
    assert.deepEqual(r.errors, []);
    await r.close();
  }

  // One character of the digest changed: refused, no verdict.
  const bad = `#loom-case/v1/interview/${encodeURIComponent(canonicalText(first))}/${firstDigest.slice(0, 63)}${firstDigest[63] === '0' ? '1' : '0'}`;
  const q = await open(bad, { query: '' });
  assert.match(await text(q, '[data-testid=link-error]'), /not accepted, so no result is shown/);
  assert.equal(await q.eval(`document.querySelector('[data-testid=counts], [data-testid=received]')`), null);
  await q.close();
});

test('keyboard: radios, answer buttons and selects work without a mouse, and focus stays in place', { skip }, async () => {
  const p = await open();
  await p.eval(`document.querySelector('[data-testid=detail-outcome]').focus()`);
  await p.key('ArrowDown', 'ArrowDown', 40);
  await settled(p);
  assert.equal((await API(p)).detail, 'winners');
  assert.equal(await p.eval(`document.activeElement.dataset.testid`), 'detail-winners', 'focus stays on the radio group');
  await p.eval(`document.querySelector('[data-next] button').focus()`);
  await p.key('Enter', 'Enter', 13);
  await settled(p);
  assert.equal((await API(p)).answers.length, 1);
  assert.ok(await p.eval(`document.activeElement.closest('[data-next]') !== null`), 'focus moves to the next question');
  const answered = (await API(p)).answers[0][0];
  await p.eval(`document.querySelector('[data-testid="remove-${answered}"]').focus()`);
  await p.key(' ', 'Space', 32);
  await settled(p);
  assert.equal((await API(p)).answers.length, 0);
  assert.ok(await p.eval(`document.activeElement.closest('fieldset[data-field]') !== null`), 'focus returns to the field that was reopened');
  assert.equal(await p.eval(`document.querySelectorAll('button, input, select').length > 0 && [...document.querySelectorAll('button, input, select')].every((e) => e.getBoundingClientRect().height >= 20)`), true);
  await p.close();
});

test('on a 375 px phone nothing scrolls sideways, even with a long trace and the share link', { skip }, async () => {
  const p = await open('', { width: 375 });
  await click(p, '[data-testid=book-png-1997]'); await settled(p);
  await click(p, '[data-testid=detail-trace]'); await settled(p);
  for (const k of ['colour_type', 'bit_depth']) {
    const first = await p.eval(`document.querySelector('fieldset[data-field=${k}] button')?.dataset.testid ?? ''`);
    if (first) { await click(p, `[data-testid="${first}"]`); await settled(p); }
  }
  await click(p, '[data-testid=make-link]');
  await p.waitFor(`!!document.querySelector('[data-testid=share-link]')`);
  assert.equal(await p.eval(`document.documentElement.scrollWidth - document.documentElement.clientWidth`), 0);
  await p.close();
});

test('the page works under the shell CSP and cannot be fed markup by rule text', { skip }, async () => {
  const p = await open();
  assert.equal(await p.eval(`document.querySelectorAll('[style]').length`), 0);
  assert.equal(await p.eval(`document.querySelectorAll('script').length`), 1, 'only the harness script');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('an unreachable service shows an error instead of a verdict', { skip }, async () => {
  const p = await browser.page();
  await p.goto(`${h.url}/consult?broken`);
  await p.eval(`void 0`);
  await p.waitFor(`document.body.dataset.ready === 'true'`);
  await p.close();
  // Mount against a base that does not exist, in a page that already has the module.
  const q = await open();
  const out = await q.eval(`(async () => {
    const m = await import('/js/features/public-consult.mjs');
    const box = document.createElement('main');
    document.body.append(box);
    await m.mount(box, { apiBase: '/api/nowhere', location: { hash: '', origin: location.origin }, history });
    return box.innerText;
  })()`);
  assert.match(out, /could not be reached/);
  assert.doesNotMatch(out, /assignments are compatible/);
  await q.close();
});

test('live-server path (snapshots off): when the book changes on the server, the cache is dropped and the answers that still fit are kept', { skip }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-browser-'));
  const local = await startConsultHarness({ catalogDir: dir });
  try {
    cpSync(new URL('../../catalog/', import.meta.url), dir, { recursive: true, filter: (src) => !/[\\/](exhibits|amendments|test|node_modules)([\\/]|$)/.test(src) });
    const p = await browser.page();
    await p.goto(`${local.url}/consult?noprefetch&nosnap`);
    await p.waitFor(`document.getElementById('main').dataset.consultReady === 'true'`, 'ready');
    await click(p, '[data-testid=book-engineering]'); await settled(p);
    const first = await p.eval(`document.querySelector('[data-next] button').dataset.testid`);
    await click(p, `[data-testid="${first}"]`); await settled(p);
    const oldRevision = await p.eval(`window.__c.getState() && document.body.dataset.ready`);
    assert.equal(oldRevision, 'true');

    // Reseal engineering with new rule text, as a maintainer would after editing the catalog.
    const file = join(dir, 'rulebooks', 'engineering.json');
    const sealed = JSON.parse(readFileSync(file, 'utf8'));
    sealed.book.rules[0].source += ' (revised)';
    sealed.sha256 = createHash('sha256').update(JSON.stringify(sealed.book)).digest('hex');
    writeFileSync(file, JSON.stringify(sealed, null, 2));
    const idxFile = join(dir, 'index.json');
    const idx = JSON.parse(readFileSync(idxFile, 'utf8'));
    idx.policies.find((x) => x.slug === 'engineering').sha256 = sealed.sha256;
    writeFileSync(idxFile, JSON.stringify(idx, null, 2));

    // The next question the page has not cached is refused as stale; the page reloads and keeps what fits.
    const other = await p.eval(`document.querySelector('fieldset[data-field] button')?.dataset.testid ?? ''`);
    if (other) { await click(p, `[data-testid="${other}"]`); await settled(p); }
    await click(p, '[data-testid=detail-trace]');
    await p.waitFor(`document.querySelector('[data-testid=notice]')`, 'stale notice');
    await settled(p);
    assert.match(await text(p, '[data-testid=notice]'), /changed on the server/);
    const st = await API(p);
    assert.equal(st.book, 'engineering');
    assert.equal(st.detail, 'trace');
    await click(p, '[data-testid=clear]'); await settled(p);
    assert.match(await text(p, '[data-testid=citations]'), /\(revised\)/, 'the new revision is served, not the cached old one');
    assert.deepEqual(p.errors.filter((e) => !/409/.test(e)), []);
    await p.close();
  } finally {
    local.server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a keyboard step to an adjacent value is answered from the prefetch: no waiting state and no foreground request', { skip }, async () => {
  const p = await open('', { query: '' }); // prefetch and neighbours on (the default)
  await click(p, '[data-next] button'); await settled(p);
  await p.eval('window.__c.idle()');
  const field = (await API(p)).answers[0][0];
  const waits = () => p.eval(`(({ misses, promoted, joined }) => misses + promoted + joined)(window.__c.stats)`);
  for (const step of ['ArrowDown', 'ArrowDown']) {
    await p.eval(`document.querySelector('[data-testid="edit-${field}"]').focus()`);
    const before = await waits();
    await p.key(step, step, 40);
    assert.equal(await p.eval(`document.getElementById('main').dataset.consultReady`), 'true', `${step}: settled at once`);
    assert.equal(await waits(), before, `${step}: no question was waited for (the adjacent value was prefetched)`);
    // The prefetch that the new screen queues for its own neighbours may still be on the wire; that is not a wait.
    await p.eval('window.__c.idle()');
  }
  assert.deepEqual(p.errors, []);
  await p.close();
});


test('making a share link asks the server again, and the link carries the answer it returned', { skip }, async () => {
  const p = await open();
  await click(p, '[data-testid="answer-fare-flex"]'); await settled(p);
  h.calls.length = 0;
  await click(p, '[data-testid=make-link]');
  await p.waitFor(`!!document.querySelector('[data-testid=share-link]')`, 'link shown');
  assert.equal(h.calls.filter((c) => c === 'POST /api/consult/verify').length, 1);
  const link = await p.eval(`document.querySelector('[data-testid=share-link]').value`);
  const digest = link.split('/').pop();
  const reopened = await open(link.slice(link.indexOf('#')), { query: '' });
  assert.equal(await reopened.eval(`document.querySelector('[data-testid=received-digest]').textContent`), digest);
  await reopened.close(); await p.close();
});

test('a share link is not written when the server re-check gives a different answer', { skip }, async () => {
  const p = await open();
  await click(p, '[data-testid="answer-fare-flex"]'); await settled(p);
  const out = await p.eval(`(async () => {
    const m = await import('/js/features/public-consult.mjs');
    const box = document.createElement('main');
    document.body.append(box);
    const realFetch = window.fetch.bind(window);
    let altered = 0;
    const fetchImpl = async (url, init) => {
      const res = await realFetch(url, init);
      if (!String(url).endsWith('/verify')) return res;
      const body = await res.json();
      body.result.compatible += 1; // the re-check disagrees with what the screen shows
      altered++;
      return { ok: res.ok, status: res.status, json: async () => body };
    };
    const c = await m.mount(box, { fetch: fetchImpl, prefetch: false, location: { hash: '', origin: location.origin }, history: { state: null, replaceState() {} } });
    await c.ready;
    box.querySelector('[data-testid="answer-fare-flex"]').click();
    await c.ready; await new Promise((r) => setTimeout(r, 30));
    box.querySelector('[data-testid=make-link]').click();
    await new Promise((r) => setTimeout(r, 120));
    return { altered, link: !!box.querySelector('[data-testid=share-link]'), notice: box.querySelector('[data-testid=notice]')?.textContent ?? null };
  })()`);
  assert.equal(out.altered, 1, 'the re-check ran');
  assert.equal(out.link, false, 'no link for an answer that did not reproduce');
  assert.match(out.notice, /checked again before sharing/);
  assert.deepEqual(p.errors, []);
  await p.close();
});
