// Review section: the before/after examples and the owner's own amendments. Runs typed/public-review.mjs in this page and
// shows what an amendment loses (protected promises and expectations), what changes, what only changes its explanation
// (evidence-only), and which sources and rate rows the changed cases actually reach.
import { announce } from '../lib/dom.mjs';
import { pager, stats, factsText } from './public-calculation-ui.mjs';

const cites = (list, n = 6) => (list.length ? `${list.slice(0, n).join(', ')}${list.length > n ? ` and ${list.length - n} more` : ''}` : 'none');
const show = (v) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v));
const outputsText = (o) => Object.entries(o ?? {}).map(([k, v]) => `${k}=${show(v)}`).join(', ');

export async function mount(ctx, host, route) {
  const { h, put, say } = ctx;
  const [amend, info] = await ctx.helpers('amend', 'policy-info');
  const examples = ctx.state.examples ?? [];
  let example = route.example ?? ctx.state.subject?.example ?? 'library';
  let section = route.section && route.section !== 'before' ? route.section : (example === 'draft' ? 'current' : 'after');
  if (example === 'draft' && !ctx.state.draft) { example = 'library'; section = 'after'; }
  ctx.state.intended ??= {}; // fingerprint pair -> profile with the owner's recorded intent
  let summary = null;
  let profile = null;

  const form = h('section', { class: 'panel', 'aria-labelledby': 'pc-rv-h' });
  const out = h('div', { 'data-testid': 'pc-review-result', 'aria-live': 'polite' });
  host.replaceChildren(form, out);

  const exSel = h('select', { id: 'pc-rv-example', 'data-testid': 'pc-rv-example' }, examples.map((e) => h('option', { value: e.name, selected: e.name === example }, e.title)),
    ctx.state.draft ? h('option', { value: 'draft', selected: example === 'draft' }, 'Working policy against its base') : null);
  const secSel = h('select', { id: 'pc-rv-section', 'data-testid': 'pc-rv-section' });
  const fill = () => {
    const name = exSel.value;
    const opts = name === 'draft' ? ['current'] : (examples.find((e) => e.name === name)?.sections ?? []).filter((s) => s !== 'before');
    put(secSel, opts.map((s) => h('option', { value: s, selected: s === section }, s === 'current' ? 'working policy' : s === 'after' ? 'after (amended)' : 'broad (wider amendment)')));
  };
  fill();
  exSel.addEventListener('change', () => { section = exSel.value === 'draft' ? 'current' : 'after'; fill(); });
  put(form, h('h2', { id: 'pc-rv-h' }, 'Review an amendment'),
    h('p', { class: 'meta' }, 'A review evaluates every case on the baseline and on the amended policy and compares. The baseline never changes; an expectation or a protected precedent that the amendment breaks is a loss, whoever the amendment helps.'),
    h('form', { onsubmit: (e) => { e.preventDefault(); example = exSel.value; section = secSel.value; ctx.go({ kind: 'tool', tool: 'review', example, section }, { replace: true }); } },
      h('div', { class: 'row' }, h('div', { class: 'field' }, h('label', { for: 'pc-rv-example' }, 'Amendment'), exSel), h('div', { class: 'field' }, h('label', { for: 'pc-rv-section' }, 'Version'), secSel)),
      h('div', { class: 'pc-actions' }, h('button', { type: 'submit', 'data-testid': 'pc-rv-run' }, 'Run review'))));

  async function load() {
    if (example === 'draft') {
      const d = ctx.state.draft;
      if (!d?.base) return { error: 'The working policy has no base to compare with. Amend an example or the working policy in Author first.' };
      const key = `${info.fingerprintOf(d.base)}:${info.fingerprintOf(d.policy)}`;
      profile = ctx.state.intended[key] ?? d.profile ?? amend.sampleProfile(d.base, { also: [d.policy] });
      return { before: d.base, after: d.policy, profile, key, named: d.profile ? profile.cases.map((c) => c.id).filter((id) => d.profile.cases.some((x) => x.id === id)) : [], title: `Working policy ${d.policy.name ?? ''}` };
    }
    const ex = await ctx.rt.example(example);
    const after = ex.policies[section];
    if (!after) return { error: `${ex.title} has no ${section} version.` };
    profile = ex.profile;
    return { before: ex.policies.before, after, profile, key: null, title: `${ex.title} (${section})` };
  }

  async function run() {
    put(out, h('p', { class: 'meta' }, 'Reviewing...'));
    await new Promise((r) => setTimeout(r, 0));
    const t0 = performance.now();
    let src;
    try {
      src = await load();
      if (src.error) { put(out, h('p', { class: 'alert', role: 'alert' }, src.error)); return; }
      summary = amend.reviewAmendment(src.before, src.after, src.profile);
    } catch (e) {
      put(out, h('p', { class: 'alert', role: 'alert', 'data-testid': 'pc-rv-error' }, `The review could not run: ${e.code ?? 'error'}: ${e.message}`));
      return;
    }
    paint(src, performance.now() - t0);
  }

  function paint(src, ms) {
    const s = summary;
    const failed = s.verdict !== 'passed';
    const unadj = s.unadjudicated;
    const intendable = example === 'draft' ? unadj.filter((u) => u.id && src.profile.cases.some((c) => c.id === u.id)) : [];
    const protectedChanges = unadj.length - intendable.length;
    put(out,
      h('section', { class: 'panel', 'aria-labelledby': 'pc-rv-res-h' },
        h('h2', { id: 'pc-rv-res-h', tabindex: -1 }, src.title),
        h('p', { class: `pc-status ${failed ? 'refused' : 'settled'}`, 'data-testid': 'pc-verdict', role: 'status' }, failed
          ? `Review failed: ${s.loss.length} lost, ${unadj.length} changed without an expectation that authorizes it.`
          : 'Review passed: every protected expectation holds and every change is authorized.'),
        stats(h, [[`${s.counts.total} cases (${s.mode})`], [`${s.counts.changed} changed`], [`${s.counts.evidenceOnly} evidence only`], [`${s.counts.unchanged} unchanged`], [`${s.loss.length} lost`, s.loss.length > 0]]),
        h('p', { class: 'meta' }, `Reviewed in ${Math.round(ms)} ms in this page. Baseline ${s.fingerprints?.before?.slice(0, 12) ?? ''}, amended ${s.fingerprints?.after?.slice(0, 12) ?? ''}. ${s.profile.cases} profile cases.`),
        src.named?.length ? h('p', { class: 'meta', 'data-testid': 'pc-rv-named' }, `The cases are the named cases kept with the working policy: ${cites(src.named, 12)}.`) : null),
      section_('pc-loss', 'Lost: broken promises and expectations', s.loss.length
        ? pager(h, s.loss, (f) => h('li', { 'data-code': f.code, 'data-case': f.id ?? '', 'data-source': f.sourceId ?? '' }, h('strong', {}, `${f.code} `), `${f.sourceId ?? f.id ?? 'a case'} (${f.source ?? ''}): `, `${f.message}. Facts: ${factsText(f.facts)}`), { label: 'losses' })
        : h('p', { class: 'meta' }, 'Nothing is lost.')),
      unadj.length ? section_('pc-unadjudicated', 'Changed without an expectation', h('div', {},
        h('p', { class: 'meta' }, 'The review never accepts a changed answer by itself. An owner who intends a change records it; that adds an expected value to the review profile, not to the policy.'),
        pager(h, unadj, (f) => h('li', { 'data-case': f.id ?? '' }, `${f.id ?? 'a case'} changes ${f.changedOutputs.join(', ')}. Facts: ${factsText(f.facts)}`), { label: 'cases' }),
        intendable.length ? h('div', { class: 'pc-actions' }, h('button', { type: 'button', 'data-testid': 'pc-rv-intend', onclick: () => intend(src, intendable) }, `I intend these ${intendable.length} changes`)) : null,
        example === 'draft' && protectedChanges > 0 ? h('p', { class: 'meta', 'data-testid': 'pc-rv-protected' }, `${protectedChanges} of these ${protectedChanges === 1 ? 'is' : 'are'} a protected precedent or an example outside the sample profile. Marking it as intended would rewrite an earlier expectation, which is the policy owner's decision: fix the policy, or ask the owner to change the precedent.`) : null)) : null,
      section_('pc-changed', `Changed outputs (${s.changed.length})`, s.changed.length
        ? pager(h, s.changed, (c) => h('li', { 'data-case': c.id ?? '' }, h('strong', {}, c.id ?? 'unnamed case'), `: ${outputsText(c.before)} \u2192 ${outputsText(c.after)}. Deciding ${show(c.beforeDeciding)} \u2192 ${show(c.afterDeciding)}. ${factsText(c.facts)}`), { label: 'changes' })
        : h('p', { class: 'meta' }, 'No output changes.')),
      section_('pc-evidence-only', `Evidence only (${s.evidenceOnly.length})`, h('div', {},
        h('p', { class: 'meta' }, 'Same outputs, different explanation: the deciding step or the evidence behind the value changed.'),
        s.evidenceOnly.length ? pager(h, s.evidenceOnly, (c) => h('li', { 'data-case': c.id ?? '' }, h('strong', {}, c.id ?? 'unnamed case'), `: ${outputsText(c.after)} stays; deciding ${show(c.beforeDeciding)} \u2192 ${show(c.afterDeciding)}. ${factsText(c.facts)}`), { label: 'cases' }) : h('p', { class: 'meta' }, 'None.'))),
      reach(s));
    announce(failed ? 'Review failed' : 'Review passed');
    out.querySelector('#pc-rv-res-h')?.focus();
  }

  const section_ = (testid, title, body) => h('section', { class: 'panel', 'data-testid': testid }, h('h2', {}, title), body);

  function reach(s) {
    const r = s.reach;
    const srcRows = r.sources.length ? h('div', { class: 'tablewrap' }, h('table', { 'data-testid': 'pc-reach-sources' },
      h('caption', {}, 'Edited sources and the cases that exercise them'),
      h('thead', {}, h('tr', {}, ['Step', 'Before', 'After', 'Cases reached', 'Which'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, r.sources.map((x) => h('tr', { 'data-step': x.id }, h('td', {}, x.id), h('td', { class: 'pc-diff-before' }, x.before), h('td', { class: 'pc-diff-after' }, x.after), h('td', { class: 'num' }, String(x.cases)), h('td', {}, cites(x.coveredBy))))))) : h('p', { class: 'meta' }, 'No step source was edited.');
    const rows = r.rateRows.length ? h('div', { class: 'tablewrap' }, h('table', { 'data-testid': 'pc-reach-rows' },
      h('caption', {}, 'Rate rows and the cases that look them up'),
      h('thead', {}, h('tr', {}, ['Table', 'Row', 'Changed', 'Cases reached', 'Which'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, r.rateRows.slice(0, 200).map((x) => h('tr', { 'data-row': x.row }, h('td', {}, x.table), h('td', {}, x.row), h('td', {}, x.changed ? 'yes' : 'no'), h('td', { class: 'num' }, String(x.cases)), h('td', {}, cites(x.coveredBy))))))) : null;
    const res = r.resources.filter((x) => !r.rateRows.some((y) => y.table === x.id));
    return section_('pc-reach', 'Reach of the edits', h('div', {}, srcRows, rows,
      rows && r.rateRows.length > 200 ? h('p', { class: 'meta' }, `Showing the first 200 of ${r.rateRows.length} rate rows.`) : null,
      res.length ? h('ul', {}, res.map((x) => h('li', {}, `${x.kind} ${x.id}: ${x.cases} case${x.cases === 1 ? '' : 's'} (${cites(x.coveredBy)})`))) : null,
      r.uncovered.length ? h('p', { class: 'alert', role: 'alert', 'data-testid': 'pc-uncovered' }, `Not reached by any case: ${r.uncovered.join(', ')}. Add a case that exercises it before trusting this amendment.`) : h('p', { class: 'meta' }, 'Every edited source and rate row is reached by at least one case.')));
  }

  function intend(src, items) {
    const next = amend.markIntended(src.profile, summary.changed.filter((c) => items.some((i) => i.id === c.id)));
    ctx.state.intended[src.key] = next;
    announce(`${items.length} changes recorded as intended`);
    say('', `Recorded by you as intended: ${items.length} changes. This changes the review profile only.`);
    run();
  }

  await run();
  return { destroy() {} };
}
