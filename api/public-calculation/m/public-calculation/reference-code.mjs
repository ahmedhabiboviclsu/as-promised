// Case code for the public calculator: the shared replay-compat reference codec, bound to an exact policy document.
// Browser-safe and pure. Nothing here encodes or hashes anything itself.
//
//   encodeCase(policy, { facts, goal })        -> code      rcEncodeCase('typed-v1', policy, ...)
//   decodeCase(policy, code)                   -> { goal, facts, bytes }   rcDecodeCase after the tag check, or throws CalcError
//   tryDecodeCase(policy, code)                -> { ok, ... } with the code and message instead of a throw
//   openPackage(textOrObject)                  -> { policy, facts, goal, code }   a loom-case-package-1, expanded and verified
//   tryOpenPackage(textOrObject)               -> { ok, ... }
//
// The tag binds the code to the exact bytes of the policy document (key order included), so the document must be the
// one the archive serves (typed/examples-public/archived.mjs). A different edition, version or an edited code is
// refused. The functions take the same (policy, ...) arguments as the native codec in ./case-code.mjs; a third
// `context` argument is accepted and ignored, because the policy document is the context.
import { rcDecodeCase, rcEncodeCase, rcOpenPackage, RC_PACKAGE_FORMAT } from '../web/public/js/features/replay-compat-codec.mjs';
import { CalcError } from './policy-info.mjs';

export const KIND = 'typed-v1';
export { RC_PACKAGE_FORMAT as PACKAGE_FORMAT };

const CODES = {
  'tag-mismatch': 'NOT_AUTHENTIC',
  'value-out-of-domain': 'OUT_OF_DOMAIN',
  'bad-fact': 'BAD_FACT',
  'unknown-field': 'BAD_FACT',
  'unknown-goal': 'BAD_ARGUMENT',
};
const MESSAGES = {
  'tag-mismatch': 'The code does not match this policy: it was changed, copied wrongly, or made for a different version or edition of it.',
};

function wrap(e) {
  if (e?.name !== 'ReplayError') return e;
  const code = CODES[e.code] ?? 'BAD_CODE';
  return new CalcError(code, MESSAGES[e.code] ?? e.message, { reason: e.code });
}

function guard(fn) {
  try { return fn(); } catch (e) { throw wrap(e); }
}

export const encodeCase = (policy, { facts = {}, goal = null } = {}) => guard(() => rcEncodeCase(KIND, policy, { facts, goal }));

export function decodeCase(policy, code) {
  const r = guard(() => rcDecodeCase(KIND, policy, typeof code === 'string' ? code : ''));
  return { goal: r.goal ?? null, facts: r.facts, bytes: Math.floor((code.length * 3) / 4) };
}

export function tryDecodeCase(policy, code) {
  try { return { ok: true, ...decodeCase(policy, code) }; } catch (e) {
    if (e instanceof CalcError) return { ok: false, code: e.code, message: e.message };
    throw e;
  }
}

/** A loom-case-package-1 (object or JSON text) -> { policy, facts, goal, code }. Throws CalcError when it is damaged. */
export function openPackage(textOrObject) {
  let pkg = textOrObject;
  if (typeof pkg === 'string') {
    try { pkg = JSON.parse(pkg); } catch { throw new CalcError('BAD_JSON', 'The case package is not valid JSON.'); }
  }
  const r = guard(() => rcOpenPackage(pkg));
  return { policy: r.doc, facts: r.facts, goal: r.goal ?? null, code: r.code };
}

export function tryOpenPackage(textOrObject) {
  try { return { ok: true, ...openPackage(textOrObject) }; } catch (e) {
    if (e instanceof CalcError) return { ok: false, code: e.code, message: e.message };
    throw e;
  }
}

/** True when the parsed or textual document announces itself as a case package. */
export function isPackage(textOrObject) {
  try {
    const v = typeof textOrObject === 'string' ? JSON.parse(textOrObject) : textOrObject;
    return v !== null && typeof v === 'object' && v.format === RC_PACKAGE_FORMAT;
  } catch { return false; }
}
