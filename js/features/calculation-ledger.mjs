// Ledger rows: editable fact values for one policy, evaluated by the engine.
// A row never carries a result of its own; every outcome comes from
// prepared.run / prepared.prove / prepared.counterexamples. Totals are added
// by the engine too (a generated one-line `sum` policy), not by JavaScript.
import { isCalcError } from './calculation-engine.mjs';

export const MAX_ROWS = 200;
export const PROVE_LIMIT = 1000;

// Default editor value for one declared fact (text for typed values, boolean for bool).
export function defaultValue(decl) {
  if (decl.type === 'bool') return false;
  if (decl.type === 'enum') return decl.values?.[0] ?? '';
  if (decl.type === 'list') return [];
  return '';
}

export function blankItem(decl) {
  return Object.fromEntries(Object.entries(decl.item).map(([k, d]) => [k, defaultValue(d)]));
}

export function newRow(facts, id, label = '') {
  return { id, label, facts: Object.fromEntries(facts.map((d) => [d.name, defaultValue(d)])), unknown: [], expect: '' };
}

// Keep what still fits when the policy changes: same fact name and type keeps its value.
export function rebaseRow(row, facts) {
  const next = newRow(facts, row.id, row.label);
  next.expect = row.expect ?? '';
  for (const d of facts) {
    if (!(d.name in row.facts)) continue;
    const v = row.facts[d.name];
    if (d.type === 'list' ? Array.isArray(v) : d.type === 'bool' ? typeof v === 'boolean' : typeof v === 'string') next.facts[d.name] = v;
  }
  next.unknown = (row.unknown ?? []).filter((n) => facts.some((d) => d.name === n && d.type !== 'list'));
  return next;
}

const blank = (v) => typeof v === 'string' && v.trim() === '';

// Engine input from editor values: blank entries are omitted (the engine then reports what is missing).
export function engineFacts(facts, row) {
  const known = {};
  const unknown = new Set(row.unknown ?? []);
  for (const d of facts) {
    if (unknown.has(d.name) || !(d.name in row.facts)) continue;
    const v = row.facts[d.name];
    if (d.type === 'list') {
      known[d.name] = (v ?? []).map((item) => Object.fromEntries(Object.entries(item).filter(([, x]) => !blank(x)).map(([k, x]) => [k, typeof x === 'string' ? x.trim() : x])));
    } else if (!blank(v)) known[d.name] = typeof v === 'string' ? v.trim() : v;
  }
  return known;
}

const failure = (e) => ({ kind: 'error', code: e.code, message: e.message, ...(e.detail?.fact ? { fact: e.detail.fact } : {}) });

// -> { kind: 'run', report } | { kind: 'prove', proof } | { kind: 'error', code, message }, plus `expectation`.
export function evaluateRow(prepared, facts, row) {
  const known = engineFacts(facts, row);
  const hasUnknown = (row.unknown ?? []).length > 0;
  let out;
  try {
    out = hasUnknown ? { kind: 'prove', proof: prepared.prove(known, { limit: PROVE_LIMIT }) } : { kind: 'run', report: prepared.run(known) };
  } catch (e) {
    if (!isCalcError(e)) throw e;
    return failure(e);
  }
  const expected = (row.expect ?? '').trim();
  if (expected) {
    try {
      out.expectation = { expected, ...prepared.counterexamples(known, expected, { limit: PROVE_LIMIT, max: 5 }) };
    } catch (e) {
      if (!isCalcError(e)) throw e;
      out.expectation = { expected, error: e.message };
    }
  }
  return out;
}

// The single value a row contributes to totals, as display text, or null.
export function settledDisplay(outcome) {
  if (outcome.kind === 'run') return outcome.report.display;
  if (outcome.kind === 'prove' && outcome.proof.status === 'determined') return outcome.proof.outcome;
  return null;
}

const MONEY = /^(-?\d+(?:\.\d+)?)\s+([A-Z]{3})$/;

// -> { totals: [{ currency, display, rows }], skipped: [{ id, label, why }] }
export function ledgerTotals(api, rows, outcomes) {
  const byCur = new Map();
  const skipped = [];
  rows.forEach((row, i) => {
    const text = settledDisplay(outcomes[i]);
    const m = text && MONEY.exec(text);
    const label = row.label || row.id;
    if (!m) {
      const o = outcomes[i];
      skipped.push({ id: row.id, label, why: o.kind === 'error' ? `error ${o.code}` : text ? 'not an amount of money' : o.kind === 'prove' ? `not settled (${o.proof.status})` : 'no result' });
      return;
    }
    if (!byCur.has(m[2])) byCur.set(m[2], []);
    byCur.get(m[2]).push(text);
  });
  const totals = [];
  for (const [currency, amounts] of byCur) {
    const n = amounts.length;
    const sum = api.prepare({
      schema: 'calc-policy/1', name: 'ledger-total',
      facts: { amounts: { type: 'list', max: n, item: { amount: { type: 'money', cur: currency } } } },
      result: { op: 'sum', list: { fact: 'amounts' }, as: 'r', max: n, empty: { money: `0 ${currency}` }, body: { op: 'get', from: { var: 'r' }, field: 'amount' } },
    });
    totals.push({ currency, display: sum.run({ amounts: amounts.map((amount) => ({ amount })) }).display, rows: n });
  }
  return { totals, skipped };
}

// Describes the one-line explanation of unknown facts for a prove() result.
export function describeProof(proof) {
  const scope = proof.scope?.kind === 'bounded-completions'
    ? `Checked ${proof.scope.completions} combination${proof.scope.completions === 1 ? '' : 's'} of the declared values for: ${Object.keys(proof.scope.domains).join(', ')}. Values outside those declared are not covered.`
    : 'Uses only the known facts.';
  return { scope };
}
