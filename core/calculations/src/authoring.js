// Authoring helpers for owner forms: turn a simple rate sheet or a common formula form into a policy.
// Output is an ordinary engine policy (plain JSON), so forms stay data, not code.
import { fail, ROUNDING_MODES } from './exact.js';
import { prepare } from './engine.js';

const need = (o, k, what) => (o && o[k] !== undefined && o[k] !== '' ? o[k] : fail('BAD_FORM', `${what} requires "${k}"`));
const rounding = (o) => {
  const m = need(o, 'rounding', 'form');
  if (!ROUNDING_MODES.includes(m)) fail('BAD_ROUNDING_MODE', `unknown rounding mode ${JSON.stringify(m)}`);
  return m;
};
const finish = (policy) => { prepare(policy); return policy; }; // validate before handing to the UI

// sheet: { name, currency, unit, rounding, source, rates:[{from,to?,rate,source}] }  (dated flat rate per unit)
//     or { ..., tiers:[{upTo|null, rate}] }                                           (graduated)
export function rateSheetToPolicy(sheet) {
  const cur = need(sheet, 'currency', 'rate sheet'), unit = need(sheet, 'unit', 'rate sheet');
  const mode = rounding(sheet), name = sheet.name || 'rate-sheet';
  const clauses = { 'rate-sheet': { source: need(sheet, 'source', 'rate sheet') } };
  if (sheet.rates && sheet.tiers) fail('BAD_FORM', 'give either dated rates or tiers, not both');
  const facts = { quantity: { type: 'qty', unit, min: 0 } };
  const policy = { schema: 'calc-policy/1', name, facts, clauses };
  let of;
  if (sheet.tiers) {
    policy.tiers = { sheet: { source: sheet.source, tiers: sheet.tiers.map((t) => ({ upTo: t.upTo == null ? null : `${t.upTo} ${unit}`, rate: `${t.rate} ${cur}/${unit}`, ...(t.source ? { source: t.source } : {}) })) } };
    of = { op: 'tiered', tiers: 'sheet', of: { fact: 'quantity' } };
  } else {
    if (!Array.isArray(sheet.rates) || !sheet.rates.length) fail('BAD_FORM', 'rate sheet needs rates or tiers');
    facts.asOf = { type: 'date' };
    policy.schedules = { sheet: { entries: sheet.rates.map((r) => ({ from: need(r, 'from', 'rate row'), to: r.to ?? null, value: `${need(r, 'rate', 'rate row')} ${cur}/${unit}`, source: need(r, 'source', 'rate row') })) } };
    of = { op: 'mul', args: [{ op: 'lookup', schedule: 'sheet', at: { fact: 'asOf' } }, { fact: 'quantity' }] };
  }
  policy.result = { cite: 'rate-sheet', op: 'round', mode, of };
  return finish(policy);
}

// Refund pro rata, with named exceptions (each a yes/no fact) that refund in full.
export function prorationPolicy(form) {
  const cur = need(form, 'currency', 'proration form'), unit = need(form, 'unit', 'proration form');
  const facts = { price: { type: 'money', cur, min: 0 }, total: { type: 'qty', unit, min: 0 }, unused: { type: 'qty', unit, min: 0 } };
  const clauses = { proration: { source: need(form, 'source', 'proration form') } };
  const cases = [];
  for (const e of form.exceptions || []) {
    const id = need(e, 'id', 'exception');
    facts[id] = { type: 'bool' };
    clauses[id] = { source: need(e, 'source', 'exception'), ...(e.text ? { text: e.text } : {}) };
    cases.push({ cite: id, when: { fact: id }, then: { fact: 'price' } });
  }
  const prorata = { cite: 'proration', op: 'round', mode: rounding(form), of: { op: 'mul', args: [{ fact: 'price' }, { op: 'div', args: [{ fact: 'unused' }, { fact: 'total' }] }] } };
  return finish({ schema: 'calc-policy/1', name: form.name || 'proration', facts, clauses, result: cases.length ? { op: 'cases', cases, else: prorata } : prorata });
}

// fee = max(0, daysLate - grace) x rate, optionally capped.
export function lateFeePolicy(form) {
  const cur = need(form, 'currency', 'late-fee form'), rate = need(form, 'rate', 'late-fee form');
  const clauses = { 'late-fee': { source: need(form, 'source', 'late-fee form') } };
  const days = { op: 'max', args: [0, { op: 'sub', args: [{ fact: 'daysLate' }, form.graceDays ?? 0] }] };
  let fee = { op: 'mul', args: [{ rate: `${rate} ${cur}/day` }, { op: 'qty', unit: 'day', of: days }] };
  if (form.cap !== undefined) { clauses.cap = { source: need(form, 'capSource', 'late-fee form with cap') }; fee = { cite: 'cap', op: 'min', args: [fee, { money: `${form.cap} ${cur}` }] }; }
  return finish({ schema: 'calc-policy/1', name: form.name || 'late-fee', facts: { daysLate: { type: 'int', min: 0 } }, clauses, result: { cite: 'late-fee', op: 'round', mode: rounding(form), of: fee } });
}

// charge limited by a ceiling first, then reduced by a credit (never below zero).
export function capThenCreditPolicy(form) {
  const cur = need(form, 'currency', 'cap-then-credit form');
  return finish({
    schema: 'calc-policy/1', name: form.name || 'cap-then-credit',
    facts: { charge: { type: 'money', cur, min: 0 }, credit: { type: 'money', cur, min: 0 } },
    clauses: { ceiling: { source: need(form, 'ceilingSource', 'form') }, credit: { source: need(form, 'creditSource', 'form') } },
    defs: { capped: { cite: 'ceiling', op: 'min', args: [{ fact: 'charge' }, { money: `${need(form, 'ceiling', 'form')} ${cur}` }] } },
    result: { cite: 'credit', op: 'max', args: [{ money: `0 ${cur}` }, { op: 'sub', args: [{ ref: 'capped' }, { fact: 'credit' }] }] },
  });
}

// Owner form for consultation wording: returns a new policy; the question is validated by prepare().
export function setQuestion(policy, fact, { prompt, reason, source } = {}) {
  const q = { prompt, ...(reason ? { reason } : {}), ...(source ? { source } : {}) };
  return finish({ ...policy, questions: { ...(policy.questions || {}), [fact]: q } });
}
