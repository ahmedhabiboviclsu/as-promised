// Editors for the receipt and the two schedules. Drafts hold the raw text of each field, so a
// half-typed or wrong value is shown to the core library for validation instead of being
// silently corrected here.
import { h } from '../lib/dom.mjs';

export const CATEGORIES = ['meals', 'lodging'];
export const DISRUPTION_LABELS = { delay: 'Delay', cancelled: 'Cancellation', on_time: 'On time' };

const text = (n) => String(n);
export const receiptDraft = (r) => ({
  disruption: r.disruption, expenseType: r.expenseType, claimedCents: text(r.claimedCents), voucherCents: text(r.voucherCents),
});
export const scheduleDraft = (s) => ({
  version: s.version,
  terms: Object.fromEntries(CATEGORIES.map((c) => [c, { rateBps: text(s.terms[c].rateBps), capCents: text(s.terms[c].capCents) }])),
});

// A digit string becomes a number; anything else is passed through so validation rejects it.
const num = (s) => (/^\d{1,9}$/.test(s.trim()) ? Number(s.trim()) : s);
export const receiptFromDraft = (d) => ({
  disruption: d.disruption, expenseType: d.expenseType, claimedCents: num(d.claimedCents), voucherCents: num(d.voucherCents),
});
export const scheduleFromDraft = (d) => ({
  version: d.version.trim(),
  terms: Object.fromEntries(CATEGORIES.map((c) => [c, { rateBps: num(d.terms[c].rateBps), capCents: num(d.terms[c].capCents) }])),
});

let uid = 0;
function field(label, control, help) {
  const id = `ex-f${++uid}`;
  control.id = id;
  const helpId = help ? `${id}-h` : null;
  if (helpId) control.setAttribute('aria-describedby', helpId);
  return h('div', { class: 'field ex-field' }, h('label', { for: id }, label), help ? h('span', { class: 'help', id: helpId }, help) : null, control);
}

function textInput(value, onChange, testid, numeric) {
  const el = h('input', { type: 'text', value, autocomplete: 'off', spellcheck: 'false', 'data-testid': testid, inputmode: numeric ? 'numeric' : null });
  el.addEventListener('input', () => onChange(el.value));
  return el;
}

function select(options, value, onChange, testid) {
  const el = h('select', { 'data-testid': testid }, options.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
  el.addEventListener('change', () => onChange(el.value));
  return el;
}

export function receiptForm(draft, onChange) {
  return h('div', { class: 'ex-grid' },
    field('Disruption', select(Object.entries(DISRUPTION_LABELS), draft.disruption, (v) => { draft.disruption = v; onChange(); }, 'receipt-disruption'), 'Only delay and cancellation are reimbursed.'),
    field('Expense type', select([['meals', 'Meals'], ['lodging', 'Lodging']], draft.expenseType, (v) => { draft.expenseType = v; onChange(); }, 'receipt-type')),
    field('Claimed (cents)', textInput(draft.claimedCents, (v) => { draft.claimedCents = v; onChange(); }, 'receipt-claimed', true), 'Whole cents, 0 to 1000000. 10000 is $100.00.'),
    field('Vouchers already received (cents)', textInput(draft.voucherCents, (v) => { draft.voucherCents = v; onChange(); }, 'receipt-voucher', true), 'Whole cents, 0 to 1000000. Deducted last; the result never goes below zero.'));
}

// `side` is 'base' or 'proposed'; it only names the test ids.
export function scheduleForm(side, draft, onChange) {
  return h('div', { class: 'ex-grid' },
    field('Version', textInput(draft.version, (v) => { draft.version = v; onChange(); }, `${side}-version`), 'A new version label is required whenever terms change.'),
    CATEGORIES.map((c) => h('fieldset', { class: 'ex-terms' },
      h('legend', {}, c === 'meals' ? 'Meals' : 'Lodging'),
      field('Rate (basis points)', textInput(draft.terms[c].rateBps, (v) => { draft.terms[c].rateBps = v; onChange(); }, `${side}-${c}-rate`, true), '0 to 10000. 10000 pays 100%.'),
      field('Cap (cents)', textInput(draft.terms[c].capCents, (v) => { draft.terms[c].capCents = v; onChange(); }, `${side}-${c}-cap`, true), '0 to 1000000.'))));
}

// Reads a File as text, refusing anything larger than `max` characters.
export async function readFileText(file, max = 64_000) {
  if (file.size > max * 4) throw new Error(`The file is larger than ${max} characters.`);
  const t = await file.text();
  if (t.length > max) throw new Error(`The file is larger than ${max} characters.`);
  return t.replace(/^\uFEFF/, '');
}
