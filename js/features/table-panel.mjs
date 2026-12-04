// Tables and repair: the owner-facing workspace for finite decision tables.
//
// Panel interface (see web/FEATURE-MOUNTS.md):
//   import { render } from './features/table-panel.mjs';
//   await render(main);                      // main = the shell's <main id="main"> element
//   await render(main, { finiteBase, storage, now, fresh });   // all options are optional
//
// The panel renders inside `main` and loads the finite engine from the application origin.
// finite/index.mjs computes the outcomes, gaps, candidates, questions and change sets.
import { h, announce } from '../lib/dom.mjs';
import { loadEngine, loadExhibit, EXHIBITS } from './table-engine.mjs';
import { blankWorkspace, workspaceFromExhibit, loadDraft, saveDraft, isBlank, friendly } from './table-core.mjs';
import { defineView } from './table-define.mjs';
import { reviewView } from './table-review.mjs';
import { repairView } from './table-repair.mjs';
import { consultView } from './table-consult.mjs';
import { saveView } from './table-save.mjs';

const TABS = [
  { id: 'define', label: 'Define', title: 'Define the table', view: defineView },
  { id: 'review', label: 'Review', title: 'Review gaps and overlaps', view: reviewView },
  { id: 'repair', label: 'Repair a case', title: 'Repair a case', view: repairView },
  { id: 'ask', label: 'Ask', title: 'Ask the table', view: consultView },
  { id: 'save', label: 'Save and reopen', title: 'Save and reopen', view: saveView },
];

let kept = null; // survives navigation inside the shell, so work is not lost by switching pages

function ensureStyles() {
  if (typeof document === 'undefined' || document.querySelector('link[data-table-panel]')) return;
  document.head.append(h('link', { rel: 'stylesheet', href: new URL('./table-panel.css', import.meta.url).href, 'data-table-panel': '' }));
}

function localStore() {
  try { return window.localStorage; } catch { return null; }
}

function startPanel(ctx) {
  const { ws } = ctx;
  const pending = ctx.ui.pendingStart;
  const begin = (id, label, make) => h('button', {
    type: 'button', class: 'secondary', 'data-testid': `start-${id}`, 'data-focus': `start-${id}`,
    onclick: () => ctx.act(async () => {
      if (!isBlank(ws.table) && pending !== id) {
        ctx.ui.pendingStart = id;
        return `This replaces the table you are working on. Download a policy file first if you want to keep it, then press "${label}" again to continue.`;
      }
      ctx.ui.pendingStart = null;
      const next = await make();
      ctx.replaceWorkspace(next);
      ctx.ui.tab = id === 'blank' ? 'define' : 'review';
      return id === 'blank' ? 'Started a blank table.' : `Loaded the example "${next.title}". Its approvals are exactly as the example records them.`;
    }, { focus: `start-${id}` }),
  }, label);
  return h('section', { class: 'panel', 'aria-labelledby': 'tp-start-h' },
    h('h2', { id: 'tp-start-h' }, 'Start'),
    h('p', { class: 'lede' }, 'Start from a blank form and define your own fields, choices and outcomes, or open an example that comes with the engine. Examples are illustrations, not real policies.'),
    h('div', { class: 'tp-actions' },
      begin('blank', 'Start blank', async () => blankWorkspace(ctx.eng)),
      EXHIBITS.map((e) => begin(e.id, `Example: ${e.label}`, async () => {
        const ex = ctx.opts.loadExhibit ? await ctx.opts.loadExhibit(e.id) : await loadExhibit(ctx.root, e.id);
        const next = workspaceFromExhibit(ctx.eng, ex);
        next.approver = ws.approver;
        return next;
      }))),
    ws.exhibit ? h('p', { class: 'meta' }, `Working from the example "${ws.exhibit}". Rows and cases in it carry no recorded approver unless the example says so. Anything you approve is recorded under the name you type below.`) : null);
}

function header(ctx) {
  const { ws } = ctx;
  const id = 'tp-approver';
  const input = h('input', { id, type: 'text', value: ws.approver, autocomplete: 'name', 'aria-describedby': `${id}-h`, 'data-testid': 'approver' });
  input.addEventListener('input', () => { ws.approver = input.value; saveDraft(ctx.storage, ws); });
  return h('div', {},
    h('h1', { tabindex: -1, id: 'tp-title' }, 'Tables and repair'),
    h('p', { class: 'lede' }, 'Define your own decision table, find gaps and overlaps, and teach it an exception from real cases. Every combination is checked; the engine never samples. Nothing is approved until you press an Approve button under your name.'),
    h('div', { class: 'panel' }, h('div', { class: 'field' },
      h('label', { for: id }, 'Your name (recorded with approvals)'),
      h('span', { class: 'help', id: `${id}-h` }, 'Used when you approve a row, a priority, a protected case or a change. Leave it empty and nothing can be approved.'),
      input)));
}

function tabsNav(ctx) {
  return h('nav', { 'aria-label': 'Steps' }, h('ul', { class: 'tp-tabs' }, TABS.map((t, i) => h('li', {},
    h('button', {
      type: 'button', 'aria-current': ctx.ui.tab === t.id ? 'step' : null, 'data-tab': t.id, 'data-focus': `tab-${t.id}`,
      onclick: () => { ctx.tab(t.id); ctx.rerender(`tab-${t.id}`); },
    }, `${i + 1}. ${t.label}`)))));
}

export async function render(main, opts = {}) {
  ensureStyles();
  main.replaceChildren(h('p', { class: 'meta', role: 'status' }, 'Loading the table engine…'));
  let lib;
  try {
    lib = await loadEngine(opts.finiteBase);
  } catch (e) {
    main.replaceChildren(h('div', { class: 'alert', role: 'alert' }, `The table workspace could not start. ${friendly(e)}`),
      h('p', {}, 'The host must serve finite/ at /core/finite/ and src/audit.mjs at /core/src/audit.mjs (the engine imports ../src/audit.mjs).'));
    return;
  }
  const eng = lib.api;
  const storage = opts.demoShipping ? null : ('storage' in opts ? opts.storage : localStore());
  let state = kept;
  if (opts.demoShipping) {
    const sample = await loadExhibit(lib.root, 'shipping');
    state = { ws: workspaceFromExhibit(eng, sample), ui: { tab: 'repair', d: {}, files: null, choices: {}, msg: null, pendingStart: null } };
  } else if (!kept || opts.fresh) {
    const restored = loadDraft(eng, storage);
    state = kept = { ws: restored ?? blankWorkspace(eng), ui: { tab: 'define', d: {}, files: null, choices: {}, msg: null, pendingStart: null }, restored: Boolean(restored && !isBlank(restored.table)) };
  }
  const { ws, ui } = state;
  if (state.restored) { ui.msg = { kind: 'info', text: 'Restored the unsaved work from this browser. Start blank to discard it.' }; state.restored = false; }

  const ctx = {
    eng, root: lib.root, ws, ui, storage, opts,
    now: opts.now ?? (() => new Date().toISOString()),
    tab(id) { ui.tab = id; ui.msg = null; ui.focusHeading = true; },
    clearDrafts(prefix, suffix = '') { for (const k of Object.keys(ui.d)) if (k.startsWith(prefix) && k.endsWith(suffix)) delete ui.d[k]; },
    replaceWorkspace(next) {
      for (const k of Object.keys(ws)) delete ws[k];
      Object.assign(ws, next);
      ui.d = {}; ui.files = null; ui.choices = {};
    },
    rerender(focus) { paint(focus); },
    async act(fn, { focus } = {}) {
      let spoken;
      try {
        const m = await fn();
        ui.msg = m ? { kind: 'ok', text: m } : null;
        spoken = m;
      } catch (e) {
        ui.msg = { kind: 'err', text: friendly(e) };
        spoken = `Not done. ${ui.msg.text}`;
      }
      saveDraft(storage, ws);
      paint(focus);
      if (spoken) announce(spoken);
    },
  };

  function paint(focus) {
    const scroll = typeof window !== 'undefined' ? window.scrollY : 0;
    const tab = TABS.find((t) => t.id === ui.tab) ?? TABS[0];
    let body;
    try {
      body = tab.view(ctx);
    } catch (e) {
      body = h('div', { class: 'alert', role: 'alert' }, `This page could not be built: ${friendly(e)}`);
    }
    const msg = ui.msg ? h('div', { class: `tp-msg ${ui.msg.kind === 'err' ? 'err' : ui.msg.kind === 'ok' ? 'ok' : ''}`, role: ui.msg.kind === 'err' ? 'alert' : 'status', tabindex: -1, id: 'tp-msg', 'data-testid': 'msg' }, ui.msg.text) : null;
    main.replaceChildren(h('div', { class: 'tp' },
      header(ctx), startPanel(ctx), tabsNav(ctx), msg,
      h('h2', { id: 'tp-tab-h', tabindex: -1 }, tab.title),
      body));
    main.dataset.tableReady = 'true';
    const pick = (k) => k && main.querySelector(`[data-focus="${CSS.escape(k)}"], [data-field="${CSS.escape(k)}"]`);
    let target = null;
    if (ctx.focusNext) { target = pick(ctx.focusNext); ctx.focusNext = null; }
    if (!target && ui.focusHeading) { target = main.querySelector('#tp-tab-h'); ui.focusHeading = false; }
    if (!target) target = pick(focus);
    if (!target && ui.msg) target = main.querySelector('#tp-msg');
    if (target) target.focus({ preventScroll: Boolean(focus) });
    if (typeof window !== 'undefined' && focus) window.scrollTo(0, scroll);
  }

  paint();
  return ctx;
}

export const __testing = { reset() { kept = null; } };
