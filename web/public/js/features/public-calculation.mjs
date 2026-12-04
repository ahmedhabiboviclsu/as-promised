// Public calculator panel for /calculations. Mounted by the shell for #/calculations#consultation/...; any other
// fragment shows the native calculation desk, so the native page is never hidden. See public-calculation/README.md.
//
//   export async function render(main)                 shell contract
//   export async function mount(main, options)         -> { ready, ctx, destroy() }
//
// This file is the only one loaded on boot (plus the runtime loader and the sub-navigation). Each section lives in its
// own file and is imported the first time it is opened; the typed runtime comes from /api/public-calculation/m/ and
// is announced with modulepreload as soon as the example list arrives. Nothing here touches another route: the
// stylesheet link and the preload links belong to the mount and destroy() removes them. The panel adds no window or
// document listeners.
import { shareUrl } from '../lib/app-path.mjs';
import { h, announce } from '../lib/dom.mjs';
import { createRuntime } from './public-calculation-runtime.mjs';
import { renderSubnav, SUBNAV } from './public-calculation-subnav.mjs';

export const MOUNT_CONTRACT = Object.freeze({
  render: 'async render(main)',
  mount: 'async mount(main, { fetch?, location?, history?, storage?, runtime?, loadNative? }) -> { ready, ctx, destroy() }',
  route: '#/calculations#consultation/<example>/<section>[/<code>] and #/calculations#consultation/tools/<tool>[/<example>/<section>]',
  api: '/api/public-calculation/ (web/features/public-calculation-api.mjs)',
});

const SECTION_FILES = {
  consult: './public-calculation-consult.mjs',
  review: './public-calculation-review.mjs',
  author: './public-calculation-author.mjs',
  probe: './public-calculation-probe.mjs',
  share: './public-calculation-share.mjs',
  desk: './public-calculation-desk.mjs',
};
const GROUP = { consult: 'consult', review: 'review', author: 'author', probe: 'probe', share: 'share', desk: null };
const DRAFT_KEY = 'loom.publicCalculation.draft/1';
const TITLES = { consult: 'Consult a case', review: 'Review an amendment', author: 'Author and import', probe: 'Probe and counterexamples', share: 'Share and export', desk: 'Native desk and forms' };

function ensureStyles() {
  let link = document.getElementById('pcalc-css');
  if (!link) {
    link = h('link', { id: 'pcalc-css', rel: 'stylesheet', href: new URL('./public-calculation.css', import.meta.url).href });
    document.head.append(link);
  }
  return link;
}

const safeStorage = () => { try { return globalThis.localStorage ?? null; } catch { return null; } };

export async function mount(main, options = {}) {
  const loc = options.location ?? globalThis.location;
  const hist = options.history ?? globalThis.history;
  const storage = 'storage' in options ? options.storage : safeStorage();
  const rt = options.runtime ?? createRuntime({ fetchImpl: options.fetch });
  ensureStyles();
  const t0 = performance.now();
  const timing = { start: t0, examples: null, ready: null };

  let dead = false;
  let token = 0;
  let section = null; // { id, instance }

  const status = h('div', { 'aria-live': 'polite', class: 'pcalc-status', 'data-testid': 'pc-status' });
  const nav = h('div', { 'data-testid': 'pc-nav' });
  const host = h('div', { 'data-testid': 'pc-host' });
  const heading = h('h1', { tabindex: -1 }, 'Public calculations');
  const root = h('div', { class: 'pcalc', 'data-testid': 'public-calculation' }, heading, nav, status, host);
  main.replaceChildren(root);
  main.dataset.publicCalculation = 'loading';

  const say = (kind, text) => {
    status.replaceChildren(text ? h('div', { class: kind === 'alert' ? 'alert' : 'notice', role: kind === 'alert' ? 'alert' : 'status' }, text) : '');
    if (text) { try { announce(text); } catch { /* no live region on this page */ } }
  };

  // ---- shared state ------------------------------------------------------------------------------------------------
  const ctx = {
    h, rt, say, storage,
    /** replaceChildren that skips null, undefined and false (replaceChildren would write them as text). */
    put: (el, ...kids) => el.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false)),
    state: { route: null, subject: null, facts: {}, goal: null, origin: null, draft: null, programs: new Map(), lib: {} },
    modules: new Map(),
  };

  // draft: the working policy of the author view. { policy, base } (base = what it amends, or null)
  try {
    const saved = storage?.getItem(DRAFT_KEY);
    if (saved) {
      const d = JSON.parse(saved);
      // the named cases (profile) and the rates result a draft kept come back with it, when they are well formed
      const profile = d?.profile && typeof d.profile === 'object' && Array.isArray(d.profile.cases) ? d.profile : null;
      const rates = profile && d.rates && typeof d.rates === 'object' && typeof d.rates.title === 'string' ? d.rates : null;
      if (d?.policy) ctx.state.draft = { policy: d.policy, base: d.base ?? null, ...(profile ? { profile } : {}), ...(profile && rates ? { rates } : {}) };
    }
  } catch { /* an unreadable saved draft is ignored */ }
  ctx.setDraft = (draft) => {
    ctx.state.draft = draft;
    ctx.state.programs.delete('draft/current');
    try { if (draft) storage?.setItem(DRAFT_KEY, JSON.stringify(draft)); else storage?.removeItem(DRAFT_KEY); } catch { /* storage full or disabled */ }
  };

  /** The named cases the working policy keeps, when ase is the base they were written for (an edit of the policy keeps them). */
  ctx.keepProfile = (base) => {
    const d = ctx.state.draft;
    return d?.profile && base && d.base && JSON.stringify(d.base) === JSON.stringify(base) ? { profile: d.profile } : {};
  };

  ctx.lib = async (path, group) => rt.lib(path, group);
  // The typed runtime and helpers, imported once by the section that needs them.
  ctx.helpers = async (...names) => Promise.all(names.map((n) => rt.lib(`public-calculation/${n}.mjs`)));
  ctx.typed = async (name) => rt.lib(`typed/${name}.mjs`);

  /** Resolves a subject { example, section } to { policy, fingerprint, program, title, key }. Throws with a message for the person. */
  ctx.useSubject = async (subject) => {
    const edition = subject.edition === 'native' ? 'native' : 'archived';
    const key = `${edition === 'native' ? 'native/' : ''}${subject.example}/${subject.section}`;
    if (ctx.state.programs.has(key)) return ctx.state.programs.get(key);
    const [info, explore] = await Promise.all([ctx.helpers('policy-info').then(([m]) => m), ctx.typed('public-explore-prepare')]);
    let policy, title, description = '', primaryGoal = null;
    if (subject.example === 'draft') {
      if (!ctx.state.draft) throw new Error('There is no working policy yet. Author or import one first.');
      policy = ctx.state.draft.policy;
      title = `Working policy ${policy.name ?? ''}`.trim();
    } else {
      const ex = await rt.example(subject.example, edition);
      policy = ex.policies?.[subject.section];
      if (!policy) throw new Error(`${ex.title} has no "${subject.section}" version.`);
      title = `${ex.title} (${subject.section}${edition === 'native' ? ', native exhibit' : ''})`;
      description = ex.description;
      primaryGoal = ex.primaryGoal ?? null;
    }
    const entry = { key, subject: { ...subject, edition: subject.example === 'draft' ? undefined : edition }, edition, policy, title, description, primaryGoal, fingerprint: info.fingerprintOf(policy), program: explore.prepareExploreTyped(policy) };
    ctx.state.programs.set(key, entry);
    return entry;
  };

  /** The case code of a subject's edition: archived policies use the shared reference codec, the native exhibit its own.
   *  Each codec is imported (and its closure announced) only when a code is opened or made, never for a bare chooser. */
  ctx.codec = async (subject) => {
    if (subject.edition === 'native') {
      const c = await rt.lib('public-calculation/case-code.mjs', 'native');
      const context = `${subject.example}/${subject.section}`;
      return { edition: 'native', encode: (policy, c2) => c.encodeCase(policy, c2, context), tryDecode: (policy, code) => c.tryDecodeCase(policy, code, context) };
    }
    const c = await rt.lib('public-calculation/reference-code.mjs', 'codec');
    return { edition: 'archived', encode: (policy, c2) => c.encodeCase(policy, c2), tryDecode: (policy, code) => c.tryDecodeCase(policy, code) };
  };

  ctx.resetCase = (facts = {}, goal = null, origin = null) => { ctx.state.facts = facts; ctx.state.goal = goal; ctx.state.origin = origin; };

  // ---- navigation --------------------------------------------------------------------------------------------------
  const hashFor = (route) => ctx.state.routes.hashFor(route);
  const currentSectionId = (route) => (route?.kind === 'tool' ? route.tool : 'consult');

  function paintNav(id) {
    const subj = ctx.state.subject;
    nav.replaceChildren(renderSubnav(h, {
      current: id, subject: subj,
      onNavigate: (to) => {
        const subject = ctx.state.subject ?? ctx.state.routes.DEFAULT_SUBJECT;
        ctx.go(to === 'consult' ? { kind: 'consult', ...subject, code: null }
          : to === 'desk' ? { kind: 'tool', tool: 'desk', example: null, section: null }
            : { kind: 'tool', tool: to, example: subject.example, section: subject.section, edition: subject.edition });
      },
    }));
  }

  async function openSection(route) {
    const mine = ++token;
    const id = currentSectionId(route);
    ctx.state.route = route;
    if (route.example) ctx.state.subject = { example: route.example, section: route.section, edition: route.edition ?? 'archived' };
    paintNav(id);
    try { section?.instance?.destroy?.(); } catch { /* a section that cannot clean up is replaced anyway */ }
    section = null;
    host.replaceChildren(h('p', { class: 'meta', 'data-testid': 'pc-loading' }, 'Loading...'));
    host.dataset.view = id;
    root.dataset.view = id;
    delete main.dataset.pcReady;
    if (id === 'desk') heading.remove(); else if (!heading.isConnected) root.prepend(heading);
    try {
      const mod = ctx.modules.get(id) ?? await import(SECTION_FILES[id]);
      ctx.modules.set(id, mod);
      if (mine !== token || dead) return;
      const fresh = h('div', { class: 'pcalc-section', 'data-testid': `pc-${id}` });
      const instance = await mod.mount(ctx, fresh, route);
      if (mine !== token || dead) { instance?.destroy?.(); return; }
      host.replaceChildren(fresh);
      section = { id, instance };
      main.dataset.publicCalculation = id;
      main.dataset.pcReady = 'true';
      document.title = `${TITLES[id]} \u00b7 As Promised`;
    } catch (e) {
      if (mine !== token || dead) return;
      host.replaceChildren(h('div', { class: 'alert', role: 'alert', 'data-testid': 'pc-error' }, `This section could not be shown: ${e.message}`));
      main.dataset.pcReady = 'true';
    }
  }

  /** Moves to another section or subject without remounting the panel. */
  ctx.go = async (route, { replace = false } = {}) => {
    const hash = hashFor(route);
    try { replace ? hist.replaceState(hist.state, '', hash) : hist.pushState(hist.state, '', hash); } catch { /* a sandboxed history */ }
    await openSection(route);
    heading.focus?.();
    return route;
  };
  ctx.url = (route) => hashFor(route);
  ctx.absoluteUrl = (route) => shareUrl(`/calculations#${ctx.state.routes.formatFragment(route)}`, loc.origin);
  ctx.replaceUrl = (route) => {
    const hash = hashFor(route);
    const keepGuide = loc.hash.startsWith('#/calculations?demo=share#') && route.kind === 'consult';
    try { hist.replaceState(hist.state, '', keepGuide ? hash.replace('#/calculations#', '#/calculations?demo=share#') : hash); } catch { /* ignore */ }
  };

  // ---- boot --------------------------------------------------------------------------------------------------------
  async function boot() {
    let routes;
    try {
      const [ex, r] = await Promise.all([rt.examples(), rt.lib('public-calculation/routes.mjs')]);
      timing.examples = performance.now() - t0;
      routes = r;
      ctx.state.routes = r;
      ctx.state.examples = ex.examples;
      rt.preload(ex.closures?.consult ?? []);
    } catch (e) {
      host.replaceChildren(h('div', { class: 'alert', role: 'alert' }, `The public calculator could not start: ${e.message}`));
      main.dataset.publicCalculation = 'error';
      main.dataset.pcReady = 'true';
      return;
    }
    const raw = String(loc.hash ?? '');
    // The bare page opens the same view as consultation/; any other foreign fragment shows the native desk.
    const route = routes.parseHash(raw) ?? (routes.isBareHash(raw) ? routes.parseFragment('consultation/') : { kind: 'tool', tool: 'desk', example: null, section: null, edition: 'archived', fallback: true });
    // The bare page keeps its address; consultation/ is rewritten to the subject it opened.
    if (route.kind === 'consult' && route.home && !routes.isBareHash(raw)) ctx.replaceUrl(route);
    await openSection(route);
    timing.ready = performance.now() - t0;
    ctx.timing = timing;
    main.dataset.pcBoot = String(Math.round(timing.ready));
  }

  // Back and forward: the shell listens to hashchange and mounts this panel again from the address bar, so nothing
  // here has to follow the history. (A panel-level popstate listener would only race the shell's remount.)

  const ready = boot();
  const api = {
    ready, ctx,
    getState: () => ctx.state,
    destroy() {
      dead = true;
      token++;
      try { section?.instance?.destroy?.(); } catch { /* ignore */ }
      rt.dispose?.();
      delete main.dataset.publicCalculation;
      delete main.dataset.pcReady;
      document.getElementById('pcalc-css')?.remove();
    },
  };
  await ready;
  return api;
}

export async function render(main) {
  return mount(main);
}

export { SUBNAV };
