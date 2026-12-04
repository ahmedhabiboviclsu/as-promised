// The /review desk: the DOM over createReviewSession. Every control calls one session action and repaints the
// parts of the page that action can change. Policy text is only ever set with textContent or attributes.
import { appPath, shareUrl } from '../../lib/app-path.mjs';
import { createReviewSession, outcomesOf } from './session.mjs';
import { looksLikeLink } from './link.mjs';
import { readIntent } from './intent.mjs';
import { explain, UNAVAILABLE_LABEL } from './engine.mjs';
import { scopePanel } from './scope-view.mjs';
import {
  h, uid, human, factsLine, announceText, field, domainSelect, factsForm, button, chip, statusChip, table, section, lines, keepFocus, ensureStyles, saveFile, readFile,
} from './ui.mjs';

const SHOWN = 100;

const PART_TEXT = { winning: 'winning rule', matched: 'matching rules', overridden: 'overridden rules', derived: 'derived facts' };

/** Assignments with the same result and a different explanation, with what differs. The winner-change ones are marked. */
function explanationOnlyTable(imp) {
  const rows = imp.explanationOnly.map((r) => ({
    key: String(r.index),
    cells: [factsLine(r.facts), human(r.label), r.parts.map((p) => PART_TEXT[p]).join(', '), r.winnerChanged ? `${r.before.deciding.join(', ') || 'none'} to ${r.after.deciding.join(', ') || 'none'}` : 'same winner'],
  }));
  return h('details', { 'data-testid': 'explanation-only' }, h('summary', {}, `Same result, different explanation: ${imp.explanationOnly.length} (winning rule differs in ${imp.reworded})`),
    table('Assignments that keep their result with a different explanation', ['Facts', 'Result', 'What differs', 'Winning rule'], rows, { testid: 'explanation-only-table' }));
}

const explainCard = (title, ex, testid) => h('section', { class: 'rw-card', 'data-testid': testid, 'aria-label': title },
  h('h4', {}, title),
  h('p', { class: 'rw-result', 'data-testid': `${testid}-result` }, ex ? human(ex.label) : 'No proposal yet'),
  ex ? [
    h('h5', {}, 'Winning rules'), lines(ex.winning.map((t) => `${t.id}: ${t.source}`), 'No rule wins.'),
    h('h5', {}, 'Matching rules'), lines(ex.matching.map((t) => `${t.id}: ${t.source}${t.survives ? '' : ' (overridden)'}`), 'No rule matches.'),
    h('h5', {}, 'Overridden rules'), lines(ex.overridden.map((t) => `${t.id} was overridden by ${t.overriddenBy.join(', ')}`), 'None overridden.'),
  ] : null);

/**
 * @param root the element to fill (the shell's <main>, or any container)
 * @param opts { fetchJson, checker, checkerUrl, storage, now, hash, engineSource, download, stylesUrl }
 * @returns {Promise<{session, destroy, ready, root}>}
 */
export async function mountReview(root, opts = {}) {
  ensureStyles(opts.stylesUrl ?? new URL('../review-workbench.css', import.meta.url).href, 'review');
  const fetchJson = opts.fetchJson ?? (async (path) => {
    const res = await fetch(path);
    if (!res.ok) throw Object.assign(new Error(`${path} answered HTTP ${res.status}.`), { status: res.status });
    return res.json();
  });
  let checker = opts.checker;
  let checkerNote = '';
  if (checker === undefined) {
    try { checker = await import(opts.checkerUrl ?? appPath('/core/audit.mjs')); } catch (e) { checker = null; checkerNote = 'The public checker (/core/audit.mjs) could not be loaded, so only the portable engine is used.'; }
  }
  let storage = opts.storage;
  if (storage === undefined) { try { storage = window.localStorage; } catch { storage = null; } }
  const session = createReviewSession({
    fetchJson, checker, storage, now: opts.now,
    engineSource: opts.engineSource ?? (async () => (await fetch(new URL('../replay-compat-engine.mjs', import.meta.url))).text()),
  });
  const S = session.state;
  const view = { cmpInputs: {}, cmpOpen: false, showAll: false, explainFacts: null, links: null, baselineFiles: {}, examples: [], loadedExamples: false, reviewer: '' };
  const download = opts.download ?? saveFile;

  const slots = {};
  const slot = (name) => { slots[name] = h('div', { class: 'rw-slot', 'data-slot': name }); return slots[name]; };
  const h1 = h('h1', { tabindex: -1, id: 'rw-title' }, 'Owner decision and amendment desk');
  const msg = h('div', { id: 'rw-msg', 'data-testid': 'msg', tabindex: -1 });
  root.replaceChildren(h('div', { class: 'rw', 'data-rw': 'review' },
    h1,
    h('p', { class: 'lede' }, 'Pick a public example or open your own policy, see what a change does to every case, and save it only when every earlier promise still holds. Nothing is approved until you type your name and press Approve.'),
    msg, slot('replay'), slot('denial'), slot('start'), slot('mode'), slot('verdict'), slot('cases'), slot('scopes'), slot('editors'), slot('impact'), slot('save'), slot('reopen')));
  if (opts.onBack) h1.after(h('p', { class: 'rw-actions' }, button('Back to the builder', () => opts.onBack(), { testid: 'back-to-builder', secondary: true })));

  const run = (name, fn) => { try { slots[name].replaceChildren(...[fn()].flat().filter(Boolean)); } catch (e) { slots[name].replaceChildren(h('div', { class: 'alert', role: 'alert' }, `This part could not be shown: ${e.message}`)); } };
  const rerender = (name, fn) => keepFocus(slots[name], () => run(name, fn), slots[name]);

  // ---- messages -------------------------------------------------------------------------------------------------
  function paintMsg() {
    const text = S.error || S.notice;
    msg.className = `rw-msg ${S.error ? 'err' : text ? 'ok' : ''}`;
    msg.setAttribute('role', S.error ? 'alert' : 'status');
    msg.textContent = text;
    if (text) announceText(text);
  }

  // ---- start ------------------------------------------------------------------------------------------------------
  const fileInput = (label, testid, accept, onText, help) => {
    const input = h('input', { type: 'file', accept, 'data-testid': testid });
    input.addEventListener('change', async () => {
      const f = input.files?.[0];
      if (!f) return;
      try { const { name, text } = await readFile(f); onText(text, name); } catch (e) { S.error = e.message; paintMsg(); }
      input.value = '';
    });
    return field(label, input, { help });
  };

  function paintStart() {
    const examples = view.examples;
    const linkBox = h('input', { type: 'text', 'data-testid': 'link-input', placeholder: '/review#loom/shipping/verdict/0/…', autocomplete: 'off', spellcheck: 'false' });
    return section('1. Choose what to review', 'rw-h-start',
      h('p', {}, 'Open one of the public examples, or bring your own baseline policy.'),
      h('div', { class: 'rw-actions', role: 'group', 'aria-label': 'Public examples' }, examples.length
        ? examples.map((e) => button(e.id, () => session.loadExample(e.id), { testid: `example-${e.id}`, secondary: S.example !== e.id, title: e.summary }))
        : [h('p', { class: 'meta', 'data-testid': 'no-examples' }, 'The example list is not available from this server (/api/review/examples). You can still import your own files.')]),
      S.example ? h('p', { class: 'meta', 'data-testid': 'example-summary' }, `${S.exampleTitle}. ${S.exampleSummary}`) : null,
      h('div', { class: 'rw-grid' },
        fileInput('Baseline policy (JSON)', 'baseline-json', '.json,application/json', (t, n) => session.importBaseline(t, n), 'A checked file {sha256, book}, a raw book, a policy document, or a finite table. A checked file that was changed is refused.'),
        fileInput('Baseline wording (labeled Markdown)', 'baseline-md', '.md,.markdown,.txt,text/markdown,text/plain', (t) => session.importBaselineSource(t), 'One paragraph per rule, starting "R1. ". Without it the wording is generated from the book.'),
        fileInput('Proposal (JSON), optional', 'proposal-json', '.json,application/json', (t) => session.importProposal(t), 'A book that adds or changes rules. Or build one below.'),
        fileInput('Proposal wording (Markdown), optional', 'proposal-md', '.md,.markdown,.txt,text/markdown,text/plain', (t) => session.importProposalSource(t))),
      S.baseline ? h('p', { class: 'meta', 'data-testid': 'baseline-info' }, `Baseline: ${S.baseline.name}, ${S.baseline.book.rules.length} rules, fingerprint ${S.baseline.digest.slice(0, 12)}… (${S.baseline.kind}${S.baseline.checked ? ', checked' : ', unchecked'}). Wording: ${S.baseline.sourceFrom}.`) : null,
      S.baseline?.invalid ? h('div', { class: 'alert', role: 'alert' }, `The baseline has errors: ${S.baseline.invalid.map((d) => d.message).join(' ')}`) : null,
      S.baseline?.notes?.length ? lines(S.baseline.notes) : null,
      checkerNote ? h('p', { class: 'meta' }, checkerNote) : null,
      h('div', { class: 'rw-row' }, field('Open a history link', linkBox, { help: 'Paste /review#loom/fixture/verdict-or-amendment/index/fingerprint (index counts from 0) or an earlier edition link to replay it. It is recalculated, never trusted.' }),
        button('Replay link', () => session.replay(linkBox.value), { testid: 'replay-link' })));
  }

  function paintReplay() {
    const r = S.replay;
    if (!r) return null;
    const checks = h('ul', { class: 'plain rw-checks', 'data-testid': 'replay-checks' }, r.checks.map((c) => h('li', { class: c.ok ? 'ok' : 'bad' }, `${c.ok ? 'Passed' : 'Failed'}: ${c.name}. ${c.detail}`)));
    const head = h('h2', { id: 'rw-h-replay', tabindex: -1 }, 'History link replay');
    if (!r.ok) {
      return h('section', { class: 'panel rw-section rw-refused', 'aria-labelledby': 'rw-h-replay', 'data-section': 'replay', 'data-state': 'refused' }, head,
        h('div', { class: 'alert', role: 'alert', 'data-testid': 'replay-refused' }, `Refused (${r.refusal.code}). ${r.refusal.message}`), checks);
    }
    const archive = r.format === 'archive';
    const where = archive ? `Assignment ${r.index} (public index, zero-based) of ${r.edition}` : `Assignment ${r.index} of ${r.edition}`;
    const impact = archive && r.totals
      ? `${r.totals.outcomeChanges} of ${r.totals.total} outcomes change. ${r.totals.explanationOnly} more keep the result with a different explanation (${r.totals.winnerChanged} of them with a different winning rule). ${r.totals.reversedProtected} protected case${r.totals.reversedProtected === 1 ? '' : 's'} reversed.`
      : r.assessment?.impacts?.comparable ? `${r.assessment.impacts.changed.length} of ${r.assessment.impacts.total} assignments change.` : (r.assessment?.impacts?.reason ?? '');
    const body = r.kind === 'verdict'
      ? [h('p', { class: 'rw-result', 'data-testid': 'replay-result' }, `${where}: ${human(r.explanation.label)}`),
        h('p', {}, factsLine(r.facts)),
        explainCard('Why', r.explanation, 'replay-explain'),
        r.recorded ? h('p', { class: 'meta' }, 'The recorded history agrees with the recalculation.') : h('p', { class: 'meta' }, archive ? 'The result was recalculated from the archived books; the link fingerprint was recomputed from the sealed receipt.' : 'No recorded outcome exists for this assignment; the result was recalculated only.')]
      : [h('p', { class: 'rw-result', 'data-testid': 'replay-result' }, `${r.candidateLabel}: assignment ${r.index} changes from ${human(r.before.label)} to ${human(r.after.label)}.`),
        h('p', {}, factsLine(r.facts)),
        h('p', { 'data-testid': 'replay-impact' }, impact),
        r.reversed.length ? h('div', { class: 'alert', role: 'alert' }, `This amendment reverses the promise ${r.reversed.join(', ')}. That is a finding, not an error: keep the earlier expectation.`) : h('p', { class: 'meta' }, 'Every recorded promise still holds under this amendment.'),
        h('div', { class: 'rw-grid' }, explainCard('Before', r.before, 'replay-before'), explainCard('After', r.after, 'replay-after')),
        r.approvals?.recorded === false ? h('p', { class: 'meta' }, 'No approval by a person is recorded for this amendment.') : null];
    return h('section', { class: 'panel rw-section', 'aria-labelledby': 'rw-h-replay', 'data-section': 'replay', 'data-state': 'verified' }, head,
      h('p', { class: 'rw-chip rw-ok', 'data-testid': 'replay-verified' }, 'Verified: recalculated from the published books'), ...body, checks);
  }

  // ---- mode -------------------------------------------------------------------------------------------------------
  function paintMode() {
    if (!S.baseline) return null;
    const radio = (id, label, help) => {
      const rid = uid('mode');
      const input = h('input', { type: 'radio', name: 'rw-mode', id: rid, value: id, checked: S.mode === id, 'data-testid': `mode-${id}` });
      input.addEventListener('change', () => session.setMode(id));
      return h('div', { class: 'inline' }, input, h('label', { for: rid }, label), h('span', { class: 'help' }, help));
    };
    return h('fieldset', { class: 'rw-mode panel' }, h('legend', {}, 'What do you want to see?'),
      radio('verdict', 'Verdict', 'The result for any facts you choose.'), radio('amendment', 'Amendment', 'What a change does to every case.'));
  }

  // ---- verdict ----------------------------------------------------------------------------------------------------
  function paintVerdict() {
    if (!S.baseline || S.mode !== 'verdict') return null;
    const p = session.verdictFor(S.facts);
    const after = S.assessment?.after?.ok ? explain(S.assessment.after, S.facts) : null;
    const ruling = session.reopenedRuling();
    const linkOut = h('div', { 'data-testid': 'verdict-links', 'aria-live': 'polite' });
    if (view.verdictLink) linkOut.append(...view.verdictLink);
    // The same genuine link the amendment screen computes (session.links), reachable here with no edit and no adoption step.
    const share = async () => {
      const l = await session.links({ only: 'verdict' });
      view.verdictLink = l.verdict
        ? [h('div', { class: 'field' }, h('label', { for: 'rw-link-verdict' }, 'Verdict link'), h('input', { type: 'text', readonly: true, id: 'rw-link-verdict', value: shareUrl(l.verdict), 'data-testid': 'share-link-verdict' }))]
        : [h('p', { class: 'meta', 'data-testid': 'no-links' }, 'No public link: this work is not a published edition, so there is nothing public to point to. Share the receipt file instead.')];
      linkOut.replaceChildren(...view.verdictLink);
    };
    return section('Verdict for chosen facts', 'rw-h-verdict',
      ruling ? h('p', { class: 'rw-chip rw-ok', 'data-testid': 'receipt-ruling' }, `Reopened from a verified receipt. Ruling it recorded for these facts, recalculated and matching: ${ruling.decided ? human(ruling.outcome) : 'no decision'}${ruling.deciding.length ? ` (decided by ${ruling.deciding.join(', ')})` : ''}.`) : null,
      factsForm({ book: S.baseline.book, facts: S.facts, group: 'verdict', legend: 'Choose the facts', onChange: (n, v) => session.setFact(n, v) }),
      p ? h('div', { class: 'rw-grid' }, explainCard('Baseline', p, 'explain-before'), after ? explainCard('Proposal', after, 'explain-after') : null) : h('p', { class: 'meta' }, 'The baseline has errors; fix it first.'),
      after && p ? h('p', { 'data-testid': 'verdict-change', role: 'status' }, p.label === after.label ? 'The proposal gives the same result for these facts.' : `The proposal changes this verdict from ${human(p.label)} to ${human(after.label)}.`) : null,
      h('div', { class: 'rw-actions' }, button('Share verdict', share, { testid: 'share-verdict', secondary: true, disabled: !p }),
        button('Download baseline', () => { const f = session.files('baseline'); if (f) download(f.name, f.text, f.type); }, { testid: 'download-baseline', secondary: true }),
        button('Download baseline Markdown', () => { const f = session.files('baselineSource'); if (f) download(f.name, f.text, f.type); }, { testid: 'download-baseline-md', secondary: true })),
      linkOut);
  }

  // ---- cases ------------------------------------------------------------------------------------------------------
  function caseBlock({ title, which, c, group, testid }) {
    const book = S.baseline.book;
    // The expected result may be one that only the proposal (or this case) produces, such as "allow" before any rule allows.
    const outcomes = [...new Set([...outcomesOf(book), ...(S.assessment?.proposalBook ? outcomesOf(S.assessment.proposalBook) : []), c.expected].filter(Boolean))];
    const exp = domainSelect({ values: outcomes, value: c.expected, blank: 'Choose the result…', testid: `${testid}-expected`, onChange: (v) => session.setCase(which, { expected: v }) });
    const now = session.verdictFor(c.facts);
    return h('fieldset', { class: 'rw-case', 'data-testid': testid }, h('legend', {}, title),
      factsForm({ book, facts: c.facts, group, legend: 'Facts', onChange: (n, v) => session.setCase(which, { facts: { [n]: v } }) }),
      h('div', { class: 'rw-row' }, field('Result you expect', exp, { id: uid('exp') }), h('p', { class: 'rw-now', 'data-testid': `${testid}-incumbent` }, `Today the baseline gives: ${now ? human(now.label) : 'unknown'}.`)),
      which !== 'repair' ? button('Remove this case', () => session.removeProtect(which.protect), { secondary: true, testid: `${testid}-remove` }) : null);
  }
  function paintCases() {
    if (!S.baseline || S.mode !== 'amendment') return null;
    return section('2. The case to repair and the cases to protect', 'rw-h-cases',
      h('p', {}, 'Enter both expectations yourself. The tool never fills in a result. Earlier saved promises are protected too.'),
      caseBlock({ title: 'Case to repair', which: 'repair', c: S.repair, group: 'repair', testid: 'repair' }),
      S.protect.map((c, i) => caseBlock({ title: `Case to protect${S.protect.length > 1 ? ` #${i + 1}` : ''}`, which: { protect: i }, c, group: `protect-${i}`, testid: `protect-${i}` })),
      button('Protect another case', () => session.addProtect(), { secondary: true, testid: 'add-protect' }),
      S.planError ? h('p', { class: 'meta', role: 'status', 'data-testid': 'plan-note' }, S.planError) : null);
  }

  // ---- scopes -----------------------------------------------------------------------------------------------------
  function paintScopes() {
    if (!S.baseline || S.mode !== 'amendment') return null;
    const plan = S.plan;
    const mark = (el) => { if (S.teachOpen && el) { el.setAttribute('data-teach', 'open'); } return el; };
    if (!plan || plan.status !== 'ready') return mark(section('3. Where should the new rule apply?', 'rw-h-scopes', h('p', { class: 'meta', 'data-testid': 'scopes-wait' }, S.planError || 'Choose both cases and their expected results to see the possible scopes.')));
    return mark(scopePanel({
      plan, scope: S.scope, book: S.baseline.book, wording: S.ruleSource ?? '', listOpen: S.teachOpen,
      actions: { choose: (f, c) => session.chooseScope(f, c), undo: () => session.undoScope(), reset: () => session.resetScope(), use: () => session.useScope(), wording: (t) => session.setRuleWording(t) },
    }));
  }
  // ---- editors ----------------------------------------------------------------------------------------------------
  // An edit reaches the session 120 ms after the last key. Approve and Save first apply any edit still waiting, so they act on the text
  // the owner is looking at and never on the version before it.
  const pendingEdits = new Map();
  const queueEdit = (key, fire) => {
    clearTimeout(pendingEdits.get(key)?.timer);
    const entry = { fire, timer: setTimeout(() => { pendingEdits.delete(key); fire(); }, 120) };
    pendingEdits.set(key, entry);
  };
  const flushEdits = () => { for (const [key, e] of [...pendingEdits]) { clearTimeout(e.timer); pendingEdits.delete(key); e.fire(); } };
  function paintEditors() {
    if (!S.baseline || S.mode !== 'amendment') return null;
    const prop = h('textarea', { rows: 14, spellcheck: 'false', 'data-testid': 'proposal-editor', 'aria-describedby': 'rw-prop-status', class: 'rw-code' }, S.proposalText);
    const src = h('textarea', { rows: 10, spellcheck: 'false', 'data-testid': 'source-editor', 'aria-describedby': 'rw-src-status', class: 'rw-code' }, S.sourceText);
    prop.addEventListener('input', () => queueEdit('proposal', () => session.editProposal(prop.value)));
    src.addEventListener('input', () => queueEdit('source', () => session.editSource(src.value)));
    return section('4. Proposal and wording', 'rw-h-editors',
      h('p', {}, 'The book (JSON) and its labeled Markdown are edited separately. Each rule\'s wording must match its Markdown paragraph exactly, or the save is blocked.'),
      h('div', { class: 'rw-grid2' },
        h('div', {}, field('Proposal book (JSON)', prop, { id: 'rw-prop' }), h('p', { id: 'rw-prop-status', class: 'meta', 'data-testid': 'proposal-status', role: 'status' })),
        h('div', {}, field('Wording (labeled Markdown)', src, { id: 'rw-src' }), h('p', { id: 'rw-src-status', class: 'meta', 'data-testid': 'source-status', role: 'status' }),
          button('Rewrite Markdown from the book', () => session.regenerateSource(), { secondary: true, testid: 'regen-source' }))));
  }
  function paintEditorStatus() {
    const a = S.assessment;
    const ps = slots.editors.querySelector('[data-testid=proposal-status]'); const ss = slots.editors.querySelector('[data-testid=source-status]');
    if (!ps || !ss) return;
    if (!S.proposalText.trim()) { ps.textContent = 'No proposal yet. Choose a scope above, or paste a book here.'; ss.textContent = ''; return; }
    if (S.assessError) ps.textContent = S.assessError;
    else if (!a) ps.textContent = '';
    else if (!a.after?.ok) ps.textContent = `The proposal cannot be used: ${a.blockers.find((b) => /proposal|json|book/i.test(b.code))?.message ?? a.blockers[0]?.message}`;
    else ps.textContent = `Valid proposal: ${a.proposalBook.rules.length} rules (${a.diff.added.length} added, ${a.diff.removed.length} removed, ${a.diff.changed.length} changed). Fingerprint ${a.proposalDigest.slice(0, 12)}…`;
    const drift = a ? a.blockers.filter((b) => b.where === 'proposal' || b.where === 'baseline' || b.code === 'source-missing-file') : [];
    const warn = a ? a.warnings.filter((w) => /^source-/.test(w.code)) : [];
    ss.textContent = !a ? '' : drift.length ? `Markdown does not match: ${drift.map((d) => d.message).join(' ')}` : `Every rule's wording matches its Markdown paragraph exactly.${warn.length ? ' ' + warn.map((w) => w.message).join(' ') : ''}`;
    ss.classList.toggle('bad', drift.length > 0);
  }

  // ---- impact -----------------------------------------------------------------------------------------------------
  function paintImpact() {
    if (!S.baseline || S.mode !== 'amendment') return null;
    const a = S.assessment;
    if (!a) return section('5. What changes', 'rw-h-impact', h('p', { class: 'meta', 'data-testid': 'impact-wait' }, 'Nothing to compare yet. Build a proposal above.'));
    const imp = a.impacts;
    const parts = [];
    if (imp) {
      parts.push(h('p', {
        class: 'rw-count', role: 'status', 'data-testid': 'impact-summary',
        ...(imp.comparable ? { 'data-total': imp.total, 'data-changed': imp.changed.length, 'data-explanation-only': imp.explanationOnly.length, 'data-winner-changed': imp.reworded, 'data-reversed': a.promises.filter((p) => p.reversed).length } : {}),
      }, imp.comparable
        ? `${imp.changed.length} of ${imp.total} modeled decisions change. ${imp.explanationOnly.length} more keep the result but are explained differently, and ${imp.reworded} of those have a different winning rule.`
        : imp.reason));
      if (imp.transitions.length) parts.push(lines(imp.transitions.map((t) => `${human(t.label)}: ${t.count}`)));
      if (imp.extension) {
        // A domain extension: every assignment the baseline never decided is newly reachable and needs its own matching case.
        const n = imp.newlyReachable.length;
        const unadj = (a.unadjudicatedNew ?? []).length;
        parts.push(h('p', { class: unadj ? 'alert' : 'meta', 'data-testid': 'newly-reachable', 'data-count': n, 'data-unadjudicated': unadj },
          `${n} newly reachable assignment${n === 1 ? '' : 's'} (${UNAVAILABLE_LABEL} for the baseline): ${n - unadj} with a matching case of the proposal, ${unadj} without one.`));
      }
      if (imp.comparable) {
        // Every other changed assignment is the owner's to adjudicate too: a case of the proposal that names its facts and the result it gives.
        const sharedChanged = imp.changed.filter((r) => r.before.kind !== 'unavailable').length;
        const open = (a.unadjudicated ?? []).filter((r) => r.before.kind !== 'unavailable').length;
        if (sharedChanged) parts.push(h('p', { class: open ? 'alert' : 'meta', 'data-testid': 'changed-adjudication', 'data-count': sharedChanged, 'data-unadjudicated': open },
          `${sharedChanged} changed assignment${sharedChanged === 1 ? '' : 's'}: ${sharedChanged - open} named by a case of the proposal with the result it gives, ${open} not.`));
      }
      if (imp.comparable && imp.explanationOnly.length) parts.push(explanationOnlyTable(imp));
      if (imp.comparable && imp.changed.length) {
        const open = new Set((a.unadjudicated ?? []).map((r) => r.index));
        const rows = (view.showAll ? imp.changed : imp.changed.slice(0, SHOWN)).map((r) => ({
          key: String(r.index),
          cells: [factsLine(r.facts), r.before.kind === 'decided' ? human(r.before.outcome) : r.before.kind === 'unavailable' ? UNAVAILABLE_LABEL : r.before.kind, `${r.after.kind === 'decided' ? human(r.after.outcome) : r.after.kind}`,
            [button('Explain', () => { view.explainFacts = r.facts; rerender('impact', paintImpact); }, { secondary: true, testid: `explain-${r.index}` }),
              ...(open.has(r.index) && r.after.kind === 'decided' ? [' ', button(`Expect ${human(r.after.outcome)}`, () => session.adjudicateChange(r.facts), { secondary: true, testid: `adjudicate-${r.index}` })] : [])]],
        }));
        parts.push(table('Every changed assignment', ['Facts', 'Before', 'After', 'Why'], rows, { testid: 'impact-table' }));
        if (imp.changed.length > SHOWN) parts.push(button(view.showAll ? `Show the first ${SHOWN}` : `Show all ${imp.changed.length}`, () => { view.showAll = !view.showAll; rerender('impact', paintImpact); }, { secondary: true, testid: 'impact-more' }));
      }
    }
    // The live Why opens on the Explain row the owner chose; otherwise on the verified selection; otherwise on the repair case.
    const facts = view.explainFacts ?? S.selection ?? S.repair?.facts;
    const both = facts && a.before.ok && a.after?.ok ? session.explainFacts(facts) : null;
    const promises = table('Saved expectations before and after', ['Case', 'Kind', 'Facts', 'Expected', 'Before', 'After', 'Public checker'],
      a.promises.map((p) => ({ key: p.id, cells: [p.id, p.role, factsLine(p.facts), human(p.expected), [statusChip(p.before.status)], [statusChip(p.after.status), p.reversed ? ' ' : null], p.publicAfter ? `${p.publicAfter}${p.agree ? '' : ' (disagrees)'}` : 'not used'] })), { testid: 'promises-table' });
    return section('5. What changes', 'rw-h-impact',
      a.diff && !a.diff.unchanged ? h('p', { class: 'meta', 'data-testid': 'diff' }, `Rules added: ${a.diff.added.join(', ') || 'none'}. Removed: ${a.diff.removed.join(', ') || 'none'}. Changed: ${a.diff.changed.map((c) => `${c.id} (${c.parts.join(', ')})`).join('; ') || 'none'}.`) : null,
      ...parts, promises,
      both ? h('div', {}, h('h3', {}, `Why: ${factsLine(facts)}`), h('div', { class: 'rw-grid', 'data-testid': 'explain-panel' }, explainCard('Before', both.before, 'explain-before'), explainCard('After', both.after, 'explain-after'))) : null);
  }

  // ---- denial -----------------------------------------------------------------------------------------------------
  /** A reopened receipt whose recalculated review failed: the lost case, the failed expectation, the source finding. */
  function paintDenial() {
    const d = S.denial;
    if (!d) return null;
    const list = (testid, title, items) => (items.length ? [h('h3', {}, title), h('ul', { class: 'plain', 'data-testid': testid }, items)] : null);
    return h('section', { class: 'panel rw-section rw-refused', 'aria-labelledby': 'rw-h-denial', 'data-section': 'denial', 'data-state': 'denied', 'data-testid': 'denial-panel' },
      h('h2', { id: 'rw-h-denial', tabindex: -1 }, 'Verified denial: this review cannot be approved'),
      h('p', { class: 'alert', role: 'status', 'data-testid': 'denial-summary' }, `The receipt is authentic: its evidence was recalculated and matches. The review it records failed (${d.summary}). Nothing here is ready, nothing was approved, and nothing can be saved as it stands.`),
      list('denial-lost', 'Lost promises', d.lost.map((l) => h('li', { 'data-lost': l.id }, `Case ${l.id}${l.facts ? ` (${factsLine(l.facts)})` : ''} is not carried by the proposal unchanged${l.expected ? `. The earlier expectation is ${human(l.expected)}` : ''}.`))),
      list('denial-failures', 'Failed expectations', d.failures.map((f) => h('li', { 'data-failure': f.id }, `Case ${f.id} expects ${human(f.expected)}, but the proposal gives ${f.actual ? human(f.actual) : 'no decision'}.`))),
      list('denial-sources', 'Source findings', d.sources.map((s) => h('li', { 'data-source': s.id }, `Clause ${s.id}: its source is ${s.why}. ${s.affected} assignment${s.affected === 1 ? ' is' : 's are'} affected.`))),
      list('denial-unadjudicated', 'Assignments nobody adjudicated', (d.unadjudicated ?? []).slice(0, 20).map((u) => h('li', { 'data-unadjudicated': factsLine(u.facts) }, u.before === null || u.before === undefined
        ? `${factsLine(u.facts)} lies outside the previous domain${u.outcome ? ` and the proposal gives ${human(u.outcome)}` : ''}, but no case of the proposal names these facts.`
        : `${factsLine(u.facts)} changes from ${human(String(u.before))} to ${u.outcome ? human(u.outcome) : 'no decision'}, but no case of the proposal names these facts with that result.`))),
      h('div', { class: 'rw-actions' },
        button('Download denied receipt (evidence)', () => { const f = session.files('receipt'); if (f) download(f.name, f.text, f.type); }, { testid: 'download-denied-receipt', secondary: true }),
        button('Start a new review from this baseline', () => session.startNewReview(), { testid: 'start-new-review', secondary: true })),
      h('p', { class: 'meta' }, 'To continue, edit the proposal or its wording below, or start a new review. Either one starts every check again, and each saved promise must then be in the proposal unchanged before an approval can be recorded.'));
  }

  // ---- save -------------------------------------------------------------------------------------------------------
  /** Who approved the version on screen (and which version), or why nobody has. Read from the session's bound approval only. */
  function approvalRecord(rs, isDenied) {
    const ap = S.approval;
    const sealed = S.saved?.receipt?.approval;
    if (ap && !isDenied) {
      return h('div', { id: 'rw-approval-record', 'data-testid': 'approval-record', 'data-state': 'approved', 'data-digest': ap.digest },
        h('p', { class: 'rw-chip rw-ok' }, `Approved by ${ap.by}${ap.at ? ` at ${ap.at}` : ''}.`),
        h('p', { class: 'meta' }, `The approval is bound to this exact version (fingerprint ${ap.digest.slice(0, 12)}…): the baseline, the proposal, its wording, the expectations and every recalculated result. Any change to them withdraws it and needs a fresh approval.`),
        sealed?.recorded ? h('p', { class: 'meta', 'data-testid': 'sealed-approval' }, `The sealed receipt records the approval by ${sealed.by}${sealed.at ? ` at ${sealed.at}` : ''}.`) : null);
    }
    const why = isDenied ? 'A verified denial can never be approved.'
      : S.approvalNote ? S.approvalNote
        : rs.canApprove ? 'No approval is recorded for this version. Type your name and press Approve; saving alone approves nothing.'
          : 'No approval is recorded. Approval opens only when a proposal exists and every check passes for it.';
    return h('div', { id: 'rw-approval-record', 'data-testid': 'approval-record', 'data-state': isDenied ? 'denied' : S.approvalNote ? 'withdrawn' : 'none' }, h('p', { class: 'meta', role: 'status' }, why),
      S.saved && !isDenied ? h('p', { class: 'meta', 'data-testid': 'sealed-approval' }, sealed?.recorded ? `The sealed receipt on screen records an approval by ${sealed.by}${sealed.at ? ` at ${sealed.at}` : ''}.` : 'The sealed receipt on screen records no approval.') : null);
  }
  function paintSave() {
    if (!S.baseline || S.mode !== 'amendment') return null;
    const a = S.assessment;
    const rs = session.reviewState();
    const isDenied = rs.state === 'denied';
    const blocked = isDenied || !a || !a.canSave;
    const name = h('input', { type: 'text', value: isDenied ? '' : (S.approval?.by ?? view.reviewer), autocomplete: 'name', 'data-testid': 'approver', disabled: isDenied ? true : null });
    // Approve and Save act on the text on screen: any edit still waiting is applied first. The name is read before that repaint.
    const approveNow = () => { const typed = name.value; flushEdits(); return session.approve(typed); };
    name.addEventListener('input', () => { view.reviewer = name.value; session.noteReviewer(name.value); });
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); approveNow(); } });
    const files = (kind) => session.files(kind);
    const dl = (kind, label, testid) => button(label, () => { const f = files(kind); if (f) download(f.name, f.text, f.type); }, { testid, secondary: true, disabled: !files(kind), describedby: 'rw-dl-note' });
    const linkOut = h('div', { 'data-testid': 'links' });
    const showLinks = async () => {
      const l = await session.links();
      view.links = l;
      linkOut.replaceChildren(...(Object.keys(l).length
        ? Object.entries(l).map(([k, v]) => h('div', { class: 'field' }, h('label', { for: `rw-link-${k}` }, `${k === 'verdict' ? 'Verdict' : 'Amendment'} link`), h('input', { type: 'text', readonly: true, id: `rw-link-${k}`, value: shareUrl(v), 'data-testid': `share-link-${k}` })))
        : [h('p', { class: 'meta', 'data-testid': 'no-links' }, 'No public link: this work is not a published edition. Share the receipt file instead.')]));
    };
    const status = isDenied
      ? h('div', { class: 'alert', role: 'status', 'data-testid': 'blockers', 'data-state': 'denied' }, [h('strong', {}, 'Denied. Not approvable and not saveable:'), lines(rs.blockers.map((b) => b.message))])
      : blocked
        ? h('div', { class: 'alert', role: 'status', 'data-testid': 'blockers' }, a ? [h('strong', {}, 'Not ready to save:'), lines(a.blockers.map((b) => b.message))] : 'Build a proposal first.')
        : h('p', { class: 'rw-chip rw-ok', 'data-testid': 'ready' }, 'Ready: every promise holds, the books are valid and the wording matches.');
    return section(isDenied ? '6. Verified denial: not approvable' : '6. Approve, save and share', 'rw-h-save',
      h('div', { class: 'rw-row' }, field('Your name (recorded only if you approve)', name, { id: 'rw-approver', help: isDenied ? 'A denied review records no name. Edit the proposal or start a new review first.' : 'Saving does not approve anything. Only a named approval is recorded in the receipt.' }),
        button(isDenied ? 'Approval not possible' : S.approval ? `Approved by ${S.approval.by}` : 'Approve', approveNow, { testid: 'approve', secondary: Boolean(S.approval) || isDenied, disabled: isDenied || !rs.canApprove, describedby: 'rw-approval-record' }),
        S.approval && !isDenied ? button('Withdraw approval', () => session.withdrawApproval(), { testid: 'withdraw', secondary: true }) : null),
      approvalRecord(rs, isDenied),
      status,
      a?.warnings.length && !isDenied ? lines(a.warnings.map((w) => w.message)) : null,
      h('div', { class: 'rw-actions' },
        button('Save amendment', () => { flushEdits(); session.save(); }, { testid: 'save', disabled: blocked }),
        dl('candidate', 'Download candidate', 'download-candidate'), dl('source', 'Download source Markdown', 'download-source'),
        dl('receipt', isDenied ? 'Download denied receipt (evidence)' : S.saved ? 'Download sealed receipt' : 'Download finding receipt', 'download-receipt'),
        button('Download interactive offline page', async () => { try { const html = await session.offlineHtml(); download(`${(S.baseline.name || 'policy').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.review.html`, html, 'text/html'); } catch (e) { S.error = e.message; paintMsg(); } }, { testid: 'download-offline', secondary: true, disabled: !S.saved }),
        dl('baseline', 'Download baseline', 'download-baseline'), dl('baselineSource', 'Download baseline Markdown', 'download-baseline-md'),
        button('Show share links', showLinks, { testid: 'show-links', secondary: true, disabled: isDenied })),
      h('p', { id: 'rw-dl-note', class: 'meta' }, isDenied ? 'This receipt is valid evidence of a denial. Its receipt can be downloaded; there is no candidate, offline page or link to publish.' : S.saved ? `Saved ${S.saved.at}. The files below are exactly what was checked.` : 'The candidate, Markdown and offline page become available after a successful save.'),
      linkOut);
  }

  // ---- reopen -----------------------------------------------------------------------------------------------------
  function paintReopen() {
    const saved = session.listSaved();
    const mk = (label, key, testid) => {
      if (!view.cmpInputs[key]) view.cmpInputs[key] = h('input', { type: 'file', 'data-testid': testid });
      return field(label, view.cmpInputs[key], { id: `rw-cmp-${key}` });
    };
    const compare = async () => {
      const files = {};
      for (const [key, input] of Object.entries(view.cmpInputs)) if (input.files?.[0]) files[key] = (await readFile(input.files[0])).text;
      return session.compareFiles(files);
    };
    return section('Reopen or compare', 'rw-h-reopen',
      h('div', { class: 'rw-grid' }, fileInput('Reopen a sealed receipt', 'receipt-file', '.json,application/json', (t) => session.openReceipt(t), 'The receipt carries both books and their wording. Every verdict is recalculated before anything is restored.')),
      saved.length ? h('ul', { class: 'plain', 'data-testid': 'saved-list' }, saved.map((s) => h('li', {}, `${s.title}, saved ${s.savedAt} `, button('Reopen', () => session.reopenSaved(s.id), { testid: `reopen-${s.id.slice(0, 8)}`, secondary: true })))) : h('p', { class: 'meta', 'data-testid': 'saved-empty' }, 'Nothing is saved in this browser yet.'),
      S.reopened ? h('div', { 'data-testid': 'reopen-checks' }, h('h3', {}, 'Receipt checks'), h('ul', { class: 'plain rw-checks' }, S.reopened.verification.checks.map((c) => h('li', { class: c.ok ? 'ok' : 'bad' }, `${c.ok ? 'Passed' : 'Failed'}: ${c.name}. ${c.detail}`))), S.reopened.verification.denial ? h('p', { class: 'alert', role: 'status', 'data-testid': 'reopen-denial' }, `Verified denial: the receipt is authentic and its failing review was recalculated. ${S.denial ? 'Adoption stays blocked. ' : 'You have changed the proposal since, so this work is checked again from scratch. '}${S.reopened.verification.adoption.blockers.join('; ')}`) : null) : null,
      h('details', { open: view.cmpOpen ? true : null, ontoggle: (e) => { view.cmpOpen = e.target.open; } }, h('summary', {}, 'Compare current files with the receipt'),
        h('div', { class: 'rw-grid' }, mk('Baseline JSON', 'baselineText', 'cmp-baseline'), mk('Proposal JSON', 'proposalText', 'cmp-proposal'), mk('Baseline Markdown', 'baselineSource', 'cmp-baseline-md'), mk('Proposal Markdown', 'proposalSource', 'cmp-proposal-md')),
        button('Compare', compare, { testid: 'compare', secondary: true }),
        S.comparison ? table('Each file against the receipt', ['File', 'Result'], S.comparison.map((c) => ({ key: c.key, cells: [c.file, c.status === 'same' ? 'Same as recorded' : c.status === 'changed' ? 'Changed since the receipt' : 'Not provided'] })), { testid: 'compare-table' }) : null));
  }

  // ---- wiring -----------------------------------------------------------------------------------------------------
  const paintVisibility = () => { for (const n of ['verdict']) slots[n].hidden = !(S.baseline && S.mode === 'verdict'); for (const n of ['cases', 'scopes', 'editors', 'impact', 'save']) slots[n].hidden = !(S.baseline && S.mode === 'amendment'); slots.mode.hidden = !S.baseline; };
  const paintAll = () => {
    run('replay', paintReplay); run('denial', paintDenial); run('start', paintStart); run('mode', paintMode); run('verdict', paintVerdict); run('cases', paintCases); run('scopes', paintScopes);
    run('editors', paintEditors); run('impact', paintImpact); run('save', paintSave); run('reopen', paintReopen); paintEditorStatus(); paintVisibility(); paintMsg();
  };
  const unsubscribe = session.subscribe((what) => {
    switch (what) {
      case 'baseline': view.explainFacts = null; view.showAll = false; view.verdictLink = null; view.reviewer = ''; root.dataset.teach = ''; paintAll(); break;
      case 'mode': paintVisibility(); rerender('verdict', paintVerdict); rerender('mode', paintMode); rerender('save', paintSave); break;
      case 'facts': view.verdictLink = null; rerender('verdict', paintVerdict); rerender('save', paintSave); break;
      case 'denial': run('denial', paintDenial); rerender('save', paintSave); rerender('reopen', paintReopen); break;
      case 'cases': rerender('cases', paintCases); rerender('scopes', paintScopes); paintEditorStatus(); rerender('impact', paintImpact); rerender('save', paintSave); break;
      case 'scope': rerender('scopes', paintScopes); break;
      case 'teach': {
        paintVisibility(); rerender('mode', paintMode); rerender('cases', paintCases); rerender('scopes', paintScopes);
        root.dataset.teach = S.teachOpen ? 'open' : '';
        const heading = slots.scopes.querySelector('h2');
        heading?.focus({ preventScroll: true }); heading?.scrollIntoView?.({ block: 'start' });
        break;
      }
      case 'proposal': view.explainFacts = null; run('editors', paintEditors); paintEditorStatus(); rerender('impact', paintImpact); rerender('save', paintSave); rerender('verdict', paintVerdict); break;
      case 'assessment': paintEditorStatus(); rerender('impact', paintImpact); rerender('save', paintSave); break;
      case 'approval': case 'saved': rerender('save', paintSave); rerender('reopen', paintReopen); break;
      case 'replay': run('replay', paintReplay); slots.replay.querySelector('h2')?.focus(); break;
      case 'reopen': case 'comparison': rerender('reopen', paintReopen); break;
      default: break;
    }
    paintMsg();
    if (what === 'message' && S.error) msg.focus();
  });

  try { view.examples = await session.listExamples(); } catch { view.examples = []; }
  paintAll();

  // A location can ask for a fixture and the teach interaction (legacy bookmarks): open them now, with no click.
  const intent = readIntent(opts.location ?? (typeof location !== 'undefined' ? { search: location.search, hash: location.hash } : {}));
  if (intent.requested) await session.openFixture(intent.requested, { teach: intent.teach });
  const hashReplay = () => {
    const raw = opts.hash ?? (typeof location !== 'undefined' ? `${location.hash}${location.search}` : '');
    if (looksLikeLink(raw)) return session.replay(raw);
    return null;
  };
  const onHash = () => { if (typeof location !== 'undefined' && looksLikeLink(location.hash)) session.replay(location.hash); };
  if (typeof window !== 'undefined' && !opts.hash) window.addEventListener('hashchange', onHash);
  await hashReplay();
  // Work handed over directly by the builder: the objects themselves, no file in between.
  if (opts.handoff) session.adoptHandoff(opts.handoff);
  root.dataset.reviewReady = 'true';

  return {
    session, root, ready: Promise.resolve(),
    destroy() { unsubscribe(); for (const e of pendingEdits.values()) clearTimeout(e.timer); pendingEdits.clear(); if (typeof window !== 'undefined') window.removeEventListener('hashchange', onHash); },
    focusTitle() { h1.focus(); },
  };
}
