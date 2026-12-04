// Reads a case someone sent, in either file form, and recomputes it. Pure and browser-safe. Not part of the offline file.
//
//   readSharedCase(textOrObject, { current? }) -> { ok, via, checks, problems, case, policy, facts, goal, answer }
//
//   loom-typed-case-1       replayed by share.readPortableCase (fingerprint, policy, goal, facts and answer recomputed)
//   loom-case-package-1     opened by the shared replay-compat reader (the packed policy is expanded and the code's tag is
//                           checked against it), then sealed here from the policy, the facts and the goal that came out of
//                           it and replayed. The answer is always computed here; a package carries none.
//
// A damaged file is refused with the failing check named; no answer is returned for it. `via` is 'case' or 'package'.
import { portableCase, readPortableCase } from './share.mjs';
import { isPackage, tryOpenPackage } from './reference-code.mjs';

const refused = (via, name, detail) => ({ ok: false, via, checks: [{ name, ok: false, detail }], problems: [`${name}: ${detail}`], case: null, policy: null, facts: null, goal: null, answer: null });

export function readSharedCase(textOrObject, options = {}) {
  if (!isPackage(textOrObject)) return { via: 'case', ...readPortableCase(textOrObject, options) };
  const opened = tryOpenPackage(textOrObject);
  if (!opened.ok) return refused('package', 'package', `${opened.message} (${opened.code})`);
  if (opened.policy?.format !== 'loom-typed-1') return refused('package', 'package', 'Only a typed policy package can be consulted here. Open a finite package on the Consult a case page.');
  let sealed;
  try { sealed = portableCase(opened.policy, opened.facts, { goal: opened.goal }); } catch (e) {
    return refused('package', 'replay', `${e.message}${e.code ? ` (${e.code})` : ''}`);
  }
  // current (compare with the policy on screen) is a choice for a case file; a package names its own policy, so it is not applied.
  const replay = readPortableCase(sealed);
  const open = { name: 'package', ok: true, detail: 'The package opens: its policy expands and its code belongs to exactly that policy.' };
  return { via: 'package', ...replay, checks: [open, ...replay.checks], package: { code: opened.code } };
}
