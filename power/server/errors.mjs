// Stable error codes returned in tool results as { error: { code, message } }.
//   INVALID_INPUT      arguments do not match the tool's input schema
//   INVALID_DOCUMENT   a policy or review is not valid JSON or fails the checker's validation
//   LIMIT_EXCEEDED     a request exceeds a documented size bound
//   CASE_NOT_FOUND     no promise matches the requested case id or facts
//   AMBIGUOUS_CASE     several promises match the requested facts
//   POLICY_NOT_FOUND   no bundled policy, example or book has the requested name
//   AMBIGUOUS_BOOK     a book name matches several sources; pass `source`
//   NOT_A_DRAFT        a draft operation was aimed at something that is not a loom draft
//   CALCULATION_ERROR  a calculation failed for the given facts (zero divisor, unrounded money, ...)
//   INTERNAL           unexpected server fault (details go to stderr only)
export class ToolError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'ToolError';
    this.code = code;
    this.details = details;
  }
}

export const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export const isScalar = (v) => ['string', 'number', 'boolean'].includes(typeof v);

