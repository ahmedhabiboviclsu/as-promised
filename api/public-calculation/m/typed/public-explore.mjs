// Public explore API for loom-typed-1 policies: consult, probe, what-if, seal and replay. Browser-safe.
//
//   const program = prepareExploreTyped(policy);                 // compile once (typed/public-runtime.mjs)
//   consultPreparedTyped(program, partialFacts, { goal, evidence })
//   probeTyped(program, facts, { goal, focus, interactions, limits })
//   whatIfTyped(program, facts, { goal, target, editable, limits })   native multi-edit goal search
//   whatIfInputsTyped(program, supplied, { goal, all, limit, limits })  public what-if: one supplied input at a time
//   probeChangesTyped(before, after, seed, { pairs, limit, goal, focus, limits })  public two-revision probe
//   whatIfOrderedTyped(program, supplied, { goal, limit })   the root typed-what-if report, in the ordered public contract
//   probeOrderedTyped(before, after, seed, { pairs, limit })  the root typed-probe report, in the ordered public contract
//   sealTypedCase(program, facts, { goal })             -> loom-typed-case-1 receipt (answer computed with evidence true)
//   replayTypedCase(receipt, { current })               -> verification report
//   runExplore(command, input)                          -> { exitCode, result }, one entry for CLI, MCP and UI adapters
//
// See typed/PUBLIC-EXPLORE.md for result shapes and limits. The Node file adapter is public-explore-node.mjs.
import { fail, TypedError } from './public-explore-core.mjs';
import { prepareExploreTyped } from './public-explore-prepare.mjs';
import { consultPreparedTyped } from './public-explore-consult.mjs';
import { consultDetailedTyped, DETAIL_CONSULT_FORMAT } from './public-explore-detail.mjs';
import { probeTyped, probeChangesTyped, PROBE_FORMAT, PROBE_CHANGES_FORMAT } from './public-explore-probe.mjs';
import { whatIfTyped, whatIfInputsTyped, WHATIF_FORMAT, WHATIF_INPUTS_FORMAT } from './public-explore-whatif.mjs';
import { probeOrderedTyped, whatIfOrderedTyped } from './public-explore-ordered.mjs';
import { CASE_FORMAT, replayTypedCase, sealTypedCase, typedCaseFingerprint, typedCaseHash } from './public-case.mjs';

export {
  TypedError, prepareExploreTyped,
  consultPreparedTyped, consultDetailedTyped, DETAIL_CONSULT_FORMAT, probeTyped, PROBE_FORMAT, whatIfTyped, WHATIF_FORMAT,
  probeChangesTyped, PROBE_CHANGES_FORMAT, whatIfInputsTyped, WHATIF_INPUTS_FORMAT, probeOrderedTyped, whatIfOrderedTyped,
  CASE_FORMAT, replayTypedCase, sealTypedCase, typedCaseFingerprint, typedCaseHash,
};

export const EXPLORE_COMMANDS = Object.freeze(['consult', 'probe', 'what-if', 'seal', 'replay']);

// Fields each command accepts. `policy` may be a prepared program, a policy object or JSON text.
const FIELDS = {
  consult: ['policy', 'facts', 'goal', 'evidence'],
  probe: ['policy', 'facts', 'goal', 'focus', 'interactions', 'limits'],
  'what-if': ['policy', 'facts', 'goal', 'target', 'editable', 'limits'],
  seal: ['policy', 'facts', 'goal'],
  replay: ['receipt', 'current'],
};

const pick = (input, keys) => Object.fromEntries(keys.filter((k) => input[k] !== undefined).map((k) => [k, input[k]]));

// Exit codes follow the CLI convention: 0 a report, 1 a replay that is not faithful. Invalid input throws TypedError.
export function runExplore(command, input = {}) {
  if (!EXPLORE_COMMANDS.includes(command)) fail('USAGE', `unknown command ${JSON.stringify(command)}; commands are ${EXPLORE_COMMANDS.join(', ')}`);
  if (input === null || typeof input !== 'object' || Array.isArray(input)) fail('BAD_ARGUMENT', 'input must be an object');
  const allowed = FIELDS[command];
  for (const k of Object.keys(input)) if (!allowed.includes(k)) fail('BAD_ARGUMENT', `${command}: unknown field ${JSON.stringify(k)}; fields are ${allowed.join(', ')}`);
  if (command === 'replay') {
    if (input.receipt === undefined) fail('USAGE', 'replay needs a receipt');
    const result = replayTypedCase(input.receipt, pick(input, ['current']));
    return { exitCode: result.ok ? 0 : 1, result };
  }
  if (input.policy === undefined) fail('USAGE', `${command} needs a policy`);
  const opts = pick(input, allowed.filter((k) => k !== 'policy' && k !== 'facts'));
  const run = { consult: consultPreparedTyped, probe: probeTyped, 'what-if': whatIfTyped, seal: sealTypedCase }[command];
  return { exitCode: 0, result: run(input.policy, input.facts ?? {}, opts) };
}
