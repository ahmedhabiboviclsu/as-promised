// Interview settings of a public policy: the outcome the interview resolves first (primaryGoal) and, for each input, the
// question to ask, its reason and at most one cited step (questions[input]). Pure and browser-safe: no DOM, no I/O.
//
// Applying settings copies the policy and changes only `primaryGoal` and `questions`. Inputs, steps, outputs, tables,
// precedents, field labels and every other field stay exactly as they were, so the outcomes an owner expects are not
// touched. A blank prompt, reason and reference removes that input's owned question, which restores the generated one.
// The typed compiler still has the last word on the result (the form checks it with the same runtime that answers cases).
import { inputSpecs, labelOf, outputNames } from './policy-info.mjs';

/** Longest question or reason, the same limit the typed compiler applies. */
export const SETTING_TEXT_MAX = 4096;

export class InterviewError extends Error {
  constructor(problems) {
    super(problems[0]?.message ?? 'The interview settings are not valid.');
    this.name = 'InterviewError';
    this.code = 'INTERVIEW_SETTINGS';
    /** [{ field, message }]: `field` is "primaryGoal" or "<input>.prompt|reason|clause". */
    this.problems = problems;
  }
}

const text = (v) => (typeof v === 'string' ? v : '');

/** The owner's question for an input, or null when the input has none of its own. */
export function ownedQuestion(policy, input) {
  const questions = policy?.questions;
  return questions && typeof questions === 'object' && Object.hasOwn(questions, input) ? questions[input] : null;
}

/**
 * What the form shows for a policy: the outputs to choose from (with their labels), the primary output ('' when the
 * default order applies), each input with its owned question, reason and reference (blank when it has none), and the
 * steps a reference can name with their source text.
 */
export function interviewSettings(policy) {
  return {
    primary: typeof policy?.primaryGoal === 'string' ? policy.primaryGoal : '',
    outputs: outputNames(policy).map((name) => ({ name, label: labelOf(policy, name) })),
    inputs: inputSpecs(policy).map(({ name }) => {
      const q = ownedQuestion(policy, name);
      return {
        name,
        label: labelOf(policy, name),
        prompt: text(q?.prompt),
        reason: text(q?.reason),
        clause: text(q?.clause),
      };
    }),
    steps: (policy?.steps ?? []).map((s) => ({ id: s.id, source: text(s.source) })),
  };
}

/**
 * The policy with `edit` applied: { primary, questions: { [input]: { prompt, reason, clause } } }. A missing or blank
 * `primary` is the default order. Throws InterviewError, listing every problem, when the edit is not valid. Nothing is
 * changed in the policy passed in.
 */
export function applyInterviewSettings(policy, edit = {}) {
  const outputs = new Set(outputNames(policy));
  const steps = new Set((policy?.steps ?? []).map((s) => s.id));
  const problems = [];
  const next = structuredClone(policy);

  const primary = text(edit.primary).trim();
  if (primary && !outputs.has(primary)) problems.push({ field: 'primaryGoal', message: `"${primary}" is not an output of this policy.` });
  if (primary) next.primaryGoal = primary;
  else delete next.primaryGoal;

  const questions = {};
  for (const { name } of inputSpecs(policy)) {
    const entry = edit.questions?.[name] ?? {};
    const prompt = text(entry.prompt).trim();
    const reason = text(entry.reason).trim();
    const clause = text(entry.clause).trim();
    if (!prompt && !reason && !clause) continue;
    const label = labelOf(policy, name);
    let ok = true;
    if (!prompt) { problems.push({ field: `${name}.prompt`, message: `Write the question to ask for ${label}, or clear the reason and the reference too.` }); ok = false; }
    else if (prompt.length > SETTING_TEXT_MAX) { problems.push({ field: `${name}.prompt`, message: `The question for ${label} is longer than ${SETTING_TEXT_MAX} characters.` }); ok = false; }
    if (!reason) { problems.push({ field: `${name}.reason`, message: `Write why ${label} matters to the outcome.` }); ok = false; }
    else if (reason.length > SETTING_TEXT_MAX) { problems.push({ field: `${name}.reason`, message: `The reason for ${label} is longer than ${SETTING_TEXT_MAX} characters.` }); ok = false; }
    if (clause && !steps.has(clause)) { problems.push({ field: `${name}.clause`, message: `"${clause}" is not a step of this policy, so it cannot be cited.` }); ok = false; }
    if (ok) questions[name] = { prompt, reason, ...(clause ? { clause } : {}) };
  }
  if (problems.length) throw new InterviewError(problems);

  if (Object.keys(questions).length) next.questions = questions;
  else delete next.questions;
  return next;
}
