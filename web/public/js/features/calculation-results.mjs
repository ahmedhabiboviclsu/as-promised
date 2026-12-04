// Read-only views of engine output: result, deciding sources, exact rounding,
// known/unknown outcomes and expectation checks. Text only; values from
// policies are never parsed as markup.
import { h } from '../lib/dom.mjs';
import { describeProof } from './calculation-ledger.mjs';

const assignText = (a) => Object.entries(a).map(([k, v]) => `${k} = ${v}`).join(', ') || 'no unknown facts';

function sourceList(title, items, hint) {
  if (!items?.length) return null;
  return h('div', {},
    h('h4', { class: 'calc-sub' }, title),
    hint ? h('p', { class: 'meta' }, hint) : null,
    h('ul', { class: 'calc-sources' }, items.map((s) => h('li', {},
      h('strong', {}, s.source), s.text ? h('span', {}, ` \u2013 ${s.text}`) : null,
      h('span', { class: 'calc-id' }, ` [${s.kind} ${s.id}]`)))));
}

function arithmetic(steps) {
  if (!steps?.length) return null;
  return h('div', {},
    h('h4', { class: 'calc-sub' }, 'Arithmetic and rounding'),
    h('div', { class: 'tablewrap' }, h('table', { class: 'calc-arith' },
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Step'), h('th', { scope: 'col' }, 'Rounding'), h('th', { scope: 'col' }, 'Used for result'))),
      h('tbody', {}, steps.map((s) => h('tr', {},
        h('td', {}, h('code', {}, s.step)),
        h('td', {}, s.rounding ? `${s.rounding.mode.replace('_', ' ')}, ${s.rounding.places} decimal place${s.rounding.places === 1 ? '' : 's'}${s.rounding.tie ? ', exact tie' : ''}` : 'exact, none'),
        h('td', {}, s.onResultPath ? 'yes' : 'no (evaluated, not on the path)')))))));
}

export function reportView(report) {
  return h('div', { class: 'calc-working' },
    sourceList('Decided by', report.deciding, 'The clauses, rates and calendars on the path that produced this value.'),
    sourceList('Evaluated but not used', report.executed),
    sourceList('Only in branches that did not apply', report.references),
    arithmetic(report.arithmetic));
}

export function expectationView(exp, opts = {}) {
  if (!exp) return null;
  if (exp.error) return h('p', { class: 'alert', role: 'alert' }, `Expectation could not be checked: ${exp.error}`);
  if (exp.found.length === 0) {
    return h('p', { class: 'check ok' }, exp.complete
      ? `\u2713 Expected "${exp.expected}" holds in all ${exp.checked} checked case${exp.checked === 1 ? '' : 's'}.`
      : `Expected "${exp.expected}" held in the ${exp.checked} cases checked, but the check is incomplete${exp.reason ? ` (${exp.reason})` : ''}.`);
  }
  return h('div', { class: 'check fail' },
    h('p', {}, `\u2717 Expected "${exp.expected}" fails. Counterexample${exp.found.length === 1 ? '' : 's'}:`),
    h('ul', {}, exp.found.map((f) => h('li', {}, `${assignText(f.assignment)} gives ${f.outcome} `, opts.onSave ? h('button', { type: 'button', class: 'secondary', 'data-save-counterexample': '', onclick: () => opts.onSave(f) }, 'Save as a case\u2026') : null))));
}

export function proofView(proof) {
  const { scope } = describeProof(proof);
  const needed = proof.needed?.length ? proof.needed.join(', ') : 'none';
  if (proof.status === 'determined') {
    return h('div', {},
      h('p', { class: 'calc-result' }, h('span', { class: 'chip s-upheld' }, '\u2713 Settled'), ' ', h('strong', { class: 'calc-value' }, proof.outcome)),
      h('p', { class: 'meta' }, `Every allowed value of the unknown facts (${needed}) gives this result. ${scope}`),
      proof.report ? reportView(proof.report) : null);
  }
  if (proof.status === 'depends') {
    return h('div', {},
      h('p', { class: 'calc-result' }, h('span', { class: 'chip s-undecided' }, '? Depends'), ' on ', h('strong', {}, needed)),
      h('div', { class: 'tablewrap' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Possible result'), h('th', { scope: 'col' }, 'Cases'), h('th', { scope: 'col' }, 'Example'))),
        h('tbody', {}, proof.outcomes.map((o) => h('tr', {}, h('td', {}, h('strong', {}, o.outcome)), h('td', {}, String(o.count)), h('td', {}, assignText(o.example))))))),
      h('p', { class: 'meta' }, scope));
  }
  return h('div', {},
    h('p', { class: 'calc-result' }, h('span', { class: 'chip s-missing-input' }, `! ${proof.status === 'incomplete' ? 'Too many cases' : 'Cannot settle'}`)),
    h('p', {}, proof.reason ?? ''),
    proof.status === 'undetermined' ? h('p', { class: 'meta' }, 'Give the unknown fact a value, or use a policy that declares its allowed values (a "domain"). Yes/no and fixed-choice facts always have one.') : null);
}

export function outcomeView(outcome, opts = {}) {
  if (outcome.kind === 'error') {
    return h('div', { class: 'alert', role: 'alert' },
      h('span', { class: 'chip s-reversed' }, '\u2717 Cannot calculate'), ' ', outcome.message, h('span', { class: 'calc-id' }, ` [${outcome.code}]`));
  }
  const main = outcome.kind === 'run'
    ? h('div', {},
      h('p', { class: 'calc-result' }, h('span', { class: 'chip s-upheld' }, '\u2713 Result'), ' ', h('strong', { class: 'calc-value' }, outcome.report.display),
        h('span', { class: 'meta' }, ` (${outcome.report.value.type}${outcome.report.value.currency ? ` ${outcome.report.value.currency}` : ''})`)),
      reportView(outcome.report))
    : proofView(outcome.proof);
  return h('div', {}, main, expectationView(outcome.expectation, opts));
}
