/** Stable, machine-readable failure. `code` never changes; `message` may. */
export class WorkspaceError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'WorkspaceError';
    this.code = code;
    this.details = details;
  }
}

export const toErrorJson = (e) => ({ ok: false, error: { code: e.code ?? 'internal', message: e.message, details: e.details ?? {} } });
