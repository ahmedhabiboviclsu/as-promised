// Disruption-reimbursement desk: edit a receipt and two schedules, read the four cited public ledger lines,
// compare versions, and share one review as a verified link or file.
//
//   import { render } from './features/expense-panel.mjs';
//   await render(main);                              // main = the shell's <main id="main">
//   await render(main, { coreBase, location, clipboard });   // all options optional
//
// All money rules come from the pure library at `${coreBase}src/index.mjs` (default /core/expenses/). The panel only
// edits drafts, calls the library and displays what it returns.
//
// The page shows the public four-line ledger (expenses/src/public-ledger.mjs). The native eight-clause ledger is
// kept in its own section, "Native diagnostics". Links: `#/expenses?review=exp1...` (review link, unchanged) and
// `#loom-case/v1/expense/<payload>/<digest>` (public link, expense-public-link.mjs). A `#loom-case/v1/<package>` link
// is handed to the case checker, replay-compat.mjs.
//
// Update model: the result area has four slots. The schedule slot depends on the two schedules only, so it is rebuilt
// and morphed in place (lib/morph.mjs) when the validated schedules change. The portfolio slot depends on the same
// schedules but is a fixed view: a schedule change rewrites its headline, statistics and the changed rows that differ.
// The receipt slots have a fixed shape (four public lines, eight native lines): an edit writes the cells that differ and replaces no node,
// so focus, an opened receipts list and form fields stay as the user left them.
import { appPath, shareUrl } from '../lib/app-path.mjs';
import { h, announce, download } from '../lib/dom.mjs';
import { morph } from '../lib/morph.mjs';
import { loadCore, createPricer, DEFAULT_CORE_BASE } from './expense-engine.mjs';
import {
  receiptDraft, scheduleDraft, receiptFromDraft, scheduleFromDraft, receiptForm, scheduleForm, readFileText,
} from './expense-forms.mjs';
import {
  createReceiptView, createNativeReceiptView, createPortfolioView, scheduleChildren, nativeHeadChildren, nativePortfolioChildren,
} from './expense-views.mjs';
import { findPublicLink, isPublicLink, isPackageLink, buildPublicLink, verifyPublicLink } from './expense-public-link.mjs';

let kept = null; // drafts survive navigation inside the shell

function ensureStyles() {
  if (typeof document === 'undefined' || document.querySelector('link[data-expense-panel]')) return;
  document.head.append(h('link', { rel: 'stylesheet', href: new URL('./expense-panel.css', import.meta.url).href, 'data-expense-panel': '' }));
}

const errorText = (e) => (e?.detail?.issues ? `${e.message}` : e?.message ?? String(e));

function shareSection(core, st, ctx, refresh) {
  const out = h('div', { 'aria-live': 'polite', 'data-testid': 'share-out' });
  const linkField = h('input', { type: 'text', readonly: true, 'aria-label': 'Review link', 'data-testid': 'share-link', class: 'ex-link' });
  const openText = h('textarea', { rows: 3, 'aria-label': 'Paste a review link', 'data-testid': 'open-text', spellcheck: 'false', class: 'ex-json' });
  const fileIn = h('input', { type: 'file', accept: '.json,application/json', 'data-testid': 'open-file', 'aria-label': 'Open a review file' });
  const say = (kind, msg) => { out.replaceChildren(h('p', { class: kind === 'bad' ? 'alert' : 'ex-ok', role: kind === 'bad' ? 'alert' : null, 'data-testid': `share-${kind}` }, msg)); announce(msg); };

  const current = () => {
    if (!st.current) throw Object.assign(new Error('Fix the problems above first.'), { code: 'LOCAL' });
    return st.current;
  };
  const guard = (fn) => { try { return fn(); } catch (e) { if (e.code === 'LOCAL' || core.isExpenseError(e)) { say('bad', errorText(e)); return null; } throw e; } };

  // The link field shows one link at a time. st.incoming is the public link on screen (its text, digest and the state it
  // covers, `key`). Nothing changes it until the state changes.
  const keyOf = (cur) => core.canonicalJson({ receipt: cur.receipt, base: cur.base, proposed: cur.proposed });
  const showLink = (url, label) => { linkField.value = url; linkField.hidden = false; linkField.setAttribute('aria-label', label); };
  const withdraw = () => { st.incoming = null; linkField.value = ''; linkField.hidden = true; };
  // Runs after every refresh. An unchanged state keeps the incoming link, text and digest. A real edit issues a new public
  // link from the edited state. An edit that cannot be issued (invalid, or a base that is not a released schedule) withdraws it.
  function syncIncoming() {
    if (!st.incoming) return;
    if (!st.current) { withdraw(); return; }
    const key = keyOf(st.current);
    if (key === st.incoming.key) return;
    try {
      const r = buildPublicLink(core, st.current, { origin: ctx.location.origin, path: appPath('/expenses') });
      st.incoming = { url: r.url, digest: r.digest, key };
      showLink(r.url, 'Public link');
      say('ok', `The edit is a new public link: ${core.formatCents(r.compare.before.payableCents)} → ${core.formatCents(r.compare.after.payableCents)} against released ${r.baseline.version}. Digest ${r.digest.slice(0, 12)}. It holds the receipt and the proposed schedule, nothing else.`);
    } catch (e) {
      if (!core.isExpenseError(e)) throw e;
      withdraw();
      say('bad', `The public link is withdrawn: ${errorText(e)} A review link still works.`);
    }
  }

  const make = h('button', { type: 'button', 'data-testid': 'make-link', onclick: () => guard(() => {
    const r = core.reviewLink(current());
    const loc = ctx.location;
    const url = `${loc.origin}${loc.pathname}${core.reviewFragment(r.link)}`;
    showLink(url, 'Review link');
    say('ok', `Review link ready for this receipt. Fingerprint ${r.fingerprint.slice(0, 12)}. It holds the receipt and both schedules, nothing else.`);
  }) }, 'Create review link');
  const makePublic = h('button', { type: 'button', class: 'secondary', 'data-testid': 'make-public-link', onclick: () => guard(() => {
    // Before any change, the link that arrived is still the answer: the same text and digest, whatever field order it was written in.
    if (st.incoming && st.incoming.key === keyOf(current())) {
      showLink(st.incoming.url, 'Public link');
      say('ok', `Public link ready: the link that arrived, unchanged. Digest ${st.incoming.digest.slice(0, 12)}. It holds the receipt and the proposed schedule, nothing else.`);
      return;
    }
    const r = buildPublicLink(core, current(), { origin: ctx.location.origin, path: appPath('/expenses') });
    st.incoming = { url: r.url, digest: r.digest, key: keyOf(st.current) };
    showLink(r.url, 'Public link');
    say('ok', `Public link ready: ${core.formatCents(r.compare.before.payableCents)} → ${core.formatCents(r.compare.after.payableCents)} against released ${r.baseline.version}. Digest ${r.digest.slice(0, 12)}. It holds the receipt and the proposed schedule, nothing else.`);
  }) }, 'Create public link');
  const copy = h('button', { type: 'button', class: 'secondary', 'data-testid': 'copy-link', onclick: async () => {
    if (!linkField.value) return say('bad', 'Create a link first.');
    try { await ctx.clipboard.writeText(linkField.value); say('ok', 'Link copied.'); } catch { linkField.select(); say('bad', 'The browser blocked copying. The link is selected; copy it by hand, or download the review file instead.'); }
  } }, 'Copy link');
  const file = h('button', { type: 'button', class: 'secondary', 'data-testid': 'download-review', onclick: () => guard(() => {
    const r = core.reviewFile(current());
    download(`expense-review-${r.fingerprint.slice(0, 12)}.json`, r.text, 'application/json');
    say('ok', `Review file downloaded. Fingerprint ${r.fingerprint.slice(0, 12)}.`);
  }) }, 'Download review file');

  // A public link is verified from scratch. Nothing is loaded into the page unless every check passes.
  function openPublic(text) {
    const v = verifyPublicLink(core, text);
    if (!v.ok) {
      const why = v.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`).join(' ');
      say('bad', `This public link was refused (${v.refused.join(', ')}). ${why}`);
      return null;
    }
    const proposed = core.validateSchedule(v.payload.schedule);
    const receipt = core.validateReceipt(v.payload.expense);
    withdraw();
    st.held = false;
    st.base = scheduleDraft(v.baseline);
    st.proposed = scheduleDraft(proposed);
    st.receipt = receiptDraft(receipt);
    refresh({ rebuildForms: true });
    // The incoming text is kept as received: a pasted http(s) URL as it was, otherwise the origin with the link's fragment.
    const pasted = String(text).trim();
    const url = /^https?:\/\//.test(pasted) ? pasted : shareUrl(`/expenses#${findPublicLink(pasted)}`, ctx.location.origin);
    st.incoming = { url, digest: v.digest, key: keyOf(st.current) };
    showLink(url, 'Public link');
    say('ok', `Verified public link. The digest ${v.digest.slice(0, 12)} matches the recomputed four-line comparison against released ${v.baseline.version}: ${core.formatCents(v.compare.before.payableCents)} → ${core.formatCents(v.compare.after.payableCents)}.`);
    return v;
  }

  const open = (input) => guard(() => {
    if (isPublicLink(input)) return openPublic(input);
    const r = core.openReview(input);
    withdraw();
    st.held = false;
    st.base = scheduleDraft(r.review.base);
    st.proposed = scheduleDraft(r.review.proposed);
    st.receipt = receiptDraft(r.review.receipt);
    refresh({ rebuildForms: true });
    say('ok', `Verified replay. The fingerprint ${r.fingerprint.slice(0, 12)} matches and replaying the receipt gives the recorded result: ${core.formatCents(r.replay.base.payableCents)} → ${core.formatCents(r.replay.proposed.payableCents)}.`);
    return r;
  });
  const openBtn = h('button', { type: 'button', 'data-testid': 'open-link', onclick: () => open(openText.value) }, 'Open and verify');
  fileIn.addEventListener('change', async () => {
    const f = fileIn.files?.[0];
    if (!f) return;
    try { open(await readFileText(f)); } catch (e) { if (core.isExpenseError(e) || /larger than/.test(e.message)) say('bad', e.message); else throw e; }
    fileIn.value = '';
  });

  return {
    open,
    sync: syncIncoming,
    node: h('section', { class: 'panel', 'aria-labelledby': 'ex-share-h' },
      h('h2', { id: 'ex-share-h' }, 'Share one review'),
      h('p', { class: 'help' }, 'A link holds this one receipt and the schedules in the page address after the #, so nothing is sent to a server. A review link carries both schedules. A public link carries the receipt and the proposed schedule against a released baseline, in the form #loom-case/v1/expense/…. Opening either checks its fingerprint or digest and replays the receipt before showing anything. The fingerprint detects changes; it does not prove who made the review.'),
      h('div', { class: 'ex-actions' }, make, makePublic, copy, file), linkField,
      h('div', { class: 'field' }, h('label', { for: 'ex-open' }, 'Open a review: paste a link, or choose a review file'), openText),
      h('div', { class: 'ex-actions' }, openBtn, fileIn), out),
  };
}

function scheduleCard(core, side, title, st, refresh) {
  const holder = h('div', {});
  const msg = h('p', { class: 'help', role: 'status' });
  const paint = () => holder.replaceChildren(scheduleForm(side, st[side], refresh));
  const fileIn = h('input', { type: 'file', accept: '.json,application/json', 'aria-label': `Import ${title.toLowerCase()} schedule file`, 'data-testid': `${side}-import` });
  fileIn.addEventListener('change', async () => {
    const f = fileIn.files?.[0];
    if (!f) return;
    try {
      const doc = JSON.parse(await readFileText(f));
      st[side] = scheduleDraft(core.validateSchedule(doc));
      paint(); refresh();
      msg.textContent = `Imported ${st[side].version}.`;
    } catch (e) {
      msg.textContent = e instanceof SyntaxError ? 'That file is not valid JSON.' : (core.isExpenseError(e) || /larger than/.test(e.message)) ? errorText(e) : String(e.message);
    }
    fileIn.value = '';
  });
  const dl = h('button', { type: 'button', class: 'secondary', 'data-testid': `${side}-download`, onclick: () => {
    try {
      const s = core.validateSchedule(scheduleFromDraft(st[side]));
      download(`${s.version}.schedule.json`, `${JSON.stringify(s, null, 2)}\n`, 'application/json');
      msg.textContent = `Downloaded ${s.version}.schedule.json.`;
    } catch (e) { if (!core.isExpenseError(e)) throw e; msg.textContent = `Fix the schedule first. ${errorText(e)}`; }
  } }, 'Download JSON');
  const reset = h('button', { type: 'button', class: 'secondary', 'data-testid': `${side}-reset`, onclick: () => {
    st[side] = scheduleDraft(side === 'base' ? core.BASE_SCHEDULE : core.REVISED_SCHEDULE);
    paint(); refresh(); msg.textContent = `Reset to bundled ${st[side].version}.`;
  } }, `Reset to ${side === 'base' ? 'WL-2026.1' : 'WL-2026.2'}`);
  paint();
  return {
    repaint: paint,
    node: h('section', { class: 'panel ex-card', 'aria-labelledby': `ex-${side}-h`, 'data-testid': `${side}-card` },
      h('h2', { id: `ex-${side}-h` }, title), holder,
      h('div', { class: 'ex-actions' }, dl, reset), h('div', { class: 'field' }, h('label', {}, 'Import a schedule file', fileIn)), msg),
  };
}

export async function render(main, opts = {}) {
  ensureStyles();
  const ctx = {
    location: opts.location ?? window.location,
    clipboard: opts.clipboard ?? navigator.clipboard,
  };
  // A case package on this page is the case checker's job, not the desk's.
  if (isPackageLink(ctx.location.hash)) {
    const { render: renderCase } = await import('./replay-compat.mjs');
    return renderCase(main, opts);
  }
  let core;
  try { core = await loadCore(opts.coreBase ?? DEFAULT_CORE_BASE); } catch (e) {
    main.replaceChildren(h('div', {}, h('h1', { tabindex: -1 }, 'Disruption reimbursement desk'),
      h('div', { class: 'alert', role: 'alert' }, `The expense library could not be loaded from ${opts.coreBase ?? DEFAULT_CORE_BASE}src/index.mjs (${e.message}). The server needs to serve the expenses/ folder at /core/expenses/.`)));
    return { ok: false };
  }
  const st = (opts.fresh || !kept) ? (kept = {
    receipt: receiptDraft(core.SAMPLE_RECEIPT), base: scheduleDraft(core.BASE_SCHEDULE), proposed: scheduleDraft(core.REVISED_SCHEDULE), current: null,
  }) : kept;
  // A public link in the address is verified before any amount is drawn. Until one verifies, the results stay hidden.
  st.held = findPublicLink(ctx.location.hash) !== null;
  st.incoming = null;

  const pricer = createPricer(core);
  const problems = h('div', { 'data-testid': 'problems', 'aria-live': 'polite' });
  const results = h('div', { 'data-testid': 'results' });
  const receiptHolder = h('div', {});
  // The four slots of the result area. Their nodes live as long as the page; only their children change.
  const slots = {
    schedule: h('section', { class: 'panel', 'aria-labelledby': 'ex-sch-h' }),
    receipt: h('section', { class: 'panel', 'aria-labelledby': 'ex-one-h', 'data-testid': 'one' }),
    portfolio: h('section', { class: 'panel', 'aria-labelledby': 'ex-pf-h', 'data-testid': 'portfolio' }),
    native: h('section', { class: 'panel ex-native', 'aria-labelledby': 'ex-native-h', 'data-testid': 'native-diagnostics' }),
  };
  const receiptView = createReceiptView(core);
  const nativeView = createNativeReceiptView(core);
  const portfolioView = createPortfolioView(core);
  const nativeOne = h('div', { 'data-testid': 'native-receipt' }, nativeView.nodes);
  const nativePf = h('div', { 'data-testid': 'native-portfolio' });
  slots.receipt.append(...receiptView.nodes);
  slots.portfolio.append(...portfolioView.nodes);
  slots.native.append(...nativeHeadChildren(), nativeOne, nativePf);
  const order = [slots.schedule, slots.receipt, slots.portfolio, slots.native];
  const shown = { problems: null, schedules: null }; // what the page shows now: the problem text and the schedule key
  let baseCard; let propCard; let share;

  function attempt(list, label, fn) {
    try { return fn(); } catch (e) { if (!core.isExpenseError(e)) throw e; list.push(`${label}: ${errorText(e)}`); return null; }
  }

  function refresh(o = {}) {
    if (o.rebuildForms) {
      receiptHolder.replaceChildren(receiptForm(st.receipt, refresh));
      baseCard.repaint(); propCard.repaint();
    }
    st.current = null;
    const list = [];
    const receipt = attempt(list, 'Receipt', () => core.validateReceipt(receiptFromDraft(st.receipt)));
    const base = attempt(list, 'Base schedule', () => core.validateSchedule(scheduleFromDraft(st.base)));
    const proposed = attempt(list, 'Proposed schedule', () => core.validateSchedule(scheduleFromDraft(st.proposed)));
    let sched = null;
    let model = null;
    let versionBlocked = false;
    if (!list.length) {
      sched = attempt(list, 'Versions', () => pricer.schedules(base, proposed));
      versionBlocked = !sched;
      if (sched) model = pricer.receipt(sched, receipt);
    }

    // Problem messages are rewritten only when their text changes, so a live region does not repeat itself.
    const problemKey = `${versionBlocked ? 'blocked|' : ''}${list.join('\n')}`;
    if (problemKey !== shown.problems) {
      shown.problems = problemKey;
      problems.replaceChildren(...list.map((p) => h('p', { class: 'alert', role: 'alert' }, p)),
        versionBlocked ? h('p', { class: 'help' }, 'Comparison is paused until the proposed schedule has its own version label.') : null);
    }
    if (!model) {
      if (results.childElementCount) results.replaceChildren();
      share?.sync();
      return;
    }

    st.current = { receipt: model.receipt, base: sched.base, proposed: sched.proposed };
    if (st.held) {
      if (results.childElementCount) results.replaceChildren();
      share?.sync();
      return;
    }
    if (results.childElementCount !== order.length) results.replaceChildren(...order);
    // Depends on the receipt: the cells that differ are rewritten on every edit.
    receiptView.update(model);
    nativeView.update(model);
    // Depends on the schedules only: rebuilt when the pricing schedule changes, left alone otherwise.
    if (shown.schedules !== sched.key) {
      shown.schedules = sched.key;
      const pf = pricer.portfolio(sched);
      morph(slots.schedule, scheduleChildren(sched.head));
      portfolioView.update(pf.public);
      morph(nativePf, nativePortfolioChildren(pf.native));
    }
    share?.sync();
    announce('Results updated.');
  }

  receiptHolder.append(receiptForm(st.receipt, refresh));
  baseCard = scheduleCard(core, 'base', 'Base schedule', st, refresh);
  propCard = scheduleCard(core, 'proposed', 'Proposed schedule', st, refresh);
  share = shareSection(core, st, ctx, refresh);

  main.replaceChildren(h('div', { class: 'ex' },
    h('h1', { tabindex: -1, id: 'ex-title' }, 'Disruption reimbursement desk'),
    h('p', { class: 'lede' }, 'Meals and lodging are reimbursed for delays and cancellations only. The amount is the claim at the schedule rate (half a cent rounds up), then the cap, then minus vouchers already received, never below zero. Edit anything below; everything stays in this page.'),
    h('section', { class: 'panel', 'aria-labelledby': 'ex-receipt-h' }, h('h2', { id: 'ex-receipt-h' }, 'Receipt'), receiptHolder),
    h('div', { class: 'ex-two' }, baseCard.node, propCard.node),
    problems, results, share.node));
  refresh();

  const hash = ctx.location.hash;
  const publicLink = findPublicLink(hash);
  if (publicLink) share.open(publicLink);
  else {
    const link = new URLSearchParams(hash.split('?')[1] ?? '').get('review');
    if (link) share.open(link);
  }
  return { ok: true, stats: pricer.stats };
}
