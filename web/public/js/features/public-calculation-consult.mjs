// Consult section: reopen or start a case on a bundled policy, see the exact next question with its citation, answer
// until the case is finished, and share it. Everything is computed by typed/public-explore.mjs in this page.
import { announce, download } from '../lib/dom.mjs';

const whenText = (when) => (when ? Object.entries(when).map(([k, vs]) => `${k} ${vs.map((v) => (v && typeof v === 'object' ? `${v.from} to ${v.to}` : v)).join(' or ')}`).join(', ') : '');

export async function mount(ctx, host, route) {
  const { h, say, put } = ctx;
  const subject = { example: route.example, section: route.section, edition: route.edition === 'native' ? 'native' : 'archived' };
  const native = subject.edition === 'native';
  const [model, controls, info] = await ctx.helpers('model', 'controls', 'policy-info');
  // The case codec and the return-proof module are loaded the first time a code is opened, made or returned, so a bare
  // chooser never downloads or runs them.
  let codecPromise = null;
  const getCodec = () => (subject.example === 'draft' ? Promise.resolve(null) : (codecPromise ??= ctx.codec(subject)));
  let entry;
  try { entry = await ctx.useSubject(subject); } catch (e) {
    host.replaceChildren(h('div', { class: 'alert', role: 'alert', 'data-testid': 'pc-unavailable' }, e.message),
      h('p', {}, h('a', { href: '#/calculations#consultation/library/after' }, 'Open the library example')));
    return {};
  }
  const { policy, program } = entry;
  const key = entry.key;
  const specs = info.inputSpecs(policy);
  const outs = info.outputNames(policy);
  const state = ctx.state;
  let refused = null;

  // Opening: a code resolves against this policy and refuses on any mismatch; no result is drawn from a refused code.
  if (route.code) {
    const codec = await getCodec();
    const r = codec ? codec.tryDecode(policy, route.code) : { ok: false, code: 'NO_CODE', message: 'A working policy has no case code.' };
    if (r.ok) {
      ctx.resetCase(r.facts, r.goal, { kind: 'code', example: subject.example, section: subject.section, edition: subject.edition, code: route.code });
      state.caseKey = key;
      state.link = route.code;
      state.goalAll = r.goal === null; // the sender asked about every output: keep it
    } else refused = r;
  } else if (state.caseKey !== key) {
    ctx.resetCase({}, null, null);
    state.caseKey = key;
    state.link = null;
    state.goalAll = false;
  }
  if (refused) {
    host.replaceChildren(h('section', { class: 'panel', 'data-testid': 'pc-refused' },
      h('h2', {}, 'This case code was not accepted'),
      h('p', { class: 'pc-status refused', role: 'alert' }, refused.message),
      h('p', { class: 'meta' }, `Reason: ${refused.code}. No answer is shown for a code that does not check out.`),
      h('div', { class: 'pc-actions' },
        h('button', { type: 'button', onclick: () => ctx.go({ kind: 'consult', ...subject, code: null }, { replace: true }) }, 'Start a new case on this policy'),
        h('a', { class: 'button secondary', href: ctx.url({ kind: 'consult', example: subject.example, section: subject.section === 'after' ? 'before' : 'after', edition: subject.edition, code: null }) }, `Try the ${subject.section === 'after' ? 'before' : 'after'} version`))));
    return {};
  }
  if (!state.goalAll && (state.goal === null || !outs.includes(state.goal))) state.goal = entry.primaryGoal && outs.includes(entry.primaryGoal) ? entry.primaryGoal : info.defaultGoal(policy);
  if (state.goal !== null && !outs.includes(state.goal)) state.goal = null;

  // ---- layout ---------------------------------------------------------------------------------------------------------
  const picker = h('section', { class: 'panel', 'aria-labelledby': 'pc-policy-h' });
  const formBox = h('section', { class: 'panel', 'aria-labelledby': 'pc-facts-h' });
  const resultBox = h('section', { class: 'panel', 'aria-labelledby': 'pc-result-h', 'data-testid': 'pc-result' });
  const nextBox = h('section', { 'aria-labelledby': 'pc-next-h', 'data-testid': 'pc-next' });
  const shareBox = h('section', { class: 'panel', 'aria-labelledby': 'pc-share-h' });
  host.replaceChildren(h('div', { class: 'pcalc-grid' }, h('div', { class: 'pcalc-col' }, picker, formBox), h('div', { class: 'pcalc-col' }, resultBox, nextBox, shareBox)));

  // ---- policy picker ----------------------------------------------------------------------------------------------------
  function paintPicker() {
    const examples = state.examples ?? [];
    const exSel = h('select', { id: 'pc-example', 'data-testid': 'pc-example' }, examples.map((e) => h('option', { value: e.name, selected: e.name === subject.example }, e.title)),
      state.draft ? h('option', { value: 'draft', selected: subject.example === 'draft' }, 'Working policy (from Author)') : null);
    const secSel = h('select', { id: 'pc-section', 'data-testid': 'pc-section' });
    const fill = () => {
      const name = exSel.value;
      const opts = name === 'draft' ? ['current'] : examples.find((e) => e.name === name)?.sections ?? ['before', 'after'];
      secSel.replaceChildren(...opts.map((s) => h('option', { value: s, selected: s === (name === subject.example ? subject.section : 'after') }, s === 'current' ? 'current' : s === 'before' ? 'before (baseline)' : s === 'after' ? 'after (amended)' : 'broad (wider amendment)')));
    };
    fill();
    exSel.addEventListener('change', () => { fill(); });
    const open = () => ctx.go({ kind: 'consult', example: exSel.value, section: secSel.value, edition: subject.edition, code: null });
    const goalSel = outs.length > 1 ? h('div', { class: 'field' }, h('label', { for: 'pc-goal' }, 'Goal output'),
      (() => { const s = h('select', { id: 'pc-goal', 'data-testid': 'pc-goal' }, [h('option', { value: '', selected: state.goal === null }, 'Every output'), ...outs.map((o) => h('option', { value: o, selected: o === state.goal }, `${info.labelOf(policy, o)}`))]); s.addEventListener('change', () => { state.goal = s.value === '' ? null : s.value; state.goalAll = s.value === ''; retire(); paint(); }); return s; })()) : null;
    put(picker, h('h2', { id: 'pc-policy-h' }, 'Policy'),
      h('p', { 'data-testid': 'pc-title' }, h('strong', {}, entry.title)), entry.description ? h('p', { class: 'meta' }, entry.description) : null,
      h('p', { class: 'meta' }, `Fingerprint ${entry.fingerprint.slice(0, 16)}. ${specs.length} inputs, ${outs.length} output${outs.length === 1 ? '' : 's'}, ${policy.steps.length} steps.`),
      h('div', { class: 'row' }, h('div', { class: 'field' }, h('label', { for: 'pc-example' }, 'Example'), exSel), h('div', { class: 'field' }, h('label', { for: 'pc-section' }, 'Version'), secSel)),
      h('div', { class: 'pc-actions' }, h('button', { type: 'button', class: 'secondary', onclick: open }, 'Open this policy')), goalSel,
      subject.example === 'draft' ? null : h('div', { class: 'pc-edition', 'data-testid': 'pc-edition', 'data-edition': subject.edition },
        h('p', { class: 'meta', 'data-testid': 'pc-edition-note' }, native
          ? 'Native exhibit: the current authored policy text, with the native case code. Codes from this edition do not open on the public edition.'
          : 'Public edition: the owners\' archived policy text. Case codes are the shared reference codes any reader of this edition opens.'),
        h('a', { class: 'button secondary', 'data-testid': 'pc-edition-switch', href: ctx.url({ kind: 'consult', example: subject.example, section: subject.section, edition: native ? 'archived' : 'native', code: null }),
          onclick: (e) => { if (e.button === 0 && !e.metaKey && !e.ctrlKey) { e.preventDefault(); ctx.go({ kind: 'consult', example: subject.example, section: subject.section, edition: native ? 'archived' : 'native', code: null }); } } },
        native ? 'Use the public edition and its reference codes' : 'Open the native exhibit and its native code')));
  }


  // ---- keyed updates ----------------------------------------------------------------------------------------------------
  // The page is drawn once. After that an edit changes only what depends on it: a region is rebuilt when the signature of
  // what it shows changes, and the fields, buttons and headings a person is using are never replaced (focus, caret and
  // typed text stay where they are).
  const sigs = new WeakMap();
  const patch = (el, sig, build) => {
    if (sigs.get(el) === sig) return false;
    sigs.set(el, sig);
    put(el, build());
    return true;
  };
  const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };

  // ---- facts form: built once; an edit moves values into the same controls --------------------------------------------------
  const controlsFor = specs.map((s) => controls.inputControl(h, policy, s.name, state.facts[s.name], { optional: true, idPrefix: 'pc-fact' }));
  const syncForm = () => controlsFor.forEach((c, i) => c.sync(state.facts[specs[i].name]));
  function apply() {
    const next = {};
    let bad = null;
    controlsFor.forEach((c, i) => {
      const r = c.read();
      if (!r.ok) bad ??= c;
      else if (!r.empty) next[specs[i].name] = r.value;
    });
    if (bad) { bad.focus(); say('alert', 'Some answers need fixing.'); return; }
    say('', '');
    setFacts(next, false); // the controls already show these answers
    announce('Answers applied');
  }
  put(formBox, h('h2', { id: 'pc-facts-h' }, 'What is known'),
    h('p', { class: 'meta' }, 'Leave a field empty when the fact is not known. The next question below is the one the policy needs most.'),
    h('form', { 'data-testid': 'pc-form', onsubmit: (e) => { e.preventDefault(); apply(); } },
      controlsFor.map((c) => c.el),
      h('div', { class: 'pc-actions' },
        h('button', { type: 'submit', 'data-testid': 'pc-apply' }, 'Apply answers'),
        h('button', { type: 'button', class: 'secondary', 'data-testid': 'pc-clear', onclick: () => { setFacts({}, true); announce('Answers cleared'); } }, 'Clear answers'))));

  // ---- state changes ----------------------------------------------------------------------------------------------------
  function retire() {
    if (state.link) { state.link = null; ctx.replaceUrl({ kind: 'consult', ...subject, code: null }); }
    shareBox.dataset.stale = 'true';
  }
  function setFacts(next, resync) { state.facts = next; retire(); if (resync) syncForm(); paint(); }

  // ---- result -----------------------------------------------------------------------------------------------------------
  let showSkipped = false;
  let view = null;
  const resultHead = h('h2', { id: 'pc-result-h', tabindex: -1 }, 'Answer');
  const verdict = h('p', { 'data-testid': 'pc-verdict' });
  const outList = h('ul', { class: 'pc-outputs' });
  const traceList = h('ol', { class: 'pc-trace' });
  const traceSummary = h('summary', {});
  const traceBox = h('details', {}, traceSummary, traceList);
  const unusedBox = h('div', { 'data-testid': 'pc-unused' });
  const skipBtn = h('button', { type: 'button', class: 'secondary', 'data-testid': 'pc-skipped', onclick: () => { showSkipped = !showSkipped; paint(); } });
  const resultError = h('p', { class: 'alert', role: 'alert' });
  const outputItems = new Map(); // output name -> <li>, kept while the goal stays
  let resultShown = false;
  put(resultBox, resultHead, verdict, outList, traceBox, unusedBox, h('div', { class: 'pc-actions' }, skipBtn));

  function outputBody(o) {
    return [
      h('div', {}, h('strong', {}, o.label), ': ', o.decided ? h('span', { class: 'pc-value', 'data-testid': 'pc-value' }, o.display) : h('em', {}, 'not decided yet')),
      o.decided ? h('div', { class: 'pc-cite', 'data-testid': 'pc-cite' }, `Decided by ${o.step}: ${o.source}`) : null,
      o.decided && o.basis ? h('div', { class: 'pc-cite' }, o.basis === 'execution' ? 'Worked out from the facts given.' : `The same in every tested completion (${o.basis}).`) : null,
      !o.decided && o.needs ? h('div', { class: 'pc-cite' }, `Needs ${o.needs}.`) : null,
      !o.decided && o.options ? h('ul', {}, o.options.map((x) => h('li', {}, `${x.display}${x.when ? ` when ${whenText(x.when)}` : ''} (step ${x.step}, ${x.count} case${x.count === 1 ? '' : 's'})`))) : null,
      !o.decided && o.open ? h('div', { class: 'pc-cite' }, `Too open to list every outcome (${o.open.reason}).`) : null,
    ];
  }

  function paint() {
    try {
      // a goal of null is the person's choice of "Every output", never a cue to fall back to the primary goal
      view = model.consultView(program, state.facts, state.goal, { allOutputs: true });
    } catch (e) {
      view = null;
      resultShown = false;
      put(resultBox, resultHead, h('p', { class: 'alert', role: 'alert' }, `${e.code ?? 'Error'}: ${e.message}`));
      put(nextBox);
      nextView = null;
      return;
    }
    if (!resultShown) { put(resultBox, resultHead, verdict, outList, traceBox, unusedBox, h('div', { class: 'pc-actions' }, skipBtn)); resultShown = true; }
    const settled = view.outputs.every((o) => o.decided);
    resultBox.dataset.complete = String(view.complete);
    verdict.className = `pc-status${settled ? ' settled' : ''}`;
    setText(verdict, view.complete ? 'Finished: nothing is left to ask.' : settled ? 'Settled by the known facts. More facts would only matter to other outputs.' : view.completions ? `Open: ${view.completions} completion${view.completions === 1 ? '' : 's'} of the missing facts were tested.` : 'Open: more facts are needed.');
    // one <li> per output, rebuilt only when what it says changed
    const names = view.outputs.map((o) => o.name);
    for (const [name, li] of outputItems) if (!names.includes(name)) { li.remove(); outputItems.delete(name); }
    view.outputs.forEach((o, i) => {
      let li = outputItems.get(o.name);
      if (!li) { li = h('li', { 'data-output': o.name }); outputItems.set(o.name, li); }
      if (outList.children[i] !== li) outList.insertBefore(li, outList.children[i] ?? null);
      const cls = o.decided ? 'decided' : '';
      if (li.className !== cls) li.className = cls;
      patch(li, JSON.stringify([o.decided, o.label, o.display, o.step, o.source, o.basis, o.needs, o.options, o.open]), () => outputBody(o));
    });
    traceBox.hidden = view.trace.length === 0;
    setText(traceSummary, `Steps checked (${view.trace.length})`);
    patch(traceList, JSON.stringify(view.trace.map((t) => [t.id, t.value, t.source])), () => view.trace.map((t) => h('li', {}, h('strong', {}, t.id), ` = ${JSON.stringify(t.value)}. ${t.source}`)));
    unusedBox.hidden = !showSkipped;
    if (showSkipped) {
      patch(unusedBox, JSON.stringify(view.unused), () => [h('h3', {}, 'Steps on the path that were not needed'),
        view.unused.length ? h('ul', { class: 'pc-trace' }, view.unused.map((u) => h('li', { class: 'pc-cite', 'data-unused': u.id }, h('strong', {}, u.id), ` (for ${u.output}): ${u.source}`))) : h('p', { class: 'meta' }, 'Every step on the path was needed.')]);
    }
    skipBtn.setAttribute('aria-pressed', String(showSkipped));
    setText(skipBtn, showSkipped ? 'Hide unused branches' : 'Show unused branches');
    paintNext();
    paintShare();
  }

  // ---- the next question ----------------------------------------------------------------------------------------------------
  // The question panel and its control are kept while the same input is being asked; only its texts follow the answer.
  let nextView = null;
  const finishedNote = h('div', { class: 'notice', role: 'status', 'data-testid': 'pc-finished' });
  function ask() {
    const q = view?.next;
    if (!q || !nextView) return;
    const r = nextView.ctl.read();
    if (!r.ok) { nextView.ctl.focus(); return; }
    state.facts = { ...state.facts, [q.input]: r.value };
    retire();
    syncForm();
    paint();
    announce(`Answered ${q.label}`);
    (nextBox.querySelector('[data-testid=pc-next-prompt]') ?? resultBox.querySelector('#pc-result-h'))?.focus();
  }
  function paintNext() {
    if (!view.next) {
      nextView = null;
      setText(finishedNote, view.complete
        ? 'Finished. Every output is decided and the policy asks nothing more.'
        : 'No further question can settle this goal.');
      if (nextBox.firstChild !== finishedNote || nextBox.childNodes.length !== 1) put(nextBox, finishedNote);
      return;
    }
    const q = view.next;
    if (!nextView || nextView.input !== q.input) {
      const ctl = controls.inputControl(h, policy, q.input, undefined, { optional: false, idPrefix: 'pc-next' });
      ctl.input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && ctl.input.tagName !== 'TEXTAREA') { e.preventDefault(); ask(); } });
      const prompt = h('strong', {});
      const promptBox = h('p', { tabindex: -1, 'data-testid': 'pc-next-prompt' }, prompt);
      const reason = h('p', { class: 'meta', 'data-testid': 'pc-next-reason' });
      const cite = h('div', {});
      nextView = { input: q.input, ctl, prompt, reason, cite };
      put(nextBox, h('div', { class: 'panel pc-suggested' },
        h('h2', { id: 'pc-next-h' }, 'Next question'), promptBox, reason, cite,
        ctl.el, h('div', { class: 'pc-actions' }, h('button', { type: 'button', 'data-testid': 'pc-answer', onclick: ask }, 'Answer'))));
    }
    setText(nextView.prompt, q.prompt);
    setText(nextView.reason, q.reason);
    // The citation is the owner's when they gave one. A step reached by running the policy is shown apart, as evidence.
    patch(nextView.cite, JSON.stringify([q.clause, q.evidence]), () => (q.clause
      ? h('p', { class: 'pc-cite', 'data-testid': 'pc-next-cite' }, `Asked by ${q.clause.id}: ${q.clause.source}`)
      : q.evidence ? h('p', { class: 'pc-cite', 'data-testid': 'pc-next-evidence' }, `Execution evidence, not a citation by the question's author: this input is used by step ${q.evidence.id}: ${q.evidence.source}`) : null));
  }

  // ---- share and return ---------------------------------------------------------------------------------------------------
  const shareHead = h('h2', { id: 'pc-share-h' }, 'Share or return this case');
  const shareBody = h('div', {});
  const precedentText = h('p', { class: 'meta', 'data-testid': 'pc-prec-text' });
  put(shareBox, shareHead, shareBody);
  function paintShare() {
    const bundled = subject.example !== 'draft';
    const goalOut = view.outputs.find((o) => o.name === state.goal);
    const canProtect = view.complete && Boolean(goalOut?.decided);
    const canReturn = Boolean(state.origin) && view.complete;
    if (canProtect) setText(precedentText, `Keep ${goalOut.label} = ${goalOut.display} for these facts as your own precedent. Later amendments of the working policy are reviewed against it, and one that changes it is reported as a loss. The choice is yours and is recorded only in this browser.`);
    patch(shareBody, JSON.stringify([bundled, state.link, canReturn, canProtect, canProtect ? state.goal : null]), () => {
      const parts = [];
      if (bundled) {
        const out = h('div', { class: 'pc-link' });
        const make = async () => {
          try {
            const codec = await getCodec();
            const code = codec.encode(policy, { facts: state.facts, goal: state.goal });
            state.link = code;
            state.sent = { code, example: subject.example, section: subject.section, edition: subject.edition };
            ctx.replaceUrl({ kind: 'consult', ...subject, code });
            const url = ctx.absoluteUrl({ kind: 'consult', ...subject, code });
            const field = h('input', { type: 'text', readonly: true, value: url, 'aria-label': 'Case link', 'data-testid': 'pc-link-url', onfocus: (e) => e.target.select() });
            put(out, h('p', { class: 'meta' }, `Case code (${code.length} characters): `, h('code', { 'data-testid': 'pc-code' }, code)), field,
              h('button', { type: 'button', class: 'secondary', onclick: async () => { try { await navigator.clipboard.writeText(url); say('', 'Link copied.'); } catch { field.select(); say('', 'Select the link and copy it.'); } } }, 'Copy link'),
              h('a', { href: url, target: '_blank', rel: 'noopener', 'data-testid': 'pc-open-link' }, 'Open shared case'));
            sigs.set(shareBody, JSON.stringify([bundled, code, canReturn, canProtect, canProtect ? state.goal : null]));
            delete shareBox.dataset.stale;
            announce('Case link created');
          } catch (e) { put(out, h('p', { class: 'alert', role: 'alert' }, e.message)); }
        };
        parts.push(h('p', { class: 'meta' }, 'A compact code carries the answers and the goal. Whoever opens it gets this policy from this server, and the code is refused unless it matches this exact policy text.'),
          h('div', { class: 'pc-actions' }, h('button', { type: 'button', 'data-testid': 'pc-create-link', onclick: make }, 'Create case link')), out);
        if (state.link) make();
      } else {
        parts.push(h('p', { class: 'meta' }, 'A working policy is not bundled, so it has no compact code. Use a portable case or an offline file.'));
      }
      parts.push(h('p', {}, h('a', { href: ctx.url({ kind: 'tool', tool: 'share', example: subject.example, section: subject.section, edition: subject.edition }), 'data-testid': 'pc-more-share', onclick: (e) => { if (e.button === 0 && !e.metaKey && !e.ctrlKey) { e.preventDefault(); ctx.go({ kind: 'tool', tool: 'share', example: subject.example, section: subject.section, edition: subject.edition }); } } }, 'Portable case, offline calculator and returned proofs')));
      // returning a finished case to whoever sent the code
      if (canReturn) {
        const box = h('div', { class: 'pc-link', 'data-testid': 'pc-return' });
        const make = async (save) => {
          const [shareMod, codec] = await Promise.all([ctx.lib('public-calculation/share.mjs', 'return'), getCodec()]);
          const sealed = shareMod.portableCase(policy, state.facts, { goal: state.goal });
          const request = shareMod.requestOf({ code: state.origin.code, example: state.origin.example, section: state.origin.section, policy, edition: state.origin.edition, decode: codec.tryDecode });
          const proof = shareMod.buildReturn(request, sealed);
          const text = JSON.stringify(proof);
          const area = h('textarea', { readonly: true, rows: 4, 'aria-label': 'Return proof', 'data-testid': 'pc-proof' });
          area.value = text;
          put(box, area);
          if (save) download(`return-${proof.proof.slice(0, 12)}.json`, JSON.stringify(proof, null, 2), 'application/json');
          announce('Return proof made');
          return proof;
        };
        parts.push(h('h3', {}, 'Return it to the sender'), h('p', { class: 'meta' }, 'You opened this from a case code. A return proof carries your finished case so the sender can check it against their policy.'),
          h('div', { class: 'pc-actions' }, h('button', { type: 'button', 'data-testid': 'pc-make-proof', onclick: () => make(false) }, 'Make return proof'), h('button', { type: 'button', class: 'secondary', onclick: () => make(true) }, 'Download return proof')), box);
      }
      // keep a finished answer as the owner's own precedent: the policy must keep giving it
      if (canProtect) {
        const name = h('input', { id: 'pc-prec-name', type: 'text', value: `${subject.example}-${state.goal}-1`, autocomplete: 'off', 'data-testid': 'pc-prec-name' });
        const msg = h('p', { 'aria-live': 'polite', 'data-testid': 'pc-prec-msg', class: 'meta' });
        parts.push(h('h3', {}, 'Protect this answer'), precedentText,
          h('div', { class: 'row' }, h('div', { class: 'field' }, h('label', { for: 'pc-prec-name' }, 'Precedent name'), name)),
          h('div', { class: 'pc-actions' }, h('button', { type: 'button', class: 'secondary', 'data-testid': 'pc-prec-save', onclick: async () => {
            try {
              const [amend] = await ctx.helpers('amend');
              const out = view.outputs.find((o) => o.name === state.goal);
              const working = subject.example === 'draft' && state.draft ? state.draft.policy : policy;
              const r = amend.addPrecedent(working, { id: name.value.trim(), facts: state.facts, expected: { [state.goal]: out.value } });
              const keptBase = subject.example === 'draft' && state.draft ? state.draft.base : structuredClone(policy);
              ctx.setDraft({ policy: r.policy, base: keptBase, ...ctx.keepProfile(keptBase) });
              msg.textContent = 'Saved in the working policy. Review it from Author, or amend the policy and review the amendment.';
              announce('Precedent saved');
            } catch (e) { msg.textContent = e.code === 'BAD_PRECEDENT' ? `${e.message} Answer every fact first.` : `${e.code ? `${e.code}: ` : ''}${e.message}`; }
          } }, 'Save as my precedent')), msg);
      }
      return parts;
    });
    delete shareBox.dataset.stale;
  }

  paintPicker();
  paint();
  host.dataset.consultReady = 'true';
  return { destroy() { /* no listeners outside the section's own elements */ } };
}
