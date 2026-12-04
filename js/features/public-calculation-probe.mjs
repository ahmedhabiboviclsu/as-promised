// Probe section: what would change the answer, what each input does, and a search over two inputs for counterexamples
// (cells where changing both gives an answer that neither single change explains). The owner picks the intended outcome
// of a counterexample before it is saved as a precedent; nothing is saved on the strength of the search alone.
import { announce } from '../lib/dom.mjs';
import { pager, factsText } from './public-calculation-ui.mjs';

const show = (v) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v));

function parseTarget(type, text, info) {
  const t = text.trim();
  if (t === '') return undefined;
  switch (type?.type) {
    case 'money': { const n = info.parseMinor(t, type.currency); if (n === null) throw new Error(`Enter an exact amount in ${type.currency}, for example 3.00.`); return n; }
    case 'integer': case 'quantity': if (!/^-?\d+$/.test(t)) throw new Error('Enter a whole number (raw units).'); return Number(t);
    case 'boolean': if (t !== 'true' && t !== 'false') throw new Error('Enter true or false.'); return t === 'true';
    default: return t;
  }
}

export async function mount(ctx, host, route) {
  const { h, put, say } = ctx;
  const subject = route.example ? { example: route.example, section: route.section, edition: route.edition ?? 'archived' } : ctx.state.subject ?? { example: 'library', section: 'after', edition: 'archived' };
  const key = `${subject.example}/${subject.section}`;
  const [info, amend] = await ctx.helpers('policy-info', 'amend');
  const explore = await ctx.typed('public-explore');
  let entry;
  try { entry = await ctx.useSubject(subject); } catch (e) { host.replaceChildren(h('div', { class: 'alert', role: 'alert' }, e.message)); return {}; }
  const { policy, program } = entry;
  const state = ctx.state;
  if (state.caseKey !== key) { ctx.resetCase({}, null, null); state.caseKey = key; state.link = null; }
  const specs = info.inputSpecs(policy);
  const outs = info.outputNames(policy);
  if (!state.goal || !outs.includes(state.goal)) state.goal = info.defaultGoal(policy) ?? outs[0];

  const caseBox = h('section', { class: 'panel', 'aria-labelledby': 'pc-pr-case-h' });
  const whatIfBox = h('section', { class: 'panel', 'aria-labelledby': 'pc-pr-wi-h' });
  const oneBox = h('section', { class: 'panel', 'aria-labelledby': 'pc-pr-one-h' });
  const twoBox = h('section', { class: 'panel', 'aria-labelledby': 'pc-pr-two-h' });
  // The paired probe (before and after together) is its own box, after the four tools above; see public-calculation-pair-probe.mjs.
  const pairBox = h('section', { class: 'panel', 'aria-labelledby': 'pc-pp-h', 'data-testid': 'pc-pair' });
  host.replaceChildren(caseBox, whatIfBox, oneBox, twoBox, pairBox);

  function paintCase() {
    const goalSel = h('select', { id: 'pc-pr-goal', 'data-testid': 'pc-pr-goal' }, outs.map((o) => h('option', { value: o, selected: o === state.goal }, o)));
    goalSel.addEventListener('change', () => { state.goal = goalSel.value; paintWhatIf(); });
    const missing = specs.filter((s) => !Object.hasOwn(state.facts, s.name)).map((s) => s.name);
    put(caseBox, h('h2', { id: 'pc-pr-case-h' }, 'The case to probe'),
      h('p', { class: 'meta' }, `${entry.title}. Probes start from the answers given in Consult; set them there first.`),
      h('p', { 'data-testid': 'pc-pr-facts' }, Object.keys(state.facts).length ? `Facts: ${factsText(state.facts, 400)}` : 'No facts yet.'),
      missing.length ? h('p', { class: 'meta' }, `Not answered: ${missing.join(', ')}.`) : null,
      h('div', { class: 'field' }, h('label', { for: 'pc-pr-goal' }, 'Goal output'), goalSel),
      h('p', {}, h('a', { href: ctx.url({ kind: 'consult', ...subject, code: null }), onclick: (e) => { if (e.button === 0 && !e.metaKey && !e.ctrlKey) { e.preventDefault(); ctx.go({ kind: 'consult', ...subject, code: null }); } } }, 'Change the facts in Consult')));
  }

  // ---- what would change the answer ---------------------------------------------------------------------------------------
  function paintWhatIf() {
    const target = h('input', { id: 'pc-wi-target', type: 'text', autocomplete: 'off', spellcheck: 'false', 'data-testid': 'pc-wi-target', 'aria-describedby': 'pc-wi-target-help' });
    const size = h('select', { id: 'pc-wi-size', 'data-testid': 'pc-wi-size' }, [['1', 'one input'], ['2', 'up to two inputs']].map(([v, t]) => h('option', { value: v, selected: v === '2' }, t)));
    const out = h('div', { 'aria-live': 'polite', 'data-testid': 'pc-wi-out' });
    const run = () => {
      try {
        const type = program.outputTypes[state.goal];
        const t = parseTarget(type, target.value, info);
        const r = explore.whatIfTyped(program, state.facts, { goal: state.goal, ...(t === undefined ? {} : { target: t }), limits: { maxEdits: Number(size.value) } });
        const view = (v) => (v === undefined || v === null ? 'unknown' : info.formatValue(v, type));
        put(out,
          h('p', { class: 'meta' }, `Now: ${view(r.base?.output)}${r.alreadySatisfied ? '. This already is the wanted answer.' : ''}. Smallest change size found: ${r.size ?? 'none'}${r.exhaustive ? ' (searched every candidate value)' : ' (some values were sampled, so this is not a proof that nothing smaller exists)'}.`),
          r.edits?.length ? pager(h, r.edits, (e, i) => h('li', { 'data-edit': String(i) },
            e.changes.map((c) => `${c.fact}: ${c.from === null ? 'not answered' : show(c.from)} \u2192 ${show(c.to)}`).join('; '), ` gives ${view(e.outcome)}. `,
            h('button', { type: 'button', class: 'secondary', onclick: () => { ctx.resetCase({ ...state.facts, ...Object.fromEntries(e.changes.map((c) => [c.fact, c.to])) }, state.goal, null); ctx.go({ kind: 'consult', ...subject, code: null }); } }, 'Use these facts in Consult')), { label: 'edits' })
            : h('p', { class: 'meta', 'data-testid': 'pc-wi-none' }, 'No change of that size gives a different answer.'));
        announce(`${r.edits?.length ?? 0} changes found`);
      } catch (e) { put(out, h('p', { class: 'alert', role: 'alert', 'data-testid': 'pc-wi-error' }, `${e.code ? `${e.code}: ` : ''}${e.message}`)); }
    };
    put(whatIfBox, h('h2', { id: 'pc-pr-wi-h' }, 'What would change the answer?'),
      h('form', { onsubmit: (e) => { e.preventDefault(); run(); } },
        h('div', { class: 'row' },
          h('div', { class: 'field' }, h('label', { for: 'pc-wi-target' }, 'Wanted answer (optional)'), target, h('span', { id: 'pc-wi-target-help', class: 'help' }, `Leave empty for any different answer. ${program.outputTypes[state.goal]?.type === 'money' ? 'Money as 3.00.' : ''}`)),
          h('div', { class: 'field' }, h('label', { for: 'pc-wi-size' }, 'Change at most'), size)),
        h('div', { class: 'pc-actions' }, h('button', { type: 'submit', 'data-testid': 'pc-wi-run' }, 'Find changes'))), out);
  }

  // ---- one input -----------------------------------------------------------------------------------------------------------------
  function paintOne() {
    const sel = h('select', { id: 'pc-one-input', 'data-testid': 'pc-one-input' }, specs.filter((s) => s.kind !== 'list').map((s) => h('option', { value: s.name }, s.name)));
    const out = h('div', { 'aria-live': 'polite', 'data-testid': 'pc-one-out' });
    const run = () => {
      try {
        const type = program.outputTypes[state.goal];
        const r = explore.probeTyped(program, state.facts, { goal: state.goal, focus: [sel.value] });
        const p = r.probes[0];
        if (!p) { put(out, h('p', { class: 'meta' }, 'This input does not appear in the probe.')); return; }
        const fmt = (v) => info.formatValue(v, type);
        put(out,
          h('p', { 'data-testid': 'pc-one-summary' }, p.affects.length ? `${sel.value} changes ${p.affects.join(', ')}${p.sampled ? ' (values were sampled)' : ''}.` : `${sel.value} does not change ${state.goal} for these facts.`),
          p.boundaries?.length ? h('ul', { 'data-testid': 'pc-one-boundaries' }, p.boundaries.map((b) => h('li', {}, `${b.output} switches from ${fmt(b.from)} at ${b.last} to ${fmt(b.to)} at ${b.first}${b.exact ? ' (exact)' : ''}.`))) : null,
          h('div', { class: 'tablewrap' }, h('table', {}, h('caption', {}, `${sel.value}: tested values`), h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Value'), h('th', { scope: 'col' }, state.goal))),
            h('tbody', {}, p.tested.map((t) => h('tr', { class: t.current ? 'current' : '' }, h('td', {}, show(t.value), t.current ? ' (current)' : ''), h('td', {}, fmt(t.outputs[state.goal])))))))
        );
      } catch (e) { put(out, h('p', { class: 'alert', role: 'alert' }, `${e.code ? `${e.code}: ` : ''}${e.message}`)); }
    };
    put(oneBox, h('h2', { id: 'pc-pr-one-h' }, 'Ask about one input'),
      h('form', { onsubmit: (e) => { e.preventDefault(); run(); } }, h('div', { class: 'row' }, h('div', { class: 'field' }, h('label', { for: 'pc-one-input' }, 'Input'), sel)),
        h('div', { class: 'pc-actions' }, h('button', { type: 'submit', 'data-testid': 'pc-one-run' }, 'What does this input do?'))), out);
  }

  // ---- two inputs ----------------------------------------------------------------------------------------------------------------
  function paintTwo() {
    const names = specs.filter((s) => s.kind !== 'list').map((s) => s.name);
    const mk = (id, v) => h('select', { id, 'data-testid': id }, names.map((n) => h('option', { value: n, selected: n === v }, n)));
    const a = mk('pc-two-a', names[0]), b = mk('pc-two-b', names[1] ?? names[0]);
    const out = h('div', { 'aria-live': 'polite', 'data-testid': 'pc-two-out' });
    const run = () => {
      if (a.value === b.value) { put(out, h('p', { class: 'alert', role: 'alert' }, 'Pick two different inputs.')); return; }
      try {
        const type = program.outputTypes[state.goal];
        const fmt = (v) => info.formatValue(v, type);
        const r = explore.probeTyped(program, state.facts, { goal: state.goal, focus: [a.value, b.value], interactions: true });
        const cells = r.interactions?.[0]?.found ?? [];
        const base = r.base?.outputs?.[state.goal];
        put(out, h('p', { 'data-testid': 'pc-two-summary' }, `${r.interactions?.[0]?.cells ?? 0} combinations of ${a.value} and ${b.value} were tested. ${cells.length} give an answer that neither change alone explains${r.truncated ? ' (the search hit its budget)' : ''}.`),
          cells.length ? pager(h, cells, (c, i) => {
            const id = `pc-cx-${i}`;
            const values = [...new Set([c.together, c.onlyFirst, c.onlySecond, base].filter((x) => x !== undefined))];
            const picked = h('select', { id, 'aria-label': `Intended ${state.goal} for counterexample ${i + 1}`, 'data-testid': 'pc-cx-intended' }, values.map((v) => h('option', { value: JSON.stringify(v), selected: v === c.together }, fmt(v))));
            const name = h('input', { type: 'text', value: `cx-${i + 1}`, 'aria-label': 'Precedent name', autocomplete: 'off', 'data-testid': 'pc-cx-name' });
            const msg = h('span', { 'aria-live': 'polite', 'data-testid': 'pc-cx-msg' });
            return h('li', { 'data-cx': String(i), class: 'pc-card' },
              h('strong', {}, Object.entries(c.at).map(([k, v]) => `${k} = ${show(v)}`).join(' and ')), `: together ${fmt(c.together)}; only ${a.value} changed ${fmt(c.onlyFirst)}; only ${b.value} changed ${fmt(c.onlySecond)}; as given ${base === undefined ? 'unknown' : fmt(base)}.`,
              h('div', { class: 'row' }, h('div', { class: 'field' }, h('label', { for: id }, 'Which answer do you intend here?'), picked), h('div', { class: 'field' }, h('label', {}, 'Precedent name', name))),
              h('div', { class: 'pc-actions' }, h('button', { type: 'button', 'data-testid': 'pc-cx-save', onclick: () => {
                try {
                  const facts = { ...state.facts, ...c.at };
                  const missing = specs.filter((s) => facts[s.name] === undefined).map((s) => s.name);
                  if (missing.length) throw new Error(`Answer ${missing.join(', ')} in Consult first: a precedent needs a complete case.`);
                  const working = state.draft && subject.example === 'draft' ? state.draft.policy : policy;
                  const r2 = amend.addPrecedent(working, { id: name.value.trim(), facts, expected: { [state.goal]: JSON.parse(picked.value) } });
                  const keptBase = state.draft && subject.example === 'draft' ? state.draft.base : structuredClone(policy);
                  ctx.setDraft({ policy: r2.policy, base: keptBase, ...ctx.keepProfile(keptBase) });
                  state.subject = { example: 'draft', section: 'current' };
                  msg.textContent = r2.holds ? ' Saved as a precedent in the working policy. It holds today.' : ` Saved, but the policy gives ${fmt(r2.current[state.goal])} today, so Review will report it as lost until the policy is fixed.`;
                  announce('Precedent saved');
                } catch (e) { msg.textContent = ` ${e.message}`; }
              } }, 'Save as my precedent'), msg));
          }, { label: 'counterexamples', wrap: 'ol', attrs: { class: 'pc-cards' } }) : null,
          h('p', { class: 'meta' }, 'A saved precedent is your choice, recorded in this browser in the working policy. It is not an approval by anyone else, and the review treats it as a promise the policy must keep.'));
      } catch (e) { put(out, h('p', { class: 'alert', role: 'alert', 'data-testid': 'pc-two-error' }, `${e.code ? `${e.code}: ` : ''}${e.message}`)); }
    };
    put(twoBox, h('h2', { id: 'pc-pr-two-h' }, 'Search two inputs for counterexamples'),
      h('form', { onsubmit: (e) => { e.preventDefault(); run(); } },
        h('div', { class: 'row' }, h('div', { class: 'field' }, h('label', { for: 'pc-two-a' }, 'First input'), a), h('div', { class: 'field' }, h('label', { for: 'pc-two-b' }, 'Second input'), b)),
        h('div', { class: 'pc-actions' }, h('button', { type: 'submit', 'data-testid': 'pc-two-run' }, 'Search'))), out);
  }

  paintCase(); paintWhatIf(); paintOne(); paintTwo();
  try {
    const pair = await import('./public-calculation-pair-probe.mjs');
    await pair.paint(ctx, pairBox, subject, state);
  } catch (e) {
    pairBox.replaceChildren(h('h2', { id: 'pc-pp-h' }, 'Probe before and after together'), h('p', { class: 'alert', role: 'alert', 'data-testid': 'pc-pp-unavailable' }, `This part could not start: ${e.message}`));
  }
  return { destroy() {} };
}
