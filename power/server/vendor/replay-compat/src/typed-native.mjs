// NATIVE ADAPTER for the prior `hash` form of loom-typed-case-1. Node only.
//
// The public form is {format, book, facts, goal, answer, fingerprint}: its answer is the typed/public-explore consult
// answer (evidence true) and it is verified by typed/public-case replayTypedCase (see typed.mjs verifyTypedCase).
// Earlier files named the same digest `hash` and recorded any one of the answers the typed engines give: the public
// runtime's evaluate or evaluatePartial, the first-cut detailed consult, the public consult at any evidence level, or
// the native typed/ engine. This module keeps reading those files. It re-evaluates every time and never trusts the
// recorded answer, but it accepts any one of the recomputed forms. Nothing here writes the public form.
import { sha256Hex } from '../../web/public/js/lib/sha256.mjs';
import { prepareTyped, evaluate as typedEvaluate, TypedError } from '../../typed/index.mjs';
import { canonical } from '../../typed/errors.mjs';
import { compilePublicTyped } from '../../typed/public-runtime.mjs';
import { prepareExplore } from '../../typed/public-explore-core.mjs';
import { consultPreparedTyped } from '../../typed/public-explore-consult.mjs';
import { consultDetailedTyped } from '../../typed/public-explore-detail.mjs';
import { reporter } from './reporter.mjs';

export const TYPED_CASE_FORMAT = 'loom-typed-case-1';
const SIGNED = ['format', 'book', 'facts', 'goal', 'answer'];
const NATIVE_KEYS = [...SIGNED, 'hash'];

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sameJson = (a, b) => canonical(a === undefined ? null : a) === canonical(b === undefined ? null : b);

/** The five signed fields in protocol order, whatever order the envelope arrived in. */
export const typedCaseHash = (c) => sha256Hex(JSON.stringify({ format: c.format, book: c.book, facts: c.facts, goal: c.goal, answer: c.answer }));

/** Seal a prior-form case around an answer you supply. The answer is not computed or checked here. */
export function sealNativeTypedCase({ book, facts, goal = null, answer = null }) {
  const body = { format: TYPED_CASE_FORMAT, book, facts, goal, answer };
  return { ...body, hash: typedCaseHash(body) };
}

export { reporter };

const PUBLIC_RUNTIME = 'typed/public-runtime';
const PUBLIC_EXPLORE = 'typed/public-explore';
const NATIVE = 'typed/';
const plain = (v) => JSON.parse(JSON.stringify(v));

/**
 * Every answer the typed engines give for (facts, goal): public-runtime evaluate (complete facts, with and without
 * trace), evaluatePartial at each evidence level, the public-explore consult and the first-cut detailed consult at each
 * evidence level. Then the native typed/ evaluation levels when typed/ accepts the policy. Labels say which produced what.
 * @returns {{answers: {label:string, value:any}[], policyId: string|null, name: string|null, errors: string[]}}
 */
export function typedAnswers(book, facts, goal) {
  const answers = [];
  const errors = [];
  let name = typeof book?.name === 'string' ? book.name : null;
  const policyId = sha256Hex(canonical(book));
  const tryAdd = (label, fn) => { try { answers.push({ label, value: plain(fn()) }); } catch (e) { if (!(e instanceof TypedError) && e?.name !== 'TypedError') throw e; errors.push(`${label}: ${e.code}: ${e.message}`); } };
  let compiled = null;
  try { compiled = compilePublicTyped(book); } catch (e) { if (!(e instanceof TypedError)) throw e; errors.push(`${PUBLIC_RUNTIME}: ${e.code}: ${e.message}`); }
  if (compiled) {
    if (!goal) {
      tryAdd(`${PUBLIC_RUNTIME} evaluate`, () => compiled.evaluate(facts, {}));
      tryAdd(`${PUBLIC_RUNTIME} evaluate trace`, () => compiled.evaluate(facts, { trace: true }));
    }
    for (const evidence of [undefined, 'trace', 'full']) tryAdd(`${PUBLIC_RUNTIME} evaluatePartial${evidence ? ` ${evidence}` : ''}`, () => compiled.evaluatePartial(facts, goal ?? undefined, evidence ? { evidence } : {}));
    let program = null;
    try { program = prepareExplore(book); } catch (e) { if (!(e instanceof TypedError)) throw e; errors.push(`${PUBLIC_EXPLORE}: ${e.code}: ${e.message}`); }
    if (program) {
      for (const evidence of ['result', 'deciding', 'full']) tryAdd(`${PUBLIC_EXPLORE} consult ${evidence}`, () => consultPreparedTyped(program, facts, { ...(goal ? { goal } : {}), evidence }));
      for (const evidence of ['result', 'deciding', 'full']) tryAdd(`${PUBLIC_EXPLORE} detail consult ${evidence}`, () => consultDetailedTyped(program, facts, { ...(goal ? { goal } : {}), evidence }));
    }
  }
  let native = null;
  try { native = prepareTyped(book); } catch (e) { if (!(e instanceof TypedError)) throw e; }
  if (native) {
    name = native.name ?? name;
    const options = goal ? { outputs: [goal] } : {};
    for (const evidence of ['full', 'deciding', 'result']) tryAdd(`${NATIVE} ${evidence}`, () => typedEvaluate(native, facts, { ...options, evidence }));
  }
  return { answers, policyId, name, compiled: Boolean(compiled), native: Boolean(native), errors };
}

/** Verify a prior-form (`hash`) loom-typed-case-1 file: re-evaluate, and require the recorded answer to equal one recomputation. */
export function verifyNativeTypedCase(file) {
  const r = reporter(TYPED_CASE_FORMAT, 'case');
  r.result.engines = [];
  const keys = isObj(file) ? Object.keys(file) : [];
  if (!isObj(file) || file.format !== TYPED_CASE_FORMAT || keys.length !== NATIVE_KEYS.length || !NATIVE_KEYS.every((k) => keys.includes(k))) {
    r.add('shape', false, `A prior-form typed case has exactly ${NATIVE_KEYS.join(', ')} (any order) with format ${TYPED_CASE_FORMAT}.`);
    return r.done();
  }
  if (!isObj(file.book) || !isObj(file.facts) || !(file.goal === null || typeof file.goal === 'string') || typeof file.hash !== 'string') {
    r.add('shape', false, 'book and facts must be objects, goal a string or null, hash a string.');
    return r.done();
  }
  r.add('shape', true, 'A typed case file (prior hash form).');
  r.add('hash', typedCaseHash(file) === file.hash, 'The hash matches the content. This catches accidental change only.');
  const got = typedAnswers(file.book, file.facts, null);
  if (!got.compiled && !got.native) {
    r.add('policy', false, `Neither typed/public-runtime nor typed/ accepts the policy. ${got.errors.join(' ')}`);
    return r.done();
  }
  r.result.engines = [...(got.compiled ? [PUBLIC_RUNTIME, PUBLIC_EXPLORE] : []), ...(got.native ? [NATIVE] : [])];
  r.add('policy', true, `The typed policy "${got.name}" is valid (fingerprint ${got.policyId.slice(0, 12)}).`);
  r.result.subject = { policyId: got.policyId };
  const outputs = isObj(file.book.outputs) ? Object.keys(file.book.outputs) : [];
  if (file.goal !== null && !outputs.includes(file.goal)) {
    r.add('goal', false, `goal ${JSON.stringify(file.goal)} is not an output; outputs are ${outputs.join(', ')}.`);
    return r.done();
  }
  r.add('goal', true, file.goal === null ? 'No goal named: every output is in scope.' : `Goal ${file.goal}.`);
  if (file.answer === null) {
    r.add('answer', true, 'The case records no answer, so there is nothing to verify beyond the policy and facts.');
    return r.done();
  }
  const { answers } = file.goal ? typedAnswers(file.book, file.facts, file.goal) : got;
  if (!answers.length) {
    r.add('answer', false, `The facts cannot be evaluated (${got.errors.join(' ')}). A recorded answer cannot stand.`);
    return r.done();
  }
  const hit = answers.find((a) => sameJson(a.value, file.answer));
  r.result.recomputed = answers[0].value;
  r.add('answer', Boolean(hit), hit ? `The recorded answer equals the recomputation (${hit.label}).` : `The recorded answer differs from every recomputation. Recomputed outputs: ${JSON.stringify(answers[0].value.outputs)}.`);
  return r.done();
}
