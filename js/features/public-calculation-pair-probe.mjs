// Paired probe, shown in the Probe section below the one-input and two-input tools. It runs the before and after revisions
// on the same probe variations of the case in Consult, at once (typed/public-explore-ordered.mjs, the search the typed-probe
// CLI runs). A variation where the two revisions disagree is a witness. Each witness shows the outputs that changed and the
// deciding clauses the engine reports, including for outputs whose value did not change.
//
// The owner can open a witness in Consult, or save it as a named case with an expected value the owner types. Saving adds the
// case to the working review profile and changes no other case. Nothing here fills in an expected value.
//
//   export async function paint(ctx, host, subject, state)
import { announce, download } from '../lib/dom.mjs';
import { slug } from './public-calculation-ui.mjs';

const SHOW = 6; // the first results shown, then 12 more at a time (the boundary probe's defaults)
const MORE = 12;
const LIMIT = 96; // candidates tried in one run

const alertAttrs = (testid) => ({ class: 'alert', role: 'alert', ...(testid ? { 'data-testid': testid } : {}) });

/**
 * Renders the paired probe into `host`. `subject` is the Probe section's subject ({ example, section, edition }); `state` is
 * the shared state of the public calculator. Failures are shown in `host`, never thrown.
 */
export async function paint(ctx, host, subject, state) {
  const { h, put } = ctx;
  const [info, model, pp, amend] = await ctx.helpers('policy-info', 'model', 'pair-probe', 'amend');
  const [ordered, prep, consult] = await Promise.all([
    ctx.typed('public-explore-ordered'), ctx.typed('public-explore-prepare'), ctx.typed('public-explore-consult'),
  ]);
  const body = h('div', { 'data-testid': 'pc-pp-body' });
  put(host, h('h2', { id: 'pc-pp-h' }, 'Probe before and after together'),
    h('p', { class: 'meta' }, 'Runs the base and the changed policy on the same variations of this case. A variation where they disagree is a witness. Open one in Consult, or save it with the expected value you type as a named case in the review.'),
    body);

  // The two revisions: the working policy against its base, or an example's before and one of its sections.
  async function sources() {
    if (subject.example === 'draft') {
      const d = state.draft;
      if (!d) throw new Error('There is no working policy yet. Author or import one first.');
      if (!d.base) throw new Error('The working policy has no base to compare with. Amend an example or import a before-and-after pair in Author first.');
      return { draft: true, before: d.base, after: d.policy };
    }
    const ex = await ctx.rt.example(subject.example, subject.edition === 'native' ? 'native' : 'archived');
    const after = ex.policies?.[subject.section];
    if (!after) throw new Error(`${ex.title} has no ${subject.section} version.`);
    return { draft: false, before: ex.policies.before, after, profile: ex.profile, title: ex.title };
  }

  let src;
  try { src = await sources(); } catch (e) {
    put(body, h('p', alertAttrs('pc-pp-unavailable'), e.message));
    return;
  }

  // Prepared fresh from a copy of the working or example policy on first use, so no probe reads a stale or shared program.
  let afterCache = null;
  const afterProgram = () => (afterCache ??= prep.prepareExploreTyped(structuredClone(src.after)));
  const outs = info.outputNames(src.after);
  const outName = (k) => src.after.fieldLabels?.[k] ?? k;
  const outType = (k) => afterProgram().outputTypes[k];
  const missing = () => info.inputSpecs(src.after).filter((s) => state.facts[s.name] === undefined).map((s) => s.name);

  // ---- the run -----------------------------------------------------------------------------------------------------------
  const pairsBox = h('input', { type: 'checkbox', id: 'pc-pp-pairs', 'data-testid': 'pc-pp-pairs' });
  const runBtn = h('button', { type: 'submit', 'data-testid': 'pc-pp-run' }, 'Run paired probe');
  const need = h('p', { class: 'meta', 'data-testid': 'pc-pp-need' });
  const out = h('div', { 'aria-live': 'polite', 'data-testid': 'pc-pp-out' });
  const exportBox = h('div', { 'data-testid': 'pc-pp-export-box' });
  const form = h('form', { 'data-testid': 'pc-pp-form', onsubmit: (e) => { e.preventDefault(); run(); } },
    h('div', { class: 'field' }, h('label', { for: 'pc-pp-pairs' }, pairsBox, ' Include pairs of inputs, starting with pairs used in an edited clause')),
    need,
    h('div', { class: 'pc-actions' }, runBtn));
  put(body, form, out, exportBox);

  function paintNeed() {
    const miss = missing();
    need.textContent = miss.length ? `Answer ${miss.join(', ')} in Consult first. A probe needs every input of the case.` : '';
    runBtn.disabled = miss.length > 0;
  }
  paintNeed();
  paintExport();

  let view = null; // { r, bp, ap, shown }

  function run() {
    const miss = missing();
    if (miss.length) { paintNeed(); return; }
    try {
      const bp = prep.prepareExploreTyped(structuredClone(src.before));
      const ap = prep.prepareExploreTyped(structuredClone(src.after));
      const r = ordered.probeOrderedTyped(bp, ap, { ...state.facts }, { pairs: pairsBox.checked, limit: LIMIT });
      view = { r, bp, ap, shown: SHOW };
      paintResults();
      announce(`${r.changed} changed of ${r.tested} probes`);
    } catch (e) {
      view = null;
      put(out, h('p', alertAttrs('pc-pp-error'), `${e.code ? `${e.code}: ` : ''}${e.message}`));
    }
  }

  function paintResults() {
    const { r } = view;
    const more = r.witnesses.length > view.shown || r.errors.length > view.shown;
    const showMore = h('button', { type: 'button', class: 'secondary', 'data-testid': 'pc-pp-more', onclick: () => { view.shown += MORE; paintResults(); } }, 'Show more probe results');
    put(out,
      h('p', { role: 'status', 'data-testid': 'pc-pp-summary' },
        `${r.tested} probes · ${r.changed} changed · ${r.unchanged} unchanged · ${r.invalid} evaluation errors.`,
        r.truncated ? ' Candidate limit reached.' : ''),
      r.witnesses.length
        ? h('ol', { class: 'pc-cards', 'data-testid': 'pc-pp-witnesses' }, r.witnesses.slice(0, view.shown).map((w, i) => witness(w, i)))
        : h('p', { class: 'meta', 'data-testid': 'pc-pp-none' }, 'No probe makes the two policies disagree.'),
      r.errors.length ? h('div', {},
        h('h3', {}, 'Probes that could not be evaluated'),
        h('ul', { 'data-testid': 'pc-pp-errors' }, r.errors.slice(0, view.shown).map((e) => h('li', { class: 'calc-error' },
          `${e.fields.map((f) => `${f} = ${JSON.stringify(e.facts[f])}`).join(', ')} \u00b7 ${e.reason}`)))) : null,
      more ? showMore : null);
  }

  const shownValue = (v, type) => (v === undefined ? 'none' : info.formatValue(v, type));

  function witness(w, i) {
    const { bp, ap } = view;
    const fields = w.fields.map((f) => `${info.labelOf(src.after, f)} = ${model.displayAnswer(src.after, f, w.facts[f])}`).join(' and ');
    const changed = w.changedOutputs.map((k) => `${outName(k)}: ${shownValue(w.before[k], bp.outputTypes[k] ?? ap.outputTypes[k])} \u2192 ${shownValue(w.after[k], ap.outputTypes[k] ?? bp.outputTypes[k])}`);
    // The engine's deciding clause per output, for both revisions on this probe. An output whose value did not change is listed
    // when its deciding clause did.
    let decidingLines;
    try {
      const b = consult.consultPreparedTyped(bp, w.facts, {});
      const a = consult.consultPreparedTyped(ap, w.facts, {});
      const moved = pp.decidingChanges(b, a, pp.outputUnion(b.outputs, a.outputs));
      decidingLines = moved.length
        ? moved.map((d) => `${outName(d.output)}: deciding clause ${d.from} \u2192 ${d.to}${d.sameValue ? ' (value unchanged)' : ''}`)
        : ['The engine reports the same deciding clause on both sides.'];
    } catch (e) {
      decidingLines = [`The deciding clauses could not be read for this probe: ${e.message}`];
    }
    return h('li', { class: 'pc-card', 'data-witness': String(i), 'data-testid': 'pc-pp-witness' },
      h('p', {}, h('strong', {}, `Probe ${i + 1}: `), fields),
      h('ul', { 'data-testid': 'pc-pp-changed' }, changed.map((t) => h('li', {}, t))),
      h('ul', { 'data-testid': 'pc-pp-deciding' }, decidingLines.map((t) => h('li', {}, t))),
      h('div', { class: 'pc-actions' }, h('button', { type: 'button', class: 'secondary', 'data-testid': 'pc-pp-open', onclick: () => openWitness(w.facts) }, `Open probe ${i + 1} in Consult`)),
      h('details', {}, h('summary', {}, `Save probe ${i + 1} as a named case in the review`), saveForm(w, i)));
  }

  // Opens the witness in Consult with its facts, on the same subject. Consult keeps facts per subject key and clears them when the
  // key differs, so the key is set to the one Consult computes first.
  function openWitness(facts) {
    const edition = subject.edition === 'native' && subject.example !== 'draft' ? 'native' : 'archived';
    state.caseKey = `${edition === 'native' ? 'native/' : ''}${subject.example}/${subject.section}`;
    ctx.resetCase({ ...facts }, state.goal ?? null, null);
    ctx.go({ kind: 'consult', example: subject.example, section: subject.section, edition, code: null });
  }

  // ---- saving a named case with the expected value the owner types -------------------------------------------------------------
  const hintFor = (k) => pp.expectedHint(outType(k));

  function saveForm(w, i) {
    const first = w.changedOutputs.find((k) => outs.includes(k)) ?? outs[0];
    const sel = h('select', { id: `pc-pp-out-${i}`, 'data-testid': 'pc-pp-output' }, outs.map((k) => h('option', { value: k, selected: k === first }, outName(k))));
    const hint = h('span', { id: `pc-pp-hint-${i}`, class: 'help' }, hintFor(first));
    const exp = h('input', { id: `pc-pp-exp-${i}`, type: 'text', autocomplete: 'off', spellcheck: 'false', required: true, 'data-testid': 'pc-pp-expected', 'aria-describedby': `pc-pp-hint-${i}` });
    const name = h('input', { id: `pc-pp-name-${i}`, type: 'text', maxLength: 64, autocomplete: 'off', spellcheck: 'false', required: true, 'data-testid': 'pc-pp-name' });
    const msg = h('div', { 'aria-live': 'polite', 'data-testid': 'pc-pp-msg' });
    sel.addEventListener('change', () => { hint.textContent = hintFor(sel.value); });
    return h('form', { 'data-testid': 'pc-pp-save-form', onsubmit: (e) => { e.preventDefault(); save(w, sel.value, exp.value, name.value, msg); } },
      h('div', { class: 'row' },
        h('div', { class: 'field' }, h('label', { for: sel.id }, 'Output to check'), sel),
        h('div', { class: 'field' }, h('label', { for: exp.id }, 'Expected value you type'), exp, hint),
        h('div', { class: 'field' }, h('label', { for: name.id }, 'Case name'), name)),
      h('div', { class: 'pc-actions' }, h('button', { type: 'submit', 'data-testid': 'pc-pp-save' }, 'Save case and review')),
      msg);
  }

  // The profile the named case is added to: the working review's own profile, or the profile of the example's review. An
  // expectation the owner recorded with "I intend these changes" lives in state.intended until the next save, so it is kept.
  function reviewBase() {
    if (!src.draft) return { profile: structuredClone(src.profile ?? amend.sampleProfile(src.before, { also: [src.after] })), key: null };
    const d = state.draft;
    const key = `${info.fingerprintOf(d.base)}:${info.fingerprintOf(d.policy)}`;
    return { profile: state.intended?.[key] ?? d.profile ?? amend.sampleProfile(d.base, { also: [d.policy] }), key };
  }

  function save(w, k, text, nameText, msg) {
    try {
      const type = outType(k);
      const expected = { [k]: pp.parseExpected(k, type, text) };
      const base = reviewBase();
      const id = nameText.trim();
      const next = pp.addNamedCase(base.profile, src.after, { id, facts: w.facts, expected });
      const current = consult.consultPreparedTyped(afterProgram(), w.facts, {}).outputs;
      const holds = pp.expectationHolds(expected, current);
      if (src.draft) {
        // A rates result describes the profile it was read with, so it is cleared when the profile changes.
        const { rates, ...rest } = state.draft;
        ctx.setDraft({ ...rest, profile: next });
        if (base.key && state.intended) delete state.intended[base.key];
      } else {
        ctx.setDraft({ policy: structuredClone(src.after), base: structuredClone(src.before), profile: next });
        state.subject = { example: 'draft', section: 'current', edition: 'archived' };
      }
      const verdict = holds
        ? 'The working policy gives the same value for these facts.'
        : `The working policy gives ${info.formatValue(current[k], type)} for these facts, so the review will report this expectation as lost until the policy or the expectation changes. The expectation is saved as you typed it.`;
      const report = `Saved "${id}" in the review: ${k} expected ${info.formatValue(expected[k], type)}. ${verdict}`;
      announce('Case saved in the review');
      if (src.draft) {
        put(msg, h('p', { role: 'status', 'data-testid': 'pc-pp-saved' }, report));
        paintExport();
      } else {
        // The working policy is a different subject now: the Probe section opens on it, and the message stays on the page.
        ctx.say('', report);
        ctx.go({ kind: 'tool', tool: 'probe', example: 'draft', section: 'current', edition: 'archived' });
      }
    } catch (e) {
      put(msg, h('p', alertAttrs('pc-pp-save-error'), `${e.code ? `${e.code}: ` : ''}${e.message}`));
    }
  }

  // The working review as a JSON file in the shape the Author section reads back (title, before, after, profile, facts).
  function paintExport() {
    const d = state.draft;
    if (!d?.base || !d.profile) {
      put(exportBox, h('p', { class: 'meta' }, 'Save a named case here to start a working review you can download.'));
      return;
    }
    put(exportBox, h('div', { class: 'pc-actions' },
      h('button', { type: 'button', class: 'secondary', 'data-testid': 'pc-pp-export', onclick: () => {
        const title = `Working policy ${d.policy.name ?? ''}`.trim();
        const ws = { title, before: d.base, after: d.policy, profile: d.profile, facts: d.profile.cases[0]?.facts ?? {} };
        download(`${slug(title)}.review.json`, `${JSON.stringify(ws, null, 2)}\n`, 'application/json');
      } }, 'Download working review (JSON)')));
  }

  return { destroy() {} };
}

