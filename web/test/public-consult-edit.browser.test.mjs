// The keyboard edit path of the public consult screen, in a real headless browser, on all five catalog books.
//
// Setup per book: a page in one of three modes, then up to two answers from the keyboard.
//   default    prefetch on; the suggested questions and the values either side of the field last changed are warmed
//   next-only  prefetch on, but only the suggested questions (the earlier behaviour, `?nonbr`)
//   off        no prefetch (`?noprefetch`)
// Two edit scenarios run on the answered fields, each edit a keypress on the focused <select>:
//   pairs  15 pairs of edits on the first answered field. A pair moves it to a neighbouring value and back (30 edits).
//   sweep  every answered field (up to two) walked one value at a time from its position to the first value, then to the
//          last and back to the first. Each step reaches a value the page may not have asked about yet.
// Every settled screen is checked against a direct API answer for the same facts, so the page's cache is never trusted.
//
// Measured, printed as diagnostics and not asserted against a threshold:
//   ui         ms from the keydown to the settled screen (measured inside the page; median and p90 per scenario)
//   waits      foreground questions the screen waited for: a cache miss, a prefetch moved to the front, or a join with a
//              prefetch already on the wire (from the page's own counters)
//   server     consult replies the server finished before the screen settled, prefetch replies included
//   requests   consult requests the page started during the edits, prefetch included
//   bytes      bytes of the page's consult replies, the test's own checks excluded
//   scriptMs   page JavaScript CPU (Performance.ScriptDuration) over the edits of the scenario
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { findBrowser, launch } from './cdp.mjs';
import { startConsultHarness } from './public-consult-harness.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
const BOOKS = ['airline-refunds', 'engineering', 'kiro-workspace-demo', 'kiroween-prizes', 'png-1997'];
const PAIRS = 15;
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
const pick = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
const r1 = (x) => Math.round(x * 10) / 10;

async function api(route, body) {
  // The check header marks the test's own verification calls, so the page's traffic can be counted apart from them.
  const res = await fetch(`${h.url}/api/consult/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Consult-Check': 'direct' }, body: J(body) });
  return { status: res.status, json: await res.json() };
}
const API = (p) => p.eval('window.__c.getState()');
const settle = (p) => p.waitFor(`document.getElementById('main').dataset.consultReady === 'true'`, 'screen settled');
const scriptMs = (p) => p.s('Performance.getMetrics').then((m) => m.metrics.find((x) => x.name === 'ScriptDuration').value * 1000);

// Records, inside the page, the time of the last keydown and the moment the screen next reports settled.
const RECORDER = `(() => {
  window.__rec = { t0: 0, done: 0 };
  document.addEventListener('keydown', () => { window.__rec.t0 = performance.now(); window.__rec.done = 0; }, true);
  const main = document.getElementById('main');
  new MutationObserver(() => {
    if (window.__rec.t0 && !window.__rec.done && main.dataset.consultReady === 'true') window.__rec.done = performance.now();
  }).observe(main, { attributes: true, attributeFilter: ['data-consult-ready'] });
})()`;

async function keyEdit(p, name) {
  const serverFrom = h.responses.length;
  const before = await p.eval('window.__c.stats');
  await p.eval('window.__rec.t0 = 0; window.__rec.done = 0;');
  await p.key(name, name, KEY[name]);
  await p.waitFor('window.__rec.done > 0', `settled after ${name}`, 20000);
  const m = await p.eval(`({ ui: window.__rec.done - window.__rec.t0, doneEpoch: performance.timeOrigin + window.__rec.done, stats: window.__c.stats })`);
  const during = h.responses.slice(serverFrom).filter((r) => r.at <= m.doneEpoch && r.path.startsWith('/api/consult/query') && !r.direct);
  // Foreground waits: questions the screen had to wait for (no cache, or joined/promoted from a prefetch).
  const waits = (m.stats.misses - before.misses) + (m.stats.promoted - before.promoted) + (m.stats.joined - before.joined);
  return { ui: m.ui, waits, server: during.length, bytes: during.reduce((a, r) => a + r.bytes, 0), requests: m.stats.requests - before.requests };
}

async function checkAgainstApi(p, slug, label) {
  const st = await API(p);
  const direct = await api('query', { book: slug, detail: st.detail, facts: st.facts });
  assert.equal(direct.status, 200, label);
  assert.deepEqual(st.result, direct.json.result, `${label}: the screen shows the server's answer for ${J(st.facts)}`);
  return direct.json.result;
}

// Single steps (adjacent values) so each keypress is one edit: returns the value index after each step.
function stepsPairs(at, n) {
  const out = [];
  for (let pair = 0; pair < PAIRS; pair++) {
    const other = at < n - 1 ? at + 1 : at - 1;
    out.push(other, at);
  }
  return out;
}
function stepsSweep(at, n) {
  const out = [];
  let cur = at;
  const walk = (to) => { while (cur !== to) { cur += Math.sign(to - cur); out.push(cur); } };
  walk(0); walk(n - 1); walk(0);
  return out;
}

async function scenario(p, slug, label, plan) {
  const samples = [];
  const bytesFrom = h.responses.length;
  const scriptBefore = await scriptMs(p);
  for (const { field, values, steps } of plan) {
    let at = values.indexOf(String(((await API(p)).facts)[field]));
    assert.ok(at >= 0, `${field} has a value on screen`);
    for (const target of steps(at, values.length)) {
      const name = target > at ? 'ArrowDown' : 'ArrowUp';
      await p.eval(`document.querySelector('[data-testid="edit-${field}"]').focus()`);
      samples.push(await keyEdit(p, name));
      at = target;
      const st = await API(p);
      assert.equal(String(st.facts[field]), values[at], `${label} ${field}: the edit reached the screen`);
      await checkAgainstApi(p, slug, `${label} ${field} ${values[at]}`);
    }
  }
  const scriptAfter = await scriptMs(p);
  const bytes = h.responses.slice(bytesFrom).filter((r) => r.path.startsWith('/api/consult/query') && !r.direct).reduce((a, r) => a + r.bytes, 0);
  return {
    edits: samples.length,
    uiMedianMs: r1(median(samples.map((x) => x.ui))), uiP90Ms: r1(pick(samples.map((x) => x.ui), 0.9)),
    waitedEdits: samples.filter((x) => x.waits > 0).length, waits: samples.reduce((a, x) => a + x.waits, 0),
    serverRepliesBeforeSettle: samples.reduce((a, x) => a + x.server, 0),
    requestsStarted: samples.reduce((a, x) => a + x.requests, 0), bytesTotal: bytes, scriptMs: r1(scriptAfter - scriptBefore),
    // Counted by the server, independent of the page's own counters: every request but the test's direct checks.
    serverRequests: h.responses.slice(bytesFrom).filter((r) => !r.direct).length,
  };
}

for (const slug of BOOKS) for (const mode of ['snapshot', 'live', 'live-next-only', 'live-off']) for (const name of ['pairs', 'sweep']) {
  test(`keyboard ${name} on ${slug} (${mode}): every settled screen equals the direct answer`, { skip }, async (t) => {
    const p = await browser.page();
    await p.s('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await p.s('Performance.enable');
    const query = { snapshot: '', live: '?nosnap', 'live-next-only': '?nosnap&nonbr', 'live-off': '?nosnap&noprefetch' }[mode];
    await p.goto(`${h.url}/consult${query}`);
    await p.waitFor(`document.body.dataset.ready === 'true' && document.getElementById('main').dataset.consultReady === 'true'`, 'ready');
    await p.eval(RECORDER);
    if (slug !== 'airline-refunds') {
      await p.eval(`document.querySelector('[data-testid="book-${slug}"]').click()`);
      await settle(p);
    }
    const steps = [];
    const first = await checkAgainstApi(p, slug, 'cold open');
    steps.push({ step: 'cold', compatible: first.compatible, total: first.total });

    // Up to two answers from the keyboard: the suggested question's first value, then the next suggestion. A book can
    // settle at once, so with no suggestion the first value of the first open field is used instead.
    const firstAnswerButton = `(document.querySelector('[data-next] button') ?? document.querySelector('fieldset[data-field] button'))`;
    for (let i = 0; i < 2; i++) {
      if (!(await p.eval(`!!${firstAnswerButton}`))) break;
      await p.eval(`${firstAnswerButton}.focus()`);
      await p.key('Enter', 'Enter', KEY.Enter);
      await settle(p);
      const r = await checkAgainstApi(p, slug, `answer ${i + 1}`);
      steps.push({ step: `answer ${i + 1}`, compatible: r.compatible, total: r.total });
    }
    const answered = (await API(p)).answers;
    assert.ok(answered.length >= 1, 'at least one answer was given');
    const plan = [];
    for (const [field] of answered.slice(0, name === 'pairs' ? 1 : 2)) {
      const values = await p.eval(`[...document.querySelector('[data-testid="edit-${field}"]').options].map((o) => o.value)`);
      plan.push({ field, values, steps: name === 'pairs' ? stepsPairs : stepsSweep });
    }
    const m = await scenario(p, slug, name, plan);
    t.diagnostic(J({ book: slug, mode, scenario: name, ...m, steps }));
    if (mode === 'snapshot') {
      // The normal route: no request of any kind, no waiting, no bytes while editing; the checks above proved each answer.
      assert.equal(m.requestsStarted, 0, 'the page started no request during the edits');
      assert.equal(m.serverRequests, 0, 'the server saw no request during the edits');
      assert.equal(m.waitedEdits, 0);
      assert.equal(m.bytesTotal, 0);
    }
    assert.deepEqual(p.errors, []);
    await p.close();
  });
}
