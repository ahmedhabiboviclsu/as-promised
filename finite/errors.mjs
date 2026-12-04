export class FiniteError extends Error {
  /** @param {string} code stable machine-readable code */
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'FiniteError';
    this.code = code;
    this.details = details;
  }
}
