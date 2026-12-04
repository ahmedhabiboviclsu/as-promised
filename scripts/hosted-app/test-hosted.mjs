import assert from 'node:assert/strict';
import { findBrowser, launch } from '../../web/test/cdp.mjs';

const requested = process.argv[2];
if (process.argv.length !== 3 || !requested) throw Error('Usage: node scripts/hosted-app/test-hosted.mjs <app-base-url>');
const base = new URL(requested);
if (!['https:', 'http:'].includes(base.protocol) || base.search || base.hash) throw Error('Use the HTTP(S) app directory URL without a query or fragment.');
if (!base.pathname.endsWith('/')) base.pathname += '/';
const exe = findBrowser();
if (!exe) throw Error('Set LOOM_BROWSER to the automation Chromium executable.');
const browser = await launch(exe);
const timeout = 45000;
const q = JSON.stringify;
const tid = id => `[data-testid="${id}"]`;
const select = selector => `document.querySelector(${q(selector)})`;
const see = (p, selector) => p.waitFor(select(selector), selector, timeout);
const value = (p, selector) => p.eval(`${select(selector)}.value`);
const visibleText = (p, selector) => p.eval(`${select(selector)}.innerText`);
const contains = (p, selector, expected) => p.waitFor(`${select(selector)}?.innerText.includes(${q(expected)})`, `${selector} shows "${expected}"`, timeout);
async function click(p, selector) {
  await see(p, selector);
  await p.eval(`${select(selector)}.click()`);
}
async function fill(p, selector, v) {
  await see(p, selector);
  await p.eval(`(() => { const e = ${select(selector)}; e.value = ${q(v)}; for (const type of ['input', 'change']) e.dispatchEvent(new Event(type, {bubbles: true})); })()`);
}
async function go(p, hash, selector) {
  const url = new URL(hash, base);
  await p.goto(url.href);
  const expected = q(url.hash);
  await p.waitFor(`location.pathname === ${q(base.pathname)} && (location.hash === ${expected} || location.hash.startsWith(${expected} + '&')) && document.body.dataset.route === location.hash && document.body.dataset.ready === 'true'`, hash || 'app landing', timeout);
  await see(p, selector);
}
async function check(name, fn) {
  const p = await browser.page();
  try {
    await fn(p);
    assert.deepEqual(p.errors, [], 'Browser exceptions or console errors');
    console.log(`PASS ${name}`);
  } catch (e) {
    const screen = await p.eval(`({url:location.href, text:document.querySelector('main')?.innerText.slice(0,1200)})`).catch(() => null);
    throw new Error(`${name}\n${e.message}\n${JSON.stringify(screen)}\n${p.errors.join('\n')}`, { cause:e });
  } finally {
    await p.close();
  }
}

async function shipping(p) {
  await go(p, '', '[data-case=scope-1]');
  assert.deepEqual(await p.eval(`[...document.querySelectorAll('.col')].map(el => el.querySelectorAll('[data-case]').length)`), [1, 3]);
  assert.match(await visibleText(p, '[data-case=scope-1]'), /Later clause S1/);
  const target = new URL('shipping/', base).href;
  const link = `[...document.querySelectorAll('a')].find(a => a.href === ${q(target)} && /shipping/i.test(a.innerText) && a.getClientRects().length)`;
  assert.ok(await p.eval(`!!(${link})`), `Landing screen must visibly link to ${target}`);
  await p.eval(`${link}.click()`);
  await p.waitFor(`location.href === ${q(target)} && ${select(tid('after-result'))}`, 'shipping opened from landing', timeout);
  assert.equal(await value(p, '[data-fact=zone]'), 'remote');
  assert.equal(await visibleText(p, tid('before-result')), 'service credit');
  assert.equal(await visibleText(p, tid('after-result')), 'no credit');
  assert.equal(await p.eval(`${select(tid('integrity'))}.dataset.ok`), 'true');
  assert.match(await visibleText(p, tid('after')), /S1.*no service credit/i);
  assert.match(await visibleText(p, '[data-case=scope-1]'), /reversed/);
  await fill(p, '[data-fact=zone]', 'local');
  await contains(p, tid('verdict'), '(no change)');
  assert.equal(await visibleText(p, tid('after-result')), 'service credit');
  assert.match(await visibleText(p, tid('after')), /RegionalCredit/);
}

async function repair(p) {
  await go(p, '#/tables', tid('start-shipping'));
  await click(p, tid('start-shipping'));
  await contains(p, tid('msg'), 'Loaded the example');
  await click(p, '[data-tab=repair]');
  assert.match(await visibleText(p, '[data-today=protect]'), /no credit/);
  await click(p, tid('find-rules'));
  await contains(p, tid('question'), 'zone is remote');
  assert.equal(await p.eval(`document.querySelectorAll('[data-candidate]').length`), 2);
  await fill(p, tid('approver'), 'Hosted reviewer');
  await click(p, tid('answer-no_credit'));
  await contains(p, tid('session-status'), 'One option fits');
  await fill(p, '[data-field=acc-src]', 'Late local shipments earn a service credit.');
  await click(p, '[data-field=acc-ov]');
  await click(p, '[data-stale-choice$=":keep"]');
  await click(p, tid('approve-change'));
  await contains(p, tid('approved'), 'Approved by Hosted reviewer');
  await click(p, '[data-tab=review]');
  await contains(p, '#main', 'Protected cases');
  assert.match(await visibleText(p, '#main'), /Kept/);
  assert.doesNotMatch(await visibleText(p, '#main'), /Not kept/);
}

async function calculation(p) {
  await go(p, '#/calculations#consultation/tools/desk', '[data-row=r1] .calc-value');
  assert.equal(await visibleText(p, '[data-row=r1] .calc-value'), '20.00 USD');
  await fill(p, '[data-row=r1] input[aria-label=price]', '31.00 USD');
  await contains(p, '[data-row=r1] .calc-value', '20.67 USD');
  assert.match(await visibleText(p, '[data-row=r1] .calc-out'), /Booking Terms .2\.4/);
  await go(p, '#/calculations#consultation/library/after', '[data-input=kind] select');
  await fill(p, '[data-input=kind] select', 'book');
  await click(p, tid('pc-apply'));
  await contains(p, tid('pc-next-prompt'), 'returned');
  await click(p, tid('pc-create-link'));
  await see(p, tid('pc-link-url'));
  const shared = new URL(await value(p, tid('pc-link-url')), base);
  assert.equal(shared.origin, base.origin);
  assert.ok(shared.pathname.startsWith(base.pathname), `Shared URL escaped project directory: ${shared.href}`);
  const recipient = await browser.page(shared.href);
  let proof;
  try {
    await contains(recipient, tid('pc-next-prompt'), 'returned');
    await fill(recipient, '[data-testid=pc-next] input', '2026-04-04');
    await click(recipient, tid('pc-answer'));
    await contains(recipient, '[data-output=feeCents] [data-testid=pc-value]', '1.50 USD');
    assert.match(await visibleText(recipient, '[data-output=feeCents] [data-testid=pc-cite]'), /^Decided by L2/);
    await click(recipient, tid('pc-make-proof'));
    await see(recipient, tid('pc-proof'));
    proof = await value(recipient, tid('pc-proof'));
    assert.equal(JSON.parse(proof).response.answer.outputs.feeCents, 150);
    assert.deepEqual(recipient.errors, []);
  } finally { await recipient.close(); }
  await click(p, tid('pc-more-share'));
  await fill(p, tid('pc-sh-proof'), proof);
  await click(p, tid('pc-sh-check-proof'));
  await contains(p, tid('pc-sh-proof-verdict'), 'checks out against this policy');
  await click(p, tid('pc-sh-server-verify'));
  await contains(p, tid('pc-sh-server-proof'), 'every check passed');
  await click(p, tid('pc-sh-make-case'));
  await see(p, tid('pc-sh-case-text'));
  const portable = await value(p, tid('pc-sh-case-text'));
  assert.equal(JSON.parse(portable).format, 'loom-typed-case-1');
  await click(p, tid('pc-sh-server-replay'));
  await contains(p, tid('pc-sh-server-result'), 'every check passed');
  await fill(p, tid('pc-sh-paste'), portable);
  await click(p, tid('pc-sh-verify-case'));
  await contains(p, '[data-testid=pc-sh-verify-out] [data-testid=pc-sh-verdict]', 'This case verifies');
  const edited = JSON.parse(portable);
  edited.answer.nextQuestion = 'kind';
  await fill(p, tid('pc-sh-paste'), JSON.stringify(edited));
  await click(p, tid('pc-sh-verify-case'));
  await contains(p, '[data-testid=pc-sh-verify-out] [data-testid=pc-sh-verdict]', 'This case does not verify');
}

async function routes(p) {
  const views = new Map([
    ['/promises', '[data-case=scope-1]'],
    ['/review?fixture=shipping', tid('baseline-info')],
    ['/review/new', '#main[data-builder-ready=true]'],
    ['/consult', '#main[data-consult-ready=true] [data-testid=answers]'],
    ['/consult/check', '#rc-verify'],
    ['/expenses', tid('results')],
    ['/imports', tid('example-btn')],
    ['/release', '#rl-example'],
    ['/guided', '#guided-timeline-link'],
    ['/guided?view=timeline', tid('timeline-original-summary')],
    ['/guided?view=library', tid('library-book')],
  ]);
  for (const [path, selector] of views) {
    await go(p, `#${path}`, selector);
    assert.doesNotMatch(await visibleText(p, '#main'), /This panel could not be shown|panel has not been delivered/);
    if (path === '/imports') {
      await click(p, tid('example-btn'));
      await contains(p, tid('parity'), '25 of 25 decisions match the CSV');
    }
    if (path === '/release') {
      await click(p, '#rl-example');
      await click(p, '#rl-run');
      await contains(p, '#rl-result', 'Example');
      await click(p, '#rl-save');
      await contains(p, '#rl-msg', 'Saved in this browser');
      await click(p, '#rl-reopen');
      await contains(p, '#rl-result', 'Example');
    }
    if (path === '/guided?view=timeline') {
      await click(p, tid('timeline-stage-reviewed'));
      await contains(p, tid('timeline-reviewed-summary'), '96/96');
    }
  }
}

async function apis(p) {
  await go(p, '', '[data-case=scope-1]');
  // Exercise the same browser fetch interface as the panels, including computed POST responses.
  async function api(path, body, status = 200) {
    const url = new URL(`api/${path}`, base).href;
    const init = body === undefined ? {} : {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body)};
    const result = await p.eval(`(async () => { const r = await fetch(${q(url)},${q(init)}); return {status:r.status, text:await r.text()}; })()`);
    assert.equal(result.status, status, `${path} ${result.text.slice(0, 240)}`);
    return JSON.parse(result.text);
  }
  const caps = await api('capabilities');
  assert.ok(caps.areas.length >= 8 && caps.areas.every(a => a.panel), 'every listed panel delivered');
  const books = await api('consult/books');
  assert.ok(books.books.length >= 5);
  const {slug, revision} = books.books.find(b => b.slug === 'airline-refunds');
  const request = {book:slug, revision, detail:'trace', facts:{fare:'flex', disruption:'none', cancelled_within_24h:false, ticket_state:'no_show'}};
  const answer = await api('consult/query', request);
  assert.equal(answer.result.compatible, 1);
  assert.deepEqual(answer.result.winningRules, ['R10']);
  const verify = await api('consult/verify', request);
  assert.equal(verify.check.ok, true);
  assert.deepEqual(verify.result, answer.result);
  const bad = await api('consult/query', {...request, facts:{fare:'does-not-exist'}}, 400);
  assert.equal(bad.error.code, 'value_out_of_domain');
  const archived = await api('review/archive/shipping');
  assert.equal(archived.id, 'shipping');
  assert.equal((await api(`review/edition/${archived.verdict.sha256.slice(0, 12)}`)).rulebook.sha256, archived.verdict.sha256);
  const examples = await api('public-calculation/examples');
  assert.ok(examples.examples.some(e => e.name === 'library'));
  const a = await api('public-calculation/example/library');
  const b = await api('public-calculation/example/library?edition=native');
  assert.notEqual(a.fingerprints.after, b.fingerprints.after);
  const guided = await api('guided/bookings');
  for (const {id, expected} of guided.bookings.slice(0, 2)) {
    assert.equal((await api(`guided/desk?booking=${id}`)).selected.id, id);
    const chat = await api('chat', {booking:id, message:'Which refund applies and why?'});
    assert.equal(chat.booking, id);
    assert.equal(chat.outcome, expected);
  }
  const entry = {name:'hosted-qa', csv:'fare\\zone,local,remote,source\nbasic,credit,none,Basic fares get a local credit.\nflex,credit,credit,Flexible fares get a credit.\n'};
  const matrix = await api('import/matrix', entry);
  assert.equal(matrix.counts.decided, 4);
  assert.equal(matrix.cells.find(c => c.row === 'basic' && c.column === 'remote').decision, 'none');
  const changed = await api('import/matrix', {...entry, csv:entry.csv.replace('basic,credit,none', 'basic,credit,')});
  assert.equal(changed.counts.missing, 1);
  const starter = await api('import/starter', entry);
  assert.equal(starter.policyFrom, 'import');
  assert.ok(starter.files.some(f => f.name === 'policy.test.js'));
  const report = await api('import/review', {after:JSON.stringify(matrix.document)});
  assert.equal(report.verdict, 'pass');
  const refused = await api('import/preflight', {candidate:'branch-name'}, 400);
  assert.equal(refused.error.code, 'bad_revision');
  const commit = 'ea9e29d86602f9bcb6d51e59ce11f4fe951ddb21';
  const preflight = await api('import/preflight', {
    candidate:'https://github.com/ahmedhabiboviclsu/as-promised/commit/' + commit,
    policyPath:'interchange/fixtures/shipping-base.json',
  });
  assert.equal(preflight.digestVerified, true);
  assert.equal(preflight.receipt.verdict, 'pass', JSON.stringify(preflight.receipt.unavailable));
  assert.equal(preflight.receipt.observed.commit, commit);
}

try {
  await check('landing and interactive shipping review', shipping);
  await check('approve one table repair and preserve protected cases', repair);
  await check('booking calculation, share link, returned proof and portable case replay', calculation);
  await check('remaining workspace screens including imports and preflight', routes);
  await check('hosted API queries, cross-checks, imports, starter and guided desk', apis);
} finally {
  await browser.close();
}
