// Builds the desk view for one booking from a data model (catalog-model.mjs or synthetic-model.mjs).
// Every outcome, deciding rule and trace row comes from model.evaluate(), which runs the checked engine.
// This file compares, counts and formats; it never decides.
//
// Top level of the view is the CLI booking shape {booking: ref, route, facts, kind, outcome, deciding, trace, winners}
// for the repaired (current) policy, plus:
//   decision   the complete decision: {kind, outcome, label, explanation, deciding, winners, trace, counterfactual}
//   label      the published name of the outcome (the same as decision.label)
//   share      the signed link of the selected verdict, or the reason sharing is refused
//   clauses    every clause of the live book in public order, full source text
// The guided extras (selected, bookings, results, exceptions, regression, changes, passengers, sentence, downloads)
// are unchanged in meaning.
import { RulebookError } from './errors.mjs';
import { outcomeExplanation, outcomeLabel, publicIndex, sortIds } from './public.mjs';
import { shareVerdict } from './share.mjs';

export const POLICY_KEYS = ['original', 'scoped', 'broad'];
export const SCHEMA = 'guided-desk/3';
const MAX_COMBINATIONS = 5000;
const MAX_COLLATERAL = 50;

export const listBookings = (model) => model.bookings.map((b) => ({ id: b.id, route: b.route, label: b.label, facts: { ...b.facts }, expected: b.expected, target: b.target }));
export const findBooking = (model, id) => (typeof id === 'string' ? model.bookings.find((b) => b.id === id) ?? null : null);

/** kept / fixed / unfixed compare with the expectation; conflict and undecided mean no single answer. */
export function statusOf(result, expected, target = false) {
  if (result.kind === 'conflict') return 'conflict';
  if (result.kind !== 'decision' || expected == null) return 'undecided';
  if (target) return result.outcome === expected ? 'fixed' : 'unfixed';
  return result.outcome === expected ? 'kept' : 'reversed';
}

const evaluateAll = (model, facts) => Object.fromEntries(POLICY_KEYS.map((k) => [k, model.evaluate(k, facts)]));
const brief = (r) => ({ kind: r.kind, outcome: r.outcome, deciding: [...r.deciding] });
const differs = (a, b) => a.kind !== b.kind || a.outcome !== b.outcome;

/**
 * The nearest one-fact alternative under the live policy: among every single-fact change whose kind or outcome differs
 * from the selected facts, the one with the smallest public index (the numbering the share links use). Each public index
 * is unique, so no two alternatives tie. Returns {status:'none'} when no single change differs.
 */
export function nearestChange(model, facts, base) {
  const found = [];
  for (const field of Object.keys(model.inputs)) {
    for (const value of model.inputs[field]) {
      if (value === facts[field]) continue;
      const alt = { ...facts, [field]: value };
      const r = model.evaluate('scoped', alt);
      if (r.kind === base.kind && r.outcome === base.outcome) continue;
      found.push({ field, from: facts[field], to: value, index: publicIndex(model.inputs, alt), facts: alt, r });
    }
  }
  if (found.length === 0) return { status: 'none', reason: 'No single-fact change gives a different outcome.', changes: null };
  found.sort((a, b) => a.index - b.index);
  const best = found[0];
  return {
    status: 'found',
    // `changes` is the established mapping: each changed fact name to the alternative value (false, 0 and '' are kept).
    // `change` is the optional field/from/to diagnostic for the same single change.
    changes: { [best.field]: best.to },
    change: { field: best.field, from: best.from, to: best.to },
    kind: best.r.kind,
    outcome: best.r.outcome,
    label: outcomeLabel(best.r.outcome),
    deciding: sortIds(best.r.deciding),
    index: best.index,
    facts: best.facts,
  };
}

function combinations(inputs) {
  const names = Object.keys(inputs);
  const total = names.reduce((n, k) => n * inputs[k].length, 1);
  if (!Number.isSafeInteger(total) || total > MAX_COMBINATIONS) return null;
  const out = [];
  const walk = (i, facts) => {
    if (i === names.length) { out.push({ ...facts }); return; }
    for (const v of inputs[names[i]]) walk(i + 1, { ...facts, [names[i]]: v });
  };
  walk(0, {});
  return out;
}

function regression(model, key, cases) {
  const rows = cases.map((c) => {
    const r = model.evaluate(key, c.facts);
    return { id: c.id, route: c.route ?? null, label: c.label, target: c.target, expected: c.expected, expectedBasis: c.expectedBasis, decision: r.outcome, kind: r.kind, status: statusOf(r, c.expected, c.target), deciding: [...r.deciding] };
  });
  const protectedRows = rows.filter((r) => !r.target);
  return {
    rows,
    protectedOk: protectedRows.every((r) => r.status === 'kept'),
    targetOk: rows.filter((r) => r.target).every((r) => r.status === 'fixed'),
    broken: protectedRows.filter((r) => r.status !== 'kept').map((r) => r.id),
  };
}

/** Every combination of the book's inputs: who changes under the repair, who changes under the broad exception only. */
function changesFor(model) {
  const all = combinations(model.inputs);
  if (!all) return { checked: false, total: null, repaired: [], broad: [], collateral: [], collateralTotal: 0, note: `The book has more than ${MAX_COMBINATIONS} input combinations, so they were not all compared.` };
  const registered = (facts) => model.bookings.find((b) => Object.keys(facts).every((k) => b.facts[k] === facts[k]))?.id ?? null;
  const repaired = [];
  const broad = [];
  const collateral = [];
  for (const facts of all) {
    const r = evaluateAll(model, facts);
    const row = { facts, original: brief(r.original), scoped: brief(r.scoped), broad: brief(r.broad), registered: registered(facts) };
    if (differs(r.original, r.scoped)) repaired.push(row);
    if (differs(r.original, r.broad)) broad.push(row);
    if (differs(r.scoped, r.broad)) collateral.push(row);
  }
  return { checked: true, total: all.length, repaired, broad, collateral: collateral.slice(0, MAX_COLLATERAL), collateralTotal: collateral.length };
}

function markdownReport(model, reg, changes) {
  const lines = [`# Protected regression: ${model.title}`, '', `Data: ${model.data.path} (${model.data.kind}, sha256 ${model.data.sha256})`, `Engine: ${model.data.helper}`, ''];
  if (model.data.synthetic) lines.push('**SYNTHETIC DATA. Not real policy.**', '');
  for (const key of POLICY_KEYS) {
    lines.push(`## ${model.labels[key]}`, '', '| Booking | Expected | Outcome | Result |', '| --- | --- | --- | --- |');
    for (const r of reg[key].rows) lines.push(`| ${r.id}${r.target ? ' (to fix)' : ''} | ${r.expected ?? 'none'} | ${r.decision ?? r.kind} | ${r.status} |`);
    lines.push('');
  }
  if (changes.checked) {
    lines.push('## Changed by the broad exception but not by the repaired policy', '');
    if (changes.collateralTotal === 0) lines.push('None.');
    for (const c of changes.collateral) lines.push(`- ${Object.entries(c.facts).map(([k, v]) => `${k}=${v}`).join(', ')}: ${c.scoped.outcome ?? c.scoped.kind} becomes ${c.broad.outcome ?? c.broad.kind}${c.registered ? ` (registered booking ${c.registered})` : ' (no registered booking or approved promise)'}`);
    lines.push('');
  }
  lines.push('Expected outcomes are not edited by this report. The catalog records no approval by a person.', '');
  return lines.join('\n');
}

export function buildDesk(model, ref) {
  const selected = findBooking(model, ref);
  if (!selected) throw new RulebookError(`Unknown booking ${String(ref).slice(0, 40)}.`, 'unknown_booking');

  const raw = evaluateAll(model, selected.facts);
  const results = Object.fromEntries(POLICY_KEYS.map((k) => [k, { ...raw[k], decision: raw[k].outcome, label: outcomeLabel(raw[k].outcome), expected: selected.expected, status: statusOf(raw[k], selected.expected, selected.target) }]));
  const live = results.scoped;

  const cases = [...model.bookings, ...model.extraCases];
  const reg = Object.fromEntries(POLICY_KEYS.map((k) => [k, regression(model, k, cases)]));
  const changes = changesFor(model);

  // Decision: the complete factual resolution under the repaired policy, with its nearest one-fact alternative.
  const nearest = nearestChange(model, selected.facts, live);
  const counterfactual = nearest.status === 'found'
    ? { ...nearest, share: shareVerdict(model, nearest.facts) }
    : nearest;
  if (nearest.status === 'found') delete counterfactual.facts;
  const decision = {
    kind: live.kind,
    outcome: live.outcome,
    label: outcomeLabel(live.outcome),
    explanation: outcomeExplanation(live.outcome),
    deciding: [...live.deciding],
    winners: live.winners,
    trace: live.trace,
    counterfactual,
  };
  const share = shareVerdict(model, selected.facts);

  const rowOf = (key, id) => reg[key].rows.find((r) => r.id === id);
  const passenger = (c) => (c ? {
    id: c.id, label: c.label, facts: { ...c.facts }, expected: c.expected,
    original: rowOf('original', c.id).decision, scoped: rowOf('scoped', c.id).decision, broad: rowOf('broad', c.id).decision,
    originalStatus: rowOf('original', c.id).status, scopedStatus: rowOf('scoped', c.id).status, broadStatus: rowOf('broad', c.id).status,
  } : null);
  const byFacts = (facts) => cases.find((c) => Object.keys(facts).every((k) => c.facts[k] === facts[k]));
  const fixCase = cases.find((c) => c.target) ?? byFacts(model.repair.facts);
  const protectCase = byFacts(model.protect.facts);
  const passengers = { fix: passenger(fixCase), preserve: passenger(protectCase), collateral: changes.collateral, collateralTotal: changes.collateralTotal };

  const changed = model.changedRuleIds;
  const primary = changed[0] ?? null;
  const ruleOf = (key) => (primary ? model.rule(key, primary) : null);
  const exceptions = {
    ruleId: primary,
    changedRuleIds: [...changed],
    original: ruleOf('original'),
    broad: ruleOf('broad'),
    scoped: ruleOf('scoped'),
    scopedApplies: live.deciding.some((id) => changed.includes(id)),
    proposal: true,
  };
  const noteParts = [];
  if (changes.checked) {
    noteParts.push(changes.collateralTotal === 0
      ? 'The broad sentence gives the same outcomes as the corrected one.'
      : `The broad sentence also changes ${changes.collateralTotal} other kind${changes.collateralTotal === 1 ? '' : 's'} of ticket that the corrected sentence leaves alone, and none of them is covered by a registered booking or an approved promise.`);
    noteParts.push('The corrected sentence names the fare, the ticket use and the delay it applies to.');
  } else noteParts.push(changes.note);
  const sentence = { ruleId: primary, before: exceptions.original?.source ?? null, broad: exceptions.broad?.source ?? null, after: exceptions.scoped?.source ?? null, note: noteParts.join(' ') };

  const sourceInfo = model.data.source;
  const view = {
    schema: SCHEMA,
    title: model.title,
    data: model.data,
    // CLI booking shape for the repaired policy (the public `as-promised decide` prints these fields)
    booking: selected.id,
    route: selected.route,
    facts: { ...selected.facts },
    kind: live.kind,
    outcome: live.outcome,
    label: decision.label,
    explanation: decision.explanation,
    deciding: [...live.deciding],
    trace: live.trace,
    winners: live.winners,
    decision,
    share,
    clauses: model.clauses,
    // guided extras
    selected: { id: selected.id, route: selected.route, label: selected.label, facts: { ...selected.facts }, expected: selected.expected, expectedBasis: selected.expectedBasis, target: selected.target },
    bookings: listBookings(model),
    results,
    exceptions,
    regression: reg,
    changes: { checked: changes.checked, total: changes.total, repaired: changes.repaired.length, broad: changes.broad.length, collateral: changes.collateralTotal },
    passengers,
    sentence,
    source: live.winners,
    sourceFile: { ...sourceInfo },
    expectation: 'The expected outcome of the repair target is the catalog scenario\'s. Every other booking is expected to keep the outcome it gets under the original policy. The catalog records no approval by a person.',
  };

  view.downloads = [
    { filename: 'airline-refunds-repaired-policy.json', type: 'application/json', text: `${JSON.stringify({ schema: 'guided-repaired-policy/1', proposal: true, approvedBy: null, synthetic: model.data.synthetic, data: { path: model.data.path, sha256: model.data.sha256 }, policy: model.liveBook }, null, 2)}\n` },
    { filename: `${selected.id}-decision-trace.json`, type: 'application/json', text: `${JSON.stringify({ schema: 'guided-trace/2', booking: selected.id, route: selected.route, facts: selected.facts, synthetic: model.data.synthetic, data: { path: model.data.path, sha256: model.data.sha256, source: sourceInfo }, results: Object.fromEntries(POLICY_KEYS.map((k) => [k, { kind: results[k].kind, outcome: results[k].outcome, deciding: results[k].deciding, trace: results[k].trace, winners: results[k].winners, status: results[k].status }])), counterfactual, share }, null, 2)}\n` },
    { filename: 'protected-regression.md', type: 'text/markdown', text: markdownReport(model, reg, changes) },
  ];
  if (model.sourceText) view.downloads.push({ filename: 'airline-refunds-policy.md', type: 'text/markdown', text: model.sourceText });
  return view;
}
