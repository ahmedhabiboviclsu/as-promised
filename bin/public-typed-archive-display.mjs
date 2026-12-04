// Archived display of the public typed examples, used by `typed-example` for the archived edition: the title and description
// of each example, and the key order of its whole document. Policies, facts and profiles come from
// typed/examples-public/archived.mjs; this file holds only the display text and the order.
import { TypedError } from '../typed/errors.mjs';

const POLICY_ORDER = Object.freeze(['title', 'description', 'before', 'after', 'broad', 'facts', 'profile']);
const QUANTITY_ORDER = Object.freeze(['title', 'description', 'facts', 'before', 'after', 'profile']);

export const ARCHIVED_DISPLAY = Object.freeze({
  library: {
    title: 'Library lending',
    description: 'Give books two free overdue days. Preserve the equipment fee.',
    order: POLICY_ORDER,
  },
  reimbursement: {
    title: 'Travel reimbursement',
    description: 'Lower the meal ceiling from $75 to $50 and review 180 receipts.',
    order: POLICY_ORDER,
  },
  invoice: {
    title: 'Invoice payment',
    description: 'Count service lines, exclude hardware and apply one cap to the entire invoice.',
    order: POLICY_ORDER,
  },
  rounding: {
    title: 'Half-cent boundary',
    description: 'A $1 meal cap hides a rate change across 180 receipts. A 50-cent claim exposes it.',
    order: POLICY_ORDER,
  },
  calendar: {
    title: 'Permit deadlines',
    description: "Close one office on a local holiday and protect the other office\u2019s deadline.",
    order: POLICY_ORDER,
  },
  energy: {
    title: 'Electricity tariff',
    description: 'Calculate marginal energy bands in thousandths of a kilowatt-hour and round the total to cents.',
    order: QUANTITY_ORDER,
  },
  freight: {
    title: 'Freight by weight',
    description: 'Convert a shipment from grams to billable tenths of a kilogram and apply a marginal rate.',
    order: QUANTITY_ORDER,
  },
});

function entryOf(name) {
  if (typeof name !== 'string' || !Object.hasOwn(ARCHIVED_DISPLAY, name)) {
    throw new TypedError('UNKNOWN_EXAMPLE', `unknown public example ${JSON.stringify(name)}; have ${Object.keys(ARCHIVED_DISPLAY).join(', ')}`);
  }
  return ARCHIVED_DISPLAY[name];
}

/** { title, description } of an archived example. Throws TypedError UNKNOWN_EXAMPLE for any other name. */
export function archivedDisplay(name) {
  const { title, description } = entryOf(name);
  return { title, description };
}

/** The keys of the whole archived example document, in historical order. A broad key is listed only where the example has one. */
export function archivedDocumentOrder(name) {
  return [...entryOf(name).order];
}
