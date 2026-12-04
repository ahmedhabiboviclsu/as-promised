// The answer-edit path of /consult, in a real headless browser at desktop and phone width.
//
// An edit of an existing answer (a trusted arrow key on the focused <select>) changes only the numbers and sentences that depend on that
// answer. This file proves, with real input and the real shell page:
//   exact     after every edit the visible census (compatible of total, each outcome's count, the deciding rules, the citation counts
//             and the next question) equals the server's own answer for the same facts, computed by another request the page never
//             sees; the page started no request while editing (the checked snapshot answered)
//   narrow    elements that do not depend on the edit are not touched at all: a MutationObserver sees no attribute, text or child
//             change on the headings, the book and evidence pickers, the other answers' controls and their options, the value buttons
//             of the open fields, the share bar and the live region. The edited select keeps its identity, focus and value
//   dynamic   the same holds for books with a different number of fields and values, for a settled and an unsettled consult, and for
//             each evidence level; a row that appears or disappears (a citation, an outcome, a trace row) is added or removed
//   timing    trusted keydown -> the DOM shows the exact recalculated census, measured inside the page (no animation wait), alternating
//             the two values of one answer. The same edit on a minimal select-and-text page is measured in the same browser and the
//             ratio is printed. Main-thread task, script, layout and style time per edit (Performance.getMetrics) is printed too.
//             Timing is reported as a diagnostic; it is not asserted against a threshold.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { findBrowser, launch } from './cdp.mjs';
import { startConsultHarness } from './public-consult-harness.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
const KEY = { ArrowDown: 40, ArrowUp: 38, Enter: 13 };
const J = JSON.stringify;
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

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const pct = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
const r2 = (x) => Math.round(x * 100) / 100;

let listed = null;
/** The facts the page shows are select values (text); the API wants the book's own values, so a yes/no field is a boolean. */
async function typed(slug, facts) {
  listed ??= (await (await fetch(`${h.url}/api/consult/books`)).json()).books;
  const inputs = listed.find((b) => b.slug === slug).inputs;
  return Object.fromEntries(Object.entries(facts).map(([k, v]) => [k, inputs[k].find((x) => String(x) === v)]));
}
async function api(body) {
  const res = await fetch(`${h.url}/api/consult/query`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Consult-Check': 'direct' }, body: J({ ...body, facts: await typed(body.book, body.facts) }) });
  assert.equal(res.status, 200);
  return (await res.json()).result;
}

async function open(width, slug, detail = 'outcome') {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width, height: width < 600 ? 800 : 900, deviceScaleFactor: 1, mobile: width < 600 });
  await p.s('Performance.enable');
  await p.goto(`${h.url}/consult`);
  await p.waitFor(`document.body.dataset.ready === 'true' && document.getElementById('main').dataset.consultReady === 'true'`, 'ready', 20000);
  if (slug !== 'airline-refunds') {
    await p.eval(`document.querySelector('[data-testid="book-${slug}"]').click()`);
    await p.waitFor(`document.getElementById('main').dataset.consultReady === 'true' && document.querySelector('[data-testid="book-${slug}"]').checked`, 'book chosen');
  }
  if (detail !== 'outcome') {
    await p.eval(`document.querySelector('[data-testid="detail-${detail}"]').click()`);
    await p.waitFor(`document.getElementById('main').dataset.consultReady === 'true' && document.querySelector('[data-testid="detail-${detail}"]').checked`, 'detail chosen');
  }
  return p;
}

/** Answer the suggested question (or the first open field) with its first value, from the keyboard, until `count` answers exist. */
async function answer(p, count) {
  for (let i = 0; i < count; i++) {
    const sel = `(document.querySelector('[data-next] button') ?? document.querySelector('fieldset[data-field] button'))`;
    if (!(await p.eval(`!!${sel}`))) break;
    await p.eval(`${sel}.focus()`);
    await p.key('Enter', 'Enter', KEY.Enter);
    await p.waitFor(`document.getElementById('main').dataset.consultReady === 'true' && document.querySelectorAll('[data-testid=answers] li').length === ${i + 1}`, `answer ${i + 1}`);
  }
}

/** What the page shows of the census, read from the DOM only. */
const READ = `(() => {
  const q = (s) => document.querySelector(s);
  const all = (s) => [...document.querySelectorAll(s)];
  return {
    counts: q('[data-testid=counts] strong')?.textContent ?? null,
    status: q('[data-testid=status]')?.textContent ?? null,
    outcomes: all('[data-testid=outcomes] li').map((l) => l.textContent),
    deciding: all('[data-testid=deciding] li strong').map((x) => x.textContent),
    trace: all('[data-testid=trace] li[data-rule] strong').map((x) => x.textContent),
    citations: all('[data-testid=citations] tbody tr').map((r) => [r.dataset.rule, r.querySelector('[data-col=matching]').textContent, r.querySelector('[data-col=winning]').textContent]),
    next: q('[data-next]')?.dataset.next ?? null,
    facts: Object.fromEntries(all('[data-testid=answers] select').map((s) => [s.dataset.testid.replace('edit-', ''), s.value])),
  };
})()`;

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const outcomeLabel = (o) => (o.kind === 'decision' ? `Outcome ${o.outcome}` : o.kind === 'conflict' ? 'Conflict: rules disagree' : 'Gap: no rule decides');

/** The census the page must show for a server result, written independently of the page's code. */
function wanted(r, detail) {
  const out = {
    counts: `${r.compatible} of ${r.total}`,
    status: r.complete ? (r.outcomes.length === 1 ? `Settled. ${outcomeLabel(r.outcomes[0])}.` : `Settled for the evidence asked: ${r.outcomes.map(outcomeLabel).join('; ')}.`) : `Not settled yet. Ask “${r.next?.key}” next.`,
    outcomes: r.outcomes.map((o) => `${outcomeLabel(o)}: ${plural(o.cases, 'assignment', 'assignments')}`),
    deciding: r.complete && detail !== 'outcome' && r.winningRules ? [...r.winningRules] : [],
    trace: r.complete && detail === 'trace' && r.trace ? r.trace.map((t) => t.id) : [],
    citations: r.citations.map((c) => [c.id, `${c.matched} of ${r.compatible}`, `${c.winning} of ${r.compatible}`]),
    next: r.next?.key ?? null,
  };
  return out;
}
const same = (a, b) => J(a) === J(b);

async function expectCensus(p, slug, detail, label) {
  const shown = await p.eval(READ);
  const result = await api({ book: slug, detail, facts: shown.facts });
  const w = wanted(result, detail);
  for (const k of Object.keys(w)) assert.deepEqual(shown[k], w[k], `${label}: ${k} for ${J(shown.facts)}`);
  return { shown, result };
}

// The persistent parts of the page: nothing here depends on the value of one answer.
const STABLE = [
  'h1', '[data-testid=book-picker]', '[data-testid=detail-picker]', '[data-testid=book-notice]', '.lede',
  '[data-testid=share] h3', '[data-testid=make-link]',
];

test('the edit path touches only what depends on the answer; the edited select keeps its identity, focus and value', { skip, timeout: 240000 }, async () => {
  for (const width of [1280, 390]) {
    for (const [slug, detail, answers] of [['airline-refunds', 'outcome', 2], ['airline-refunds', 'trace', 3], ['png-1997', 'winners', 1], ['kiroween-prizes', 'trace', 2], ['engineering', 'outcome', 1], ['kiro-workspace-demo', 'trace', 1]]) {
      const p = await open(width, slug, detail);
      await answer(p, answers);
      const field = await p.eval(`document.querySelector('[data-testid=answers] li select').dataset.testid.replace('edit-', '')`);
      const values = await p.eval(`[...document.querySelector('[data-testid="edit-${field}"]').options].map((o) => o.value)`);
      await p.eval(`document.querySelector('[data-testid="edit-${field}"]').focus()`);
      // Everything that must stay out of the way of the edit is watched: any change to it, or inside it, is a failure.
      await p.eval(`(() => {
        const stable = ${J(STABLE)}.map((s) => document.querySelector(s)).filter(Boolean);
        const others = [...document.querySelectorAll('[data-testid=answers] li')].filter((li) => li.dataset.answer !== ${J(field)});
        const buttons = [...document.querySelectorAll('[data-testid=questions] fieldset')];
        window.__touched = [];
        window.__asked = [];
        window.__edited = document.querySelector('[data-testid="edit-${field}"]');
        window.__optionNodes = [...window.__edited.options];
        const name = (r) => r.type + ':' + (r.target.nodeType === 1 ? r.target.tagName + '.' + (r.target.getAttribute('data-testid') ?? r.target.getAttribute('data-field') ?? r.target.className) : '#text@' + (r.target.parentElement?.tagName ?? '') + '.' + (r.target.parentElement?.getAttribute('data-testid') ?? r.target.parentElement?.id ?? '')) + ':' + (r.attributeName ?? '');
        const mo = new MutationObserver((records) => { for (const r of records) window.__touched.push(name(r)); });
        const ask = new MutationObserver((records) => { for (const r of records) window.__asked.push(name(r)); });
        const opts = { subtree: true, childList: true, attributes: true, characterData: true };
        for (const n of [...stable, ...others]) mo.observe(n, opts);
        for (const n of buttons) ask.observe(n, opts);
        window.__mo = mo; window.__ask = ask;
      })()`);
      const label = `${width}px ${slug}/${detail}`;
      // How much a comprehensive render builds on this page, then how much each edit builds.
      const full = await p.eval('(async () => { const b0 = window.__c.built(); await window.__c.update(); return window.__c.built() - b0; })()');
      assert.ok(full > 40, `${label}: a comprehensive render builds the whole view (${full} elements)`);
      const builds = [];
      let at = values.indexOf((await p.eval(READ)).facts[field]);
      let edits = 0;
      let lastNext = (await p.eval(READ)).next;
      const route = values.length > 1 ? [...Array(Math.min(values.length - 1, 4)).keys()].map((i) => i + 1) : [];
      for (const dir of ['ArrowDown', 'ArrowUp']) for (let i = 0; i < route.length; i++) {
        const to = at + (dir === 'ArrowDown' ? 1 : -1);
        if (to < 0 || to >= values.length) continue;
        const built0 = await p.eval('window.__c.built()');
        await p.key(dir, dir, KEY[dir]);
        await p.waitFor(`document.getElementById('main').dataset.consultReady === 'true' && document.querySelector('[data-testid="edit-${field}"]').value === ${J(values[to])}`, `${label} edit`);
        builds.push({ built: (await p.eval('window.__c.built()')) - built0, to });
        at = to; edits++;
        const { shown } = await expectCensus(p, slug, detail, label);
        // The open questions are rebuilt only when the suggestion moves; otherwise not one of them is touched.
        const asked = await p.eval('(() => { const r = window.__ask.takeRecords().length + window.__asked.length; window.__asked = []; return r; })()');
        if (shown.next === lastNext) assert.equal(asked, 0, `${label}: the open questions were not touched while the suggestion stayed ${shown.next}`);
        lastNext = shown.next;
        assert.equal(shown.facts[field], values[at], label);
        assert.equal(await p.eval(`document.activeElement === window.__edited && document.querySelector('[data-testid="edit-${field}"]') === window.__edited`), true, `${label}: the same select element keeps focus`);
        assert.equal(await p.eval(`window.__edited.options.length === window.__optionNodes.length && window.__optionNodes.every((o, i) => o === window.__edited.options[i])`), true, `${label}: the same option elements`);
      }
      assert.ok(edits >= 1, `${label}: at least one edit happened`);
      for (const b of builds) assert.ok(b.built <= full * 0.6, `${label}: an edit built ${b.built} elements, a comprehensive render builds ${full}`);
      assert.ok(builds.some((b) => b.built <= full * 0.25) || builds.length < 2, `${label}: an edit that keeps the suggested question builds a small part of the view (${J(builds)} of ${full})`);
      console.log(J({ label, full, builds: builds.map((b) => b.built) }));
      const touched = await p.eval('window.__mo.takeRecords().map((r) => r.type).length + window.__touched.length');
      assert.equal(touched, 0, `${label}: nothing outside the changed sections was touched (${J(await p.eval('window.__touched.slice(0, 8)'))})`);
      assert.equal(h.responses.filter((r) => !r.direct && r.path.includes('/query')).length, 0, 'the page asked the server nothing');
      assert.deepEqual(p.errors, [], label);
      await p.close();
    }
  }
});

test('rows appear and disappear with the answer: citations, outcomes and trace rows of a different size each time', { skip, timeout: 240000 }, async () => {
  const p = await open(1280, 'airline-refunds', 'trace');
  // Walk every value of every field once through real keys: the number of citation rows, outcomes and trace rows changes along the way.
  const sizes = new Set();
  await answer(p, 2);
  const fields = await p.eval(`[...document.querySelectorAll('[data-testid=answers] li select')].map((s) => s.dataset.testid.replace('edit-', ''))`);
  for (const field of fields) {
    const values = await p.eval(`[...document.querySelector('[data-testid="edit-${field}"]').options].map((o) => o.value)`);
    await p.eval(`document.querySelector('[data-testid="edit-${field}"]').focus()`);
    let at = values.indexOf((await p.eval(READ)).facts[field]);
    for (const to of [...values.keys(), ...[...values.keys()].reverse()]) {
      while (at !== to) {
        const dir = to > at ? 'ArrowDown' : 'ArrowUp';
        await p.key(dir, dir, KEY[dir]);
        at += dir === 'ArrowDown' ? 1 : -1;
        await p.waitFor(`document.querySelector('[data-testid="edit-${field}"]').value === ${J(values[at])} && document.getElementById('main').dataset.consultReady === 'true'`, `${field}=${values[at]}`);
        const { shown } = await expectCensus(p, 'airline-refunds', 'trace', `${field}=${values[at]}`);
        sizes.add(`${shown.citations.length}/${shown.outcomes.length}/${shown.trace.length}`);
      }
    }
  }
  assert.ok(sizes.size >= 3, `the walk showed at least three different shapes (${[...sizes]})`);
  assert.deepEqual(p.errors, []);
  await p.close();
});

// ---- timing ---------------------------------------------------------------------------------------------------------------

const BASELINE = `data:text/html,${encodeURIComponent(`<!doctype html><meta name=viewport content="width=device-width"><main id=m><label>Field <select id=s data-testid=edit-x><option>a</option><option>b</option><option>c</option></select></label>
<p><strong id=c>0 of 0</strong></p></main><script>
const text = { a: '96 of 96', b: '48 of 96', c: '24 of 96' };
document.getElementById('s').addEventListener('change', (e) => { document.getElementById('c').textContent = text[e.target.value]; });
</script>`)}`;

const RECORDER = `(() => {
  window.__rec = { t0: 0, done: 0, want: null };
  document.addEventListener('keydown', (e) => { if (e.isTrusted) { window.__rec.t0 = performance.now(); window.__rec.done = 0; } }, true);
  const root = document.querySelector('[data-testid=public-consult]') ?? document.getElementById('m');
  // The census a person reads: the compatible count, each outcome with its count, and every citation row with its two counts.
  const census = () => {
    const counts = document.querySelector('[data-testid=counts] strong');
    if (!counts) return document.getElementById('c')?.textContent;
    return JSON.stringify([counts.textContent, [...document.querySelectorAll('[data-testid=outcomes] li')].map((l) => l.textContent),
      [...document.querySelectorAll('[data-testid=citations] tbody tr')].map((r) => [r.dataset.rule, r.querySelector('[data-col=matching]').textContent, r.querySelector('[data-col=winning]').textContent])]);
  };
  const check = () => { if (window.__rec.t0 && !window.__rec.done && window.__rec.want !== null && census() === window.__rec.want) window.__rec.done = performance.now(); };
  new MutationObserver(check).observe(root, { subtree: true, childList: true, characterData: true, attributes: true });
})()`;

async function timed(p, press, want) {
  await p.eval(`window.__rec.t0 = 0; window.__rec.done = 0; window.__rec.want = ${J(want)};`);
  await press();
  await p.waitFor('window.__rec.done > 0', `census ${want}`, 20000);
  return p.eval('window.__rec.done - window.__rec.t0');
}

const metrics = async (p) => Object.fromEntries((await p.s('Performance.getMetrics')).metrics.filter((m) => ['TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration'].includes(m.name)).map((m) => [m.name, m.value * 1000]));

for (const width of [1280, 390]) {
  test(`${width}px: trusted keyboard edits to the exact recalculated census, alternating two values, against a minimal select-and-text page`, { skip, timeout: 300000 }, async (t) => {
    const EDITS = 35;
    const slug = 'airline-refunds';
    const p = await open(width, slug, 'trace');
    await answer(p, 2);
    await p.eval(RECORDER);
    const start = (await p.eval(READ)).facts;
    // Find a field and two values whose census differs (adjacent when possible), using the server's own answers.
    const censusOf = async (f, v) => { const w = wanted(await api({ book: slug, detail: 'trace', facts: { ...start, [f]: v } }), 'trace'); return J([w.counts, w.outcomes, w.citations]); };
    let field = null; let values = null; let at = -1; let other = -1;
    for (const f of Object.keys(start)) {
      const vs = await p.eval(`[...document.querySelector('[data-testid="edit-${f}"]').options].map((o) => o.value)`);
      const cur = vs.indexOf(start[f]);
      const cs = [];
      for (const v of vs) cs.push(await censusOf(f, v));
      const order = vs.map((_, i) => i).filter((i) => i !== cur).sort((a, b) => Math.abs(a - cur) - Math.abs(b - cur));
      const hit = order.find((i) => cs[i] !== cs[cur]);
      if (hit !== undefined && (field === null || Math.abs(hit - cur) < Math.abs(other - at))) { field = f; values = vs; at = cur; other = hit; }
    }
    assert.ok(field, `an answered field with two values of different census exists (answers: ${J(start)})`);
    const wants = { [values[at]]: await censusOf(field, values[at]), [values[other]]: await censusOf(field, values[other]) };
    const startRequests = h.responses.length;
    const m0 = await metrics(p);
    const real = [];
    for (let i = 0; i < EDITS; i++) {
      const to = i % 2 === 0 ? other : at; // alternate within the pair
      const cur = values.indexOf(await p.eval(`document.querySelector('[data-testid="edit-${field}"]').value`));
      const key = to > cur ? 'ArrowDown' : 'ArrowUp';
      let ms = 0;
      for (let k = Math.abs(to - cur); k > 0; k--) {
        // one key per value; only the last one reaches the wanted census, the earlier ones only pass by
        const last = k === 1;
        await p.eval(`document.querySelector('[data-testid="edit-${field}"]').focus()`);
        if (last) ms = await timed(p, () => p.key(key, key, KEY[key]), wants[values[to]]);
        else { await p.key(key, key, KEY[key]); await p.waitFor(`document.getElementById('main').dataset.consultReady === 'true'`, 'step'); }
      }
      real.push(ms);
      if (i % 7 === 0) await expectCensus(p, slug, 'trace', `edit ${i}`);
    }
    const m1 = await metrics(p);
    assert.equal(h.responses.slice(startRequests).filter((r) => !r.direct && r.path.includes('/query')).length, 0, 'no request while editing');
    await expectCensus(p, slug, 'trace', 'after the run');
    assert.deepEqual(p.errors, []);
    await p.close();

    // The same keystrokes on a minimal page: the floor of trusted key -> DOM text on this machine and browser.
    const b = await browser.page();
    await b.s('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: width < 600 });
    await b.goto(BASELINE);
    await b.waitFor(`document.getElementById('s')`, 'baseline page');
    await b.eval(RECORDER);
    const floor = [];
    for (let i = 0; i < EDITS; i++) {
      await b.eval(`document.getElementById('s').focus()`);
      const key = i % 2 === 0 ? 'ArrowDown' : 'ArrowUp';
      floor.push(await timed(b, () => b.key(key, key, KEY[key]), i % 2 === 0 ? '48 of 96' : '96 of 96'));
    }
    await b.close();
    t.diagnostic(J({
      width, book: slug, edits: EDITS, consultMedianMs: r2(median(real)), consultP90Ms: r2(pct(real, 0.9)), floorMedianMs: r2(median(floor)), floorP90Ms: r2(pct(floor, 0.9)),
      overFloorMedianMs: r2(median(real) - median(floor)),
      perEditMs: Object.fromEntries(Object.keys(m0).map((k) => [k, r2((m1[k] - m0[k]) / EDITS)])),
    }));
    assert.equal(real.length, EDITS);
  });
}
