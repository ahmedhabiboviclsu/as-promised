// Maps errors thrown by the bundled libraries onto this plugin's stable tool error codes.
import { FiniteError } from './vendor/finite/index.mjs';
import { CalcError } from './vendor/calculations/src/index.js';
import { AuditInputError } from './vendor/src/audit.mjs';
import { ToolError } from './errors.mjs';

// Finite codes that mean the document itself is unusable.
const DOCUMENT_CODES = new Set([
  'invalid-table', 'bad-document', 'blank-table', 'bad-policy-file', 'policy-altered', 'link-mismatch', 'bad-link', 'unsupported',
]);

// Calculation codes that mean the supplied facts are wrong or missing (anything else is the calculation itself failing).
const CALC_INPUT_CODES = new Set(['MISSING_FACT', 'UNKNOWN_FACT', 'BAD_FACT', 'BAD_FACTS', 'FACT_OUT_OF_RANGE', 'LIST_TOO_LONG', 'BAD_VALUE', 'BAD_DATE', 'BAD_NUMBER', 'USAGE']);

// Bounded detail: keep the useful parts, never an unbounded structure.
export function brief(details) {
  if (details === undefined || details === null) return undefined;
  const text = JSON.stringify(details);
  if (text === undefined || text === '{}') return undefined;
  return text.length <= 4000 ? JSON.parse(text) : { truncated: true, preview: text.slice(0, 1000) };
}

export function translateError(e) {
  if (e instanceof ToolError) return e;
  if (e instanceof FiniteError) {
    const details = { code: e.code, ...(brief(e.details) ?? {}) };
    if (e.code === 'bound-exceeded') return new ToolError('LIMIT_EXCEEDED', e.message, details);
    if (DOCUMENT_CODES.has(e.code)) return new ToolError('INVALID_DOCUMENT', e.message, details);
    return new ToolError('INVALID_INPUT', e.message, details);
  }
  if (e instanceof CalcError) {
    const details = { code: e.code, ...(brief(e.detail) ?? {}) };
    if (e.code === 'LIMIT') return new ToolError('LIMIT_EXCEEDED', e.message, details);
    if (e.code === 'BAD_POLICY') return new ToolError('INVALID_DOCUMENT', e.message, details);
    if (CALC_INPUT_CODES.has(e.code)) return new ToolError('INVALID_INPUT', e.message, details);
    return new ToolError('CALCULATION_ERROR', e.message, details);
  }
  if (e instanceof AuditInputError) return new ToolError('INVALID_DOCUMENT', e.message);
  return e;
}

export { FiniteError, CalcError };
