// Policy facts the screens and codecs need and the public runtime does not expose: declared input specs (with their
// bounds), output names, the canonical fingerprint. Pure and browser-safe (no node imports, no I/O).
import { hashJson } from '../typed/public-review-hash.mjs';
import { parseDate, formatDate } from '../typed/dates.mjs';

export const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const KINDS = { integer: 'integer', int: 'integer', money: 'money', quantity: 'quantity', boolean: 'boolean', bool: 'boolean', date: 'date', enum: 'enum', list: 'list', record: 'record' };

export class CalcError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = 'CalcError';
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}
export const fail = (code, message, detail) => { throw new CalcError(code, message, detail); };

/** Canonical SHA-256 of a policy (sorted keys, compact). The same value the typed review documents use. */
export const fingerprintOf = (policy) => hashJson(policy);

/** Ordered [{ name, spec, kind }] from an inputs object or an array of { name, ... }. */
export function inputSpecs(policy) {
  const raw = policy?.inputs;
  const list = Array.isArray(raw)
    ? raw.map((s) => { const { name, ...spec } = s ?? {}; return { name, spec }; })
    : isObj(raw) ? Object.entries(raw).map(([name, spec]) => ({ name, spec })) : [];
  return list.map(({ name, spec }) => ({ name, spec, kind: KINDS[spec?.type] ?? null }));
}

/** [{ name, kind, spec }] fields of a list input's records, and its maxItems. null when the list has no readable shape. */
export function listShape(spec) {
  const max = spec?.maxItems ?? spec?.max;
  const raw = spec?.items?.type === 'record' ? spec.items.fields : spec?.items?.fields ?? spec?.items ?? spec?.fields;
  if (!Number.isSafeInteger(max) || !isObj(raw)) return null;
  return { max, fields: Object.entries(raw).map(([name, s]) => ({ name, spec: s, kind: KINDS[s?.type] ?? null })) };
}

/** Output names in alphabetic order (the order the runtime visits them). */
export const outputNames = (policy) => Object.keys(policy?.outputs ?? {}).sort();

/** The goal to use when none is chosen: primaryGoal, else the only output, else null. */
export function defaultGoal(policy) {
  const names = outputNames(policy);
  if (typeof policy?.primaryGoal === 'string' && names.includes(policy.primaryGoal)) return policy.primaryGoal;
  return names.length === 1 ? names[0] : null;
}

/** Step id -> step, in declaration order. */
export const stepMap = (policy) => new Map((policy?.steps ?? []).map((s) => [s.id, s]));

/** Human label of an input: policy.fieldLabels, then the spec's label or prompt, then the name. */
export const labelOf = (policy, name) => policy?.fieldLabels?.[name] ?? inputSpecs(policy).find((i) => i.name === name)?.spec?.label ?? name;

// ---- money -----------------------------------------------------------------------------------------------------

const ZERO_DECIMAL = new Set(['JPY', 'KRW', 'VND', 'CLP', 'ISK', 'UGX', 'XAF', 'XOF', 'PYG', 'RWF']);
const THREE_DECIMAL = new Set(['BHD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND']);
export const currencyExponent = (cur) => (ZERO_DECIMAL.has(cur) ? 0 : THREE_DECIMAL.has(cur) ? 3 : 2);

/** 12345 USD -> "123.45". Exact integer arithmetic. */
export function formatMinor(minor, currency) {
  const e = currencyExponent(currency);
  const neg = minor < 0;
  const digits = String(Math.abs(minor)).padStart(e + 1, '0');
  const body = e === 0 ? digits : `${digits.slice(0, -e)}.${digits.slice(-e)}`;
  return `${neg ? '-' : ''}${body}`;
}

/** "123.45" -> 12345 for USD. null when the text is not an exact amount in that currency. */
export function parseMinor(text, currency) {
  const e = currencyExponent(currency);
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(text).trim());
  if (!m || (m[3] ?? '').length > e) return null;
  const n = Number(`${m[2]}${(m[3] ?? '').padEnd(e, '0')}`);
  if (!Number.isSafeInteger(n)) return null;
  return m[1] ? -n : n;
}

/** A raw output value with its type shown the way an owner reads it: money as 3.00 USD, quantity as a decimal. */
export function formatValue(value, type) {
  if (value === null || value === undefined) return '';
  if (type?.type === 'money') return `${formatMinor(value, type.currency)} ${type.currency}`;
  if (type?.type === 'quantity') {
    const digits = String(type.scale).length - 1;
    const neg = value < 0;
    const s = String(Math.abs(value)).padStart(digits + 1, '0');
    const body = digits === 0 ? s : `${s.slice(0, -digits)}.${s.slice(-digits)}`;
    return `${neg ? '-' : ''}${body} ${type.unit}`;
  }
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  return String(value);
}

/** Every value of a date input with a declared range, or null when it is open or longer than `max` days. */
export function dateRange(spec, max = 4096) {
  if (spec?.min === undefined || spec?.max === undefined) return null;
  const lo = parseDate(spec.min), hi = parseDate(spec.max);
  if (lo === null || hi === null || hi < lo || hi - lo + 1 > max) return null;
  const out = [];
  for (let d = lo; d <= hi; d++) out.push(formatDate(d));
  return out;
}
