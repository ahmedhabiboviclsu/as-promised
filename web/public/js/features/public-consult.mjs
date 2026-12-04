// Public consult screen: choose one of the verified catalog rule books, answer what you know, and see what
// can still happen. Adaptive: the screen suggests the next question, and every other open field stays answerable.
//
//   import { mount } from '/js/features/public-consult.mjs';
//   const consult = await mount(document.getElementById('main'), options);   // options are all optional
//
// Contract: web/PUBLIC-CONSULT-HANDOFF.md. Server half: web/features/public-consult-api.mjs.
// Share links: public-consult-link.mjs. All text from rule books goes in through h()/textContent, never as markup.
import { shareUrl } from '../lib/app-path.mjs';
import { h as baseH } from '../lib/dom.mjs';
import { morph, morphChildren, withHandlers } from '../lib/morph.mjs';
import { LinkError, buildFragment, isInterviewHash, verifyLink, DETAILS } from './public-consult-link.mjs';
import { createClient, factsOf, withAnswer, withoutAnswer, pruneAnswers, nextDetail, unansweredFields, reachableNeighbours } from './public-consult-model.mjs';

// The view is rebuilt on every comprehensive change and then morphed into the page (lib/morph.mjs): an input, select or button that is
// still wanted stays the same element, with its focus and value, and only changed text and attributes are written.
// An edit of an existing answer takes a narrower path (see editFast below): it builds nothing that does not depend on the answer.
let builtElements = 0; // elements the views have built, so a test can see how much work an edit does
const hBase = withHandlers(baseH);
const h = (tag, attrs, ...kids) => { builtElements++; return hBase(tag, attrs, ...kids); };

export const DETAIL_LABELS = Object.freeze({ outcome: 'Outcome', winners: 'Deciding rules', trace: 'Complete trace' });
const DETAIL_HELP = Object.freeze({
  outcome: 'Stops asking as soon as every compatible case has the same outcome.',
  winners: 'Keeps asking until every compatible case is decided by the same rules.',
  trace: 'Keeps asking until every compatible case has the same complete rule trace.',
});

function cssOnce() {
  if (document.getElementById('public-consult-css')) return;
  document.head.append(h('link', { id: 'public-consult-css', rel: 'stylesheet', href: new URL('./public-consult.css', import.meta.url).href }));
}

const shown = (v) => (typeof v === 'string' ? v : String(v));
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
export function outcomeLabel(o) {
  if (o.kind === 'decision') return `Outcome ${o.outcome}`;
  return o.kind === 'conflict' ? 'Conflict: rules disagree' : 'Gap: no rule decides';
}

function announceText(text) {
  const live = document.getElementById('announce');
  if (!live) return;
  live.textContent = '';
  setTimeout(() => { live.textContent = text; }, 20);
}

function describeLinkError(e) {
  if (e instanceof LinkError) return `${e.message} (${e.code})`;
  return String(e?.message ?? e);
}

/**
 * Mount the consult screen into `main`, replacing its children.
 * @param {HTMLElement} main
 * @param {{ fetch?:Function, location?:Location, history?:History, apiBase?:string, clipboard?:{writeText:Function},
 *           prefetch?:boolean, neighbours?:boolean, snapshots?:boolean }} [options]
 * @returns {Promise<{ getState():object, destroy():void, stats:object, ready:Promise<void>, update():Promise<void> }>}
 *   Resolves when the first consult (or the link verification) has been rendered.
 */
export async function mount(main, options = {}) {
  cssOnce();
  const loc = options.location ?? window.location;
  const hist = options.history ?? window.history;
  const clipboard = options.clipboard ?? globalThis.navigator?.clipboard;
  const client = createClient({ fetch: options.fetch, base: options.apiBase });
  const prefetch = options.prefetch !== false;
  // Also warm the one-step neighbours of the field last changed (not only the suggested question). Turn off to keep
  // the transfer of a next-question-only prefetch, at the cost of waiting for each new neighbouring answer.
  const neighbours = options.neighbours !== false;
  // Answer ordinary edits from a checked per-edition snapshot (see public-consult-local.mjs). Turn off with
  // snapshots:false to use the live server for every question (the earlier behaviour, with cache and prefetch).
  const snapshots = options.snapshots !== false;
  const baseHash = isInterviewHash(loc.hash) || !loc.hash ? '#/consult' : loc.hash;

  const s = {
    phase: 'loading', books: [], slug: null, detail: 'outcome', answers: [], result: null, pending: false,
    error: null, linkError: null, received: null, link: null, notice: '', focus: null, copied: false,
  };
  let token = 0;
  let destroyed = false;
  let rendering = false;
  const book = () => s.books.find((b) => b.slug === s.slug) ?? null;

  // ---- the edit path -------------------------------------------------------------------------------------
  // Editing the value of an answer that is already on screen leaves the book, the evidence level, the set of answered fields and
  // every control of the page as they are. Only what is computed from the answer changes: the census (counts, outcomes, citation
  // counts), the deciding rules and trace, and, when the engine suggests another question, the open questions. This path updates
  // exactly those, from the checked snapshot's answer, and builds nothing else. Anything else (a book, an evidence level, an answer
  // added or removed, a link, a notice, a pending or failed answer, a book without a snapshot) takes the comprehensive render above.
  let painted = null;   // what the last comprehensive paint drew, or null when the edit path may not run
  let refs = null;      // the live elements the edit path writes into

  const keysOf = (answers) => answers.map(([k]) => k).join('\u0000');

  /** After a comprehensive paint: remember what is on screen so the next edit may take the narrow path, or forbid it. */
  function capture() {
    painted = null; refs = null;
    const r = s.result;
    if (s.phase !== 'ready' || !r || s.pending || s.error || s.link || s.notice || s.received || !book()) return;
    const q = (sel) => root.querySelector(sel);
    const found = { status: q('[data-testid=status]'), counts: q('[data-testid=counts]'), outcomes: q('[data-testid=outcomes]'), evidence: q('[data-testid=evidence]'), citations: q('[data-testid=citations-box]'), ask: q('[data-testid=questions]') };
    if (Object.values(found).some((x) => !x)) return;
    refs = { ...found, selects: new Map(s.answers.map(([k]) => [k, q(`select[data-testid="edit-${k}"]`)])) };
    if ([...refs.selects.values()].some((x) => !x)) { refs = null; return; }
    painted = { slug: s.slug, detail: s.detail, keys: keysOf(s.answers), next: r.next?.key ?? null, strategy: r.strategy, evidence: evidenceSig(r) };
  }

  const evidenceSig = (r) => JSON.stringify([r.complete, s.detail, r.winningRules, r.trace, r.winningRules?.map((id) => r.citations.find((c) => c.id === id)?.source ?? null)]);

  function patchable(field) {
    return painted !== null && !destroyed && !rendering && s.phase === 'ready' && !s.pending && !s.error && !s.link && !s.notice && !s.received
      && s.result !== null && painted.slug === s.slug && painted.detail === s.detail && painted.keys === keysOf(s.answers) && refs.selects.has(field);
  }

  function editFast(field, value) {
    clearTimeout(preloadTimer);
    s.answers = withAnswer(s.answers, field, value);
    s.lastField = field;
    const b = book();
    const hit = localAnswer(b, factsOf(s.answers));
    if (!hit) { s.focus = `edit:${field}`; return refresh(); } // the server answers: comprehensive path
    token++; // an answer still on its way for an earlier edit is no longer wanted
    s.result = hit; s.pending = false;
    patch(hit);
    settle(hit);
    return undefined;
  }

  /** Write `text` into a text-only element or text node only when it differs. */
  const writeText = (el, text) => { if (el.textContent !== text) el.textContent = text; };

  function patch(r) {
    rendering = true;
    try {
      // the edited control keeps its element, its focus and its value; any other select is only synchronised with the model
      for (const [k, v] of s.answers) { const sel = refs.selects.get(k); if (sel.value !== shown(v)) sel.value = shown(v); }
      // open questions: only when the engine suggests another one
      const nextKey = r.next?.key ?? null;
      if (nextKey !== painted.next || r.strategy !== painted.strategy) {
        const fresh = askSection();
        for (const a of ['data-sug']) if (refs.ask.getAttribute(a) !== fresh.getAttribute(a)) refs.ask.setAttribute(a, fresh.getAttribute(a));
        morphChildren(refs.ask, [...fresh.childNodes]);
        painted.next = nextKey; painted.strategy = r.strategy;
      }
      // the census
      const status = statusText(r);
      writeText(refs.status, status);
      const cls = `pc-status ${r.complete ? 'settled' : 'open'}`;
      if (refs.status.className !== cls) refs.status.className = cls;
      writeText(refs.counts.firstChild, `${r.compatible} of ${r.total}`);
      const tail = countsTail(r);
      if (refs.counts.lastChild.nodeValue !== tail) refs.counts.lastChild.nodeValue = tail;
      patchOutcomes(r);
      // the deciding rules and the trace, only when they changed
      const sig = evidenceSig(r);
      if (sig !== painted.evidence) { morphChildren(refs.evidence, evidence(r)); painted.evidence = sig; }
      patchCitations(r);
    } finally { rendering = false; }
    setReady();
  }

  /** One <li> per outcome, written in place; rows appear and disappear with the answer. */
  function patchOutcomes(r) {
    const ul = refs.outcomes;
    r.outcomes.forEach((o, i) => {
      let li = ul.children[i];
      if (!li) { ul.append(outcomeItem(o)); return; }
      writeText(li.firstChild, outcomeLabel(o));
      const tail = `: ${plural(o.cases, 'assignment', 'assignments')}`;
      if (li.lastChild.nodeValue !== tail) li.lastChild.nodeValue = tail;
    });
    while (ul.children.length > r.outcomes.length) ul.lastElementChild.remove();
  }

  /** The citation table keeps its rows (by rule id); their two counts are written in place, new rules get a row, gone ones lose theirs. */
  function patchCitations(r) {
    const box = refs.citations;
    const table = box.querySelector('tbody');
    if (!r.citations.length || !table) { morphChildren(box, [citations(r)]); return; }
    const have = new Map([...table.children].map((tr) => [tr.dataset.rule, tr]));
    r.citations.forEach((c, i) => {
      let tr = have.get(c.id);
      if (!tr) tr = citationRow(c, r);
      else {
        have.delete(c.id);
        const m = `${c.matched} of ${r.compatible}`; const w = `${c.winning} of ${r.compatible}`;
        const cells = tr.children;
        if (cells[1].textContent !== c.source) cells[1].textContent = c.source;
        if (cells[2].textContent !== m) cells[2].textContent = m;
        if (cells[3].textContent !== w) cells[3].textContent = w;
      }
      if (table.children[i] !== tr) table.insertBefore(tr, table.children[i] ?? null);
    });
    for (const tr of have.values()) tr.remove();
  }

  // ---- state transitions (continued) --------------------------------------------------------------------
  function dropLink() {
    if (s.link) { try { hist.replaceState(hist.state, '', baseHash); } catch { /* not allowed here */ } }
    s.link = null; s.copied = false; s.received = null;
  }

  async function refresh() {
    let b = book();
    if (!b) return;
    const mine = ++token;
    const facts = factsOf(s.answers);
    s.error = null;
    // Ordinary edits are answered from the checked snapshot of the loaded edition: no request. A book without a
    // snapshot (or whose snapshot was refused) is answered by the live server, with the cache and prefetch below.
    let hit = localAnswer(b, facts);
    if (snapshots && !hit && b.snapshot && !client.local(b) && !client.peek(b, s.detail, facts)) {
      // Navigation to an edition not seen yet: one snapshot request instead of a question and its prefetches.
      s.pending = true; paint();
      await client.loadSnapshot(b);
      if (mine !== token || destroyed) return;
      b = book();
      if (!b) return;
      hit = localAnswer(b, facts);
    }
    hit ??= client.peek(b, s.detail, facts);
    if (hit) { s.result = hit; s.pending = false; } else { s.pending = true; }
    paint();
    if (hit) { settle(hit); return; }
    try {
      const result = await client.query(b, s.detail, facts);
      if (mine !== token || destroyed) return;
      s.result = result; s.pending = false; paint(); settle(result);
    } catch (e) {
      if (mine !== token || destroyed) return;
      if (e.code === 'stale_revision') { await reconcile(); return; }
      s.pending = false; s.error = String(e.message ?? e); paint();
    }
  }

  // After a stale-revision reply the books were reloaded; keep what still fits.
  async function reconcile() {
    s.books = client.books;
    if (!book()) { s.slug = s.books[0]?.slug ?? null; s.answers = []; } else s.answers = pruneAnswers(s.answers, book());
    s.notice = 'The rule book changed on the server. Your answers were kept where they still apply.';
    s.link = null;
    await refresh();
  }

  function localAnswer(b, facts) {
    if (!snapshots) return null;
    try { return client.consultLocal(b, s.detail, facts); } catch { return null; } // the server answers instead
  }

  // The snapshot of the loaded edition is fetched once, after the screen is up. The page counts as not ready until
  // it has arrived (or been refused), so an edit made once the screen reports ready is answered locally.
  let warming = 0;
  const warmJobs = new Set();
  function warm(b) {
    if (!snapshots || !b?.snapshot || client.local(b) || destroyed) return;
    warming++; setReady();
    const job = client.loadSnapshot(b).finally(() => { warming--; warmJobs.delete(job); if (!destroyed) setReady(); });
    warmJobs.add(job);
  }
  function setReady() {
    main.dataset.consultReady = s.phase === 'loading' || s.phase === 'verifying' || s.pending || warming > 0 ? 'false' : 'true';
  }

  function settle(result) {
    warm(book());
    announceText(`${plural(result.compatible, 'assignment', 'assignments')} of ${result.total} compatible. ${result.complete ? 'Settled.' : `Not settled. Next question: ${result.next.key}.`}`);
    // One timer per settled screen: a newer settle replaces the older list, and a change cancels it (see change()).
    clearTimeout(preloadTimer);
    if (!prefetch || destroyed) return;
    if (snapshots && client.usable(book())) return; // nothing to warm: every question is answered from the snapshot
    const b = book();
    const detail = s.detail;
    const answers = s.answers;
    const next = result.next ?? null;
    const focus = s.lastField ?? undefined;
    preloadTimer = setTimeout(() => {
      preloadTimer = null;
      if (!destroyed && b && !(snapshots && client.usable(b))) client.prefetch(b, detail, reachableNeighbours(b, answers, next, { field: focus, nextOnly: !neighbours }));
    }, 0);
  }

  let preloadTimer = null;
  const change = (fn, focus) => { clearTimeout(preloadTimer); dropLink(); s.notice = ''; fn(); s.focus = focus ?? null; return refresh(); };
  const chooseBook = (slug) => change(() => { s.slug = slug; s.answers = []; s.result = null; }, `book:${slug}`);
  const chooseDetail = (detail) => change(() => { s.detail = detail; }, `detail:${detail}`);
  const answer = (field, value) => change(() => { s.answers = withAnswer(s.answers, field, value); s.lastField = field; }, 'next');
  const edit = (field, value) => (patchable(field) ? editFast(field, value) : change(() => { s.answers = withAnswer(s.answers, field, value); s.lastField = field; }, `edit:${field}`));
  const remove = (field) => change(() => { s.answers = withoutAnswer(s.answers, field); }, `ask:${field}`);
  const clearAll = () => change(() => { s.answers = []; }, 'next');

  async function createLink() {
    const b = book();
    if (!b || !s.result || s.pending) return;
    const payload = { book: b.slug, revision: b.revision, detail: s.detail, facts: factsOf(s.answers) };
    // A share link carries only evidence that the current edition reproduces: an uncached, cross-checked re-evaluation.
    const mine = token;
    s.pending = true; paint();
    let verified;
    try { verified = await client.verify(payload); } catch (e) {
      if (mine !== token || destroyed) return;
      if (e.code === 'stale_revision') { await reconcile(); return; } // the edition changed: nothing is shared
      s.pending = false; s.error = `The link could not be checked: ${describeLinkError(e)}`; paint(); return;
    }
    if (mine !== token || destroyed) return; // the user changed the consult meanwhile: nothing to share yet
    s.pending = false;
    if (verified.revision !== b.revision || verified.check?.ok !== true || JSON.stringify(verified.result) !== JSON.stringify(s.result)) {
      client.seed(b, s.detail, payload.facts, verified.result);
      s.result = verified.result;
      s.notice = 'The answer was checked again before sharing and it changed. Create the link again to share this one.';
      paint(); announceText('The answer changed. Create the link again.');
      return;
    }
    const fragment = buildFragment(payload, verified.result);
    try { hist.replaceState(hist.state, '', `#${fragment}`); } catch { /* the link still shows */ }
    s.link = shareUrl(`/consult#${fragment}`, loc.origin);
    s.copied = false; s.focus = 'link';
    paint();
    announceText('Share link created.');
  }

  async function copyLink() {
    try { await clipboard.writeText(s.link); s.copied = true; announceText('Link copied.'); } catch { s.copied = false; announceText('Copy is not available. Select the link and copy it.'); }
    s.focus = 'copy'; paint();
  }

  async function startFresh() {
    s.linkError = null; s.received = null; s.link = null;
    try { hist.replaceState(hist.state, '', baseHash); } catch { /* ignore */ }
    s.phase = 'ready'; s.slug = s.books[0]?.slug ?? null; s.detail = 'outcome'; s.answers = []; s.result = null; s.focus = 'next';
    await refresh();
  }

  // ---- receiver: open a link only after re-evaluating it -----------------------------------------------
  async function openLink(hash) {
    s.phase = 'verifying'; s.linkError = null; s.result = null; paint();
    try {
      const v = await verifyLink(hash, s.books, (payload) => client.verify(payload));
      if (destroyed) return;
      s.slug = v.payload.book; s.detail = v.payload.detail;
      s.answers = Object.entries(v.payload.facts);
      client.seed(s.books.find((b) => b.slug === v.payload.book), v.payload.detail, v.payload.facts, v.result);
      s.result = v.result; s.received = { digest: v.digest, check: v.check }; s.phase = 'ready'; s.link = null;
      s.focus = 'received';
      paint();
      await refresh(); // seeds the cache through the normal path; the verified evidence stays on screen meanwhile
    } catch (e) {
      if (destroyed) return;
      s.phase = 'rejected'; s.linkError = describeLinkError(e); s.result = null; s.focus = 'rejected';
      paint();
    }
  }

  function onHashChange() { if (isInterviewHash(loc.hash) && !destroyed) openLink(loc.hash); }

  // ---- rendering ---------------------------------------------------------------------------------------
  const root = h('div', { class: 'pc', 'data-testid': 'public-consult' });
  main.replaceChildren(root);

  function paint() {
    if (destroyed || rendering) return;
    rendering = true;
    const active = document.activeElement;
    const want = s.focus ?? (root.contains(active) ? active.getAttribute?.('data-focus') : null);
    // While an answer is being fetched, park focus on the questions heading and move it to the suggestion on arrival.
    const defer = want === 'next' && s.pending;
    const keep = defer ? 'ask-heading' : want;
    s.focus = defer ? 'next' : null;
    const scroll = window.scrollY;
    morph(root, view());
    if (keep) focusKey(keep);
    window.scrollTo?.(0, scroll);
    capture();
    setReady();
    rendering = false;
  }

  function focusKey(key) {
    const find = (k) => root.querySelector(`[data-focus="${CSS.escape(k)}"]`);
    let el = find(key);
    if (!el && key === 'next') el = root.querySelector('[data-next] button') ?? find('result-heading');
    if (!el && key.startsWith('ask:')) el = root.querySelector(`fieldset[data-field="${CSS.escape(key.split(':')[1])}"] button`) ?? root.querySelector('[data-next] button') ?? find('result-heading');
    if (el && el !== document.activeElement) el.focus();
  }

  function view() {
    const heading = h('h1', { tabindex: '-1', 'data-focus': 'title' }, 'Consult a rule book');
    const lede = h('p', { class: 'lede' }, 'Pick a verified rule book and answer what you know. The screen shows every outcome still possible, which rules cite it, and the best next question.');
    if (s.phase === 'loading') return [heading, lede, h('p', { role: 'status', 'data-testid': 'loading' }, 'Loading the verified rule books…')];
    if (s.phase === 'verifying') return [heading, h('p', { role: 'status', 'data-testid': 'verifying' }, 'Re-evaluating the shared consult before showing it…')];
    if (s.phase === 'failed') return [heading, h('p', { class: 'alert', role: 'alert', 'data-testid': 'load-error' }, s.error)];
    if (s.phase === 'rejected') {
      return [heading, h('div', { class: 'alert', role: 'alert', tabindex: '-1', 'data-focus': 'rejected', 'data-testid': 'link-error' },
        h('p', null, 'This consult link was not accepted, so no result is shown.'), h('p', null, s.linkError)),
      h('p', null, h('button', { type: 'button', 'data-focus': 'fresh', 'data-testid': 'start-fresh', onclick: startFresh }, 'Start a new consult'))];
    }
    return [heading, lede, ...(s.received ? [receivedBanner()] : []), ...(s.notice ? [h('p', { class: 'notice', role: 'status', 'data-testid': 'notice' }, s.notice)] : []), pickers(), h('div', { class: 'pc-grid' }, h('div', { class: 'pc-col' }, questions()), h('div', { class: 'pc-col' }, results()))];
  }

  function receivedBanner() {
    return h('div', { class: 'notice', tabindex: '-1', 'data-focus': 'received', 'data-testid': 'received' },
      h('strong', null, 'Opened from a share link. '),
      'The consult was re-evaluated here and an independent engine agrees. Its digest matches: ',
      h('code', { 'data-testid': 'received-digest' }, s.received.digest));
  }

  function pickers() {
    const b = book();
    const radio = (name, value, label, checked, help, onpick, testid) => h('label', { class: 'pc-choice' },
      h('input', { type: 'radio', name, value, checked, 'data-focus': `${name}:${value}`, 'data-testid': testid, onchange: () => onpick(value) }),
      h('span', null, h('strong', null, label), help ? h('span', { class: 'pc-help' }, help) : null));
    return h('div', { class: 'panel pc-pick' },
      h('fieldset', { 'data-testid': 'book-picker' }, h('legend', null, 'Rule book'),
        s.books.map((x) => radio('book', x.slug, x.title, x.slug === s.slug, `${plural(x.rules, 'rule', 'rules')}, ${x.total} assignments`, chooseBook, `book-${x.slug}`))),
      b ? h('p', { class: 'meta', 'data-testid': 'book-notice' }, b.notice) : null,
      h('fieldset', { 'data-testid': 'detail-picker' }, h('legend', null, 'Evidence needed'),
        DETAILS.map((d) => radio('detail', d, DETAIL_LABELS[d], d === s.detail, DETAIL_HELP[d], chooseDetail, `detail-${d}`))));
  }

  function questions() {
    const b = book();
    const history = h('section', { 'aria-labelledby': 'pc-answers-h', 'data-testid': 'answers' },
      h('h2', { id: 'pc-answers-h' }, 'Your answers'),
      s.answers.length === 0 ? h('p', { class: 'meta' }, 'No answers yet. Every assignment is still possible.') : h('ul', { class: 'pc-answers' },
        s.answers.map(([k, v]) => h('li', { 'data-answer': k },
          h('label', null, h('span', { class: 'pc-k' }, k), h('select', { 'data-focus': `edit:${k}`, 'data-testid': `edit-${k}`, onchange: (ev) => edit(k, b.inputs[k].find((x) => shown(x) === ev.target.value)) },
            b.inputs[k].map((x) => h('option', { value: shown(x), selected: x === v }, shown(x))))),
          h('button', { type: 'button', class: 'secondary', 'data-focus': `remove:${k}`, 'data-testid': `remove-${k}`, 'aria-label': `Remove answer: ${k}`, onclick: () => remove(k) }, 'Remove')))),
      s.answers.length ? h('p', null, h('button', { type: 'button', class: 'secondary', 'data-testid': 'clear', 'data-focus': 'clear', onclick: clearAll }, 'Clear all answers')) : null);
    return [history, askSection()];
  }

  /** The open questions: the suggested one first. This depends on the suggestion and on which fields are open, not on an answer's value. */
  function askSection() {
    const b = book();
    const r = s.result;
    const next = s.pending ? null : (r?.next ?? null);
    const open = unansweredFields(b, s.answers, next);
    const group = (field, suggested) => h('fieldset', { class: suggested ? 'pc-ask pc-suggested' : 'pc-ask', 'data-field': field, ...(suggested ? { 'data-next': field } : {}) },
      h('legend', null, suggested ? `Ask next: ${field}` : field),
      h('div', { class: 'pc-values' }, b.inputs[field].map((v) => h('button', {
        type: 'button', class: suggested ? '' : 'secondary', 'data-focus': `ask:${field}:${shown(v)}`, 'data-testid': `answer-${field}-${shown(v)}`,
        'aria-label': `${field}: ${shown(v)}`, onclick: () => answer(field, v),
      }, shown(v)))));
    return h('section', { 'aria-labelledby': 'pc-ask-h', 'data-testid': 'questions', 'data-sug': next ? next.key : '' },
      h('h2', { id: 'pc-ask-h', tabindex: '-1', 'data-focus': 'ask-heading' }, next ? 'Next question' : 'Open fields'),
      !open.length ? h('p', { class: 'meta' }, 'Every field is answered.') : [
        next ? h('p', { class: 'meta', 'data-testid': 'strategy' }, `Suggested by the ${r.strategy.replace(/-/g, ' ')} strategy. You may answer any other field instead.`) : s.pending ? h('p', { class: 'meta' }, 'Updating the suggestion…') : h('p', { class: 'meta' }, 'The consult is settled. You can still answer other fields to refine it.'),
        open.map((f, i) => group(f, Boolean(next) && i === 0))]);
  }

  function results() {
    const r = s.result;
    const sec = h('section', { 'aria-labelledby': 'pc-result-h', 'data-testid': 'consult-result', 'aria-busy': s.pending ? 'true' : 'false' },
      h('h2', { id: 'pc-result-h', tabindex: '-1', 'data-focus': 'result-heading' }, 'What can happen'));
    if (s.error) { sec.append(h('p', { class: 'alert', role: 'alert', 'data-testid': 'query-error' }, s.error)); return [sec]; }
    if (!r) { sec.append(h('p', { role: 'status' }, 'Working it out…')); return [sec]; }
    const stale = s.pending ? h('p', { class: 'meta', role: 'status' }, 'Updating…') : null;
    sec.append(...(stale ? [stale] : []),
      statusLine(r),
      countsLine(r),
      h('h3', null, 'Possible outcomes'),
      h('ul', { class: 'pc-outcomes', 'data-testid': 'outcomes' }, r.outcomes.map(outcomeItem)),
      refineBar(r),
      h('div', { class: 'pc-evidence', 'data-testid': 'evidence' }, evidence(r)),
      h('div', { class: 'pc-citations-box', 'data-testid': 'citations-box' }, citations(r)),
      shareBar());
    return [sec];
  }

  const statusText = (r) => (r.complete ? settledText(r) : `Not settled yet. Ask “${r.next.key}” next.`);
  const statusLine = (r) => h('p', { class: `pc-status ${r.complete ? 'settled' : 'open'}`, 'data-testid': 'status' }, statusText(r));
  const countsLine = (r) => h('p', { 'data-testid': 'counts' }, h('strong', null, `${r.compatible} of ${r.total}`), countsTail(r));
  const countsTail = (r) => ` assignments are compatible with your answers (${plural(r.compatible, 'case', 'cases')} of ${r.total} in total).`;
  const outcomeItem = (o) => h('li', null, h('strong', null, outcomeLabel(o)), `: ${plural(o.cases, 'assignment', 'assignments')}`);

  /** The deciding rules and the complete trace of a settled consult, at the evidence level asked for. */
  function evidence(r) {
    const out = [];
    if (r.complete && s.detail !== 'outcome' && r.winningRules) {
      out.push(h('h3', null, 'Deciding rules'), h('ul', { 'data-testid': 'deciding' }, r.winningRules.length ? r.winningRules.map((id) => {
        const c = r.citations.find((x) => x.id === id);
        return h('li', null, h('strong', null, id), c ? `: ${c.source}` : '');
      }) : h('li', null, 'No rule decides these cases.')));
    }
    if (r.complete && s.detail === 'trace' && r.trace) out.push(traceView(r.trace));
    return out;
  }

  function settledText(r) {
    const o = r.outcomes[0];
    return r.outcomes.length === 1 ? `Settled. ${outcomeLabel(o)}.` : `Settled for the evidence asked: ${r.outcomes.map(outcomeLabel).join('; ')}.`;
  }

  function refineBar(r) {
    const more = s.detail === 'trace' ? null : nextDetail(s.detail);
    return h('div', { class: 'pc-actions' },
      more ? h('button', { type: 'button', 'data-testid': 'refine', 'data-focus': 'refine', onclick: () => chooseDetail(more) }, `Refine: ${DETAIL_LABELS[more]}`) : null,
      s.answers.length ? h('button', { type: 'button', class: 'secondary', 'data-testid': 'clear-top', 'data-focus': 'clear-top', onclick: clearAll }, 'Clear answers') : null);
  }

  function traceView(trace) {
    return h('section', { 'aria-labelledby': 'pc-trace-h', 'data-testid': 'trace' },
      h('h3', { id: 'pc-trace-h' }, 'Complete trace'),
      trace.length === 0 ? h('p', null, 'No rule applies.') : h('ol', { class: 'pc-trace' }, trace.map((t) => h('li', { 'data-rule': t.id },
        h('p', null, h('strong', null, t.id), ' ', h('span', { class: 'pc-effect' }, 'decide' in t.effect ? `decides ${t.effect.decide}` : `derives ${Object.entries(t.effect.set).map(([k, v]) => `${k} = ${shown(v)}`).join(', ')}`)),
        h('blockquote', { class: 'source' }, t.source),
        h('p', { class: 'meta' }, Object.keys(t.matched).length ? `Applies because ${Object.entries(t.matched).map(([k, v]) => `${k} is ${shown(v)}`).join(' and ')}.` : 'Applies to every case.'),
        t.overriddenBy.length ? h('p', { class: 'pc-over' }, `Overridden by ${t.overriddenBy.join(', ')}.`) : h('p', { class: 'pc-over none' }, 'Not overridden.')))));
  }

  const citationRow = (c, r) => h('tr', { 'data-rule': c.id }, h('th', { scope: 'row' }, c.id), h('td', null, c.source), h('td', { class: 'num', 'data-col': 'matching' }, `${c.matched} of ${r.compatible}`), h('td', { class: 'num', 'data-col': 'winning' }, `${c.winning} of ${r.compatible}`));

  function citations(r) {
    if (!r.citations.length) return h('p', { class: 'meta' }, 'No rule matches these cases.');
    return h('section', { 'aria-labelledby': 'pc-cite-h', 'data-testid': 'citations' },
      h('h3', { id: 'pc-cite-h' }, 'Rule citations'),
      h('div', { class: 'tablewrap' }, h('table', null,
        h('caption', { class: 'sr-only' }, 'Rules that match some compatible assignment, with how many assignments they match and how many they decide'),
        h('thead', null, h('tr', null, ['Rule', 'Clause', 'Matching', 'Winning'].map((x) => h('th', { scope: 'col' }, x)))),
        h('tbody', null, r.citations.map((c) => citationRow(c, r))))));
  }

  function shareBar() {
    const ok = s.result && !s.pending && !s.error;
    return h('section', { class: 'pc-share', 'aria-labelledby': 'pc-share-h', 'data-testid': 'share' },
      h('h3', { id: 'pc-share-h' }, 'Share this consult'),
      h('p', { class: 'meta' }, 'A link carries the book, its revision, the evidence level and your answers. Whoever opens it re-evaluates everything and sees nothing unless the evidence digest matches.'),
      h('button', { type: 'button', class: 'secondary', disabled: !ok, 'data-testid': 'make-link', 'data-focus': 'make-link', onclick: createLink }, 'Create share link'),
      s.link ? h('div', { class: 'pc-link' },
        h('label', { for: 'pc-link-text' }, 'Share link'),
        h('input', { id: 'pc-link-text', type: 'text', readonly: true, value: s.link, 'data-focus': 'link', 'data-testid': 'share-link', onfocus: (ev) => ev.target.select() }),
        clipboard ? h('button', { type: 'button', class: 'secondary', 'data-focus': 'copy', 'data-testid': 'copy-link', onclick: copyLink }, s.copied ? 'Copied' : 'Copy link') : null) : null);
  }

  // ---- start -------------------------------------------------------------------------------------------
  const ready = (async () => {
    paint();
    try {
      const reply = await client.loadBooks();
      s.books = reply.books;
      if (!s.books.length) throw new Error(`No verified rule book is available.${reply.problems?.length ? ` ${reply.problems[0].message}` : ''}`);
    } catch (e) {
      s.phase = 'failed'; s.error = `The consult service could not be reached: ${e.message}`; paint(); return;
    }
    if (isInterviewHash(loc.hash)) { await openLink(loc.hash); return; }
    s.phase = 'ready'; s.slug = s.books[0].slug;
    await refresh();
  })();
  window.addEventListener('hashchange', onHashChange);
  await ready;

  return {
    ready,
    stats: client.stats,
    /** Elements the views have built since the page loaded: an edit of an answer builds only what depends on the answer. */
    built: () => builtElements,
    getState: () => ({ phase: s.phase, book: s.slug, detail: s.detail, answers: s.answers.map((a) => [...a]), facts: factsOf(s.answers), result: s.result, link: s.link, received: s.received, linkError: s.linkError, cached: client.size }),
    update: refresh,
    idle: () => new Promise((r) => setTimeout(r, 0)).then(() => Promise.all([client.idle(), ...warmJobs])).then(() => undefined), // a settled screen queues its prefetch in a timer
    destroy() { destroyed = true; clearTimeout(preloadTimer); window.removeEventListener('hashchange', onHashChange); },
  };
}

/** Shell contract (web/FEATURE-MOUNTS.md): export async function render(main). */
export async function render(main) {
  const consult = await mount(main);
  return consult;
}
