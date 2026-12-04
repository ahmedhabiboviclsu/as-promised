// Receipt and schedule validation. Strict: exact keys, integers only, no coercion.
import { ExpenseError } from './errors.mjs';
import { canonicalJson, sha256Hex } from './hash.mjs';

export const DISRUPTIONS = Object.freeze(['delay', 'cancelled', 'on_time']);
export const ELIGIBLE_DISRUPTIONS = Object.freeze(['delay', 'cancelled']);
export const EXPENSE_TYPES = Object.freeze(['meals', 'lodging']);
export const MAX_CENTS = 1_000_000;
export const MAX_BPS = 10_000;
export const VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

function checkKeys(obj, allowed, path, issues) {
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) issues.push(`${path}${k}: unknown key`);
  for (const k of allowed) if (!Object.hasOwn(obj, k)) issues.push(`${path}${k}: required`);
}

function checkInt(v, min, max, path, issues) {
  if (!Number.isInteger(v) || v < min || v > max) issues.push(`${path}: must be an integer from ${min} to ${max}`);
}

const fail = (code, what, issues) => {
  throw new ExpenseError(code, `${what} is not valid: ${issues.join('; ')}`, { issues });
};

// Returns a plain, key-ordered copy. Throws ExpenseError('INVALID_RECEIPT').
export function validateReceipt(receipt) {
  const issues = [];
  if (!isPlain(receipt)) fail('INVALID_RECEIPT', 'Receipt', ['must be an object']);
  checkKeys(receipt, ['disruption', 'expenseType', 'claimedCents', 'voucherCents'], '', issues);
  if (Object.hasOwn(receipt, 'disruption') && !DISRUPTIONS.includes(receipt.disruption)) issues.push(`disruption: must be one of ${DISRUPTIONS.join(', ')}`);
  if (Object.hasOwn(receipt, 'expenseType') && !EXPENSE_TYPES.includes(receipt.expenseType)) issues.push(`expenseType: must be one of ${EXPENSE_TYPES.join(', ')}`);
  if (Object.hasOwn(receipt, 'claimedCents')) checkInt(receipt.claimedCents, 0, MAX_CENTS, 'claimedCents', issues);
  if (Object.hasOwn(receipt, 'voucherCents')) checkInt(receipt.voucherCents, 0, MAX_CENTS, 'voucherCents', issues);
  if (issues.length) fail('INVALID_RECEIPT', 'Receipt', issues);
  const { disruption, expenseType, claimedCents, voucherCents } = receipt;
  return { disruption, expenseType, claimedCents, voucherCents };
}

// Returns a plain copy. Throws ExpenseError('INVALID_SCHEDULE').
export function validateSchedule(schedule) {
  const issues = [];
  if (!isPlain(schedule)) fail('INVALID_SCHEDULE', 'Schedule', ['must be an object']);
  checkKeys(schedule, ['version', 'terms'], '', issues);
  if (Object.hasOwn(schedule, 'version') && !(typeof schedule.version === 'string' && VERSION_PATTERN.test(schedule.version))) {
    issues.push('version: must be 1-32 characters: letters, digits, dot, underscore or hyphen, starting with a letter or digit');
  }
  const terms = {};
  if (Object.hasOwn(schedule, 'terms')) {
    if (!isPlain(schedule.terms)) issues.push('terms: must be an object');
    else {
      checkKeys(schedule.terms, EXPENSE_TYPES, 'terms.', issues);
      for (const cat of EXPENSE_TYPES) {
        const t = schedule.terms[cat];
        if (t === undefined) continue;
        if (!isPlain(t)) { issues.push(`terms.${cat}: must be an object`); continue; }
        checkKeys(t, ['rateBps', 'capCents'], `terms.${cat}.`, issues);
        if (Object.hasOwn(t, 'rateBps')) checkInt(t.rateBps, 0, MAX_BPS, `terms.${cat}.rateBps`, issues);
        if (Object.hasOwn(t, 'capCents')) checkInt(t.capCents, 0, MAX_CENTS, `terms.${cat}.capCents`, issues);
        terms[cat] = { rateBps: t.rateBps, capCents: t.capCents };
      }
    }
  }
  if (issues.length) fail('INVALID_SCHEDULE', 'Schedule', issues);
  return { version: schedule.version, terms };
}

export const canonicalSchedule = (schedule) => canonicalJson(validateSchedule(schedule));
export const scheduleFingerprint = (schedule) => sha256Hex(canonicalSchedule(schedule));

// Field-level differences between two valid schedules, with the ledger clauses each field drives.
const FIELD_CLAUSES = { rateBps: ['W2', 'W4', 'W5'], capCents: ['W6'] };
export function diffSchedules(base, proposed) {
  const a = validateSchedule(base);
  const b = validateSchedule(proposed);
  const out = [];
  for (const cat of EXPENSE_TYPES) {
    for (const field of ['rateBps', 'capCents']) {
      if (a.terms[cat][field] !== b.terms[cat][field]) {
        out.push({ path: `terms.${cat}.${field}`, from: a.terms[cat][field], to: b.terms[cat][field], clauses: [...FIELD_CLAUSES[field]] });
      }
    }
  }
  return out;
}

// Rejects two schedules that share a version label but differ in content.
// -> { sameVersion, identical }
export function checkVersions(base, proposed) {
  const a = validateSchedule(base);
  const b = validateSchedule(proposed);
  const identical = canonicalJson(a) === canonicalJson(b);
  if (a.version === b.version && !identical) {
    throw new ExpenseError('SAME_VERSION_CHANGED',
      `Schedule version ${a.version} appears twice with different terms. Give the changed schedule a new version label.`,
      { version: a.version, changes: diffSchedules(a, b) });
  }
  return { sameVersion: a.version === b.version, identical };
}
