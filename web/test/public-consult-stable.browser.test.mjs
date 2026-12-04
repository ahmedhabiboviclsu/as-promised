// The finite interview screen (/consult) updates in place: after an answer or an edit, the controls that did not change
// are the same elements with the same value, the control being used keeps its focus, and only the counts, outcomes and
// citations that changed are rewritten. Run on all five catalog books with the keyboard, in a real automation Chromium
// (LOOM_BROWSER, a fresh profile owned by web/test/cdp.mjs). Edits stay local: the server sees no request.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { findBrowser, launch } from './cdp.mjs';
import { startConsultHarness } from './public-consult-harness.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
const BOOKS = ['airline-refunds', 'engineering', 'kiro-workspace-demo', 'kiroween-prizes', 'png-1997'];
const KEY = { ArrowDown: 40, ArrowUp: 38, Enter: 13 };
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

const API = (p) => p.eval('window.__c.getState()');
const settle = (p) => p.waitFor(`document.getElementById('main').dataset.consultReady === 'true'`, 'screen settled');

async function openBook(slug, width = 1280) {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 700 });
  await p.goto(`${h.url}/consult`);
  await p.waitFor(`document.body.dataset.ready === 'true' && document.getElementById('main').dataset.consultReady === 'true'`, 'ready');
  if (slug !== 'airline-refunds') {
    await p.eval(`document.querySelector('[data-testid="book-${slug}"]').click()`);
    await settle(p);
  }
  return p;
}

// Gives every control of the screen a name that survives only if the element itself survives.
const TAG = `(() => {
  let n = 0;
  for (const e of document.querySelectorAll('#main input, #main select, #main button, #main fieldset, #main h1, #main h2, #main table, #main [data-rule]')) e.__tag = ++n;
  window.__muts = 0;
  window.__observer?.disconnect();
  window.__observer = new MutationObserver((list) => { for (const m of list) window.__muts += m.addedNodes.length + m.removedNodes.length; });
  window.__observer.observe(document.getElementById('main'), { childList: true, subtree: true });
  return n;
})()`;
const SURVIVORS = `(() => [...document.querySelectorAll('#main input, #main select, #main button, #main fieldset, #main h1, #main h2, #main table, #main [data-rule]')]
  .filter((e) => e.__tag).map((e) => [e.tagName, e.dataset.focus ?? e.dataset.field ?? e.dataset.testid ?? e.id ?? '', e.__tag]))()`;

for (const slug of BOOKS) {
  test(`${slug}: an edit keeps the other controls, the focused select and its value, and rewrites only what changed`, { skip }, async () => {
    const p = await openBook(slug);
    // two answers from the keyboard
    const first = `(document.querySelector('[data-next] button') ?? document.querySelector('fieldset[data-field] button'))`;
    for (let i = 0; i < 2; i++) {
      if (!(await p.eval(`!!${first}`))) break;
      await p.eval(`${first}.focus()`);
      await p.key('Enter', 'Enter', KEY.Enter);
      await settle(p);
    }
    const answered = (await API(p)).answers;
    assert.ok(answered.length >= 1);
    const [field] = answered[0];
    const total = await p.eval(`document.querySelectorAll('#main *').length`);
    await p.eval(TAG);
    const requests = h.calls.length;
    const values = await p.eval(`[...document.querySelector('[data-testid="edit-${field}"]').options].map((o) => o.value)`);
    assert.ok(values.length >= 2);
    let at = values.indexOf(String((await API(p)).facts[field]));
    const counts = [];
    let edits = 0;
    for (let step = 0; step < 4; step++) {
      const to = at < values.length - 1 ? at + 1 : at - 1;
      const key = to > at ? 'ArrowDown' : 'ArrowUp';
      const beforeCounts = await p.eval(`document.querySelector('[data-testid=counts]')?.textContent ?? null`);
      await p.eval(`window.__muts = 0; document.querySelector('[data-testid="edit-${field}"]').focus()`);
      await p.key(key, key, KEY[key]);
      await p.waitFor(`window.__c.getState().facts[${JSON.stringify(field)}] === ${JSON.stringify(values[to])} || String(window.__c.getState().facts[${JSON.stringify(field)}]) === ${JSON.stringify(values[to])}`, `${field} -> ${values[to]}`);
      await settle(p);
      at = to;
      edits++;
      const now = await p.eval(`({
        focused: document.activeElement?.dataset?.testid ?? null, sameSelect: document.activeElement === document.querySelector('[data-testid="edit-${field}"]') && document.activeElement.__tag > 0,
        value: document.querySelector('[data-testid="edit-${field}"]').value, counts: document.querySelector('[data-testid=counts]')?.textContent ?? null,
        status: document.querySelector('[data-testid=status]')?.textContent ?? null, muts: window.__muts,
      })`);
      assert.equal(now.sameSelect, true, `the select being used is the same element and still has focus (${now.focused})`);
      assert.equal(now.value, values[to]);
      counts.push([beforeCounts, now.counts, now.muts]);
    }
    // everything that was on the screen and is still wanted is the very same element
    const kept = await p.eval(SURVIVORS);
    assert.ok(kept.length >= 8, `most controls were kept (${kept.length})`);
    const names = kept.map(([tag, key]) => `${tag} ${key}`);
    assert.ok(names.some((n) => n.startsWith('SELECT edit:')), 'answered selects');
    assert.ok(names.some((n) => n.startsWith('INPUT book:')), 'rule book radios');
    assert.ok(names.some((n) => n.startsWith('INPUT detail:')), 'evidence radios');
    const mutsPerEdit = counts.reduce((a, c) => a + c[2], 0) / edits;
    assert.ok(mutsPerEdit < total / 2, `less than half of the ${total} nodes change per edit (${mutsPerEdit} did)`);
    assert.equal(h.calls.length, requests, 'the edits asked the server for nothing');
    assert.doesNotMatch(await p.eval(`document.querySelector('[data-testid=consult-result]').textContent`), /null/);
    // the answers on screen are the server's answers for the same facts
    const st = await API(p);
    const direct = await (await fetch(`${h.url}/api/consult/query`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Consult-Check': 'direct' }, body: JSON.stringify({ book: slug, detail: st.detail, facts: st.facts }) })).json();
    assert.deepEqual(st.result, direct.result);
    assert.match(await p.eval(`document.querySelector('[data-testid=counts]').textContent`), new RegExp(`^${st.result.compatible} of ${st.result.total}`));
    assert.deepEqual(p.errors, []);
    t_diag(slug, total, mutsPerEdit, kept.length);
    await p.close();
  });
}
const t_diag = (slug, total, muts, kept) => console.log(`# ${slug}: ${kept} controls kept, ${muts} of ${total} nodes rewritten per edit`);

test('removing and re-answering a field keeps the other answered fields and the evidence radios', { skip }, async () => {
  const p = await openBook('airline-refunds');
  const first = `(document.querySelector('[data-next] button') ?? document.querySelector('fieldset[data-field] button'))`;
  for (let i = 0; i < 2; i++) {
    await p.eval(`${first}.focus()`);
    await p.key('Enter', 'Enter', KEY.Enter);
    await settle(p);
  }
  const answered = (await API(p)).answers.map(([f]) => f);
  assert.equal(answered.length, 2);
  await p.eval(TAG);
  await p.eval(`document.querySelector('[data-testid="remove-${answered[0]}"]').focus()`);
  await p.key('Enter', 'Enter', KEY.Enter);
  await settle(p);
  const kept = await p.eval(SURVIVORS);
  const keys = kept.map(([, key]) => key);
  assert.ok(keys.includes(`edit:${answered[1]}`), 'the other answered select is still the same element');
  assert.ok(keys.includes('clear'), 'Clear all answers is kept');
  assert.ok(!keys.includes(`edit:${answered[0]}`), 'the removed answer is gone');
  // focus moved on to the question that is open again, as before
  assert.match(await p.eval(`document.activeElement?.closest('fieldset')?.dataset.field ?? document.activeElement?.id ?? ''`), new RegExp(`${answered[0]}|pc-ask-h|pc-result-h`));
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('a phone-width screen still reaches every control with the keyboard after an edit', { skip }, async () => {
  const p = await openBook('airline-refunds', 390);
  const first = `(document.querySelector('[data-next] button') ?? document.querySelector('fieldset[data-field] button'))`;
  await p.eval(`${first}.focus()`);
  await p.key('Enter', 'Enter', KEY.Enter);
  await settle(p);
  const [[field]] = (await API(p)).answers;
  await p.eval(`document.querySelector('[data-testid="edit-${field}"]').focus()`);
  await p.key('ArrowDown', 'ArrowDown', KEY.ArrowDown);
  await settle(p);
  assert.equal(await p.eval(`document.activeElement === document.querySelector('[data-testid="edit-${field}"]')`), true);
  await p.key('Tab', 'Tab', 9);
  assert.equal(await p.eval(`document.activeElement?.dataset?.testid`), `remove-${field}`, 'Tab goes on to the next control after the edit');
  assert.equal(await p.eval(`document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`), true);
  assert.deepEqual(p.errors, []);
  await p.close();
});
