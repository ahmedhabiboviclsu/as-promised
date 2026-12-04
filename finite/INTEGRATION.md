# finite/ integration contract

Import everything from `finite/index.mjs`. It is ES modules with no Node built-ins, no I/O and no network, so a browser, worker, Node CLI or MCP tool can all use it. The only link to other code is `audit-bridge.mjs`, which calls `preparePolicy` in `src/audit.mjs`.

Tables, sessions and records are plain JSON. Every function is pure and returns new data. Errors are `FiniteError` with a stable `code` and `details`.

## Data

- Table (`finite-table/1`): `fields{name:{values,prompt?,reason?,source?}}`, `derived{name:{values}}`, `outcomes[]`, `rows[]`, `precedents[]`.
- Row: `{id, when:{field:value}, effect, source, overrides:[{target, approvedBy}], status:'draft'|'approved', approvedBy, confirmed?}`.
- Effect: `{decide: outcome}` or `{set: derivedField, value}`. `exportPolicyDocument` writes this form. `toAuditDocument` rewrites `set` as `then.derive` for `src/audit.mjs`. `importPolicyDocument` accepts either form.
- Priority is only the `overrides` list. Row order never changes a result or a `policyId`.
- Exhibits (`finite/exhibits/*.json`, `finite-exhibit/1`): `{title, table, scenario:{repair, protect}}`. Fetch them as data.

## Operations

| Screen | Calls |
| --- | --- |
| Blank table authoring | `createBlankTable`, `edit(table, {type, ...})` (or `addField`, `addRow`, `approveRow`, `setPriority`, ...), `validateTable` |
| Review | `analyze(table)`: gaps, conflicts, overlaps, unreachable rows, uncovered assumptions; `sourceReview` for stale statements |
| Interview | `interview(table, knownFacts)` returns `needs-fact` with one `question`, or `decided` with `basis` `known-facts` or `all-completions`, `deciding` rows and `context` rows. `findAlternatives(table, facts, {target})` gives one-input and minimal two-input changes |
| Teach | `startTeaching(table, {repair, protect})`, `answerTeaching(table, session, {facts, expected, approvedBy})`, `rejectCandidate`, `acceptCandidate` |
| Edit gate | `reviewEdit(base, candidate)` rejects any edit that reverses a saved promise, matched by facts |
| Handoff | `exportPolicyFile`, `policyLink`, `createCaseFile`, `openCaseFile`, `continueCase`, `recordVerdict`, `verifyVerdict`, `replayAmendment` |

Teaching `status` is `ambiguous` (show `question.options`, each with its exact `changeSet`), `resolved`, `satisfied` or `impossible`. A UI must collect `expected` and `approvedBy` from a person. The library throws `needs-expected` or `needs-approver` and never defaults either.

`acceptCandidate` also needs `source` for the new row, `approveOverrides: true`, and `staleResolutions` for each statement that goes stale: `{ID:{text}}` to rewrite it or `{ID:{keep:true}}` to confirm it still holds. Otherwise it throws `stale-explanations`, listing the rows.

## Integrity

- Policy id = SHA-256 of the canonical table. A policy file carries the table. A link `finite-policy:sha256:<id>` names exactly one version.
- Case, verdict and amendment files are sealed with a content hash. `openCaseFile` returns `{ok:false, problems}` with `case-altered`, `stale-policy`, `policy-altered`, `policy-missing` or `invalid-answer`. An altered case is never interviewed.
- The hash is not trusted for correctness. `verifyVerdict` and `replayAmendment` recalculate with the engine, the `src/audit.mjs` evaluator and a separate reference evaluator, so a re-sealed wrong verdict still fails.

## Power (read-only MCP) mapping

The Kiro Power lists bundled policies with `list_policies`. Use `consult_policy` to interview a case, `teach_exception` to explore rules that fit the repair and protected cases, `preview_change` to review a candidate, and `replay_receipt` to check a returned record. A completed teaching preview uses the owner's answers, name and source text to return the candidate table, its effect on saved cases and a sealed amendment record. [Power tool reference](../power/README.md)

## Command line

`finite/cli.mjs` is a thin adapter over `index.mjs` (no decision logic of its own). Run it as `node finite/cli.mjs <command>` or through the root dispatcher, `as-promised finite <command>`, which finds it through `finite/package.json` `bin`. It needs the root `src/audit.mjs`, so use it from the full package or tarball, not from a copy of `finite/` alone.

Commands: `exhibits`, `inspect`, `analyze`, `decide`, `consult`, `alternatives`, `teach`, `accept`, `review`, `policy`, `verify`. `finite help` and `finite help <command>` list options and say what is not implemented.

- A `<policy>` is a table, policy file, exhibit file, policy document, or `exhibit:shipping` / `exhibit:refund`. Facts come from `--facts JSON` or `--set field=value`.
- Stdout is JSON. Exit 0 = success. Exit 1 = a valid report that says no (failed `verify`, rejected `review`, no decision, `analyze --strict` findings). Exit 2 = bad usage or input, with `{ok:false,error:{code,message,details}}` on stderr and nothing on stdout.
- Files are written only to the path you name and never overwritten without `--force`.
- `teach` previews and may save a session (`--session-out`). `--answers` replays recorded owner answers, `--expect OUTCOME --by NAME` records one for the open question. `accept` is a separate step on the saved session. `verify` checks verdict, amendment, case and policy files on their own, given `--policy`.
- `--limit N` sets the enumeration cap (default 50,000; teaching 5,000). Past it the command stops with `bound-exceeded` and the count.

## Bounds

Enumeration is capped (default 50,000 combinations; teaching 5,000). Over the cap the call throws `bound-exceeded` with the count. Nothing is sampled.
