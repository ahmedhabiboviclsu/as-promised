// The route table. Pure data and pure parsers, no DOM, so the browser shell (app.mjs), the
// server (web/server.mjs, which serves every path below as the app shell) and tests all
// read the same list. Adding a panel means adding one row here.
//
// ROUTES are the pages. `area` ties a page to /api/capabilities. `module` is the panel file.
//   `linkModule`      opens for a legacy public case link (#loom-case/v1/...) that is not an interview link.
//   `fragmentModules` opens a different panel when the fragment starts with `prefix`, for example a public
//                     calculator under #consultation/... . The router tries the route's `module` next
//                     and then its optional `nativeModule`.
// `nav: false` keeps a route out of the navigation bar; `parent` names the route that stays highlighted.
// ALIASES are older deep links. Each opens the page named by `to`, keeps its query string, and adds
// `view=<view>` when the link had a meaning of its own.
// An interview link (#loom-case/v1/interview/...) always opens /consult, wherever it was pasted. An expense link
// (#loom-case/v1/expense/...) always opens the expense desk (/expenses), so it is never sent to the generic case
// viewer. Other case links stay with the page they came with (for example /expenses) and open that page's `linkModule`.

export const CASE_LINK = 'loom-case/v1/';
export const INTERVIEW_LINK = `${CASE_LINK}interview/`;
export const EXPENSE_LINK = `${CASE_LINK}expense/`;

export const ROUTES = [
  { path: '/promises', title: 'Promise check', area: 'promise-checker', module: '/js/pages/promises.mjs', shell: true },
  { path: '/review', title: 'Review a change', area: 'review', module: '/js/features/review-workbench.mjs' },
  { path: '/review/new', title: 'Decision studio', area: 'review', module: '/js/features/review-workbench.mjs' },
  { path: '/tables', title: 'Tables and repair', area: 'finite', module: '/js/features/table-panel.mjs' },
  { path: '/consult', title: 'Consult a case', area: 'consult', module: '/js/features/public-consult.mjs', linkModule: '/js/features/replay-compat.mjs' },
  { path: '/consult/check', title: 'Check a shared case', area: 'consult', module: '/js/features/replay-compat.mjs' },
  // The public calculator is the page. With no fragment (or consultation/...) it opens the consult view of the library
  // example; any other fragment, and #consultation/tools/desk, show the native desk (calculation-panel.mjs) inside it.
  {
    path: '/calculations', title: 'Calculations and expenses', area: 'calculations', module: '/js/features/public-calculation.mjs',
    fragmentModules: [{ prefix: 'consultation/', module: '/js/features/public-calculation.mjs' }],
    nativeModule: '/js/features/calculation-panel.mjs',
  },
  { path: '/expenses', title: 'Expense reimbursements', area: 'expenses', module: '/js/features/expense-panel.mjs', linkModule: '/js/features/replay-compat.mjs' },
  { path: '/imports', title: 'Import and preflight', area: 'interchange', module: '/js/features/import-panel.mjs' },
  { path: '/release', title: 'Submission preflight', area: 'release', module: '/js/features/release-panel.mjs' },
  { path: '/guided', title: 'Guided refund desk', area: 'guided', module: '/js/features/guided-panel.mjs' },
];

export const ALIASES = [
  { path: '/booking', to: '/guided' },
  { path: '/bookings', to: '/guided' },
  { path: '/desk', to: '/guided' },
];

/** Every first path segment the server answers with the app shell. */
export const SHELL_PATHS = [...new Set([...ROUTES.map((r) => r.path), ...ALIASES.map((a) => a.path)].map((p) => `/${p.split('/')[1]}`))];

const segments = (p) => p.split('/').filter(Boolean);
const consultRoute = () => ROUTES.find((r) => r.path === '/consult');
const expensesRoute = () => ROUTES.find((r) => r.path === '/expenses');

/**
 * Split a location hash such as "#/review/new?x=1#section" into its parts. Nothing is dropped:
 * the query string and the fragment are state that a panel may read from location.hash.
 */
export function splitHash(hash) {
  const raw = String(hash ?? '').replace(/^#/, '');
  const at = raw.indexOf('#');
  const before = at < 0 ? raw : raw.slice(0, at);
  const fragment = at < 0 ? '' : raw.slice(at + 1);
  const q = before.indexOf('?');
  return { path: q < 0 ? before : before.slice(0, q), query: q < 0 ? '' : before.slice(q + 1), fragment };
}

/** 'interview' for a consult interview link, 'expense' for a public expense link, 'case' for any other #loom-case/v1 link, null otherwise. */
export function caseKind(fragment) {
  const f = String(fragment ?? '');
  if (f.startsWith(INTERVIEW_LINK)) return 'interview';
  if (f.startsWith(EXPENSE_LINK)) return 'expense';
  return f.startsWith(CASE_LINK) ? 'case' : null;
}

/**
 * Parse a location hash. Returns { route, alias, landing, query, fragment, anchor, caseKind }.
 *  - `route` is null for an unknown page.
 *  - `anchor` is set when the hash is an in-page target such as "#main" (no leading slash). That is not a
 *    route: the shell keeps the current page and moves focus to the element with that id.
 *  - A public case link ("#loom-case/v1/...") opens the consult page. The link is kept intact in `fragment`.
 *    `caseKind` says whether it is an interview link or another case link.
 *  - The longest matching route wins, so "/review/new" is its own page and "/tables/anything" is Tables.
 */
export function parseRoute(hash) {
  const { path, query, fragment } = splitHash(hash);
  const base = { alias: null, landing: false, query, fragment, anchor: null, caseKind: null };
  if (path.startsWith(CASE_LINK)) {
    const link = path + (fragment ? `#${fragment}` : '');
    const kind = caseKind(link);
    return { ...base, route: kind === 'expense' ? expensesRoute() : consultRoute(), fragment: link, caseKind: kind };
  }
  if (path !== '' && !path.startsWith('/')) return { ...base, route: null, anchor: path };
  if (caseKind(fragment) === 'interview') return { ...base, route: consultRoute(), caseKind: 'interview' };
  if (caseKind(fragment) === 'expense') return { ...base, route: expensesRoute(), caseKind: 'expense' };
  const parts = segments(path);
  if (parts.length === 0) return { ...base, route: ROUTES[0], landing: true };
  const matches = (p) => {
    const want = segments(p);
    return want.length <= parts.length && want.every((w, i) => parts[i] === w);
  };
  const longest = (list) => list.filter((x) => matches(x.path)).sort((a, b) => segments(b.path).length - segments(a.path).length)[0] ?? null;
  const route = longest(ROUTES);
  const alias = longest(ALIASES);
  const kind = caseKind(fragment);
  if (alias && (!route || segments(alias.path).length > segments(route.path).length)) {
    const params = new URLSearchParams(query);
    if (alias.view && !params.has('view')) params.set('view', alias.view);
    return { ...base, route: ROUTES.find((r) => r.path === alias.to), alias, query: params.toString(), caseKind: kind };
  }
  return { ...base, route, caseKind: kind };
}

/**
 * The panel files to try for a route and a parsed location, in order. The shell mounts the first one that exists.
 *  - A legacy case link opens the route's `linkModule` when it has one.
 *  - A route with `fragmentModules` tries the matching module first, then its `module`, then its `nativeModule`.
 */
export function panelModules(route, parsed = {}) {
  if (!route) return [];
  if (route.linkModule && parsed.caseKind === 'case') return [route.linkModule];
  const fragment = parsed.fragment ?? '';
  const hit = (route.fragmentModules ?? []).find((f) => fragment.startsWith(f.prefix));
  // The native module is the last fallback when the preferred panel file is unavailable.
  return [...new Set([hit?.module, route.module, route.nativeModule].filter(Boolean))];
}

/**
 * The hash the shell shows. An interview link written after a page ("#/consult#loom-case/v1/interview/...",
 * the form a pasted "/consult#loom-case/..." takes) becomes the bare link. The consult panel reads that form.
 * Every other hash is returned unchanged.
 */
export function canonicalHash(hash) {
  const raw = String(hash ?? '');
  const { path, fragment } = splitHash(raw);
  if (path.startsWith('/') && caseKind(fragment) === 'interview') return `#${fragment}`;
  if (path.startsWith('/') && caseKind(fragment) === 'expense' && path !== '/expenses') return `#/expenses#${fragment}`;
  return raw;
}
