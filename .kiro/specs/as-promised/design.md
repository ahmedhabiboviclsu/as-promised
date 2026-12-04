# Design Document

## Attribution and status

Kiro drafted the initial design. The release decision record documents which implementation choices were verified. See [the release decision record](release-decisions.md) for the nine current answers, the supporting code and tests, and my dated approval of tasks 5.1–5.10.

## Overview

The promise checker is a small, synchronous, dependency-free Node.js library plus a thin CLI
wrapper. It has one job: given a Later Policy (a set of approved/draft rules over finite
categorical inputs) and a Previous Review (containing the Original Promises — the candidate
book's precedents from an earlier approved review), re-evaluate every Original Promise's facts
against the Later Policy's Approved Rules and report whether the promised outcome still holds.

The design centers on one principle already fixed by the requirements (Requirement 2, Requirement
3): **outcomes are decided by re-evaluating facts against current approved rules, never by
comparing IDs across documents.** Every module, data structure, and test in this design exists to
make that principle mechanical and to make the five report statuses (`upheld`, `reversed`,
`conflict`, `undecided`, `missing-input`) precisely and separably distinguishable.

This is Milestone 1 of a seven-milestone roadmap (see Requirements "Roadmap Coverage Table").
This document designs Milestone 1 in full and sketches the architecture-level shape of later
milestones so Milestone 1's module boundaries don't foreclose them.

## Architecture

### Milestone 1 component view

```mermaid
graph TD
    CLI["bin/promise-audit.mjs<br/>(CLI entry point)"] -->|reads 2 files| FS[(filesystem)]
    CLI -->|parse + validate| VAL[Validation]
    CLI -->|preparePolicy| AUDIT["src/audit.mjs<br/>(public library)"]
    AUDIT --> VAL
    AUDIT --> COMPILE[Rule Compiler]
    AUDIT --> EVAL[Case Evaluator]
    COMPILE --> EVAL
    EVAL --> REPORT[Report Builder]
    REPORT -->|JSON| CLI
    CLI -->|stdout / stderr + exit code| FS
```

- **Validation**: structural checks on both document shapes (Requirement 1.4, 1.5, 7.1, 7.2,
  7.3). Shared between `preparePolicy` (validates the Later Policy) and `audit` (validates the
  Previous Review).
- **Rule Compiler**: runs once per `preparePolicy` call. Partitions the Later Policy's rules into
  Approved and Draft, builds an override graph, topologically orders derived-fact-producing
  rules ahead of their consumers, and detects dangling `overrides` references. Its output is the
  immutable "prepared policy" object that `audit` closes over.
- **Case Evaluator**: pure function `evaluateCase(preparedRules, facts) -> {status, actual,
  deciding, missing}`. Contains all status-decision logic (Requirement 4) and derived-fact
  resolution (Requirement 2.5). Has no knowledge of Previous Review or Later Policy document
  shape — it operates only on the compiled rule set and a facts map, which keeps it independently
  property-testable.
- **Report Builder**: maps each Original Promise through the Case Evaluator and assembles the
  `cases` array (Requirement 9).

### Why a two-phase "compile once, evaluate many" design

Requirement 1.1-1.3 requires `preparePolicy` to be reusable across many `audit` calls with
independent, correct results. The design compiles the Later Policy's rules exactly once (into an
immutable structure) and treats every `audit` call as a pure read of that structure plus a pure
fold over the Previous Review's precedents. No mutation of the prepared structure ever occurs, so
property 1.3 (independence across repeated `audit` calls) follows directly from immutability
rather than needing defensive copying logic to be verified separately.

### Later-milestone architecture (roadmap level only)

The module boundaries above are chosen so later milestones extend rather than rewrite Milestone
1:

- **Milestone 2 (authoring)** will add a module that proposes/validates new rules against the
  same Case Evaluator used here, reusing it to detect gaps/overlaps/unreachable rows before a
  draft rule is promoted to approved.
- **Milestone 3 (import)** will add adapters that produce the same Book/Precedent document shape
  from CSV or other sources, upstream of the existing Validation module.
- **Milestone 4 (calculations)** will extend the `then` clause and Case Evaluator to a typed
  value language beyond categorical `decide` outcomes; the status-decision contract
  (Requirement 4) is designed to stay representation-agnostic (see "Data Models" below) so this
  extension does not require renegotiating the report schema.
- **Milestone 5 (consultation)** will add an interview-driving layer on top of the Case Evaluator
  that can select the next informative question. The promise checker independently flags every missing declared input.
- **Milestone 6 (integration)** will expose `src/audit.mjs` through an MCP-based read-only Kiro
  Power and browser UI; the library's synchronous, side-effect-free contract (Requirement 8.5)
  is what makes that embedding safe without redesign.
- **Milestone 7 (measurement/release)** will add benchmarking harnesses and fingerprinting
  (already partially designed below for Milestone 1's own baseline-capture need) at a packaging
  level.

No code for Milestones 2-7 is designed in further detail here; each will receive its own
requirements and design documents per the roadmap coverage table.

## Components and Interfaces

### `src/audit.mjs` (public library)

```js
export function preparePolicy(laterPolicyDocument) -> PreparedPolicy
// PreparedPolicy:
//   { audit(previousReviewDocument) -> AuditReport }
```

- `preparePolicy` is synchronous (Requirement 1.1). It parses (if given a string) or accepts an
  already-parsed object, validates document shape (Requirement 1.4, 1.5), compiles rules, and
  returns a frozen `PreparedPolicy`.
- **Kiro-proposed interface detail**: `preparePolicy` accepts either a JSON string or an
  already-parsed plain object, since `BUILD-WITH-KIRO.md` calls it `preparePolicy(laterDocument)`
  without specifying string-vs-object, and the CLI needs to read a file (string) while a future
  library consumer (Milestone 6's Power) may already have a parsed object. "Not valid JSON"
  (Requirement 1.4) applies only when a string is passed. This interface choice is listed in Open
  Design Questions.
- `PreparedPolicy.audit(previousReviewDocument)` is synchronous, validates the Previous Review
  document (Requirement 7.1, 7.2), evaluates every Original Promise, and returns an `AuditReport`
  (Requirement 1.2, 1.3).

### `bin/promise-audit.mjs` (CLI)

```
node bin/promise-audit.mjs <previousReviewPath> <laterPolicyPath>
```

Reads both files as UTF-8 text, calls `preparePolicy(laterPolicyText)`, calls
`audit(previousReviewText)`, writes `JSON.stringify(report)` to stdout, exits 0. On any thrown
error from either call, or on file-read failure, writes a one-line actionable diagnostic to
stderr and exits 2, writing nothing to stdout (Requirement 8.1-8.3). The CLI never writes to
either input file (Requirement 8.4) and performs no network or model-inference calls
(Requirement 8.5) — the implementation simply contains no such calls, which is verified by code
review and dependency inspection rather than a runtime test.

### Internal: Validation module

Two entry points, both throwing `Error` subclasses carrying a human-readable, field-naming
message (Requirement 1.4, 1.5, 7.1-7.3):

- `validateLaterPolicy(doc)`: checks `doc.book` exists with `inputs` (object of arrays) and
  `rules` (array); checks every rule has `id`, `source`, `when`, `then`, `overrides`, `status`;
  checks every `overrides` entry references an existing rule `id` in the same document
  (Requirement 7.3); checks `status` is one of the two evidenced values (`approved`/`draft`) —
  see Open Design Question on unknown status values.
- `validatePreviousReview(doc)`: checks `doc.candidate.book.precedents` exists as an array; checks
  each precedent has `id`, `facts`, `expected`.

Both are called with the raw parsed JSON before any compilation step, so a malformed document
never reaches the Rule Compiler.

### Internal: Rule Compiler

```js
compileRules(book) -> CompiledPolicy
// CompiledPolicy:
//   {
//     inputs: Map<inputName, Set<allowedValue>>,
//     approvedRules: CompiledRule[],   // status === 'approved' only
//     derivedProducers: Map<derivedFactName, CompiledRule[]>,
//     evaluationOrder: CompiledRule[]  // derived-producers topologically before consumers
//   }
// CompiledRule: { id, source, when, then, overridesIds: Set<id> }
```

- Draft rules are parsed (for override-reference validation) but excluded from
  `approvedRules` entirely (Requirement 6.1) — this is the single point in the code where draft
  exclusion happens, so Requirement 6's correctness reduces to "this filter is applied before any
  other computation," which is easy to verify by inspection and by property test (see Property 9).
  Validation on the cycle question (see Open Design Questions) runs over draft and approved rules
  together, because a dangling/cyclic `overrides` reference is a document defect independent of
  status.
- `overridesIds` on a Draft Rule are recorded but the compiler marks them inert: no Approved
  Rule's eligibility is ever removed by a Draft Rule's `overrides` entry (Requirement 6.3), because
  override resolution (below) only consults `overridesIds` on rules present in `approvedRules`.
- Compilation is pure and happens once per `preparePolicy` call; the resulting `CompiledPolicy` is
  frozen and shared read-only across every subsequent `audit` call (supports Requirement 1.3).

### Internal: Case Evaluator

```js
evaluateCase(compiledPolicy, facts) -> {
  status: 'upheld' | 'reversed' | 'conflict' | 'undecided' | 'missing-input',
  actual: string | null,
  deciding: Array<{ id, source }>,
  missing: string[]
}
```

Evaluation per case

1. Check every declared input against the original facts. Return `missing-input` before rule evaluation if a value is absent or outside the domain. Out-of-domain values also have an explanation.
2. Evaluate approved rules against the facts available in each round. Matching rules suppress their named targets. A missing derived fact leaves its consumers inactive. Re-evaluate when a derived value changes.
3. If surviving producers disagree on a fact or surviving decisions disagree on an outcome, return one `conflict` row citing the contributing rules.
4. With no surviving decision, return `undecided`. Otherwise compare the one agreed outcome with the saved expectation and return `upheld` or `reversed` with its deciding sources.

### Internal: Report Builder

```js
buildReport(compiledPolicy, previousReviewDoc) -> { cases: CaseReportEntry[] }
// CaseReportEntry: { id, facts, expected, status, actual, deciding, missing }
```

Maps `previousReviewDoc.candidate.book.precedents` 1:1 through `evaluateCase`, carrying the
original `id`, `facts`, and `expected` through unchanged (Requirement 9.2), independent of the
Later Policy's own `precedents` list, which this function never reads (Requirement 2.4, 5.1,
5.2).

## Data Models

```
Book = {
  name: string,
  inputs: { [inputName: string]: string[] },      // finite declared domain
  derived: object,                                  // reserved; Milestone 1 rules self-declare derived facts via `then`
  rules: Rule[],
  precedents: Precedent[]
}

Rule = {
  id: string,
  source: string,            // exact approving sentence, quoted verbatim in reports
  when: { [factName: string]: value },   // equality conditions; {} matches unconditionally
  then: { decide: outcome } | { [derivedFactName: string]: value },
  overrides: string[],        // rule ids this rule takes priority over when both match
  status: "approved" | "draft"
}

Precedent = { id: string, facts: { [inputName: string]: value }, expected: outcome }

PreviousReview = {
  candidate: { book: Book },
  // base, baseId, candidateId, selected, evidence, fingerprint also present but unused by audit
}

LaterPolicy = { book: Book }

AuditReport = {
  cases: Array<{
    id: string,
    facts: { [inputName: string]: value },
    expected: outcome,
    status: "upheld" | "reversed" | "conflict" | "undecided" | "missing-input",
    actual: outcome | null,
    deciding: Array<{ id: string, source: string }>,
    missing: string[]
  }>
}
```

The `then` clause's dual shape (`{decide: outcome}` for terminal rules vs. `{derivedFactName:
value}` for derived-fact producers) is distinguished structurally: a rule is a derived-fact
producer if its `then` key is not literally `"decide"`. This matches the sample data (`S1`, `S2`,
`RegionalCredit`, `Exception` all use `{decide: ...}`; no sample rule currently produces a derived
fact, so this shape is exercised only synthetically in tests — see Testing Strategy).

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of
a system — essentially, a formal statement about what the system should do. Properties serve as
the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

**Property reflection (redundancy elimination) applied before the list below:** Requirement 1.2
was folded into 1.1 (contract shape). Requirement 2.1/2.4 were folded into Properties 1 and 2
below (case-ID independence and exactly-once reporting jointly cover "later policy's own
precedents neither suppress nor add cases"). Requirement 3.2/3.3 were folded into Property 4
(rename invariance already implies deciding-clause-uses-new-id and implies no ID comparison is
load-bearing). Requirement 4.1/4.2 were combined into Property 5 (one combined "single-winner
status is correct" property, parameterized on match/mismatch with `expected`). Requirement
4.6/4.7/4.8 and 9.2 were combined into Property 6 (one schema/status-consistency invariant checked
on every generated report, rather than three separate properties). Requirement 5.1 was treated as
a dedicated named property ("deleted-case persistence", numbered 3 below) distinct from the more
general case-ID-independence property (numbered 1 below), because it is the specific scenario the
requirements document calls out by name and hand-traces (`scope-1`, `late-priority-remote`), and
keeping it named aids traceability to that example even though it is logically an instance of the
more general property.

### Property 1: Case-ID independence from the Later Policy's own precedents list

*For any* compiled Later Policy and *for any* two variants of that policy that differ only in the
contents of `book.precedents` (not in `book.rules`), auditing the same Previous Review against
both variants SHALL produce identical `cases` arrays (as unordered sets keyed by original `id`).

**Validates: Requirements 2.2, 2.4**

### Property 2: Exactly one report row per Original Promise

*For any* Previous Review whose `candidate.book.precedents` array has N entries with distinct
ids, the resulting `AuditReport.cases` array SHALL contain exactly N entries, and the set of
`id` values in `cases` SHALL equal the set of `id` values in the precedents array.

**Validates: Requirements 2.3, 9.1**

### Property 3: Deleted-case persistence

*For any* Later Policy and *for any* Original Promise whose `id`, when removed from (or never
added to) the Later Policy's own `book.precedents` list, the audit report entry for that Original
Promise SHALL be identical whether or not an entry sharing that `id` is present in the Later
Policy's `book.precedents`.

**Validates: Requirements 5.1, 5.2**

### Property 4: Harmless rename invariance

*For any* Later Policy and *for any* single Approved Rule in it, renaming that rule's `id` to a
fresh, unused id and rewriting every `overrides` reference to the old id (in every rule) to the
new id, while leaving the rule's `when` and `then` clauses and every rule's matching behavior
otherwise unchanged, SHALL NOT change the `status` or `actual` value of any case in the audit
report, and SHALL cause the `deciding` entry for that rule (in any case it decides) to report the
new `id` with the rule's current `source` text.

**Validates: Requirements 3.1, 3.2, 3.3**

### Property 5: Single-winner status correctness

*For any* set of compiled Approved Rules and *for any* case facts for which evaluation yields
exactly one winning outcome (one rule, or multiple non-conflicting rules agreeing on one
outcome, after resolving overrides), the resulting `status` SHALL be `upheld` if that outcome
equals the case's `expected` value and `reversed` otherwise; `actual` SHALL equal that outcome;
and `deciding` SHALL be non-empty and SHALL contain exactly the winning rule(s), each with its
exact `source` text.

**Validates: Requirements 4.1, 4.2**

### Property 6: Report schema and status-field consistency invariant

*For any* case produced by the evaluator, exactly one of the following five field combinations
SHALL hold, and every entry SHALL additionally carry its original `id`, `facts`, and `expected`
unchanged from the input precedent:
- `status = "upheld"` or `"reversed"`: `actual` is a non-null outcome string, `deciding` is a
  non-empty array, `missing` is `[]`.
- `status = "conflict"`: `actual` is `null`, `deciding` has two or more entries with disagreeing
  outcomes, `missing` is `[]`.
- `status = "undecided"`: `actual` is `null`, `deciding` is `[]`, `missing` is `[]`.
- `status = "missing-input"`: `actual` is `null`, `deciding` is `[]`, `missing` is a non-empty
  array of input names.

**Validates: Requirements 4.4, 4.6, 4.7, 4.8, 9.2**

### Property 7: Conflict requires genuinely disagreeing, non-overriding winners

*For any* case where two or more Approved Rules match its facts and produce different outcomes,
and neither rule overrides the other (directly or transitively), the resulting `status` SHALL be
`conflict`, with `deciding` containing all such disagreeing, non-overridden rules and no others.

**Validates: Requirements 4.3**

### Property 8: Out-of-domain values are treated as missing inputs

*For any* case whose `facts` assigns a declared input a value outside that input's domain as
declared by the Later Policy, that input's name SHALL appear in the resulting `missing` list and
the case's `status` SHALL be `missing-input`, exactly as if that input's key were absent from
`facts` entirely.

**Validates: Requirements 4.9**

### Property 9: Draft rules are inert

*For any* compiled Later Policy and *for any* single Draft Rule within it, modifying that Draft
Rule's `when`, `then`, or `overrides` fields in any way (while keeping its `status` as `draft`)
SHALL NOT change the `status`, `actual`, `deciding`, or `missing` value of any case in any audit
report produced from that policy — and if a case's facts match only Draft Rules (no Approved
Rule), that case's `status` SHALL be `undecided`.

**Validates: Requirements 6.1, 6.2, 6.3**

### Property 10: Derived facts are available to their consumers regardless of declaration order

*For any* Later Policy containing a rule that produces a derived fact and a rule that consumes it
in its `when` clause, and *for any* case facts for which the producer fires, the consumer SHALL
see the derived fact's value when evaluating its own `when` clause, regardless of the order in
which the producer and consumer rules appear in the `book.rules` array.

**Validates: Requirements 2.5**

### Property 11: Citation fidelity

*For any* case whose `deciding` array is non-empty, every entry's `source` string SHALL be
character-for-character identical to the `source` field of the rule with that `id` as written in
the Later Policy document supplied to `preparePolicy`.

**Validates: Requirements 9.3**

### Property 12: `preparePolicy` reusability and independence across repeated audits

*For any* valid Later Policy document and *for any* two (possibly different) valid Previous
Review documents, calling `audit` twice on the same `PreparedPolicy` object (once per review)
SHALL produce the same result for each review as calling `preparePolicy` fresh and auditing each
review independently — i.e., no state leaks between calls.

**Validates: Requirements 1.1, 1.3**

## Error Handling

| Condition | Requirement | Library behavior | CLI behavior |
| --- | --- | --- | --- |
| Later Policy document is not valid JSON (string input) | 1.4 | `preparePolicy` throws `Error` with message naming "invalid JSON" and the parse error detail | stderr diagnostic, exit 2, no stdout |
| Later Policy document valid JSON but missing/malformed `book`/`inputs`/`rules` | 1.5 | `preparePolicy` throws `Error` naming the missing/malformed field path (e.g. `book.rules`) | stderr diagnostic, exit 2, no stdout |
| Later Policy or Previous Review rule has an `overrides` entry naming a nonexistent rule id | 7.3 | throws `Error` naming the dangling id and its referencing rule | stderr diagnostic, exit 2, no stdout |
| Previous Review document is not valid JSON | 7.1 | `audit` throws `Error` naming "invalid JSON" and parse detail | stderr diagnostic, exit 2, no stdout |
| Previous Review document valid JSON but missing `candidate.book.precedents` | 7.2 | `audit` throws `Error` naming the missing field path | stderr diagnostic, exit 2, no stdout |
| Either input file cannot be read (missing, permission) | 8.3 | n/a (library never touches the filesystem) | stderr diagnostic naming the path, exit 2, no stdout |
| Successful audit, including reports containing `reversed`/`conflict` cases | 8.2 | returns report normally | prints report JSON to stdout, exit 0 |

Design rule: **every thrown error is an `Error` (or subclass) with a message that names the
offending field/id/path** — this is what "actionable diagnostic" means operationally in this
design, and it is what the CLI prints verbatim to stderr (prefixed with the program name) before
exiting 2. The CLI never emits partial JSON to stdout: the full report is only written after
`audit` returns successfully, in a single `process.stdout.write` call.

Open validation question (cycles in `overrides`): see Open Design Questions — this design follows
the requirements document's stated proposal (treat a detected cycle as a Requirement 7-style
validation error) but flags it as unconfirmed.

## Testing Strategy

The checker uses Node’s built-in test runner and a dependency-free seeded generator in `test/rename-property.test.mjs`. The finite-table tests independently compare generated cases with a reference evaluator. Reuse the failing seed to reproduce a regression.

- **Unit/example tests** (`node --test`, no PBT library) cover:
  - the hand-traced shipping example from `requirements.md` end-to-end, using the actual
    `samples/previous.review.json` and `samples/later.policy.json` files, asserting the exact
    four rows (`late-priority-remote` → upheld, `on-time-standard-local` → upheld, `repair` →
    upheld, `scope-1` → reversed citing `S1`'s exact source sentence);
  - a harmless-rename regression built from the same samples: rename `RegionalCredit` to
    `LocalLateCredit` in a copy of `later.policy.json`, rerun the audit, assert `repair`'s status
    and `actual` are unchanged and its `deciding` entry now shows `LocalLateCredit`;
  - a deleted-old-promise regression: confirm `late-priority-remote` and `scope-1` are both
    reported even though neither appears in `later.policy.json`'s own `precedents` list (this is
    already true of the unmodified samples and is asserted directly, not synthesized);
  - edge cases 1.4, 1.5, 7.1, 7.2, 7.3 (malformed documents) — a handful of concrete malformed
    fixtures per case, asserting the thrown error's message contains the expected field/id name;
  - CLI integration tests (Requirement 8.1-8.4): spawn `node bin/promise-audit.mjs` as a child
    process against the sample files (and against copies with a rename/deletion as above),
    asserting stdout JSON shape, exit code 0; and against a deliberately malformed file, asserting
    stderr content, empty stdout, exit code 2; and asserting both input files' byte content is
    unchanged after each run (read-before/read-after comparison).

### Why PBT applies here

The Case Evaluator is a pure function over a finite-but-combinatorially-large space (rule sets ×
fact assignments × override graphs). Its correctness is naturally stated as universal properties
("for all rule sets and facts, exactly one of five mutually exclusive field shapes holds") rather
than enumerable examples, and 100+ randomized rule/fact combinations are far more likely to find a
missed interaction (e.g., a three-rule override chain, a derived fact needed by two consumers) than
the two fixed sample files alone. The CLI and file-I/O layer (Requirement 8) is deliberately
excluded from PBT — it is integration-tested with a small number of concrete process invocations,
per the workflow's own guidance that I/O-boundary behavior that doesn't vary meaningfully with
input is better served by integration tests.

### Source fingerprint

`node scripts/source-fingerprint.mjs` prints the SHA-256 of the sorted file-digest manifest for `src/`, `bin/` and `test/`. Each line uses two spaces between the hex digest and the repository-relative path, forward slashes, and a terminating LF. Saved review fingerprints have their own format.

## Release decisions

See [the release decision record](release-decisions.md) for the nine current answers, the supporting code and tests, and my dated approval of tasks 5.1–5.10.
