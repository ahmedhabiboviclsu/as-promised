// Public adapter: plain-data entry points shared by the CLI, the MCP tools, the browser and the Power.
// Browser-safe (no Node built-ins). Schedules may be objects or bundled version strings.
//
//   publicQuote({ expense, schedule? })               -> public quote
//   publicCompare({ before?, after?, expense? })      -> public compare (expense) or public portfolio (no expense)
// Aliases: `receipt` for `expense`, `base` for `before`, `proposed` for `after`.
// Defaults: schedule/before = WL-2026.1, after = WL-2026.2.
import { ExpenseError } from './errors.mjs';
import { canonicalJson } from './hash.mjs';
import { BASE_SCHEDULE, REVISED_SCHEDULE, bundledSchedule } from '../data/schedules.mjs';
import { quoteReimbursement, compareReimbursements, compareReimbursementPortfolio } from './public-ledger.mjs';

export const MAX_ARG_CHARS = 20_000;

export function resolveSchedule(value, fallback, label) {
  if (value === undefined) return fallback;
  if (typeof value === 'string') {
    const s = bundledSchedule(value);
    if (!s) throw new ExpenseError('UNKNOWN_SCHEDULE', `\`${label}\` names no bundled schedule: "${value.slice(0, 40)}". Bundled: WL-2026.1, WL-2026.2.`);
    return s;
  }
  return value;
}

export function checkArgs(args, allowed) {
  if (args === undefined) args = {};
  if (args === null || typeof args !== 'object' || Array.isArray(args)) throw new ExpenseError('USAGE', 'Arguments must be an object.');
  for (const k of Object.keys(args)) if (!allowed.includes(k)) throw new ExpenseError('USAGE', `Unknown argument \`${k}\`. Allowed: ${allowed.join(', ')}.`);
  let size;
  try { size = canonicalJson(args).length; } catch { throw new ExpenseError('USAGE', 'Arguments must be plain JSON data.'); }
  if (size > MAX_ARG_CHARS) throw new ExpenseError('INPUT_TOO_LARGE', `Arguments are larger than ${MAX_ARG_CHARS} characters.`);
  return args;
}

function pick(a, names) {
  const given = names.filter((n) => a[n] !== undefined);
  if (given.length > 1) throw new ExpenseError('USAGE', `Give only one of ${given.map((n) => `\`${n}\``).join(' and ')}.`);
  return a[given[0]];
}

export function publicQuote(args) {
  const a = checkArgs(args, ['expense', 'receipt', 'schedule']);
  const expense = pick(a, ['expense', 'receipt']);
  if (expense === undefined) throw new ExpenseError('INVALID_RECEIPT', '`expense` is required.');
  return quoteReimbursement(resolveSchedule(a.schedule, BASE_SCHEDULE, 'schedule'), expense);
}

export function publicCompare(args) {
  const a = checkArgs(args, ['before', 'base', 'after', 'proposed', 'expense', 'receipt']);
  const before = resolveSchedule(pick(a, ['before', 'base']), BASE_SCHEDULE, 'before');
  const after = resolveSchedule(pick(a, ['after', 'proposed']), REVISED_SCHEDULE, 'after');
  const expense = pick(a, ['expense', 'receipt']);
  return expense === undefined ? compareReimbursementPortfolio(before, after) : compareReimbursements(before, after, expense);
}
