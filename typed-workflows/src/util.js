// Shared helpers for typed workflows. Browser-compatible (no node: imports) and bundle-friendly
// (single-quoted relative imports, plain `export function|const|class`).
import { fingerprint, canonical, sha256 } from '../../calculations/src/fingerprint.js';

export class TypedError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = 'TypedError';
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}
export function tfail(code, message, detail) { throw new TypedError(code, message, detail); }

// Every loop and input in this module is bounded by one of these.
export const LIMITS = Object.freeze({
  maxBytes: 1000000, maxOutputs: 50, maxFacts: 100, maxCases: 200, maxCsvRows: 500, maxCsvCell: 500,
  maxFormulas: 50, maxVariants: 20, maxRates: 200, maxCompletions: 5000, defaultCompletions: 2000,
  maxWhatIf: 5000, defaultWhatIf: 2000, maxChanges: 20,
});

export const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
export const hashOf = (x) => fingerprint(x);
export const canon = canonical;
export const sha = sha256;
export const sameJson = (a, b) => canonical(a === undefined ? null : a) === canonical(b === undefined ? null : b);

// Calculation errors carry a code; anything else is a bug and must not be hidden.
export const isCoded = (e) => Boolean(e) && typeof e.code === 'string' && (e.name === 'CalcError' || e.name === 'TypedError');
export const errorJson = (e) => ({ code: e.code, message: e.message, ...(e.detail !== undefined ? { detail: e.detail } : {}) });

export function clampInt(v, dflt, min, max, what) {
  if (v === undefined || v === null || v === '') return dflt;
  const n = typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : v;
  if (!Number.isInteger(n) || n < min || n > max) tfail('BAD_ARGUMENT', `${what} must be a whole number from ${min} to ${max}`);
  return n;
}

export function parseJsonText(text, what) {
  if (typeof text !== 'string') tfail('BAD_JSON', `${what} must be text`);
  if (text.length > LIMITS.maxBytes) tfail('TOO_LARGE', `${what} is larger than ${LIMITS.maxBytes} characters`);
  try { return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); }
  catch (e) { return tfail('BAD_JSON', `${what} is not valid JSON: ${e.message}`); }
}
