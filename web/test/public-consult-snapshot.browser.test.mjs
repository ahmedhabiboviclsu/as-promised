// The normal consult route in a real headless browser: edits answered from a checked per-edition snapshot, the actual
// "Create share link" control issuing percent-escaped canonical links, and the stale-edition safeguards on a fresh,
// user-created compact edition. Skipped with a reason when no Chromium-family browser is found.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { findBrowser, launch } from './cdp.mjs';
import { startConsultHarness } from './public-consult-harness.mjs';
import { compactBook, freshCatalog, writeEdition } from './public-consult-edition.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
const J = JSON.stringify;
const PREFIX = 'loom-case/v1/interview/';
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

const click = (p, sel) => p.eval(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error('nothing matches ${sel}'); e.click(); })()`);
const settled = (p) => p.waitFor(`document.getElementById('main').dataset.consultReady === 'true'`, 'consult ready');
const API = (p) => p.eval('window.__c.getState()');
const text = (p, sel) => p.eval(`document.querySelector(${J(sel)})?.innerText ?? ''`);

async function open(base, hash = '', query = '', width = 1280) {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
  await p.goto(`${base}/consult${query}${hash}`);
  await p.waitFor(`document.body.dataset.ready === 'true'`, 'mounted');
  await settled(p);
  return p;
}

async function evidence(base, slug, detail, facts) {
  const res = await fetch(`${base}/api/consult/query`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Consult-Check': 'direct' }, body: J({ book: slug, detail, facts }) });
  return (await res.json()).result;
}

/** The link the actual Share control writes, and what an independent party computes for the same facts. */
async function share(p, base, slug, detail) {
  await click(p, '[data-testid=make-link]');
  await p.waitFor(`!!document.querySelector('[data-testid=share-link]')`, 'share link shown');
  const link = await p.eval(`document.querySelector('[data-testid=share-link]').value`);
  const fragment = link.slice(link.indexOf('#') + 1);
  const [encoded, digest] = fragment.slice(PREFIX.length).split('/');
  const facts = (await API(p)).facts;
  const payloadText = decodeURIComponent(encoded);
  const revision = JSON.parse(payloadText).revision;
  const expected = createHash('sha256').update(J(['v1', 'interview', payloadText, await evidence(base, slug, detail, facts)]), 'utf8').digest('hex');
  return { link, fragment, encoded, digest, expected, facts, payloadText, revision };
}

test('Create share link on the canonical cancelled booking writes the percent-escaped form with the known digest', { skip }, async () => {
  const p = await open(h.url);
  await click(p, '[data-testid="answer-disruption-cancelled"]'); await settled(p);
  const s = await share(p, h.url, 'airline-refunds', 'outcome');
  assert.ok(s.encoded.startsWith('%7B%22book%22%3A%22airline-refunds%22'), s.encoded.slice(0, 50));
  assert.equal(s.digest, '0a359e53b1c03a5034d70a46c6d7bc68f107e66236319fae40e45b120b2b3251');
  assert.equal(s.expected, s.digest);
  assert.equal(s.encoded, encodeURIComponent(s.payloadText));
  assert.equal(s.payloadText, J({ book: 'airline-refunds', revision: s.revision, detail: 'outcome', facts: { disruption: 'cancelled' } }));
  assert.ok(s.fragment.length <= 4096);
  assert.equal(await p.eval('location.hash'), `#${s.fragment}`);
  // A recipient opens it: the evidence is re-derived and the digest matches.
  const r = await open(h.url, `#${s.fragment}`);
  assert.equal(await r.eval(`document.querySelector('[data-testid=received-digest]').textContent`), s.digest);
  assert.deepEqual((await API(r)).facts, { disruption: 'cancelled' });
  assert.deepEqual([...p.errors, ...r.errors], []);
  await p.close(); await r.close();
});

for (const c of [
  { name: 'an indexed PNG', slug: 'png-1997', detail: 'winners', answers: ['answer-colour_type-indexed', 'answer-bit_depth-8'], facts: { bit_depth: '8', colour_type: 'indexed' } },
  { name: 'a partly-used award ticket', slug: 'airline-refunds', detail: 'trace', answers: ['answer-fare-award', 'answer-ticket_state-partly_used'], facts: { fare: 'award', ticket_state: 'partly_used' } },
]) {
  test(`the Share control on ${c.name} issues a percent-escaped link that a fresh page re-verifies, and a flipped digest is refused`, { skip }, async () => {
    const p = await open(h.url);
    if (c.slug !== 'airline-refunds') { await click(p, `[data-testid=book-${c.slug}]`); await settled(p); }
    await click(p, `[data-testid=detail-${c.detail}]`); await settled(p);
    for (const a of c.answers) { await click(p, `[data-testid="${a}"]`); await settled(p); }
    assert.deepEqual((await API(p)).facts, c.facts);
    const s = await share(p, h.url, c.slug, c.detail);
    assert.ok(s.encoded.startsWith(`%7B%22book%22%3A%22${c.slug}%22`), s.encoded.slice(0, 50));
    assert.match(s.encoded, /^(?:%[0-9A-F]{2}|[A-Za-z0-9._~-])+$/);
    assert.equal(s.digest, s.expected, 'the digest is what an independent computation gives');
    const r = await open(h.url, `#${s.fragment}`);
    assert.equal(await r.eval(`document.querySelector('[data-testid=received-digest]').textContent`), s.digest);
    assert.deepEqual((await API(r)).facts, c.facts);
    assert.equal((await API(r)).detail, c.detail);
    const flipped = s.digest.replace(/.$/, (x) => (x === '0' ? '1' : '0'));
    const bad = await open(h.url, `#${PREFIX}${s.encoded}/${flipped}`);
    assert.match(await text(bad, '[data-testid=link-error]'), /not accepted, so no result is shown/);
    assert.equal(await bad.eval(`document.querySelector('[data-testid=counts]')`), null);
    assert.deepEqual([...p.errors, ...r.errors, ...bad.errors], []);
    await p.close(); await r.close(); await bad.close();
  });
}

test('a legacy base64url link still opens, and the same page then issues percent-escaped links only', { skip }, async () => {
  const books = (await (await fetch(`${h.url}/api/consult/books`)).json()).books;
  const revision = books.find((b) => b.slug === 'airline-refunds').revision;
  const payloadText = J({ book: 'airline-refunds', revision, detail: 'outcome', facts: { disruption: 'cancelled' } });
  const legacy = `#${PREFIX}${Buffer.from(payloadText).toString('base64url')}/0a359e53b1c03a5034d70a46c6d7bc68f107e66236319fae40e45b120b2b3251`;
  const p = await open(h.url, legacy);
  assert.match(await text(p, '[data-testid=received]'), /Opened from a share link/);
  assert.deepEqual((await API(p)).facts, { disruption: 'cancelled' });
  // Editing then sharing again writes the new form.
  await click(p, '[data-testid="answer-fare-flex"]'); await settled(p);
  const s = await share(p, h.url, 'airline-refunds', 'outcome');
  assert.ok(s.encoded.startsWith('%7B%22book%22%3A%22airline-refunds%22'));
  assert.equal(s.digest, s.expected);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('normal route: edits make no request and cost nothing on the wire, a book switch fetches only that edition once', { skip }, async () => {
  const p = await open(h.url);
  const base = h.calls.length;
  await click(p, '[data-testid="answer-fare-flex"]'); await settled(p);
  await click(p, '[data-testid="answer-disruption-none"]'); await settled(p);
  await p.eval(`(() => { const s = document.querySelector('[data-testid=edit-fare]'); s.value = 'basic'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await settled(p);
  await click(p, '[data-testid=detail-trace]'); await settled(p);
  await click(p, '[data-testid=clear]'); await settled(p);
  assert.deepEqual(h.calls.slice(base), [], 'airline edits and refinements: no request');
  const stats = await p.eval('window.__c.stats');
  assert.equal(stats.misses, 0);
  assert.equal(stats.prefetched, 0);
  assert.equal(stats.requests, 2, 'the page made two requests in all: the book list and its own edition snapshot');

  await click(p, '[data-testid=book-png-1997]'); await settled(p);
  const after = h.calls.slice(base);
  assert.equal(after.length, 1, after.join(' | '));
  assert.match(after[0], /^GET \/api\/consult\/snapshot\/png-1997\/[0-9a-f]{64}$/);
  await click(p, '[data-testid="answer-colour_type-indexed"]'); await settled(p);
  await click(p, '[data-testid=book-airline-refunds]'); await settled(p);
  await click(p, '[data-testid=book-png-1997]'); await settled(p);
  assert.equal(h.calls.slice(base).length, 1, 'going back and forth never fetches an edition twice');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('stale safeguards on a fresh user-created compact edition: edits stay local, Share refuses the changed edition, then shares the new one', { skip }, async () => {
  const cat = freshCatalog();
  const local = await startConsultHarness({ catalogDir: cat.dir });
  try {
    const p = await open(local.url);
    assert.equal(await p.eval(`document.querySelector('[data-testid=book-picker] input').value`), cat.slug);
    assert.deepEqual(local.calls.map((c) => c.replace(/[0-9a-f]{64}/, '<rev>')), ['GET /api/consult/books', `GET /api/consult/snapshot/${cat.slug}/<rev>`]);
    local.calls.length = 0;
    await click(p, '[data-testid="answer-item-book"]'); await settled(p);
    await click(p, '[data-testid="answer-opened-false"]'); await settled(p);
    assert.match(await text(p, '[data-testid=citations]'), /Unopened items may be returned\./);
    assert.deepEqual(local.calls, [], 'edits on the compact edition are local');

    // The owner publishes a revised edition while this page is open.
    const revised = writeEdition(cat.dir, compactBook(cat.slug, ' Revised.'));
    assert.notEqual(revised, cat.revision);
    await click(p, '[data-testid=detail-trace]'); await settled(p);
    assert.deepEqual(local.calls, [], 'the loaded edition keeps answering locally until something is shared or reopened');
    const hashBefore = await p.eval('location.hash');

    // Share re-checks against the live edition: refused, nothing written, the list and the snapshot are refreshed.
    await click(p, '[data-testid=make-link]');
    await p.waitFor(`document.querySelector('[data-testid=notice]')`, 'stale notice');
    await settled(p);
    assert.match(await text(p, '[data-testid=notice]'), /changed on the server/);
    assert.equal(await p.eval(`document.querySelector('[data-testid=share-link]')`), null, 'no link was written');
    assert.equal(await p.eval('location.hash'), hashBefore);
    assert.match(await text(p, '[data-testid=citations]'), /Unopened items may be returned\. Revised\./, 'the new edition is shown');
    assert.deepEqual((await API(p)).facts, { item: 'book', opened: false }, 'answers that still fit were kept');
    assert.ok(local.calls.some((c) => c.startsWith('POST /api/consult/verify')));
    assert.ok(local.calls.some((c) => c.includes(`/api/consult/snapshot/${cat.slug}/${revised}`)), 'the new edition snapshot was fetched');
    assert.ok(!local.calls.some((c) => c.startsWith('POST /api/consult/query')), 'no question went to the server');

    // Create the link again: it names the new revision, and a recipient verifies it.
    const s = await share(p, local.url, cat.slug, 'trace');
    assert.equal(s.revision, revised);
    assert.equal(s.digest, s.expected);
    const r = await open(local.url, `#${s.fragment}`);
    assert.equal(await r.eval(`document.querySelector('[data-testid=received-digest]').textContent`), s.digest);

    // A link made for the old revision is refused by a page that opens after the change: no verdict.
    const oldText = J({ book: cat.slug, revision: cat.revision, detail: 'outcome', facts: { item: 'book' } });
    const stale = await open(local.url, `#${PREFIX}${encodeURIComponent(oldText)}/${'a'.repeat(64)}`);
    assert.match(await text(stale, '[data-testid=link-error]'), /stale_revision/);
    assert.equal(await stale.eval(`document.querySelector('[data-testid=counts]')`), null);
    assert.deepEqual([...p.errors, ...r.errors, ...stale.errors].filter((e) => !/409/.test(e)), []);
    await p.close(); await r.close(); await stale.close();
  } finally {
    local.server.close();
    cat.remove();
  }
});
