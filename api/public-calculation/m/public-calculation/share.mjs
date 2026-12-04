// Sharing: portable cases that carry their policy, and the proof a recipient returns to the owner. Pure and
// browser-safe. Built on typed/public-case.mjs (loom-typed-case-1), which this module never changes.
//
//   portableCase(policy, facts, { goal })              -> sealed loom-typed-case-1 (validated: replayed before it is returned)
//   readPortableCase(textOrObject)                     -> { ok, checks, case, policy, facts, goal, answer, problems }
//   requestOf({ sealed } | { code, example, section, policy }) -> { origin, policyFingerprint, goal, facts }
//   buildReturn(request, finishedSealedCase)           -> loom-public-calculation-return-1
//   verifyReturn(textOrObject, { policy?, sent? })     -> { ok, checks, request, response }
//
// A return proof says: this recipient took the case you sent (named by origin), answered the open questions and sealed
// the finished case with the same policy. The owner re-runs every check. The digest is an unkeyed SHA-256, so it
// detects accident and editing; it is not a signature, and nothing here identifies the recipient.
import { parseJsonText, TypedError } from '../typed/errors.mjs';
import { canonicalJson, hashJson, sha256Hex } from '../typed/public-review-hash.mjs';
import { sealTypedCase, replayTypedCase, typedCaseHash, CASE_FORMAT } from '../typed/public-case.mjs';
import { prepareExploreTyped } from '../typed/public-explore-prepare.mjs';
import { CalcError, fail, fingerprintOf, isObj } from './policy-info.mjs';
import { decodeCase } from './case-code.mjs';

export const RETURN_FORMAT = 'loom-public-calculation-return-1';
export const MAX_CASE_BYTES = 8 * 1024 * 1024;

/** The digest a sealed case carries: ingerprint in the current format, hash in the earlier one. */
export const caseId = (c) => c?.fingerprint ?? c?.hash ?? null;

const asTyped = (e) => (e instanceof TypedError ? e : null);

function parse(textOrObject, what) {
  if (typeof textOrObject === 'string') {
    if (textOrObject.length > MAX_CASE_BYTES) fail('TOO_LARGE', `${what} is larger than ${MAX_CASE_BYTES} characters`);
    try { return parseJsonText(textOrObject, what); } catch (e) {
      if (asTyped(e)) fail('BAD_JSON', e.message);
      throw e;
    }
  }
  return textOrObject;
}

/** Seals a case for a recipient. Replays it first, so a case that cannot be verified is never offered. */
export function portableCase(policy, facts, { goal = null } = {}) {
  const program = prepareExploreTyped(policy);
  const sealed = sealTypedCase(program, facts ?? {}, { goal });
  const replay = replayTypedCase(sealed);
  if (!replay.ok) fail('NOT_VERIFIABLE', `the case does not replay: ${replay.refused.join(', ')}`);
  return sealed;
}

/** Validates a portable case file. Never throws for bad content: returns { ok:false, problems }. */
export function readPortableCase(textOrObject, { current } = {}) {
  let file;
  try { file = parse(textOrObject, 'case'); } catch (e) {
    if (e instanceof CalcError) return { ok: false, checks: [{ name: 'shape', ok: false, detail: e.message }], problems: [e.message], case: null };
    throw e;
  }
  let replay;
  try { replay = replayTypedCase(file, current === undefined ? {} : { current }); } catch (e) {
    const t = asTyped(e);
    if (!t) throw e;
    return { ok: false, checks: [{ name: 'shape', ok: false, detail: t.message }], problems: [t.message], case: null };
  }
  const problems = replay.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`);
  return {
    ok: replay.ok, checks: replay.checks, problems, case: replay.ok ? file : null,
    policy: replay.ok ? file.book : null, facts: replay.ok ? file.facts : null, goal: replay.ok ? file.goal : null,
    answer: replay.ok ? file.answer : null, current: replay.current ?? null,
  };
}

/** What the owner sent, in a form the return proof can name. */
export function requestOf({ sealed, code, example, section, policy, edition, decode } = {}) {
  if (sealed) {
    return { origin: { kind: 'case', hash: caseId(sealed) }, policyFingerprint: hashJson(sealed.book), goal: sealed.goal, facts: sealed.facts };
  }
  if (typeof code === 'string' && policy) {
    // decode(policy, code) is the caller's codec (the shared reference codec for the public edition); without one the native code is read.
    let opened;
    if (typeof decode === 'function') {
      opened = decode(policy, code);
      if (!opened?.ok) fail(opened?.code ?? 'BAD_CODE', opened?.message ?? 'The code does not open on this policy.');
    } else opened = decodeCase(policy, code, `${example}/${section}`);
    const { goal, facts } = opened;
    return { origin: { kind: 'code', example, section, ...(edition === 'native' ? { edition } : {}), code }, policyFingerprint: fingerprintOf(policy), goal, facts };
  }
  return fail('BAD_ARGUMENT', 'requestOf needs a sealed case, or a code with its example, section and policy');
}

const proofOf = (request, response) => sha256Hex(canonicalJson({ format: RETURN_FORMAT, request, response: { hash: caseId(response), format: response.format } }));

/** Wraps the recipient's finished, sealed case with the request it answers. */
export function buildReturn(request, response) {
  if (!isObj(response) || response.format !== CASE_FORMAT) fail('BAD_ARGUMENT', 'the response must be a sealed typed case');
  return { format: RETURN_FORMAT, request, response, proof: proofOf(request, response) };
}

const sameJson = (a, b) => canonicalJson(a) === canonicalJson(b);

/**
 * Owner-side verification. options.policy: the owner's current policy (the proof must be about exactly this policy).
 * options.sent: the sealed case the owner sent, or { code, example, section } for a code. When given, the proof must
 * name that origin. Every check is listed with a detail; ok is true only when all pass.
 */
export function verifyReturn(textOrObject, { policy, sent } = {}) {
  const checks = [];
  const add = (name, ok, detail) => { checks.push({ name, ok, detail }); return ok; };
  let file;
  try { file = parse(textOrObject, 'return proof'); } catch (e) {
    if (!(e instanceof CalcError)) throw e;
    add('shape', false, e.message);
    return { ok: false, checks, request: null, response: null };
  }
  const shape = isObj(file) && file.format === RETURN_FORMAT && isObj(file.request) && isObj(file.response) && typeof file.proof === 'string'
    && Object.keys(file).length === 4 && isObj(file.request.origin) && typeof file.request.policyFingerprint === 'string' && isObj(file.request.facts);
  if (!add('shape', shape, shape ? 'A return proof.' : `A return proof has format ${RETURN_FORMAT} and exactly the keys format, request, response, proof.`)) return { ok: false, checks, request: null, response: null };
  const { request, response } = file;

  add('proof', proofOf(request, response) === file.proof, 'The proof digest covers the request and the response hash. It detects accidental change only.');

  const replay = replayTypedCase(response);
  add('response', replay.ok, replay.ok ? 'The returned case replays: hash, policy, goal, facts and answer are recomputed and match.' : `The returned case does not replay (${replay.refused.join(', ')}).`);
  if (!replay.ok) return { ok: false, checks, request, response };

  const fp = hashJson(response.book);
  add('policy', fp === request.policyFingerprint, fp === request.policyFingerprint ? 'The returned case uses the policy named in the request.' : 'The returned case carries a different policy than the request names.');
  if (policy !== undefined) {
    const mine = fingerprintOf(policy);
    add('owner-policy', mine === fp, mine === fp ? 'The policy is exactly the owner\'s current policy.' : `The returned case was answered under policy ${fp.slice(0, 12)}, not the current ${mine.slice(0, 12)}.`);
  }
  add('goal', (response.goal ?? null) === (request.goal ?? null), 'The goal is the one that was sent.');
  const kept = Object.entries(request.facts).every(([k, v]) => Object.hasOwn(response.facts, k) && sameJson(response.facts[k], v));
  add('facts-kept', kept, kept ? 'Every fact that was sent is still there with the same value.' : 'A fact that was sent was changed or removed.');
  const done = response.answer?.complete === true;
  add('finished', done, done ? 'The returned case is finished: nothing is left to ask.' : 'The returned case still has open questions.');

  if (sent !== undefined) {
    let ok = false, detail = 'The proof names a different origin than the case you sent.';
    if (caseId(sent) && request.origin.kind === 'case') {
      const own = typedCaseHash(sent);
      ok = own === caseId(sent) && request.origin.hash === caseId(sent);
      detail = ok ? 'The proof names the case file you sent (same hash).' : detail;
    } else if (sent.code && request.origin.kind === 'code') {
      ok = request.origin.code === sent.code && request.origin.example === sent.example && request.origin.section === sent.section;
      detail = ok ? 'The proof names the code you sent.' : detail;
    }
    add('origin', ok, detail);
  }
  return { ok: checks.every((c) => c.ok), checks, request, response, outputs: response.answer?.outputs ?? {}, deciding: response.answer?.deciding ?? {} };
}
