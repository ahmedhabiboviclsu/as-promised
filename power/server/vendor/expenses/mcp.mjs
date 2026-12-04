// Standalone handlers for read-only MCP tools. No server, no process, no file access:
// wire them into any MCP server with `TOOLS` (definitions + handlers) or `callTool(name, args)`.
//
// Public tools (four-line, source-cited ledger; see public-contract.md):
//   quote_reimbursement     { expense, schedule? }              -> public quote
//   compare_reimbursements  { before?, after?, expense? }       -> public compare, or public portfolio without `expense`
// Native diagnostic tools (extended eight-clause ledger, fingerprints, explanation changes):
//   native_quote_reimbursement     { receipt, schedule? }
//   native_compare_reimbursements  { base?, proposed?, receipt? }
//
// `schedule`, `before`, `after`, `base`, `proposed` are a schedule object or the version string of a bundled
// schedule ("WL-2026.1", "WL-2026.2"). Defaults: schedule/before/base = WL-2026.1, after/proposed = WL-2026.2.
import {
  BASE_SCHEDULE, REVISED_SCHEDULE, quote, compareOne, comparePortfolio,
  ExpenseError, isExpenseError, publicQuote, publicCompare, resolveSchedule,
} from './src/index.mjs';
import { checkArgs } from './src/public.mjs';

export { publicQuote as quoteReimbursement, publicCompare as compareReimbursements };

export function nativeQuoteReimbursement(args) {
  const a = checkArgs(args, ['receipt', 'schedule']);
  if (a.receipt === undefined) throw new ExpenseError('INVALID_RECEIPT', '`receipt` is required.');
  return quote(a.receipt, resolveSchedule(a.schedule, BASE_SCHEDULE, 'schedule'));
}

export function nativeCompareReimbursements(args) {
  const a = checkArgs(args, ['base', 'proposed', 'receipt']);
  const base = resolveSchedule(a.base, BASE_SCHEDULE, 'base');
  const proposed = resolveSchedule(a.proposed, REVISED_SCHEDULE, 'proposed');
  return a.receipt === undefined ? comparePortfolio(base, proposed) : compareOne(a.receipt, base, proposed);
}
const scheduleSchema = {
  description: 'A schedule object { version, terms: { meals, lodging } } or the version of a bundled schedule.',
  oneOf: [
    { type: 'string', enum: ['WL-2026.1', 'WL-2026.2'] },
    {
      type: 'object', additionalProperties: false, required: ['version', 'terms'],
      properties: {
        version: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$' },
        terms: {
          type: 'object', additionalProperties: false, required: ['meals', 'lodging'],
          properties: Object.fromEntries(['meals', 'lodging'].map((c) => [c, {
            type: 'object', additionalProperties: false, required: ['rateBps', 'capCents'],
            properties: { rateBps: { type: 'integer', minimum: 0, maximum: 10000 }, capCents: { type: 'integer', minimum: 0, maximum: 1000000 } },
          }])),
        },
      },
    },
  ],
};
const receiptSchema = {
  type: 'object', additionalProperties: false, required: ['disruption', 'expenseType', 'claimedCents', 'voucherCents'],
  properties: {
    disruption: { type: 'string', enum: ['delay', 'cancelled', 'on_time'] },
    expenseType: { type: 'string', enum: ['meals', 'lodging'] },
    claimedCents: { type: 'integer', minimum: 0, maximum: 1000000 },
    voucherCents: { type: 'integer', minimum: 0, maximum: 1000000 },
  },
};

const ann = { readOnlyHint: true, idempotentHint: true, openWorldHint: false };

export const TOOLS = Object.freeze([
  {
    name: 'quote_reimbursement',
    description: 'Quote a disruption reimbursement for one expense under a schedule (default WL-2026.1). Returns { version, currency, expense, eligibility, payableCents, lines } with four source-cited lines. Read-only.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['expense'], properties: { expense: receiptSchema, schedule: scheduleSchema } },
    annotations: ann,
    handler: publicQuote,
  },
  {
    name: 'compare_reimbursements',
    description: 'Compare two schedules (default WL-2026.1 vs WL-2026.2). With `expense`, returns full before and after quotes, deltaCents, amountChanged, eligibilityChanged, amountOnly and changedClauses. Without it, returns the 180-expense "Declared receipt examples" portfolio. Rejects two different schedules sharing one version. Read-only.',
    inputSchema: { type: 'object', additionalProperties: false, properties: { before: scheduleSchema, after: scheduleSchema, expense: receiptSchema } },
    annotations: ann,
    handler: publicCompare,
  },
  {
    name: 'native_quote_reimbursement',
    description: 'Diagnostic. Quote one receipt with the native balancing eight-clause W1-W8 ledger, fingerprint and balance check. Read-only.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['receipt'], properties: { receipt: receiptSchema, schedule: scheduleSchema } },
    annotations: ann,
    handler: nativeQuoteReimbursement,
  },
  {
    name: 'native_compare_reimbursements',
    description: 'Diagnostic. Native versioned comparison (default WL-2026.1 vs WL-2026.2): one receipt with both ledgers, or the 180-receipt portfolio with clause counts and explanation-only changes. Read-only.',
    inputSchema: { type: 'object', additionalProperties: false, properties: { base: scheduleSchema, proposed: scheduleSchema, receipt: receiptSchema } },
    annotations: ann,
    handler: nativeCompareReimbursements,
  },
]);


// MCP-shaped result. Expected failures become { isError: true } with a stable code; anything else rethrows.
export function callTool(name, args) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return failure('USAGE', `Unknown tool "${String(name).slice(0, 60)}".`);
  try {
    const out = tool.handler(args);
    return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], structuredContent: out, isError: false };
  } catch (e) {
    if (!isExpenseError(e)) throw e;
    return failure(e.code, e.message, e.detail);
  }
}

function failure(code, message, detail) {
  const body = { error: { code, message, ...(detail !== undefined ? { detail } : {}) } };
  return { content: [{ type: 'text', text: JSON.stringify(body, null, 2) }], structuredContent: body, isError: true };
}
