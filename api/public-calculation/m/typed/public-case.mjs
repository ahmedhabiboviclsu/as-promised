// Typed cases: sealed, replayable public consultations (format loom-typed-case-1). Browser-safe: no node imports.
//
//   sealTypedCase(program, facts, { goal? })     -> { format, book, facts, goal, answer, fingerprint }
//   replayTypedCase(caseOrJsonText, { current? }) -> { ok, format, kind, checks, refused, recomputed, subject, current? }
//
// Envelope. `book` is the policy as given (key order kept), `facts` are the facts AS SUPPLIED (insertion order kept,
// not re-sorted into input order), `goal` is the goal or null, `answer` is the public consult answer computed with
// evidence true (see public-explore-consult.mjs). `fingerprint` is the SHA-256 (lowercase hex) of the UTF-8 bytes of
// the compact JSON of exactly those first five fields, in that order, with every nested property order unchanged.
// The signed text is at most 2,000,000 bytes. The prior native form used the property name `hash` for the same
// digest; it is still read, never written.
//
// Replay never trusts the recorded answer. After the cryptographic check (the fingerprint matches the content) it
// re-evaluates the captured book, facts and goal, builds the fingerprint of the recomputed case and compares it with
// the stored one. A forged answer with a recomputed fingerprint therefore still fails the `answer` check. The
// fingerprint only detects accidental change: anyone can recompute it after editing a case. The top-level envelope
// keys may come in any order; the verifier rebuilds the five signed fields in protocol order before hashing.
// With options.current (a policy object, JSON text or prepared program) replay also checks that the current policy is
// the captured one (same canonical fingerprint) and, when it is not, whether the recorded answer still holds under it.
import { parseJsonText, TypedError } from './errors.mjs';
import { canonicalJson, sha256Hex, utf8Length } from './public-review-hash.mjs';
import { resolveGoal, validateFacts } from './public-explore-core.mjs';
import { bind } from './public-explore-prepare.mjs';
import { consultCore } from './public-explore-consult.mjs';
import { checkOptions } from './public-explore-probe.mjs';
import { isObj } from './public-schema.mjs';

export const CASE_FORMAT = 'loom-typed-case-1';
export const SIGNED_KEYS = Object.freeze(['format', 'book', 'facts', 'goal', 'answer']);
export const CASE_KEYS = Object.freeze([...SIGNED_KEYS, 'fingerprint']);
export const LEGACY_CASE_KEYS = Object.freeze([...SIGNED_KEYS, 'hash']);
export const MAX_SIGNED_BYTES = 2_000_000;
const MAX_DIFFS = 10;

// The signed text: the five fields in protocol order, whatever order the envelope arrived in.
export const signedText = (c) => JSON.stringify({ format: c.format, book: c.book, facts: c.facts, goal: c.goal, answer: c.answer });
export const typedCaseFingerprint = (c) => sha256Hex(signedText(c));
export const typedCaseHash = typedCaseFingerprint; // the prior native name for the same digest

const fresh = (v) => JSON.parse(JSON.stringify(v));

export function sealTypedCase(program, suppliedFacts, options = {}) {
  const { compiled, P } = bind(program);
  const opts = checkOptions(options, ['goal']);
  const goal = resolveGoal(P, opts.goal);
  const given = suppliedFacts === undefined || suppliedFacts === null ? {} : suppliedFacts;
  validateFacts(P, given);
  const body = {
    format: CASE_FORMAT,
    book: structuredClone(compiled.book),
    facts: fresh(given),
    goal,
    answer: consultCore(compiled, P, given, goal, 1),
  };
  const bytes = utf8Length(signedText(body));
  if (bytes > MAX_SIGNED_BYTES) throw new TypedError('TOO_LARGE', `the signed case is ${bytes} bytes; the limit is ${MAX_SIGNED_BYTES}`);
  return { ...body, fingerprint: typedCaseFingerprint(body) };
}

// ---------------------------------------------------------------- replay

function diffPaths(a, b, path, out) {
  if (out.length >= MAX_DIFFS) return;
  if (a === b) return;
  const objA = a !== null && typeof a === 'object', objB = b !== null && typeof b === 'object';
  if (!objA || !objB || Array.isArray(a) !== Array.isArray(b)) { out.push(path); return; }
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])]; // recorded order first, then keys only the recomputation has
  for (const k of keys) {
    if (!Object.hasOwn(a, k) || !Object.hasOwn(b, k)) { if (out.length < MAX_DIFFS) out.push(`${path}.${k}`); continue; }
    diffPaths(a[k], b[k], `${path}.${k}`, out);
  }
}

const levelOf = (answer) => (!isObj(answer) || !isObj(answer.evidence) ? 0 : answer.evidence.supporting !== undefined ? 2 : 1);
const sameContent = (a, b) => { try { return canonicalJson(a) === canonicalJson(b); } catch { return false; } };

function reporter() {
  const checks = [];
  const result = { ok: false, format: CASE_FORMAT, kind: 'case', refused: [], checks, recomputed: null, subject: null };
  return {
    result,
    add(name, ok, detail) { checks.push({ name, ok, detail }); if (!ok) result.refused.push(name); return ok; },
    done() { result.ok = checks.length > 0 && checks.every((c) => c.ok); return result; },
  };
}

// The digest property of an envelope: 'fingerprint', or 'hash' for the prior native form. null when it is neither.
function digestKey(file) {
  const keys = Object.keys(file);
  if (keys.length !== CASE_KEYS.length) return null;
  for (const want of [CASE_KEYS, LEGACY_CASE_KEYS]) if (want.every((k) => keys.includes(k))) return want[5];
  return null;
}

export function replayTypedCase(source, options = {}) {
  const opts = checkOptions(options, ['current']);
  const r = reporter();
  let file = source;
  if (typeof source === 'string') {
    try { file = parseJsonText(source, 'case'); } catch (e) {
      if (!(e instanceof TypedError)) throw e;
      r.add('shape', false, e.message);
      return r.done();
    }
  }
  const dk = isObj(file) ? digestKey(file) : null;
  const legacy = dk === 'hash';
  const wantKeys = (legacy ? LEGACY_CASE_KEYS : CASE_KEYS).join(', ');
  const shapeOk = dk !== null && file.format === CASE_FORMAT && isObj(file.book) && isObj(file.facts) && (file.goal === null || typeof file.goal === 'string')
    && (legacy ? file.answer === null || isObj(file.answer) : isObj(file.answer)) && typeof file[dk] === 'string';
  if (!r.add('shape', shapeOk, shapeOk ? `A typed case${legacy ? ' (prior native form: the digest property is named hash)' : ''}.` : `A typed case has format ${CASE_FORMAT} and exactly the properties ${wantKeys} (any order); book and facts are objects, goal a string or null, answer an object, ${dk ?? 'fingerprint'} a string.`)) return r.done();

  let text;
  try { text = signedText(file); } catch (e) {
    r.add('shape', false, `The signed fields are not plain JSON: ${e.message}`);
    return r.done();
  }
  const bytes = utf8Length(text);
  if (bytes > MAX_SIGNED_BYTES) { r.add('size', false, `The signed text is ${bytes} bytes; the limit is ${MAX_SIGNED_BYTES}.`); return r.done(); }


  const actual = sha256Hex(text);
  const digestName = legacy ? 'hash' : 'fingerprint';
  r.add(digestName, actual === file[dk], actual === file[dk] ? `The ${digestName} matches the content. This catches accidental change only.` : `The recorded ${digestName} differs from the content digest ${actual}.`);

  let bound;
  try { bound = bind(file.book); } catch (e) {
    if (!(e instanceof TypedError)) throw e;
    r.add('policy', false, `The captured policy does not compile: ${e.code}: ${e.message}`);
    return r.done();
  }
  const { compiled, P } = bound;
  r.add('policy', true, `The captured policy${P.program.name ? ` "${P.program.name}"` : ''} compiles (fingerprint ${P.program.fingerprint.slice(0, 12)}).`);
  r.result.subject = { policyId: P.program.fingerprint, name: P.program.name };

  let goal;
  try {
    goal = resolveGoal(P, file.goal);
    r.add('goal', true, goal === null ? 'No goal named: every output is in scope.' : `Goal ${goal}.`);
  } catch (e) {
    if (!(e instanceof TypedError)) throw e;
    r.add('goal', false, e.message);
    return r.done();
  }
  try {
    validateFacts(P, file.facts);
    r.add('facts', true, 'The facts are valid for the captured policy.');
  } catch (e) {
    if (!(e instanceof TypedError)) throw e;
    r.add('facts', false, e.message);
    return r.done();
  }

  const level = legacy ? levelOf(file.answer) : 1;
  let recomputed;
  try { recomputed = consultCore(compiled, P, file.facts, goal, level); } catch (e) {
    if (!(e instanceof TypedError)) throw e;
    r.add('answer', false, `The facts cannot be evaluated: ${e.code}: ${e.message}. A recorded answer cannot stand.`);
    return r.done();
  }
  r.result.recomputed = recomputed;
  const rebuilt = { format: CASE_FORMAT, book: file.book, facts: file.facts, goal: file.goal, answer: recomputed };
  const recomputedFingerprint = typedCaseFingerprint(rebuilt);
  r.result.subject.fingerprint = recomputedFingerprint;
  if (file.answer === null) r.add('answer', true, 'The case records no answer, so nothing is verified beyond the policy and facts.');
  else {
    const same = sameContent(file.answer, recomputed);
    const ok = same && recomputedFingerprint === actual; // the recorded content, exactly as written, must hash to the recomputed case
    const diffs = [];
    if (!same) diffPaths(file.answer, recomputed, 'answer', diffs);
    r.add('answer', ok, ok ? `The recorded answer equals the recomputation and the recomputed ${digestName} matches (evidence ${['none', 'trace', 'full'][level]}).`
      : same ? `The recorded answer has the recomputed content but not its exact form (key order); the recomputed ${digestName} is ${recomputedFingerprint}.`
        : `The recorded answer differs from the recomputation at ${diffs.join(', ')}; the recomputed ${digestName} is ${recomputedFingerprint}.`);
  }

  if (opts.current !== undefined) {
    let cur;
    try { cur = bind(opts.current); } catch (e) {
      if (!(e instanceof TypedError)) throw e;
      r.add('current', false, `The current policy does not compile: ${e.code}: ${e.message}`);
      return r.done();
    }
    const same = cur.P.program.fingerprint === P.program.fingerprint;
    const current = { policyId: cur.P.program.fingerprint, same, answerStillHolds: null };
    if (same) r.add('current', true, 'The current policy is exactly the captured policy.');
    else {
      let detail = `The current policy is ${current.policyId.slice(0, 12)}; the case captured ${P.program.fingerprint.slice(0, 12)}.`;
      if (file.answer !== null) {
        try {
          const now = consultCore(cur.compiled, cur.P, file.facts, resolveGoal(cur.P, file.goal), level);
          current.answerStillHolds = sameContent(file.answer, now);
          const diffs = [];
          if (!current.answerStillHolds) diffPaths(file.answer, now, 'answer', diffs);
          detail += current.answerStillHolds ? ' The recorded answer still holds under it.' : ` The recorded answer no longer holds under it (differs at ${diffs.join(', ')}).`;
        } catch (e) {
          if (!(e instanceof TypedError)) throw e;
          current.answerStillHolds = false;
          detail += ` The current policy cannot take this case: ${e.code}: ${e.message}`;
        }
      }
      r.add('current', false, detail);
    }
    r.result.current = current;
  }
  return r.done();
}
