// Interview settings of the working policy, in the Author section: the outcome an interview resolves first, and for each
// input the question to ask, why it matters and at most one cited step. No JSON is written. The change itself is made
// by public-calculation/interview-settings.mjs and checked by the typed compiler; this file only shows the form, the
// errors and the result.
//
//   mount(ctx, host, { saveSettings(policy), startFrom(policy, base, how), check(policy) }) -> { paint(), destroy() }
//
// The settings are saved into the working policy through `saveSettings`, which Author uses for every save, so the
// working policy's base, named cases and rate result stay. A bundled book is never edited: its copy becomes the working
// policy through `startFrom`, and only when there is no working policy yet, so an existing one is not replaced.
import { announce } from '../lib/dom.mjs';

const VERSIONS = ['before', 'after', 'broad'];
const VERSION_TEXT = { before: 'before (baseline)', after: 'after (amended)', broad: 'broad (wider amendment)' };

export async function mount(ctx, host, { saveSettings, startFrom, check }) {
  const { h, put, state } = ctx;
  const [settings, info] = await ctx.helpers('interview-settings', 'policy-info');
  const { SETTING_TEXT_MAX, InterviewError, applyInterviewSettings, interviewSettings } = settings;

  let dead = false;
  let form = null;        // { primary, inputs: { [name]: { prompt, reason, clause } } }: what is on screen, saved or not
  let formOf = null;      // the working policy text the form was read from
  let errors = new Map(); // "<input>.prompt" | "<input>.reason" | "<input>.clause" | "primaryGoal" | "" -> message
  let notice = null;      // text of the last save, kept until the owner edits the form again
  let ids = new Map();    // field key -> id of its control, for focus after an error

  const errorId = (key) => `pc-is-err-${key.replace(/[^A-Za-z0-9_-]/g, '-')}`;
  const fieldFor = (id, key, label, control, help) => {
    ids.set(key, id);
    const helpId = `${id}-help`;
    if (help) control.setAttribute('aria-describedby', `${helpId} ${errorId(key)}`);
    else control.setAttribute('aria-describedby', errorId(key));
    const err = h('span', { class: 'pc-error', id: errorId(key), 'data-error-for': key }, errors.get(key) ?? '');
    return h('div', { class: 'field' }, h('label', { for: id }, label), control, help ? h('span', { class: 'help', id: helpId }, help) : null, err);
  };
  const touched = () => {
    if (!notice) return;
    notice = null;
    host.querySelector('[data-testid=is-status]')?.remove();
  };

  const fromPolicy = (policy) => {
    const s = interviewSettings(policy);
    return { primary: s.primary, inputs: Object.fromEntries(s.inputs.map((i) => [i.name, { prompt: i.prompt, reason: i.reason, clause: i.clause }])) };
  };

  function citeText(s, clause) {
    if (!clause) return 'Cites nothing: the question is asked without a reference to the policy.';
    const step = s.steps.find((x) => x.id === clause);
    return step ? `Cited: ${step.id}: ${step.source}` : `Cites ${clause}, which is not a step of this policy.`;
  }

  function save(d, s) {
    let next;
    try {
      next = applyInterviewSettings(d.policy, { primary: form.primary, questions: form.inputs });
      check(next);
    } catch (err) {
      const problems = err instanceof InterviewError ? err.problems : [{ field: '', message: `The policy does not compile: ${err.code ? `${err.code}: ` : ''}${err.message}` }];
      errors = new Map(problems.map((p) => [p.field ?? '', p.message]));
      notice = null;
      paint();
      const target = ids.get(problems[0]?.field ?? '');
      (target ? host.querySelector(`#${target}`) : host.querySelector('[data-testid=is-error]'))?.focus();
      announce(`Not saved. ${problems[0].message}`);
      return;
    }
    errors = new Map();
    notice = `Saved to the working policy. Fingerprint ${info.fingerprintOf(next).slice(0, 16)}.`;
    saveSettings(next);
    announce('Interview settings saved');
    host.querySelector('[data-testid=is-status]')?.focus();
  }

  function workingForm(d, s) {
    const primary = h('select', { id: 'pc-is-primary', 'data-testid': 'is-primary', 'aria-describedby': 'pc-is-primary-help' },
      h('option', { value: '' }, 'Default order'),
      s.outputs.map((o) => h('option', { value: o.name }, o.label === o.name ? o.name : `${o.label} (${o.name})`)));
    primary.value = form.primary;
    primary.addEventListener('change', () => { form.primary = primary.value; touched(); });

    const inputs = s.inputs.map((inp, i) => {
      const f = form.inputs[inp.name] ?? (form.inputs[inp.name] = { prompt: '', reason: '', clause: '' });
      const pid = `pc-is-${i}-prompt`, rid = `pc-is-${i}-reason`, cid = `pc-is-${i}-clause`;
      const prompt = h('input', { id: pid, type: 'text', autocomplete: 'off', maxlength: SETTING_TEXT_MAX, 'data-testid': `is-prompt-${inp.name}` });
      prompt.value = f.prompt;
      prompt.addEventListener('input', () => { f.prompt = prompt.value; touched(); });
      const reason = h('input', { id: rid, type: 'text', autocomplete: 'off', maxlength: SETTING_TEXT_MAX, 'data-testid': `is-reason-${inp.name}` });
      reason.value = f.reason;
      reason.addEventListener('input', () => { f.reason = reason.value; touched(); });
      const cite = h('p', { class: 'pc-cite', id: `${cid}-cite`, 'data-testid': `is-cite-${inp.name}`, 'aria-live': 'polite' }, citeText(s, f.clause));
      const clause = h('select', { id: cid, 'data-testid': `is-clause-${inp.name}`, 'aria-describedby': `${cid}-cite` },
        h('option', { value: '' }, 'No reference'),
        s.steps.map((st) => h('option', { value: st.id }, `${st.id}: ${st.source}`)));
      clause.value = f.clause;
      clause.addEventListener('change', () => { f.clause = clause.value; cite.textContent = citeText(s, f.clause); touched(); });
      return h('fieldset', { 'data-testid': `is-input-${inp.name}` },
        h('legend', {}, inp.label),
        h('p', { class: 'meta' }, `Input ${inp.name}.`),
        fieldFor(pid, `${inp.name}.prompt`, 'Question to ask', prompt, 'Shown in Consult as the next question. With no reason and no reference, the generated question is used.'),
        fieldFor(rid, `${inp.name}.reason`, 'Why this input matters', reason, 'Shown under the question in Consult.'),
        fieldFor(cid, `${inp.name}.clause`, 'Cited clause (optional)', clause, 'The step whose source text Consult cites as the reason for asking.'),
        cite,
        h('div', { class: 'pc-actions' }, h('button', { type: 'button', class: 'secondary', 'data-testid': `is-generated-${inp.name}`, onclick: () => {
          form.inputs[inp.name] = { prompt: '', reason: '', clause: '' };
          notice = null;
          paint();
          host.querySelector(`#${pid}`)?.focus();
        } }, 'Use the generated question')));
    });

    const summary = errors.size
      ? h('div', { class: 'alert', role: 'alert', tabindex: -1, 'data-testid': 'is-error' },
        h('p', {}, `The settings were not saved. ${errors.size === 1 ? 'One thing needs' : `${errors.size} things need`} fixing:`),
        h('ul', {}, [...errors].map(([, message]) => h('li', {}, message))))
      : null;

    return h('form', { 'data-testid': 'is-form', novalidate: true, onsubmit: (e) => { e.preventDefault(); save(d, s); } },
      summary,
      h('fieldset', {}, h('legend', {}, 'Outcome first'),
        fieldFor('pc-is-primary', 'primaryGoal', 'Outcome to resolve first', primary,
          'Consult asks about this output first. Default order asks about the only output, or about every output when there are several.')),
      h('fieldset', {}, h('legend', {}, 'Questions'),
        inputs.length ? inputs : h('p', { class: 'meta' }, 'This policy has no inputs to ask about.')),
      h('div', { class: 'pc-actions' },
        h('button', { type: 'submit', 'data-testid': 'is-save' }, 'Save interview settings'),
        h('button', { type: 'button', class: 'secondary', 'data-testid': 'is-undo', onclick: () => {
          form = fromPolicy(d.policy); errors = new Map(); notice = null; paint(); announce('Unsaved changes undone');
        } }, 'Undo unsaved changes')));
  }

  function bookPanel(hasDraft) {
    const examples = (state.examples ?? []).filter((e) => Array.isArray(e.sections) && e.sections.some((x) => VERSIONS.includes(x)));
    const book = h('select', { id: 'pc-is-book', 'data-testid': 'is-book' }, examples.map((e) => h('option', { value: e.name }, e.title)));
    const version = h('select', { id: 'pc-is-book-version', 'data-testid': 'is-book-version' });
    const fillVersions = () => {
      const ex = examples.find((e) => e.name === book.value);
      version.replaceChildren(...(ex?.sections ?? []).filter((s) => VERSIONS.includes(s)).map((s) => h('option', { value: s }, VERSION_TEXT[s])));
    };
    book.addEventListener('change', fillVersions);
    fillVersions();
    const out = h('div', { 'aria-live': 'polite', 'data-testid': 'is-book-out' });
    const start = h('button', { type: 'button', 'data-testid': 'is-start-book', disabled: hasDraft, onclick: async () => {
      try {
        const ex = await ctx.rt.example(book.value);
        const policy = ex.policies?.[version.value];
        if (!policy) throw new Error(`${ex.title} has no ${version.value} version.`);
        const base = version.value === 'before' ? null : ex.policies.before ?? null;
        startFrom(structuredClone(policy), base ? structuredClone(base) : null, `Copied ${ex.title} (${version.value}) to the working policy.`);
      } catch (e) {
        put(out, h('p', { class: 'alert', role: 'alert' }, e.message));
      }
    } }, 'Start the working policy from this book');
    return h('fieldset', { 'data-testid': 'is-book-panel' },
      h('legend', {}, 'Named book'),
      h('p', { class: 'meta' }, 'A bundled book is never changed. Its copy becomes the working policy, and its questions can then be edited above.'),
      h('div', { class: 'row' },
        fieldFor('pc-is-book', 'book', 'Book', book, null),
        fieldFor('pc-is-book-version', 'book-version', 'Version', version, null)),
      hasDraft ? h('p', { class: 'meta', 'data-testid': 'is-book-blocked' }, 'A working policy is already in use. Clear it in the Working policy section first, so that this copy does not replace it.') : null,
      h('div', { class: 'pc-actions' }, start),
      out);
  }

  function paint() {
    if (dead) return;
    ids = new Map();
    const d = state.draft;
    if (!d) {
      form = null; formOf = null; errors = new Map(); notice = null;
      put(host, h('h2', { id: 'pc-is-h' }, 'Interview settings'),
        h('p', { class: 'meta', 'data-testid': 'is-none' }, 'Needs a working policy. Build one or import one, or start one from a named book below.'),
        bookPanel(false));
      return;
    }
    const current = JSON.stringify(d.policy);
    if (!form || formOf !== current) { form = fromPolicy(d.policy); formOf = current; errors = new Map(); }
    const s = interviewSettings(d.policy);
    const status = notice
      ? h('p', { class: 'notice', role: 'status', tabindex: -1, 'data-testid': 'is-status' }, notice, ' ',
        h('a', { class: 'button secondary', href: ctx.url({ kind: 'consult', example: 'draft', section: 'current', code: null }), 'data-testid': 'is-open-consult',
          onclick: (e) => { if (e.button === 0 && !e.metaKey && !e.ctrlKey) { e.preventDefault(); ctx.go({ kind: 'consult', example: 'draft', section: 'current', code: null }); } } }, 'See the questions in Consult'))
      : null;
    put(host, h('h2', { id: 'pc-is-h' }, 'Interview settings'),
      h('p', { class: 'meta', 'data-testid': 'is-target' }, `Working policy "${d.policy.name ?? '(unnamed)'}". These settings change only the outcome an interview resolves first and the questions it asks. Inputs, steps, outputs, precedents and expected results stay as they are.`),
      status,
      workingForm(d, s),
      bookPanel(true));
  }

  paint();
  return {
    paint,
    destroy() { dead = true; },
  };
}
