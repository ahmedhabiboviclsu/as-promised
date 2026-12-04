# Public explore layer (`typed/public-explore*.mjs`, `typed/public-case.mjs`)

Consult, probe, what-if, seal and replay for public `loom-typed-1` policies. Pure browser-safe ESM on top of the
generic prepared compiler `typed/public-runtime.mjs` (`compilePublicTyped`). Local and offline, no model calls.

| File | Role |
|---|---|
| `public-explore.mjs` | Facade: re-exports everything below and `runExplore(command, input)` (one entry for CLI, MCP and UI adapters) |
| `public-explore-prepare.mjs` | `prepareExploreTyped(policy)` = `compilePublicTyped` result, plus the private explore internals bound to it |
| `public-explore-consult.mjs` | `consultPreparedTyped(program, facts, { goal, evidence })`: the public lean answer |
| `public-explore-detail.mjs` | native adapter: `consultDetailedTyped`, the detailed first-cut model |
| `public-explore-probe.mjs` | `probeTyped(program, facts, { goal, focus, interactions, limits })` |
| `public-explore-whatif.mjs` | `whatIfTyped(program, facts, { goal, target, editable, limits })` |
| `public-case.mjs` | `sealTypedCase`, `replayTypedCase`, `typedCaseFingerprint` (`loom-typed-case-1`) |
| `public-explore-core.mjs` / `-eval.mjs` | Shared internals: facts, domains, candidate values, evaluator with an evaluation budget |
| `public-explore-anchors.mjs` | The public candidate strategy shared by the public what-if and the two-revision probe (anchors, rotation, pair squares) |
| `public-explore-node.mjs` | Node file adapter `runExploreCli(argv, io)`; the only file that touches the file system |

`program` is a `prepareExploreTyped` / `compilePublicTyped` result, a policy object or JSON text. Prepare once and
reuse it: prepared programs are frozen and nothing returned shares mutable state with them.

Fixed integration bug: the first generated `public-explore-consult.mjs` imported `fail` from `public-explore-core.mjs`,
which did not export it, so the module failed to load (and with it `typed-consult` in `bin/public-typed.mjs`). Core now
exports `fail`. Layering: `public-runtime.mjs` imports `public-explore-core.mjs`, so core never imports the runtime.

## Facts

Raw public scalars keyed by input name: integers, money and quantities as safe integers in minor units, booleans,
enum strings, dates `YYYY-MM-DD`, lists of records. Leave a fact out when it is unknown; `null` is refused
(`BAD_INPUT`). Dates are compared and stepped as day numbers, so month ends and leap days are exact. Nothing is ever
written into the facts you pass.

## consult

`consultPreparedTyped(program, facts, { goal, evidence })` answers from the prepared evaluator's own partial answer
(`compiled.evaluatePartial`) and appends six fields. There is no top-level `format`. Key order is fixed:

```
{ outputs:       { name: value },        decided outputs; booleans stay booleans
  deciding:      { name: stepId },       the step that produced each decided output
  needed:        { name: inputName },    undecided output -> the input to ask about (a string, not a partition model)
  evidence?:     { trace, outputBasis, supporting? },   only when requested; the evaluator's own evidence
  missing:       [inputName],            no goal: every unsupplied declared input in declaration order, used or not, kept when complete
                                         goal: the unsupplied inputs that goal depends on, in expression-traversal order
  nextQuestion:  inputName | null,       needed[goal], else needed[primaryGoal], else needed of the first undecided output
  complete:      boolean,                nothing requested is undecided
  scope:         'dependencies' | 'all completions',
  completions:   number | null,          completions evaluated when scope is 'all completions'
  possibilities: { name: [value] },      distinct values each enumerated output can take, first seen
  question?:     { input, prompt, reason, clause?: { id, source } } }   only when the policy declares it
```

* `outputs`, `deciding`, `needed` are the evaluator's. It is called with `infer: 'boolean'`, so a boolean output that
  every completion of its own missing inputs agrees on is decided with basis `boolean inference`.
* When that dependency proof leaves nothing undecided it is returned as it is: `scope: 'dependencies'`,
  `completions: null`, `possibilities: {}`.
* `missing` is computed once, before enumeration. Without a goal it is every unsupplied declared input in declaration
  order, whether or not any output reads it, and it stays listed when the answer is complete (a complete answer can
  have missing informational fields, with `nextQuestion` null). With a goal it is the unsupplied transitive dependencies
  of that goal: a traversal of the expressions meets each input at first encounter and follows a step where it is
  referenced. A choose visits its fallback, then each branch's result clause, then the guards (`when`). An unsupplied
  input of the goal that is already known stays listed.
* Otherwise the unsupplied inputs are enumerated (with a goal, only those the undecided goal depends on; without one,
  every unsupplied declared input, so an unused one multiplies the completions), but only if every one has a finite domain (boolean, enum, bounded integer,
  money, quantity or date spanning at most 256 values) and the product of the domain sizes is at most 256. Field names
  are sorted lexically and the rightmost varies fastest; each domain keeps its declared order. Every undecided output
  is evaluated on every completion. An invalid completion (any evaluation error), an open domain or more than 256
  completions leave the dependency proof standing (`scope: 'dependencies'`, `completions: null`, `possibilities: {}`).
  Samples are never reported.
* After enumeration, an output with one value in every completion is decided: it moves to `outputs`, leaves `needed`,
  and gets outputBasis `all completions` unless it already has a basis. It gets a `deciding` entry only when one step
  decided it in every completion; with different deciding steps the value is known and `deciding` has no entry.
  Enumeration covers every requested output, so a known output is listed in `possibilities` as a one-value array.
  `possibilities[name]` lists the distinct values in first-seen traversal order (not sorted). The keys of
  `possibilities` follow the canonical sorted output order.
* `outputs`, `deciding` and `evidence.outputBasis` keep the order in which the evaluator proved them (alphabetic output
  order). Outputs inferred afterwards (boolean inference, then all completions) are appended after them. Nothing is
  re-sorted, and this wire order is part of the case fingerprint.
* For an undecided output the question is the missing input it depends on that minimizes the sum over its groups of
  (group size x distinct output values in the group). The input the evaluator asked first wins ties, so
  `needed[name]` and `nextQuestion` can differ from the evaluator's first request (an output of `anchor - anchor + choice`
  asks `choice`).
* Facts that fail validation, and a supplied partial that overflows or divides by zero, throw `TypedError`. Only a
  hypothetical completion that fails downgrades the exhaustive inference.
* `question` appears only when the policy's `questions` declares the next input: `prompt` and `reason` are the owner's
  text. `clause` is present only when the owner wrote a `clause` step. Without one the question is exactly `input`,
  `prompt`, `reason`: no citation and no default text is generated.
* Evidence: `false`/`'result'` none; `true`/`'trace'`/`'deciding'` `{ trace, outputBasis }`; `'full'` adds the
  evaluator's `supporting`. Order is `trace`, `outputBasis`, `supporting`.
* The detailed first-cut model (`loom-typed-consult-1`, outcome partitions with `when` ranges, examples, generated
  prompts, per-output errors) is kept in `public-explore-detail.mjs` as `consultDetailedTyped`, a native adapter that no
  public path imports.
## probe

`probeTyped(program, facts, options)` moves named facts one at a time (and optionally in pairs) around the given facts.
Report: `{ format: 'loom-typed-probe-1', goal, outputs, base, probes, interactions?, evaluations, truncated, limits }`.
Each probe lists tested values with the outputs they give, which outputs are affected, and `boundaries`. For ordinal
facts a gap between two tested values with different outcomes is bisected in exact integer (day-number) arithmetic to
the adjacent pair `last` / `first`; a gap holding two changes shows only one. `interactions: true` adds, per pair of
focus facts, grid cells where the outcome with both changed differs from both single changes. `focus` defaults to the
facts the goal depends on (given facts first), at most `maxFocus`. Lists are skipped.

## what-if

`whatIfTyped(program, facts, options)` finds minimal edits that give `target` (or, without a target, any different known
answer). Only the smallest edit size that has a success is returned. Order: total distance (exact integers or days;
1 for enum, boolean and newly supplied facts), then fact declaration order, then candidate order. `from: null` means the
fact was missing. `exhaustive` is true only when every editable fact has a finite, unsampled domain and the evaluation
budget was not spent. For an open fact, edits are seeds plus (single-fact edits with a current value) the nearest value
where the answer flips on each side. Supplying a missing open fact uses seeds, not a nearest value.

## Public what-if and two-revision probe

Both share one candidate strategy, `public-explore-anchors.mjs`. It is generic and names no example. The native tools
(`probeTyped`, `whatIfTyped`) keep their own broad search.

Alternatives of one supplied fact, never the seed value, never a repeat, always accepted by the declaration:

* enum, boolean, owner list: every other declared value, in declared order.
* date: the declared span, or day seeds around the seed and the other date facts, ascending.
* integer, money, quantity: numeric anchors in this order: the seed, the declared min, the declared max, then the policy
  landmarks ascending. Each anchor `a` contributes `a`, `a-1`, `a+1`; out-of-range values are dropped. Landmarks are the
  unit 1, every integer literal of the steps and table rows, and for each `rateBps` literal `b` with `g = gcd(b, 10000)`
  and period `p = 10000 / g`: when `p` is even, `p / 2` (the halfway tie) and, when `p > 2`, `p`. A 5100 rate adds 100 and 50.
  The landmarks apply to every numeric field, vouchers included. No powers of ten are added. A bounded integer 0..6 with
  seed 2 therefore proposes 1, 3, 0, 6, 5 and never 4, and is not `exhaustive`.
* list of records: bounded edits (drop the first record, drop the last, duplicate the first, empty the list) that the
  declaration accepts and that differ from the seed.

Proposals rotate: round r takes the r-th alternative of every field, fields in declaration order. The limit takes the first
`limit` proposals. For the rounding portfolio the first six edits are `disruption=cancelled`, `expenseType=lodging`,
`claimedCents=49`, `voucherCents=1`, `disruption=on_time`, `claimedCents=51`.

### whatIfInputsTyped

`whatIfInputsTyped(program, supplied, { goal, all, limit, limits })` (`loom-typed-what-if-inputs-1`) varies one supplied
input at a time inside one policy. Unsupplied facts are never filled in: if an alternative makes an output depend on one,
that output stays undecided, is named in `needed` and `nextQuestion` asks for the input. Top level: `format`, `scope`
(`'goal'` or `'all outputs'`), `goal` (null with `all`), `goals`, `limit`, `before`, `alternatives`, `tested`,
`candidateCount`, `exhaustive`, `errors`, plus `changed`, `truncated`, `facts` (per fact `candidateCount`, `tested`,
`finite`, `sampled`), `ignored` and `evaluations`. Every reached partial state (`before` and each alternative) shows
`outputs` (decided outputs, `{ error }` for a failed one), `deciding` (output to step id), `sources` (output to the step's
source text), `needed` (undecided output to the input to ask) and `nextQuestion`. An alternative adds `fact`, `from`, `to`
and `changedOutputs`. `errors` lists `{ fact, to, output, code }`, fact null for the supplied facts. `limit` is 1 to 256,
default 96. All-outputs candidate counts at limit 16 on the published portfolios: library 4, reimbursement 35, invoice 4,
rounding 41, calendar 4, energy 46, freight 20.

### probeChangesTyped

`probeChangesTyped(before, after, seed, { pairs, limit, goal, focus, limits })` (`loom-typed-probe-changes-1`) evaluates
both revisions on the same variants of the seed: every one-field variant and, with `pairs`, two-field variants. Outputs
compared are those both declare. The seed must be complete for them: a fact a compared output reads and the seed omits is
`BAD_INPUT`. Counts: `scope`, `tested`, `unchanged`, `changed`, `invalid`. Each witness is `{ field, fields, facts, from,
before, after, deciding, changedOutputs }`; `field` is the fields joined by `' + '` and `facts` is the whole seed with the
edits applied, so a reader can align `before` and `after` for one complete case. A value a revision rejects, or an output that
fails to evaluate in either revision, makes the variant `invalid` with an entry in `errors` (`{ fields, facts, side,
output | fact, code }`); the failure is never replaced by an answer.

With `pairs`, two-field proposals (the alternatives of a pair taken in growing squares, rotated over the pairs) alternate
with the single-field ones, a pair first, so a budget of one on two false Booleans tests the joint true/true case. Pair axes
are not capped by `maxAxis`; the `limit` is the cap. `fields[].tested` counts single-field variants only. Observed
on the published portfolios at the default budget of 96: singles library 4/2, calendar 4/1, reimbursement 41/21,
invoice 4/1, rounding 47/5, energy 46 (21 invalid), freight 20/0 (tested/changed); pairs library 7/2, calendar 7/1,
invoice 4/1, freight 20/0, energy 96 (42 invalid), reimbursement and rounding 96. Their changed counts with pairs (32 and
7) differ slightly from an independent corpus (34 and 8), because the order of pair cells inside the budget is a choice.
Limitations: list facts are edited but not paired; lists and wide numeric domains are never `exhaustive`.
## Limits

`limits` for probe and what-if (all integers, defaults and hard maxima): `maxCandidates` 24/100, `maxEvaluations`
2000/20000, `maxEdits` 2/3, `maxResults` 10/50, `maxFocus` 6/8, `maxAxis` 3/6, `maxDomainSpan` 64/1024 (widest
integer or date range treated as finite there). Unknown limit names and out-of-range values are `BAD_ARGUMENT`.
Consult has fixed caps (256 completions, finite span up to 256) so sealed answers do not depend on settings.
One evaluation is one run of the observed outputs on one fact set; repeats are cached.

## Cases

`sealTypedCase(program, facts, { goal })` returns `{ format: 'loom-typed-case-1', book, facts, goal, answer, fingerprint }`:
the policy as given (key order kept), the facts as supplied (insertion order kept), `goal` or `null`, the consult
`answer` computed with evidence `true`, and `fingerprint` = SHA-256 hex of the UTF-8 bytes of the compact
`JSON.stringify({ format, book, facts, goal, answer })`, nested property order unchanged. The signed text is at most
2,000,000 bytes (`TOO_LARGE`).

`replayTypedCase(caseOrText, { current? })` returns `{ ok, format, kind: 'case', checks, refused, recomputed, subject, current? }`.
Checks, in order: `shape`, `fingerprint`, `policy`, `goal`, `facts`, `answer`, and `current` when given (`size` appears
only when the signed text is too large). Top-level keys may come in any order: the verifier rebuilds the five signed
fields in protocol order. `fingerprint` is the cryptographic check; `answer` re-evaluates the captured book, facts and
goal, requires the recorded answer to have the recomputed content, and requires the fingerprint of the recomputed case
to equal the fingerprint of the recorded one. A forged answer with a recomputed fingerprint passes `fingerprint` and
fails `answer`. `subject.fingerprint` is the recomputed fingerprint. The prior form, whose digest property is named
`hash`, is still read (check name `hash`; an answer of `null` is allowed there); it is never written. `current` passes
only when the current policy has the captured policy's canonical fingerprint; otherwise `current.answerStillHolds`
says whether the recorded answer would be the same under it. The fingerprint catches accidental change only.
## Run API and CLI

* `runExplore(command, input)` with `command` in `consult | probe | what-if | seal | replay`, returns `{ exitCode,
  result }` (replay exits 1 when not faithful). Errors are `TypedError` with a `code` (`BAD_INPUT`, `BAD_ARGUMENT`,
  `BAD_POLICY`, `BAD_JSON`, `USAGE`, ...).
* `runExploreCli(argv, io)` in `public-explore-node.mjs`: `consult|probe|what-if|seal|replay <policy> [facts] [options]`,
  facts as a file or inline JSON, JSON on stdout, exit 0/1, or 2 with a JSON error on stderr.

## Shared behavior

The command line (`typed-consult`, `typed-case-*`), `replay-compat` and any browser or Power adapter call the same
functions: `consultPreparedTyped`, `sealTypedCase`, `replayTypedCase`. `replay-compat/src/typed.mjs` `verifyTypedCase`
is the public verifier: a `fingerprint` case goes to `replayTypedCase` unchanged; a prior `hash` case goes to the native
adapter `replay-compat/src/typed-native.mjs`, which also accepts the answers the other typed engines record. The browser and Power interfaces are documented in their module guides.
## Limitations

* Probe boundaries and what-if refinement assume one change per gap between tested values.
* Open domains are never proven: examples and seeds are samples. Only finite domains give exact `possibilities`.
* `consult` treats facts independently; it does not know constraints across facts that the policy does not state.
* `typed-workflows/` (a different dialect and author) is not used or modified.

Tests: `node --test test/public-consult.test.mjs test/public-case.test.mjs test/public-explore.test.mjs` from `typed/`.
