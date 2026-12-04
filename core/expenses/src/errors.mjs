// One error type for every expected failure, so CLI, MCP and browser can report a stable code.
// Codes: INVALID_RECEIPT, INVALID_SCHEDULE, SAME_VERSION_CHANGED, BAD_REVIEW, TAMPERED,
// REPLAY_MISMATCH, INPUT_TOO_LARGE, USAGE, UNKNOWN_SCHEDULE.
export class ExpenseError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = 'ExpenseError';
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}

export const isExpenseError = (e) => e instanceof ExpenseError;
