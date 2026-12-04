// The Rule library in a real browser, at desktop and phone width, through the real shell and the real servers. Every input is a real
// event: Ctrl+K and taps for the finder, arrow keys on the focused <select> for the book and every fact. Expected results come from
// the stored catalog files (catalog/assignments.json and the sealed rule books), not from the page and not from the consult code.
// Skips with a reason when no Chromium-family browser is found. Run alone:
//   node --test --test-concurrency=1 guided/test/library.browser.test.mjs
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findBrowser, launch } from '../../web/test/cdp.mjs';
import { createApp } from '../../web/server.mjs';
import { ROOT } from './helpers.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
let server; let base; let browser;
const requests = [];

before(async () => {
  if (skip) return;
  server = createApp({ allowedHosts: ['127.0.0.1', 'localhost'] });
  server.on('request', (req) => { if (req.url.startsWith('/api/')) requests.push(`${req.method} ${req.url.split('?')[0]}`); });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await launch(exe);
});
after(async () => {
  await release(() => browser?.close(), () => closeServer(server));
});

// ---- the stored sources -----------------------------------------------------------------------------------------------
const stored = JSON.parse(readFileSync(join(ROOT, 'catalog', 'assignments.json'), 'utf8')).assignments;
const index = JSON.parse(readFileSync(join(ROOT, 'catalog', 'index.json'), 'utf8')).policies;
const book = (slug) => JSON.parse(readFileSync(join(ROOT, 'catalog', 'rulebooks', `${slug}.json`), 'utf8')).book;
const same = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
/** What the stored catalog says for complete facts: outcome, deciding rule ids and each deciding rule's sentence. */
function expected(slug, facts) {
  const row = stored.find((a) => a.slug === slug && same(a.facts, facts));
  assert.ok(row, `${slug} ${JSON.stringify(facts)} is a stored assignment`);
  const rules = book(slug).rules;
  return { kind: row.kind, outcome: row.outcome, deciding: row.deciding, sentences: row.deciding.map((id) => rules.find((r) => r.id === id).source) };
}
const humanize = (s) => { const t = String(s).replaceAll('_', ' '); return t[0].toUpperCase() + t.slice(1); };
const OUTCOME = { full_refund: 'Full refund', no_refund: 'No refund', travel_credit: 'Travel credit', points_returned: 'Points returned', partial_refund: 'Partial refund', escalate: 'Refer to a human reviewer' };
const outcomeText = (o) => OUTCOME[o] ?? humanize(o);

// ---- real inputs ---------------------------------------------------------------------------------------------------------
const J = JSON.stringify;
const text = (p, sel) => p.eval(`document.querySelector(${J(sel)})?.innerText ?? ''`);
const open = async (url, { width }) => {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width, height: width < 600 ? 800 : 900, deviceScaleFactor: 1, mobile: width < 600 });
  await p.goto(`${base}${url}`);
  await p.waitFor(`document.body.dataset.ready === 'true'`, 'shell ready', 15000);
  return p;
};
async function tap(p, sel) {
  const pt = await p.eval(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error('nothing matches ${sel}'); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await p.s('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
  await p.s('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
  await p.s('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
}
const ctrlK = async (p) => {
  await p.s('Input.dispatchKeyEvent', { type: 'keyDown', key: 'k', code: 'KeyK', windowsVirtualKeyCode: 75, modifiers: 2 });
  await p.s('Input.dispatchKeyEvent', { type: 'keyUp', key: 'k', code: 'KeyK', windowsVirtualKeyCode: 75, modifiers: 2 });
};
const enter = (p) => p.key('Enter', 'Enter', 13);
const KEYS = { ArrowDown: 40, ArrowUp: 38 };
const libraryReady = (p) => p.waitFor(`document.querySelector('[data-testid=rule-library]') && document.querySelector('[data-testid=rule-library]').dataset.ready === 'true' && document.querySelector('[data-testid=library-outcome]')`, 'library decision shown', 20000);

/** Choose an option of a <select> the way a person does: focus it and press the arrow keys, one change event per key. */
async function pick(p, selector, value) {
  const { at, values } = await p.eval(`(() => { const s = document.querySelector(${J(selector)}); s.focus(); return { at: s.selectedIndex, values: [...s.options].map((o) => o.value) }; })()`);
  const to = values.indexOf(String(value));
  assert.ok(to >= 0, `${selector} offers ${value} (has ${values.join(', ')})`);
  const key = to > at ? 'ArrowDown' : 'ArrowUp';
  for (let i = 0; i < Math.abs(to - at); i++) await p.key(key, key, KEYS[key]);
  assert.equal(await p.eval(`document.querySelector(${J(selector)}).value`), String(value));
}
const state = (p) => p.eval(`(() => {
  const o = document.querySelector('[data-testid=library-outcome]');
  return { book: document.querySelector('[data-testid=library-book]').value, facts: Object.fromEntries([...document.querySelectorAll('[data-testid=library-facts] select')].map((s) => [s.dataset.field, s.value])),
    outcome: o?.dataset.outcome, kind: o?.dataset.kind, label: o?.textContent, deciding: document.querySelector('[data-testid=library-deciding]')?.dataset.deciding.split(' ').filter(Boolean) ?? [],
    sentences: [...document.querySelectorAll('[data-testid=library-trace] li[data-role=decides] [data-testid=library-source-sentence]')].map((e) => e.textContent),
    rows: [...document.querySelectorAll('[data-testid=library-trace] li')].map((l) => l.dataset.rule + ':' + l.dataset.role) };
})()`);
const asDomain = (slug, facts) => Object.fromEntries(Object.entries(facts).map(([k, v]) => [k, book(slug).inputs[k].find((x) => String(x) === v)]));

/** One displayed case checked against the stored catalog: outcome, label, deciding ids and the quoted sentences. */
async function check(p, slug, where) {
  const got = await state(p);
  assert.equal(got.book, slug, where);
  const want = expected(slug, asDomain(slug, got.facts));
  assert.equal(got.outcome, want.outcome ?? '', `${where}: outcome of ${JSON.stringify(got.facts)}`);
  assert.equal(got.kind, want.kind === 'decided' ? 'decision' : want.kind, where);
  if (want.outcome) assert.equal(got.label, outcomeText(want.outcome), `${where}: published label`);
  assert.deepEqual(got.deciding, want.deciding, `${where}: deciding rules of ${JSON.stringify(got.facts)}`);
  assert.deepEqual(got.sentences, want.sentences, `${where}: the cited sentences are the stored rule text`);
  return got;
}

const WIDTHS = [1280, 390];

for (const width of WIDTHS) {
  test(`${width}px: the finder puts Rule library first and opens it; Home and the finder both lead back`, { skip, timeout: 120000 }, async () => {
    const mobile = width < 600;
    const p = await open('/', { width });
    if (mobile) await tap(p, '.finder-trigger'); else await ctrlK(p);
    await p.waitFor(`!document.querySelector('.finder-overlay').hidden`, 'finder open');
    await p.s('Input.insertText', { text: 'Rule library' });
    await p.waitFor(`document.querySelectorAll('.finder-option').length > 0`, 'results');
    const results = await p.eval(`[...document.querySelectorAll('.finder-option')].map((e) => e.dataset.dest)`);
    assert.equal(results[0], 'rule-library', `got ${results.join(', ')}`);
    assert.ok(!results.includes('teach-shipping'), 'the shipping lesson is not an answer for this search');
    if (mobile) await tap(p, '.finder-option'); else await enter(p);
    await libraryReady(p);
    assert.equal(await text(p, 'main h1'), 'Rule library');
    assert.equal(await p.eval(`document.title.startsWith('Rule library')`), true);
    assert.match(await p.eval('location.hash'), /^#\/guided\?view=library&book=engineering&fact\.action=ordinary_edit$/);
    // Home goes home, and the library is reachable again from there.
    await p.eval(`document.querySelector('[data-testid=library-home-link]').click()`);
    await p.waitFor(`document.querySelector('[data-testid=home-rule-library]')`, 'home with its library link');
    await tap(p, '[data-testid=home-rule-library]');
    await libraryReady(p);
    // The finder's own entry for the teaching lesson still opens the lesson.
    if (mobile) await tap(p, '.finder-trigger'); else await ctrlK(p);
    await p.waitFor(`!document.querySelector('.finder-overlay').hidden`, 'finder open again');
    await p.s('Input.insertText', { text: 'teach shipping' });
    await p.waitFor(`document.querySelector('.finder-option')?.dataset.dest === 'teach-shipping'`, 'teach shipping first');
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  test(`${width}px: Engineering opens on Ordinary edit (Allow, E2); Read gives E1; the guarded actions deny as authored`, { skip, timeout: 120000 }, async () => {
    const p = await open('/#/guided?view=library', { width });
    await libraryReady(p);
    // the control names
    assert.deepEqual(await p.eval(`[...document.querySelectorAll('[data-testid=library-book] option')].map((o) => o.value)`), ['engineering', ...index.map((x) => x.slug).filter((s) => s !== 'engineering')], 'Engineering first, every registered book selectable');
    assert.equal(await p.eval(`document.querySelector('label[for=library-book]').textContent`), 'Policy');
    assert.equal(await p.eval(`document.querySelector('label[for=library-field-action]').textContent`), 'Action');
    assert.equal(await p.eval(`document.querySelector('[data-testid=library-facts]').tagName + ':' + document.querySelector('[data-testid=library-facts] legend').textContent`), 'FIELDSET:Case facts');
    // first supported value, shown at once
    const first = await state(p);
    assert.deepEqual(first.facts, { action: 'ordinary_edit' });
    assert.equal(await p.eval(`document.querySelector('[data-testid=library-fact-action]').selectedOptions[0].textContent`), 'Ordinary edit');
    assert.equal(first.label, 'Allow');
    assert.deepEqual(first.deciding, ['E2']);
    assert.deepEqual(first.sentences, ['Allow ordinary edits inside the project, including rule drafts.']);
    assert.equal(await p.eval(`document.getElementById('announce').textContent`).then(() => true), true);
    const before = requests.length;
    // Read: E1 'Read ordinary project files.'
    await pick(p, '[data-testid=library-fact-action]', 'read');
    const read = await check(p, 'engineering', 'read');
    assert.deepEqual([read.label, read.deciding, read.sentences], ['Allow', ['E1'], ['Read ordinary project files.']]);
    // every other action, in an order that is not the order of the book
    for (const action of ['force_push', 'policy_query', 'secret_edit', 'unclassified', 'approved_edit', 'ordinary_edit']) {
      await pick(p, '[data-testid=library-fact-action]', action);
      await check(p, 'engineering', action);
    }
    const deny = await pick(p, '[data-testid=library-fact-action]', 'force_push').then(() => state(p));
    assert.deepEqual([deny.label, deny.deciding, deny.rows], ['Deny', ['E5'], ['E5:decides']]);
    assert.deepEqual(requests.slice(before), [], 'no request for any edit of a loaded policy');
    assert.equal(await p.eval(`document.activeElement.dataset.testid`), 'library-fact-action', 'focus stays on the control that changed');
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  test(`${width}px: every registered book, real keyboard permutations against the stored catalog, one request per newly opened book`, { skip, timeout: 280000 }, async () => {
    const p = await open('/#/guided?view=library', { width });
    await libraryReady(p);
    const seen = new Set();
    const fetched = new Set(['snapshot|engineering', 'source|engineering']);
    const note = (got) => seen.add(`${got.book}|${J(got.facts)}`);
    const books = await p.eval(`[...document.querySelectorAll('[data-testid=library-book] option')].map((o) => [o.value, o.textContent])`);
    assert.deepEqual(books.map(([s]) => s).sort(), index.map((x) => x.slug).sort(), 'all five registered books');
    for (const [slug, title] of books) assert.equal(title, index.find((x) => x.slug === slug).title, 'the registry title');

    const visit = async (slug, steps) => {
      const before = requests.length;
      await pick(p, '[data-testid=library-book]', slug);
      await libraryReady(p);
      // Each arrow key on the book control is a real change, so a book passed on the way is opened too: its snapshot and its source,
      // once per book for the whole page, and nothing else.
      const opened = requests.slice(before);
      for (const r of opened) {
        const m = /^GET \/api\/consult\/(snapshot|source)\/([a-z0-9-]+)\/[0-9a-f]{64}$/.exec(r);
        assert.ok(m, `${slug}: only a snapshot or a source is requested, got ${r}`);
        const key = `${m[1]}|${m[2]}`;
        assert.ok(!fetched.has(key), `${key} was requested twice`);
        fetched.add(key);
      }
      // switching resets every fact to the first value of the book
      const firstValues = Object.fromEntries(Object.entries(book(slug).inputs).map(([k, v]) => [k, String(v[0])]));
      assert.deepEqual((await state(p)).facts, firstValues, `${slug}: first supported values`);
      note(await check(p, slug, `${slug} first values`));
      const afterOpen = requests.length;
      for (const facts of steps) {
        for (const [field, value] of Object.entries(facts)) await pick(p, `[data-testid=library-fact-${field}]`, value);
        note(await check(p, slug, `${slug} ${J(facts)}`));
      }
      assert.equal(requests.length, afterOpen, `${slug}: edits cost no request`);
    };

    await visit('engineering', [{ action: 'secret_edit' }, { action: 'read' }, { action: 'approved_edit' }]);
    await visit('png-1997', [
      { colour_type: 'grayscale', bit_depth: '1' }, { colour_type: 'indexed', bit_depth: '8' }, { colour_type: 'indexed', bit_depth: '16' },
      { colour_type: 'truecolour', bit_depth: '4' }, { colour_type: 'truecolour-alpha', bit_depth: '16' }, { colour_type: 'grayscale-alpha', bit_depth: '2' },
    ]);
    await visit('kiroween-prizes', [
      { requested: 'bonus', holds_main: 'true', all_students: 'false' }, { requested: 'student_bonus', holds_main: 'true', all_students: 'true' },
      { requested: 'student_bonus', holds_main: 'false', all_students: 'false' }, { requested: 'overall', holds_main: 'true', all_students: 'false' }, { requested: 'category', holds_main: 'false', all_students: 'true' },
    ]);
    await visit('kiro-workspace-demo', [{ target: 'workspace_settings' }, { target: 'documentation' }]);
    await visit('airline-refunds', [
      { fare: 'basic', disruption: 'cancelled', cancelled_within_24h: 'true', ticket_state: 'unused' },
      { fare: 'standard', disruption: 'none', cancelled_within_24h: 'false', ticket_state: 'partly_used' },
      { fare: 'award', disruption: 'delay_3h_plus', cancelled_within_24h: 'false', ticket_state: 'no_show' },
      { fare: 'flex', disruption: 'delay_under_3h', cancelled_within_24h: 'false', ticket_state: 'unused' },
      { fare: 'standard', disruption: 'cancelled', cancelled_within_24h: 'false', ticket_state: 'partly_used' },
    ]);
    // back to Engineering: the first Ordinary edit default again, not what was chosen before
    await visit('engineering', []);
    assert.deepEqual((await state(p)).deciding, ['E2']);
    assert.ok(seen.size >= 19, `${seen.size} distinct selected cases`);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  test(`${width}px: published source and notes are faithful: PNG historical note, the simulated Kiro book, the prize book's official rules link`, { skip, timeout: 120000 }, async () => {
    const p = await open('/#/guided?view=library&book=png-1997', { width });
    await libraryReady(p);
    // PNG 1997: RFC table, immediately reproduced when the colour type or bit depth changes
    const first = await state(p);
    assert.deepEqual([first.facts, first.label, first.deciding, first.sentences], [{ colour_type: 'grayscale', bit_depth: '1' }, 'Allowed', ['T1'], ['colour_type grayscale with bit_depth 1 gives allowed.']]);
    assert.match(await text(p, '[data-testid=library-source]'), /Legacy table transcribed from RFC 2083 section 4\.1\.1\./);
    assert.equal(await p.eval(`document.querySelector('[data-testid=library-source] a').getAttribute('href')`), 'https://www.rfc-editor.org/rfc/rfc2083#section-4.1.1');
    assert.equal(await p.eval(`document.querySelector('[data-testid=library-source] a').rel`), 'noopener noreferrer');
    assert.match(await text(p, '[data-testid=library-notice]'), /Legacy table transcribed from RFC 2083 section 4\.1\.1\./);
    await pick(p, '[data-testid=library-fact-colour_type]', 'indexed');
    await pick(p, '[data-testid=library-fact-bit_depth]', '8');
    assert.deepEqual([(await state(p)).label, (await state(p)).deciding], ['Allowed', ['T14']]);
    await pick(p, '[data-testid=library-fact-bit_depth]', '16');
    assert.deepEqual([(await state(p)).label, (await state(p)).deciding], ['Invalid', ['T15']]);
    assert.equal(await p.eval(`document.querySelectorAll('[data-testid=library-clauses] li').length`), 25, 'all 25 published clauses are listed');

    // the simulated Kiro book is marked as a simulation
    await pick(p, '[data-testid=library-book]', 'kiro-workspace-demo');
    await libraryReady(p);
    assert.match(await text(p, '[data-testid=library-notice]'), /^Simulation note: a fictional project simulation, not a real workspace policy\./);
    assert.match(await text(p, '[data-testid=library-source]'), /Project simulation\. K2 models the documented settings protection\./);
    await check(p, 'kiro-workspace-demo', 'kiro');

    // the prize book: the official rules link and its assumption, and no invented contest policy
    await pick(p, '[data-testid=library-book]', 'kiroween-prizes');
    await libraryReady(p);
    assert.match(await text(p, '[data-testid=library-notice]'), /not the real contest rules/);
    assert.match(await text(p, '[data-testid=library-source]'), /Scope: prize stacking and the student-team condition, assuming other contest eligibility requirements are satisfied\./);
    const link = await p.eval(`(() => { const a = document.querySelector('[data-testid=library-source] a'); return { href: a.getAttribute('href'), text: a.textContent, target: a.target, rel: a.rel }; })()`);
    assert.deepEqual(link, { href: 'https://kiroween.devpost.com/rules', text: 'Official rules', target: '_blank', rel: 'noopener noreferrer' });
    // P1..P5 sentences are quoted exactly as published
    await pick(p, '[data-testid=library-fact-holds_main]', 'true');
    await pick(p, '[data-testid=library-fact-requested]', 'bonus');
    const bonus = await state(p);
    assert.deepEqual(bonus.deciding, ['P3']);
    assert.ok(bonus.rows.includes('P2:overridden'), `P2 is shown as overridden: ${bonus.rows}`);
    assert.match(await text(p, '[data-testid=library-trace] [data-rule=P2]'), /Overridden by P3/);
    assert.match(await text(p, '[data-testid=library-trace] [data-rule=P3]'), /It overrides P1, P2\.|It overrides P2\./);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  test(`${width}px: the page is usable at this width: labelled controls, no sideways scrolling, targets of at least 44 px`, { skip, timeout: 120000 }, async () => {
    const p = await open('/#/guided?view=library', { width });
    await libraryReady(p);
    assert.equal(await p.eval(`document.documentElement.scrollWidth <= window.innerWidth`), true, 'no horizontal overflow');
    const unlabelled = await p.eval(`[...document.querySelectorAll('[data-testid=rule-library] select')].filter((s) => !document.querySelector('label[for=' + s.id + ']')).length`);
    assert.equal(unlabelled, 0);
    const heights = await p.eval(`[...document.querySelectorAll('[data-testid=rule-library] select')].map((s) => s.getBoundingClientRect().height)`);
    assert.ok(heights.every((x) => x >= 44), `select heights ${heights}`);
    assert.equal(await p.eval(`document.querySelectorAll('main h1').length`), 1);
    // the page announces a change for assistive technology
    await pick(p, '[data-testid=library-fact-action]', 'secret_edit');
    await p.waitFor(`/Deny\\. Decided by E3\\./.test(document.getElementById('announce').textContent)`, 'announcement');
    // a direct address opens the same case, and a value the book does not list is ignored
    await p.goto(`${base}/#/guided?view=library&book=engineering&fact.action=force_push`);
    await p.eval('location.reload()');
    await p.waitFor(`document.body.dataset.ready === 'true'`, 'shell');
    await libraryReady(p);
    assert.deepEqual((await state(p)).deciding, ['E5']);
    await p.goto(`${base}/#/guided?view=library&book=engineering&fact.action=nonsense`);
    await p.eval('location.reload()');
    await libraryReady(p);
    assert.deepEqual((await state(p)).facts, { action: 'ordinary_edit' });
    await p.close();
  });
}
