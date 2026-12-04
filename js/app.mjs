// Shell: navigation, routing, focus and mounting. Panels are loaded with dynamic
// import() when their route opens, so a missing or broken panel never stops
// the others. The mount convention is in web/FEATURE-MOUNTS.md.
//
// Hash rules (see routes.mjs): "#/path?query#fragment" is a route and its query and fragment are
// state for the panel. "#main" or any other hash without a leading slash is an in-page target: the
// current page stays and focus moves to that element. It is never "Page not found".
import { appPath, appRoot, hosted } from './lib/app-path.mjs';
import { h, announce } from './lib/dom.mjs';
import { demoFor, mountDemo } from './lib/demo-guide.mjs';
import { ROUTES, ALIASES, parseRoute, canonicalHash, panelModules } from './routes.mjs';
import { installFinder, finderButton, currentFinder } from './features/guided-finder.mjs';
import { allDestinations, isGuidedDeskHash } from './features/guided-nav.mjs';

export { ROUTES, ALIASES, parseRoute };

const main = document.getElementById('main');
const nav = document.getElementById('nav');
let caps = { areas: [] };
let token = 0;
let first = true;
let current = null; // the route object shown now
let disposer = null; // destroys the panel on screen before another one mounts

// A pasted path such as /tables?x=1#frag becomes the hash route; query and fragment are kept.
const pathWithinApp = location.pathname.slice(appRoot.length);
const pagePath = hosted ? pathWithinApp.replace(/(?:^|\/)index\.html$/, '').replace(/\/$/, '') : pathWithinApp;
if (pagePath) {
  history.replaceState(null, '', `${appRoot}#/${pagePath}${location.search}${location.hash}`);
}

// Ctrl/Cmd+K is installed here, before the first navigation, so it works on every route from the first
// paint. Escape closes it and returns focus to where it was (or to main). Panels that install their own
// finder replace this one; the header button always reaches whichever is current.
const finderOptions = { getDestinations: () => allDestinations({ onGuidedPage: isGuidedDeskHash(location.hash) }) };
installFinder(finderOptions);
if (!document.getElementById('guided-styles')) {
  document.head.append(h('link', { id: 'guided-styles', rel: 'stylesheet', href: appPath('/js/features/guided-panel.css') }));
}
document.getElementById('finder-slot')?.replaceChildren(finderButton({ open: (from) => (currentFinder() ?? installFinder(finderOptions)).open(from) }));

function paintNav(active) {
  nav.replaceChildren(...ROUTES.filter((r) => r.nav !== false).map((r) => {
    const a = caps.areas.find((x) => x.id === r.area);
    const missing = a && !a.panel;
    const here = active && (r === active || r.path === active.parent);
    return h('li', {}, h('a', { href: `#${r.path}`, 'aria-current': here ? 'page' : null },
      r.title, missing ? h('span', { class: 'tag' }, ' (not delivered yet)') : null));
  }));
}
paintNav(null); // links exist before the first capabilities answer, so the finder and keyboard users have them at once

function showMessage(title, ...body) {
  main.replaceChildren(h('div', {}, h('h1', { tabindex: -1 }, title), ...body));
}

const linkBack = () => h('p', {}, h('a', { href: '#/promises' }, 'Go to Promise check'));

function focusTarget(el, opts) {
  if (!el) return false;
  if (!el.hasAttribute('tabindex') && !el.matches('a[href], button, input, select, textarea, summary')) el.setAttribute('tabindex', '-1');
  el.focus(opts);
  return true;
}

/** Move focus to an in-page target without changing the route. "main" is always available. */
function focusAnchor(id) {
  let key = id;
  try { key = decodeURIComponent(id); } catch { /* keep the raw text */ }
  const el = key === 'main' ? main : document.getElementById(key);
  if (!el) return false;
  focusTarget(el, { preventScroll: true });
  el.scrollIntoView?.({ block: 'start' });
  return true;
}

// The skip link must not change the hash: a reload at "#main" would lose the page you were on.
document.querySelector('a.skip')?.addEventListener('click', (e) => {
  e.preventDefault();
  focusAnchor('main');
});

// Panels come from several authors. Keep one heading tree: a second h1 becomes level 2 and a jump of
// more than one level (h2 to h4) is closed up, through aria-level so the panel's own markup is kept.
function fixHeadingLevels() {
  let last = 0;
  let seenH1 = false;
  for (const el of main.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]')) {
    let level = Number(el.getAttribute('aria-level')) || (/^H[1-6]$/.test(el.tagName) ? Number(el.tagName[1]) : 2);
    if (level === 1) { if (seenH1) level = 2; seenH1 = true; }
    if (last && level > last + 1) level = last + 1;
    last = level;
    const natural = /^H[1-6]$/.test(el.tagName) ? Number(el.tagName[1]) : null;
    if (level !== natural) el.setAttribute('aria-level', String(level));
    else if (el.hasAttribute('aria-level') && natural) el.removeAttribute('aria-level');
  }
}
let headingWatch = null;
function watchHeadings() {
  headingWatch?.disconnect();
  let queued = false;
  headingWatch = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => { queued = false; fixHeadingLevels(); });
  });
  headingWatch.observe(main, { childList: true, subtree: true });
  fixHeadingLevels();
}

function disposePanel() {
  const done = disposer;
  disposer = null;
  try { done?.(); } catch { /* a panel that cannot be destroyed is replaced all the same */ }
}

// `parsed` is the parseRoute() result. It decides which panel file opens (routes.mjs, panelModules).
async function mount(route, parsed) {
  const candidates = panelModules(route, parsed);
  // HEAD first: a failed dynamic import is cached by the browser for the rest
  // of the page session, so a panel delivered later would never load.
  let module = null;
  for (const candidate of candidates) {
    let head;
    try {
      head = await fetch(appPath(candidate), { method: 'HEAD' });
    } catch (e) {
      return showMessage(route.title, h('div', { class: 'alert', role: 'alert' }, `The server cannot be reached: ${e.message}`));
    }
    if (head.status !== 404) { module = candidate; break; }
  }
  if (!module) {
    const wanted = candidates[candidates.length - 1];
    return showMessage(route.title,
      h('p', { class: 'lede' }, `The ${route.title.toLowerCase()} panel has not been delivered to this workspace yet.`),
      h('p', {}, `The shell looks for ${wanted.replace(/^\//, 'web/public/')} each time this page opens, so it appears here as soon as the file exists.`),
      linkBack());
  }
  const mod = await import(appPath(module));
  if (typeof mod.render !== 'function') throw new Error(`${module} must export async render(main)`);
  const step = demoFor(parsed);
  const demo = step ? mountDemo(main, step) : null;
  const target = demo?.panel ?? main;
  const options = route.shell ? { query: parsed.query } : step?.id === '3' ? { demoShipping: true } : undefined;
  let instance;
  try {
    instance = await mod.render(target, options);
  } catch (error) {
    demo?.destroy();
    throw error;
  }
  disposer = () => { demo?.destroy(); instance?.destroy?.(); };
}

// Navigations run one at a time. A panel's render() cannot be cancelled, so an
// older one must finish before a newer one starts, and queued ones that were
// overtaken are skipped. Otherwise a slow panel could draw over a newer page.
let queue = Promise.resolve();
function navigate() {
  // An interview link pasted after a page (".../consult#loom-case/v1/interview/...") is shown as the bare link,
  // because the consult panel reads the link from location.hash. replaceState does not fire hashchange.
  const canon = canonicalHash(location.hash);
  if (canon !== location.hash) history.replaceState(history.state, '', canon);
  const mine = ++token;
  const parsed = parseRoute(location.hash);
  // An in-page target on an open page is not a navigation: keep the page, move focus.
  if (parsed.anchor && current) {
    queue = queue.then(() => {
      if (mine !== token) return;
      focusAnchor(parsed.anchor);
      document.body.dataset.route = location.hash;
    }).catch(() => {});
    return queue;
  }
  // The page on screen is leaving, so its panel stops listening now, before any of its handlers can run.
  disposePanel();
  document.body.dataset.ready = '';
  queue = queue.then(() => run(mine)).catch(() => {});
  return queue;
}

async function run(mine) {
  if (mine !== token) return;
  try {
    caps = await (await fetch('/api/capabilities')).json();
  } catch { /* nav falls back to untagged links */ }
  const parsed = parseRoute(location.hash);
  // A first load at "#main" (no page open yet) shows the landing page, then focuses the target.
  const page = parsed.anchor ? { ...parseRoute(''), anchor: parsed.anchor } : parsed;
  const { route, anchor } = page;
  current = route;
  paintNav(route);
  if (!route) {
    document.title = 'Page not found \u00b7 As Promised';
    showMessage('Page not found', h('p', {}, `There is no page at ${location.hash}.`), linkBack());
  } else {
    disposePanel();
    try {
      await mount(route, page);
    } catch (e) {
      showMessage(route.title, h('div', { class: 'alert', role: 'alert' }, `This panel could not be shown: ${e.message}`), linkBack());
    }
  }
  if (mine !== token) return; // a newer navigation owns the page now
  watchHeadings();
  const heading = main.querySelector('h1');
  document.title = `${heading?.textContent ?? route?.title ?? 'As Promised'} \u00b7 As Promised`;
  const landed = anchor && focusAnchor(anchor);
  const demo = main.querySelector('.demo-guide');
  if (demo && !landed) {
    focusTarget(demo, { preventScroll: true });
    demo.scrollIntoView({ block: 'start' });
  } else if (!first && !landed) {
    // Panels are told to give their first heading tabindex="-1"; make sure it is focusable even if they did not.
    if (heading) focusTarget(heading, { preventScroll: false });
    else focusTarget(main, { preventScroll: false });
    announce(`${heading?.textContent ?? 'Page'} opened`);
  }
  first = false;
  document.body.dataset.route = location.hash;
  document.body.dataset.ready = 'true';
}

window.addEventListener('hashchange', navigate);
navigate();
