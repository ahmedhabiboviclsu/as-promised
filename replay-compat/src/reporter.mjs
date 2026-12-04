// The standard verification result object shared by the typed verifiers. No imports, so a verifier that needs only this
// does not load the others.

/** Make the standard result object. */
export function reporter(format, kind) {
  const checks = [];
  const result = { ok: false, format, kind, refused: [], checks, recomputed: null, subject: null, engines: ['typed/'] };
  return {
    result,
    add(name, ok, detail) { checks.push({ name, ok, detail }); if (!ok) result.refused.push(name); return ok; },
    done() { result.ok = checks.length > 0 && checks.every((c) => c.ok); return result; },
  };
}
