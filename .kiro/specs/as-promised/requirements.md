# Requirements Document

## Attribution and status

Kiro drafted the original requirements from the project briefs. The release decision record distinguishes observed behavior from my approval. See [the release decision record](release-decisions.md) for the nine current answers, the supporting code and tests, and my dated approval of tasks 5.1–5.10.

## Introduction

As Promised is a tool that lets a domain expert teach exceptions to a policy using real
decisions, where earlier approved examples constrain later edits. This document scopes the
full product described in `START-HERE.md` (Milestones 1-7) and specifies, in full detail,
Milestone 1: a read-only promise checker that compares a previously approved policy review
against a later policy revision and reports, for each originally promised case, whether the
later revision still produces the promised outcome.

The checker is exposed as a Node.js library (`src/audit.mjs`) and a CLI (`bin/promise-audit.mjs`)
with the external interface fixed by `BUILD-WITH-KIRO.md`. Later milestones (authoring,
import, calculations, consultation, browser/MCP integration, measurement) are scoped at the
roadmap level only, with a coverage table mapping each milestone's acceptance demonstrations
and the Kiro workflows in `START-HERE.md` to requirements in this or future documents.

## Glossary

- **Book**: A named policy document containing `inputs` (fact names and their allowed
  categorical or yes/no domains), `derived` facts, a list of `rules`, and a list of
  `precedents` (previously recorded cases with expected outcomes).
- **Input**: A fact name declared in `book.inputs` together with its finite set of allowed
  values (categorical) or the two values `yes`/`no` (boolean-like).
- **Derived Fact**: A fact computed by a rule's `then` clause for use by other rules, rather
  than supplied directly as a case fact.
- **Rule**: An entry in `book.rules` with an `id`, a `source` sentence (the exact approving
  text), a `when` clause (a set of input/derived-fact equality conditions, possibly empty),
  a `then` clause (a terminal `decide` outcome or a derived-fact assignment), an `overrides`
  list of rule IDs it takes priority over when both match, and a `status`
  (`approved` or `draft`).
- **Approved Rule**: A rule whose `status` is `approved`. Only Approved Rules may decide a
  Live Case.
- **Draft Rule**: A rule whose `status` is `draft`. A Draft Rule SHALL NOT decide a Live
  Case; see Requirement 6.
- **Live Case**: A case being checked against the Later Policy for a real audit outcome (as
  opposed to a worked example used only for illustration).
- **Precedent**: An entry in `book.precedents` recording a case's `id`, its `facts` (a map of
  input name to value), and its `expected` outcome, as approved in a given review.
- **Previous Review**: The JSON document (shape of `samples/previous.review.json`) produced
  by an earlier As Promised review, containing a `base` Book, a `candidate` Book, and `evidence` of
  the single `selected` case that reviewer traced at that time.
- **Original Promise**: One entry in `previousReview.candidate.book.precedents` — the full
  set of cases the earlier reviewer approved outcomes for, independent of whether the
  reviewer's `evidence.selected` happened to cover it.
- **Later Policy**: The JSON document (shape of `samples/later.policy.json`) containing a
  single `book`, representing the policy revision being audited.
- **Audit**: The act of re-evaluating every Original Promise's `facts` against the Later
  Policy's Approved Rules and comparing the resulting outcome to the Original Promise's
  `expected` outcome.
- **Promise_Checker**: The library/CLI system specified in this document (`src/audit.mjs`
  and `bin/promise-audit.mjs`).
- **Deciding Clause**: An Approved Rule that determines a case's outcome (the winner after
  applying `overrides`), reported as `{id, source}`.
- **Missing Input**: An input name declared as required by the Later Policy's Approved
  Rules that is absent from an Original Promise's `facts`.
- **Status (report)**: One of `upheld`, `reversed`, `conflict`, `undecided`, or
  `missing-input` — the five possible per-case audit outcomes defined in Requirement 4.

## Hand-Traced Acceptance Example: the Late, Standard, Remote Shipment

Traced by hand against `samples/previous.review.json` and `samples/later.policy.json`
exactly as supplied in this workspace, with no modification:

**Where the four Original Promises come from.** They are the four entries of
`previousReview.candidate.book.precedents` (the *candidate* book's precedents, not the
`base` book's, and independent of the single case named in `evidence.selected`, which only
records `{service: standard, arrival: late, zone: local}` as the one case that reviewer
traced interactively):

| id | facts | expected |
| --- | --- | --- |
| `late-priority-remote` | priority / late / remote | `service_credit` |
| `on-time-standard-local` | standard / on_time / local | `no_credit` |
| `repair` | standard / late / local | `service_credit` |
| `scope-1` | standard / late / remote | `service_credit` |

**The Later Policy's Approved Rules** (`later.policy.json` → `book.rules`), all `status:
approved`:

| id | when | then | overrides |
| --- | --- | --- | --- |
| `S1` | (none — always matches) | `no_credit` | — |
| `S2` | service=priority, arrival=late | `service_credit` | `S1` |
| `RegionalCredit` | arrival=late, zone=local | `service_credit` | `S1` |

**Re-evaluating each Original Promise against the Later Policy:**

- `late-priority-remote` (priority/late/remote): `S2` matches (priority+late) and overrides
  `S1`. Deciding clause: `S2`. Outcome `service_credit` = expected `service_credit` →
  **upheld**.
- `on-time-standard-local` (standard/on_time/local): only `S1` matches (no other rule's
  `when` is satisfied). Deciding clause: `S1`. Outcome `no_credit` = expected `no_credit` →
  **upheld**.
- `repair` (standard/late/local): `RegionalCredit` matches (late+local) and overrides `S1`.
  Deciding clause: `RegionalCredit`. Outcome `service_credit` = expected `service_credit` →
  **upheld**.
- `scope-1` (standard/late/remote): `S2` does not match (service is `standard`, not
  `priority`). `RegionalCredit` does not match (zone is `remote`, not `local`). Only `S1`
  matches. Deciding clause: `S1`. Outcome `no_credit` ≠ expected `service_credit` →
  **reversed**, citing `S1`'s exact source: *"A shipment earns no service credit unless a
  listed exception applies."*

**On the `RegionalCredit` source wording.** Its `source` text reads: *"Late local shipments
earn a credit. The existing priority exception still applies in both zones."* The second
sentence is descriptive prose about `S2`, not a behavioral change: `S2`'s `when` clause
(`service: priority, arrival: late`) is byte-identical between the previous candidate and
the later policy and already matched in both zones before this edit. The Audit SHALL treat
this as a citation-worthy sentence attached to `RegionalCredit` only, and SHALL NOT treat it
as altering `S2`'s matching condition. This is a Kiro-proposed reading, not an owner
decision; see the release decision record.

**Note on case deletion.** The Later Policy's own `precedents` list (`on-time-standard-local`,
`repair`) does not include `late-priority-remote` or `scope-1`. The Later Policy's own
precedents are not the input to the Audit; only `previousReview.candidate.book.precedents`
is. The Audit SHALL check all four Original Promises regardless of which, if any, the Later
Policy still lists.

## Two Proposed Ways to Decide Whether a Promise Was Kept

**Approach A — compare by case ID.** Look up each Original Promise's `id` in the Later
Policy's own `precedents` list (or in some other later-revision case list) and compare
outcomes only for IDs present in both places.

**Approach B — re-evaluate facts (chosen for this spec).** Ignore case IDs entirely for
deciding the outcome. Take each Original Promise's `facts`, evaluate them against the Later
Policy's Approved Rules from scratch, and compare the resulting outcome to the Original
Promise's `expected` value. Case IDs are carried through only for reporting, never for
matching.

**A distinguishing case:** `scope-1`. Under Approach A, `scope-1` does not appear by that ID
anywhere in `later.policy.json`'s `precedents`, so Approach A would report it as untestable
or silently skip it — hiding a real reversal. Under Approach B, `scope-1`'s facts
(standard/late/remote) are evaluated against the Later Policy's rules regardless of ID
presence, correctly surfacing **reversed**. A second distinguishing case is a harmless rename
(Requirement 3): if `RegionalCredit` were renamed to, say, `LocalLateCredit` with its
`overrides` references updated, Approach A would treat `repair` as a different case (ID
`repair` still exists, but the *rule* backing it changed name) and might flag a false
difference if it also tried to match rule IDs; Approach B is unaffected because it only
inspects the Later Policy's rule *behavior*, not rule-naming continuity.

Requirement 2 of this document adopts Approach B as the audit semantics.

## Requirements

### Requirement 1: Prepare a Later Policy for repeated auditing

**User Story:** As a shipping lead, I want to load a later policy once and audit it against
multiple previous reviews, so that I can reuse the parsed policy without re-parsing it for
each review.

#### Acceptance Criteria

1. WHEN `preparePolicy` is called with a syntactically valid Later Policy document, THE
   Promise_Checker SHALL return a prepared-policy object synchronously.
2. THE prepared-policy object SHALL expose an `audit(previousReview)` method that accepts a
   Previous Review document and returns an audit report.
3. WHEN `audit` is called more than once on the same prepared-policy object with different
   Previous Review documents, THE Promise_Checker SHALL produce an independent, correct
   report for each call, matching results against the same Later Policy each time.
4. IF the document passed to `preparePolicy` is not valid JSON, THEN THE Promise_Checker
   SHALL throw an error containing an actionable diagnostic and SHALL NOT return a
   prepared-policy object.
5. IF the document passed to `preparePolicy` is valid JSON but does not contain a `book`
   object with `inputs` and `rules`, THEN THE Promise_Checker SHALL throw an error containing
   an actionable diagnostic identifying the missing or malformed field.

### Requirement 2: Re-evaluate every Original Promise by facts, not by case ID

**User Story:** As a shipping lead, I want every previously approved case re-decided from
its facts against the current approved rules, so that renamed or removed cases do not hide
a real change in outcome.

#### Acceptance Criteria

1. WHEN `audit` is called with a Previous Review document, THE Promise_Checker SHALL read
   the Original Promises from `previousReview.candidate.book.precedents`.
2. FOR EACH Original Promise, THE Promise_Checker SHALL evaluate its recorded `facts` against
   the Later Policy's Approved Rules, independent of whether an entry with the same `id`
   exists in the Later Policy's own `precedents` list.
3. THE Promise_Checker SHALL report each Original Promise exactly once in the audit report's
   `cases` array.
4. THE Promise_Checker SHALL NOT use the Later Policy's own `precedents` list as a source of
   cases to check; that list SHALL NOT suppress or add a case to the report.
5. WHEN an Approved Rule's `when` clause references a derived fact, THE Promise_Checker
   SHALL compute that derived fact by first evaluating the rules that produce it, before
   evaluating rules that consume it.

### Requirement 3: A harmless rename preserves the promise

**User Story:** As a shipping lead, I want a rule or case rename that keeps all references
updated to produce the same audit outcome, so that cosmetic authoring changes are not
reported as reversals.

#### Acceptance Criteria

1. WHEN a Later Policy renames an Approved Rule's `id` and updates every `overrides`
   reference to that rule consistently, and the rule's `when` and `then` clauses are
   unchanged, THE Promise_Checker SHALL report the same `status` and the same `actual`
   outcome for every Original Promise that rule decided before the rename.
2. WHEN a rule is renamed, THE Promise_Checker SHALL report the Deciding Clause using the
   rule's new `id` and its current `source` text.
3. THE Promise_Checker SHALL NOT compare rule IDs or case IDs between the Previous Review
   and the Later Policy as part of determining `status`; only the evaluated outcome (per
   Requirement 2) determines `status`.

### Requirement 4: Report five precisely distinguished audit statuses

**User Story:** As a shipping lead, I want each checked case labeled as upheld, reversed,
in conflict, undecided, or missing an input, so that I can tell a broken promise apart from
a case that simply cannot be evaluated.

#### Acceptance Criteria

1. IF re-evaluating an Original Promise's `facts` against the Later Policy's Approved Rules
   yields exactly one terminal outcome, and that outcome equals the Original Promise's
   `expected` value, THEN THE Promise_Checker SHALL set that case's `status` to `upheld`,
   `actual` to the matching outcome, and `deciding` to the list of Approved Rules that
   determined it (the overriding winner(s) in the applicable chain).
2. IF re-evaluating an Original Promise's `facts` against the Later Policy's Approved Rules
   yields exactly one terminal outcome, and that outcome differs from the Original Promise's
   `expected` value, THEN THE Promise_Checker SHALL set that case's `status` to `reversed`,
   `actual` to the differing outcome, and `deciding` to the list of Approved Rules that
   determined it, each with its exact `source` text.
3. IF two or more Approved Rules that both match an Original Promise's `facts` produce
   different terminal outcomes after all matching approved rules suppress their named targets,
   THEN THE Promise_Checker SHALL set that case's `status` to `conflict`, `actual` to
   `null`, and `deciding` to the list of all competing, non-overridden winning rules.
4. IF no Approved Rule matches an Original Promise's `facts` and no Approved Rule's
   `when` clause is unconditionally satisfied, THEN THE Promise_Checker SHALL set that
   case's `status` to `undecided`, `actual` to `null`, `deciding` to an empty list, and
   `missing` to an empty list.
5. IF an Original Promise's `facts` lack a value for any Later Policy declared input, THEN THE Promise_Checker SHALL set that
   case's `status` to `missing-input`, `actual` to `null`, `deciding` to an empty list, and
   `missing` to the list of absent input names.
6. THE Promise_Checker SHALL distinguish `reversed` from `missing-input` by the presence of
   a determined `actual` outcome: `reversed` always has a non-null `actual` and a non-empty
   `deciding` list citing the rule(s) that produced it; `missing-input` always has `actual:
   null`, an empty `deciding` list, and a non-empty `missing` list.
7. THE Promise_Checker SHALL distinguish `undecided` from `missing-input` by the `missing`
   list: `undecided` has an empty `missing` list (every required input was present, but no
   rule matched), while `missing-input` has a non-empty `missing` list.
8. THE Promise_Checker SHALL distinguish `conflict` from `reversed` by the `deciding` list:
   `conflict` always has two or more entries whose outcomes disagree and `actual: null`;
   `reversed` always has `actual` set to a single determined outcome.
9. WHEN an Original Promise's `facts` includes a value for a declared input that is outside
   the Later Policy's declared domain for that input, THE Promise_Checker SHALL set that
   case's `status` to `missing-input` and include that input's name in `missing`, treating
   an out-of-domain value as equivalent to an absent value for matching purposes.

### Requirement 5: Deleting a saved case from the Later Policy does not remove its promise

**User Story:** As a shipping lead, I want a case that a later revision no longer lists to
still be checked against the earlier promise, so that silently dropping a case cannot hide
a regression.

#### Acceptance Criteria

1. WHEN the Later Policy's own `precedents` list omits a case whose `id` matches an Original
   Promise, THE Promise_Checker SHALL still evaluate that Original Promise's `facts` against
   the Later Policy's Approved Rules and include it in the audit report.
2. THE Promise_Checker SHALL produce an identical report for an Original Promise whether or
   not a case with the same `id` is present in the Later Policy's `precedents` list.

### Requirement 6: A draft rule cannot decide a live case

**User Story:** As a shipping lead, I want draft rules excluded from deciding real outcomes,
so that an unapproved rule cannot silently change what a promise resolves to.

#### Acceptance Criteria

1. THE Promise_Checker SHALL exclude every rule whose `status` is `draft` from the set of
   rules used to evaluate an Original Promise's outcome.
2. IF an Original Promise's `facts` match only Draft Rules and no Approved Rule, THEN THE
   Promise_Checker SHALL set that case's `status` to `undecided`.
3. WHERE a Draft Rule's `overrides` list names an Approved Rule, THE Promise_Checker SHALL
   NOT apply that override; the Approved Rule remains eligible to decide the case.

### Requirement 7: Malformed input is rejected with an actionable diagnostic

**User Story:** As a shipping lead, I want invalid input files rejected clearly, so that I
do not mistake a parsing failure for an audit result.

#### Acceptance Criteria

1. IF the Previous Review document passed to `audit` is not valid JSON, THEN THE
   Promise_Checker SHALL throw an error containing an actionable diagnostic and SHALL NOT
   return a report.
2. IF the Previous Review document passed to `audit` is valid JSON but lacks a
   `candidate.book.precedents` array, THEN THE Promise_Checker SHALL throw an error
   containing an actionable diagnostic identifying the missing field.
3. IF the Later Policy or Previous Review document declares a rule whose `overrides` list
   references a rule `id` that does not exist in that document's `book.rules`, THEN THE
   Promise_Checker SHALL throw an error containing an actionable diagnostic identifying the
   missing rule id.

### Requirement 8: CLI reads two files and prints one JSON report or fails with exit code 2

**User Story:** As a shipping lead, I want a single command that takes the two documents and
prints one machine-readable report, so that I or another tool can consume the result without
extra steps.

#### Acceptance Criteria

1. WHEN `bin/promise-audit.mjs` is run as `node bin/promise-audit.mjs <previousReviewPath>
   <laterPolicyPath>`, THE Promise_Checker SHALL read both files, call `preparePolicy` on the
   Later Policy document, call `audit` with the Previous Review document, and print the
   resulting report as one JSON object on stdout.
2. WHEN the CLI successfully produces an audit report, THE Promise_Checker SHALL exit with
   status code `0`, including when the report contains one or more `reversed` cases.
3. IF either input file cannot be read, is not valid JSON, or fails document validation,
   THEN THE Promise_Checker SHALL print an actionable diagnostic to stderr, print no JSON to
   stdout, and exit with status code `2`.
4. THE Promise_Checker SHALL leave both input files unchanged.
5. THE Promise_Checker SHALL NOT perform any network access or invoke any model inference
   while preparing a policy, auditing a review, or running the CLI.

### Requirement 9: Report shape is stable and machine-readable

**User Story:** As a shipping lead, I want a documented, stable report shape, so that another
application (including As Promised itself) can consume the audit output.

#### Acceptance Criteria

1. THE audit report SHALL be a JSON object containing a `cases` array with one entry per
   Original Promise.
2. EACH entry in `cases` SHALL contain the original `id`, the original `facts`, the original
   `expected` value, a `status` field (one of `upheld`, `reversed`, `conflict`, `undecided`,
   `missing-input`), an `actual` field, a `deciding` array, and a `missing` array.
3. EACH object in a `deciding` array SHALL contain exactly the later clause's `id` and its
   exact `source` sentence as written in the Later Policy document.
4. THE Promise_Checker SHALL NOT depend on the order of entries in `cases` or in any
   `deciding` array for correctness; consumers SHALL treat both as unordered.
5. THE README SHALL document the run command, the exact report shape, and the known limits
   of this Milestone 1 scope (finite categorical/yes-no inputs only, no calculations, no
   authoring UI).

## Release decisions

See [the release decision record](release-decisions.md) for the nine current answers, the supporting code and tests, and my dated approval of tasks 5.1–5.10.

## Roadmap Coverage Table (Milestones 1-7)

Note: the Status column is about written requirements, as of when this spec was drafted. It does not say whether code exists. Milestones 2-7 now have working modules and tests in the repository (see `docs/BUILD-EVIDENCE.md` section 12 for the recorded results), but they still have no written requirements here and no recorded owner approval.

This table maps every milestone, its acceptance demonstration, and the Kiro workflows listed
in `START-HERE.md` to requirements in this document or to a placeholder for a future spec
document. Milestone 1 is fully specified above; Milestones 2-7 are scoped at the roadmap
level only and will receive their own detailed requirements in later spec iterations.

| Milestone | Acceptance Demonstration (from START-HERE.md) | Status | Requirements Coverage |
| --- | --- | --- | --- |
| 1. Previous promises | Renaming an equivalent rule keeps the promise; removing a saved case from a later revision still checks the earlier promise; a real reversal names facts, promise, decision, source; local baseline snapshot captured | Specified | Req 1, 2, 3, 4, 5, 6, 7, 8, 9 |
| 1. Previous promises | Honor original facts, derived facts, approved rules, overrides, exact citations; distinguish reversal/gap/conflict/missing input | Specified | Req 2, 4, 6, 9 |
| 2. Teach an exception | Blank-form authoring of fields, outcomes, rows, sources; show gaps/overlaps/unreachable rows/uncovered assumptions; ask owner between two plausible rules; reject edits reversing an approved example | Not yet specified | Future spec: `as-promised-authoring` |
| 2. Teach an exception | Teach late-local credit while protecting on-time delivery; ask about late-remote ambiguity; show exact change set per answer; update supporting statement text alongside payout | Not yet specified | Future spec: `as-promised-authoring` |
| 3. Revive and transfer a decision table | Import CSV decision matrix; source-to-decision parity; recreate 25 PNG colour-type/bit-depth entries; generated local starter with runnable app and tests; PR review against fixed revisions | Not yet specified | Future spec: `as-promised-import` |
| 3. Revive and transfer a decision table | Detect missing assignment on import; review a fix; clean-install run of generated starter; removing an old promise from a proposed revision still fails review if outcome changes | Not yet specified | Future spec: `as-promised-import` (builds on Req 2, 5 semantics) |
| 4. General calculations | Data-defined language for integers, dates, money/rounding, typed quantities, bounded line items, dated rates, working-day calendars, graduated pricing; owner forms for rates/formulas; show deciding source and rounding | Not yet specified | Future spec: `as-promised-calculations` |
| 4. General calculations | $30/2-of-3-hours example; community exception to $30 preserving private $20 case; library late-fee example; half-cent/zero-divisor/unused-branch/incompatible-unit/precision-beyond-number-type edge cases | Not yet specified | Future spec: `as-promised-calculations` |
| 5. Consultation and handoff | Ask only for facts needed for selected outcome; owner-authored prompt/reason/source; show known-facts vs. bounded-completion-tested answers; separate deciding rules from contextual references; find one-input alternatives and bounded two-input changes | Not yet specified | Future spec: `as-promised-consultation` |
| 5. Consultation and handoff | Unfinished case continued offline; reopen policy link vs. policy file; detect altered answer/stale policy; detect incorrect verdict despite recomputed hash; ask human before saving counterexample | Not yet specified | Future spec: `as-promised-consultation` |
| 6. Working product and Kiro integration | Browser flows for repair, authoring, interviews, ledgers, calculations, receipt replay, release preflight; CLI and read-only Kiro Power via MCP; drafts separate from approved; source-change hook and guard example | Not yet specified | Future spec: `as-promised-integration` (CLI/library foundation from Req 1, 6, 8 reused) |
| 6. Working product and Kiro integration | Desktop/mobile repair with keyboard controls; fresh-project install; Power invocation compared with independent checker; allowed team edit vs. protected setting; preflight distinguishes pinned facts, attestations, unavailable data | Not yet specified | Future spec: `as-promised-integration` |
| 7. Measure, optimize, package | Exercise CLI/browser/MCP paths; one-command local run; tests; offline artifacts; release instructions; accurate attribution | Partially enabled | Req 8, 9 (CLI foundation); README requirement (Req 9.5); full packaging in future spec `as-promised-release` |
| 7. Measure, optimize, package | Independent reviewer tests frozen baseline before optimization; same inputs after optimization; complete fix + protected outcome + clean-install replay; unimplemented items tracked explicitly | Partially enabled | Req 8 (stable CLI contract supports replay); full measurement plan in future spec `as-promised-release` |
| Kiro workflow 1: spec + steering | Real spec task builds the feature; steering rule preserves owner-approved expected outcomes; owner decides policy-intent changes | Partially enabled | This document (spec); `.kiro/steering/` content planned, not created in this phase (see below) |
| Kiro workflow 2: save hook regression | Hook runs regression check on save of relevant policy fixture; CLI exits 0 on a valid report containing a reversal; hook test asserts protected promise upheld; rename keeps decision; real reversal fails the check | Not yet created | `.kiro/hooks/` planned, not created in this phase (see below); depends on Req 4, 8 |
| Kiro workflow 3: property-based experiment | Consistent rule renaming preserves outcomes when every reference is updated; record seed/scope/observations; keep minimal reproducer and regression test on failure | Not yet specified | Future task: property test over Req 3 |
| Kiro workflow 4: independent measurement | Fresh-process startup to complete report; steady-state time after preparation; units, case count, validation, run order, hardware, Node version, snapshot fingerprints; first vs. repeated MCP call timing; edit invalidation check | Not yet specified | Future spec: `as-promised-release` |
| Kiro workflow 5: submission | Actual spec, hook invocation, source citation, test, integrated result; root `.kiro` artifacts kept; automated runs attributed as automated; human decisions recorded only when actually made | Partially enabled | This document's Attribution Note; remainder tracked in future spec `as-promised-release` |

### Planned but not created in this phase

Per workflow scope, this phase creates only `requirements.md` and `.config.kiro`. The
following are described here as requirements-level intent for later phases, and are
explicitly **not** created now:

- `.kiro/steering/` — a steering rule stating that I decide the expected
  outcomes for approved precedents, and that a failing audit must preserve a previously
  approved expectation rather than silently updating it.
- `.kiro/hooks/` — a save hook that runs the Milestone 1 CLI against a designated policy
  fixture pair when a matching file is saved, demonstrating Requirement 8 and the "harmless
  rename keeps the decision, a real reversal fails the check" behavior from Kiro workflow 2.

No application code (`src/audit.mjs`, `bin/promise-audit.mjs`, tests, README) is created in
this phase; Requirements 1-9 specify behavior these files must satisfy once implementation
begins in the design and tasks phases.
