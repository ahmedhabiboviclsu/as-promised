// Rule library: a complete-case decision browser for the registered finite policies, the same books /consult interviews.
// Mount with `await render(main, { fetch? })`. Route: #/guided?view=library (the guided panel hands over to this module).
//
// Nothing here evaluates a rule or keeps a copy of a policy. The book list, the checked per-edition snapshot and the
// complete-case consult come from the public consult client (public-consult-model.mjs, public-consult-local.mjs): one request
// for the list, one snapshot per edition when it is first opened, then every edit is answered in the page with no request.
// The published source (labeled clauses and the notes beside them) comes from GET /api/consult/source/<book>/<revision>,
// which refuses a source file that no longer equals the rules of the sealed book.
//
// Address state: #/guided?view=library&book=<slug>&fact.<field>=<value>. A value the book does not list is ignored.
import { h, announce } from '../lib/dom.mjs';
import { createClient } from './public-consult-model.mjs';
import { decisionLabel } from './guided-model.mjs';
import { allDestinations } from './guided-nav.mjs';
import { currentFinder, finderButton, installFinder } from './guided-finder.mjs';

export const FIRST_BOOK = 'engineering';
export const SOURCE_FORMAT = 'public-consult-source/1';
const PREFIX = 'fact.';

const queryOf = (hash) => new URLSearchParams(String(hash).replace(/^#/, '').split('#')[0].split('?')[1] ?? '');

/** True when a hash opens the rule library view of the guided route. */
export const isLibraryHash = (hash) => /^#\/guided(\?|#|$)/.test(String(hash)) && queryOf(hash).get('view') === 'library';

/** The address of the library, optionally with a book and complete facts. */
export function libraryHash({ book = null, facts = null } = {}) {
  const q = new URLSearchParams({ view: 'library' });
  if (book) q.set('book', book);
  for (const [k, v] of Object.entries(facts ?? {})) q.set(`${PREFIX}${k}`, String(v));
  return `#/guided?${q}`;
}

/** { book, facts } from a hash: raw strings, to be matched against a book's domains by `factsFor`. */
export function readLibraryState(hash = globalThis.location?.hash ?? '') {
  const q = queryOf(hash);
  const facts = {};
  for (const [k, v] of q) if (k.startsWith(PREFIX) && k.length > PREFIX.length) facts[k.slice(PREFIX.length)] = v;
  return { book: q.get('book'), facts };
}

// ---- pure helpers ------------------------------------------------------------------------------------------------

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
/** `ordinary_edit` as "Ordinary edit". The value itself, not this text, is what the rule book is asked. */
export const humanize = (s) => cap(String(s).replaceAll('_', ' '));
/** A fact value as the owner reads it: yes or no for a yes/no field, otherwise the words of the value. */
export const valueLabel = (v) => (typeof v === 'boolean' ? (v ? 'Yes' : 'No') : humanize(v));
/** A decision as published: the airline labels where there are any, otherwise the outcome's own words. */
export const outcomeLabel = (outcome) => cap(decisionLabel(outcome));

/** Engineering first (the library begins with it), then the registry's own order. */
export function orderBooks(books) {
  return [...books.filter((b) => b.slug === FIRST_BOOK), ...books.filter((b) => b.slug !== FIRST_BOOK)];
}

/** Every field at the first value its book supports. */
export const firstFacts = (book) => Object.fromEntries(Object.entries(book.inputs).map(([k, vals]) => [k, vals[0]]));

/**
 * The facts for `book` after the owner chose it: a fact stays only when this book has the same field and lists that exact value,
 * every other field starts at the book's first value. A fact of another book is never carried over.
 */
export function carryFacts(book, facts) {
  const out = firstFacts(book);
  for (const [k, v] of Object.entries(facts ?? {})) if (Object.hasOwn(book.inputs, k) && book.inputs[k].includes(v)) out[k] = v;
  return out;
}

/** Raw address strings matched to the values a book really lists (a yes/no value is a boolean, not a word). */
export function factsFor(book, raw) {
  const out = firstFacts(book);
  for (const [k, text] of Object.entries(raw ?? {})) {
    if (!Object.hasOwn(book.inputs, k)) continue;
    const hit = book.inputs[k].find((v) => String(v) === text);
    if (hit !== undefined) out[k] = hit;
  }
  return out;
}

/**
 * The decision of one complete case as the page shows it, from the consult result at the trace level for complete facts.
 * `rows` are listed deciding rules first, then overridden rules, then the rest (rules that only apply or only set a fact).
 * Within each group the engine's order is kept. A row is `decides`, `overridden` (by the rules named), `derives` (it only
 * records a fact) or `matches`; `overrides` names the rows it suppresses. `order` is the engine's trace order of the same rows.
 */
export function describeCase(result) {
  const first = result.outcomes[0] ?? { kind: 'gap' };
  const deciding = result.winningRules ?? [];
  const trace = result.trace ?? [];
  const suppresses = new Map();
  for (const t of trace) for (const by of t.overriddenBy) suppresses.set(by, [...(suppresses.get(by) ?? []), t.id]);
  const engine = trace.map((t) => ({
    id: t.id, source: t.source, matched: t.matched, effect: t.effect, overriddenBy: [...t.overriddenBy], overrides: suppresses.get(t.id) ?? [],
    role: t.overriddenBy.length ? 'overridden' : 'set' in t.effect ? 'derives' : deciding.includes(t.id) ? 'decides' : 'matches',
  }));
  // Array.prototype.sort is stable, so each group keeps the engine's order.
  const group = { decides: 0, overridden: 1 };
  const rows = [...engine].sort((a, b) => (group[a.role] ?? 2) - (group[b.role] ?? 2));
  const derived = {};
  for (const r of rows) if (r.role === 'derives') Object.assign(derived, r.effect.set);
  return {
    kind: first.kind, outcome: first.outcome ?? null, deciding: [...deciding], rows, order: engine.map((r) => r.id), derived,
    label: first.kind === 'decision' ? outcomeLabel(first.outcome) : first.kind === 'conflict' ? 'Conflict: the rules disagree' : 'No rule decides',
  };
}

const effectText = (e) => ('decide' in e ? `Outcome: ${outcomeLabel(e.decide)}.` : `Sets ${Object.entries(e.set).map(([k, v]) => `${humanize(k).toLowerCase()} to ${typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v).replaceAll('_', ' ')}`).join(', ')}.`);
const roleText = (r) => (r.role === 'decides' ? 'Decides' : r.role === 'overridden' ? `Overridden by ${r.overriddenBy.join(', ')}` : r.role === 'derives' ? 'Derives a fact' : 'Also applies');

function ensureStyles() {
  if (document.getElementById('rule-library-styles')) return;
  document.head.append(h('link', { id: 'rule-library-styles', rel: 'stylesheet', href: new URL('./rule-library.css', import.meta.url).href }));
}

/** The published notes of a book as text and real links (http or https only; the server built the parts). */
function noteNode(note) {
  return h('p', { class: 'library-note', 'data-testid': 'library-note' }, note.parts.map((p) => (p.href && /^https?:\/\//.test(p.href)
    ? h('a', { href: p.href, target: '_blank', rel: 'noopener noreferrer' }, p.text)
    : p.text)));
}

// ---- the view ----------------------------------------------------------------------------------------------------

export async function render(main, options = {}) {
  ensureStyles();
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const client = createClient({ fetch: fetchImpl });
  const sources = new Map(); // revision -> { notes, clauses } | { problem }

  const finder = currentFinder() ?? installFinder({ getDestinations: () => allDestinations({ onGuidedPage: false }) });
  const ownButton = document.getElementById('finder-slot') ? null : finderButton(finder);

  const bookBox = h('div', { class: 'library-pick' });
  const factsBox = h('fieldset', { class: 'library-facts', 'data-testid': 'library-facts' });
  const verdictBox = h('div', { 'data-testid': 'library-verdict-box' });
  const sourceBox = h('div', { 'data-testid': 'library-source-box' });
  const root = h('div', { class: 'guided library', 'data-testid': 'rule-library' },
    h('div', { class: 'guided-top' },
      h('div', {},
        h('h1', { tabindex: -1 }, 'Rule library'),
        h('p', { class: 'lede' }, 'Every registered policy, one complete case at a time. Pick a policy and each fact starts at its first supported value; the decision, the rules that decide it and the sentences they cite are shown at once. Nothing here edits a policy.'),
        h('nav', { class: 'shortcuts', 'aria-label': 'Related pages' },
          h('a', { href: '#/promises', id: 'library-home-link', 'data-testid': 'library-home-link' }, 'Home'),
          h('a', { href: '#/guided', id: 'library-desk-link', 'data-testid': 'library-desk-link' }, 'Guided refund desk'),
          h('a', { href: '#/guided?view=timeline', id: 'library-timeline-link' }, 'Policy changes over time'),
          h('a', { href: '#/review/new', id: 'library-studio-link' }, 'Decision studio'))),
      ownButton),
    bookBox, factsBox, verdictBox, sourceBox);
  main.replaceChildren(root);
  root.querySelector('h1')?.focus?.();

  let reply;
  try { reply = await client.loadBooks(); } catch (e) {
    verdictBox.replaceChildren(h('div', { class: 'alert', role: 'alert', 'data-testid': 'library-error' }, `The policy registry could not be reached (${e.message}). No decision is shown.`));
    return undefined;
  }
  const books = orderBooks(reply.books);
  if (!books.length) {
    verdictBox.replaceChildren(h('div', { class: 'alert', role: 'alert', 'data-testid': 'library-error' }, `No verified policy is registered.${reply.problems?.length ? ` ${reply.problems[0].message}` : ''}`));
    return undefined;
  }

  const wanted = readLibraryState();
  const s = { book: books.find((b) => b.slug === wanted.book) ?? books[0], facts: null, token: 0, view: null };
  s.facts = factsFor(s.book, s.book.slug === wanted.book ? wanted.facts : {});
  const fieldSelects = new Map();

  // The book control is built once. Choosing another book rebuilds only the facts that book asks for.
  const bookSelect = h('select', { id: 'library-book', 'data-testid': 'library-book', onchange: (e) => chooseBook(e.target.value) },
    books.map((b) => h('option', { value: b.slug, selected: b.slug === s.book.slug }, b.title)));
  const notice = h('p', { class: 'meta', 'data-testid': 'library-notice' });
  bookBox.replaceChildren(h('div', { class: 'library-field' }, h('label', { for: 'library-book' }, 'Policy'), bookSelect), notice);

  function buildFacts() {
    fieldSelects.clear();
    const fields = Object.entries(s.book.inputs).map(([name, values]) => {
      const id = `library-field-${name}`;
      const select = h('select', { id, name, 'data-testid': `library-fact-${name}`, 'data-field': name, onchange: (e) => setFact(name, e.target.value) },
        values.map((v) => h('option', { value: String(v), selected: v === s.facts[name] }, valueLabel(v))));
      fieldSelects.set(name, select);
      return h('div', { class: 'library-field' }, h('label', { for: id }, humanize(name)), select);
    });
    factsBox.replaceChildren(h('legend', {}, 'Case facts'), h('div', { class: 'library-fields' }, fields));
  }

  function syncControls() {
    notice.textContent = s.book.notice;
    bookSelect.value = s.book.slug;
    for (const [name, select] of fieldSelects) select.value = String(s.facts[name]);
  }

  function syncAddress() {
    try { history.replaceState(history.state, '', libraryHash({ book: s.book.slug, facts: s.facts })); } catch { /* the address is optional */ }
  }

  // ---- decisions: from the checked snapshot with no request, from the server only for a book without one ----------
  async function decide() {
    const mine = ++s.token;
    const book = s.book;
    const facts = { ...s.facts };
    let result = client.consultLocal(book, 'trace', facts);
    if (!result) {
      const live = client.peek(book, 'trace', facts);
      if (live) result = live;
      else {
        try { result = await client.query(book, 'trace', facts); } catch (e) {
          if (mine !== s.token) return;
          verdictBox.replaceChildren(h('div', { class: 'alert', role: 'alert', 'data-testid': 'library-error' }, `The decision could not be read (${e.message}).`));
          root.dataset.ready = 'true';
          return;
        }
        if (mine !== s.token) return;
      }
    }
    s.view = describeCase(result);
    paintVerdict();
    announce(`${s.view.label}.${s.view.deciding.length ? ` Decided by ${s.view.deciding.join(', ')}.` : ''}`);
    root.dataset.ready = 'true';
  }

  function paintVerdict() {
    const v = s.view;
    const factLine = Object.entries(s.facts).map(([k, val]) => `${humanize(k)}: ${valueLabel(val)}`).join('; ');
    verdictBox.replaceChildren(h('section', { 'aria-labelledby': 'library-verdict-h', 'data-testid': 'library-verdict', 'data-book': s.book.slug }, 
      h('h2', { id: 'library-verdict-h' }, 'Decision'),
      h('p', { class: 'meta', 'data-testid': 'library-case' }, factLine),
      h('p', { class: 'outcome-line' },
        h('strong', { class: 'library-outcome', 'data-testid': 'library-outcome', 'data-kind': v.kind, 'data-outcome': v.outcome ?? '' }, v.label),
        ' ', h('span', { 'data-testid': 'library-deciding', 'data-deciding': v.deciding.join(' ') }, v.deciding.length ? `Decided by ${v.deciding.join(', ')}.` : 'No rule decides this case.')),
      Object.keys(v.derived).length ? h('p', { 'data-testid': 'library-derived' }, `Derived facts: ${Object.entries(v.derived).map(([k, val]) => `${humanize(k).toLowerCase()} is ${typeof val === 'boolean' ? (val ? 'yes' : 'no') : String(val).replaceAll('_', ' ')}`).join('; ')}.`) : null,
      h('h3', {}, 'Why'),
      v.rows.length === 0 ? h('p', { class: 'meta' }, 'No rule applies to this case.') : h('ol', { class: 'trace library-trace', 'data-testid': 'library-trace' }, v.rows.map((r) => h('li', { class: r.role === 'decides' ? 'applies' : '', 'data-rule': r.id, 'data-role': r.role },
        h('strong', {}, r.id), ` ${roleText(r)}. ${effectText(r.effect)}${r.overrides.length ? ` It overrides ${r.overrides.join(', ')}.` : ''}`,
        h('blockquote', { class: 'source', 'data-testid': 'library-source-sentence' }, r.source),
        h('p', { class: 'meta' }, Object.keys(r.matched).length ? `Applies because ${Object.entries(r.matched).map(([k, val]) => `${humanize(k).toLowerCase()} is ${valueLabel(val).toLowerCase()}`).join(' and ')}.` : 'Applies to every case.'))))));
  }

  // ---- the published source ---------------------------------------------------------------------------------------
  async function loadSource(book) {
    if (sources.has(book.revision)) return sources.get(book.revision);
    let entry;
    try {
      const res = await fetchImpl(`/api/consult/source/${encodeURIComponent(book.slug)}/${book.revision}`, { headers: { accept: 'application/json' } });
      const body = await res.json().catch(() => null);
      if (res.ok && body?.format === SOURCE_FORMAT && body.book === book.slug && body.revision === book.revision) entry = { notes: body.notes ?? [], clauses: body.clauses ?? [], title: body.title };
      else entry = { problem: res.status === 404 ? 'This policy has no published source file.' : body?.error?.message ?? `The source service answered HTTP ${res.status}.` };
    } catch (e) { entry = { problem: `The published source could not be read (${e.message}).` }; }
    sources.set(book.revision, entry);
    return entry;
  }

  function paintSource(entry) {
    if (!entry) { sourceBox.replaceChildren(); return; }
    if (entry.problem) { sourceBox.replaceChildren(h('section', { 'aria-labelledby': 'library-source-h', 'data-testid': 'library-source' }, h('h2', { id: 'library-source-h' }, 'Published source'), h('p', { class: 'meta', 'data-testid': 'library-source-problem' }, entry.problem))); return; }
    sourceBox.replaceChildren(h('section', { 'aria-labelledby': 'library-source-h', 'data-testid': 'library-source', 'data-book': s.book.slug },
      h('h2', { id: 'library-source-h' }, 'Published source'),
      entry.notes.length ? entry.notes.map(noteNode) : h('p', { class: 'meta' }, 'The published source carries no note beside its clauses.'),
      h('details', { class: 'source-details', 'data-testid': 'library-clauses' },
        h('summary', {}, `All ${entry.clauses.length} published clause${entry.clauses.length === 1 ? '' : 's'}`),
        h('ol', { class: 'clauses' }, entry.clauses.map((c) => h('li', { 'data-rule': c.id }, h('strong', {}, `${c.id}: `), h('span', { class: 'clause-text' }, c.text)))))));
  }

  // ---- actions ---------------------------------------------------------------------------------------------------
  function setFact(name, raw) {
    const value = s.book.inputs[name].find((v) => String(v) === raw);
    if (value === undefined) return;
    s.facts = { ...s.facts, [name]: value };
    syncAddress();
    decide();
  }

  async function chooseBook(slug) {
    const book = books.find((b) => b.slug === slug);
    if (!book) return;
    const mine = ++s.token;
    root.dataset.ready = 'false';
    s.book = book;
    s.facts = carryFacts(book, s.facts);
    buildFacts(); syncControls(); syncAddress();
    verdictBox.replaceChildren(h('p', { role: 'status', 'data-testid': 'library-loading' }, 'Loading the policy…'));
    sourceBox.replaceChildren();
    // One snapshot request and one source request for an edition the first time it is opened; none after that.
    const [, source] = await Promise.all([client.loadSnapshot(book), loadSource(book)]);
    if (mine !== s.token) return;
    paintSource(source);
    await decide();
  }

  buildFacts(); syncControls();
  await chooseBook(s.book.slug);
  return { getState: () => ({ book: s.book.slug, facts: { ...s.facts }, view: s.view }), stats: client.stats };
}
