# Evidence for task 1.5 (automated verification)

Label: **automated verification** by a Kiro task-execution run. No human approval is recorded here. Nothing in this file is an owner decision.

Requirements covered: 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9. Also the draft-inert gap named in task 1.6 (Requirements 6.1, 6.2, 6.3).
Test file created: `test/spec-gap-conflict.test.mjs` (public CLI only, temp files in `os.tmpdir()`, real `samples/*.json` modified in memory). No change to `src/`, `bin/`, `scripts/`, `power/`, `calculations/`, `README.md`, existing tests, or any `expected` value.

## Commands and measured results

| Command | Exit | Result |
| --- | --- | --- |
| `node --test test/spec-gap-conflict.test.mjs` | 0 | 11 tests, 11 pass, 0 fail |
| `node --test test/audit.test.mjs test/set-effect.test.mjs` | 0 | 32 tests, 32 pass, 0 fail |
| `node --test test/*.test.mjs` (root suite) | 0 | 55 tests, 55 pass, 0 fail |
| `node bin/promise-audit.mjs samples/previous.review.json samples/later.policy.json` | 0 | 4 rows. `scope-1` reversed |
| `node --test` (whole workspace, run three times) | 1 | 397 tests. Run 2: 396 pass, 1 fail. Run 3: 395 pass, 2 fail. See "Finding 3" |

## What each test asserts (observed through the CLI report)

| Case | Setup (in memory) | Observed fields |
| --- | --- | --- |
| reversed, sample | none | `scope-1`: `actual: no_credit`, `deciding: [{id: S1, source: "A shipment earns no service credit unless a listed exception applies."}]`, `missing: []` |
| upheld, sample | none | `repair` cites `RegionalCredit`, `late-priority-remote` cites `S2`, `on-time-standard-local` cites `S1`. Each `source` equals the later file's source text |
| undecided (gap) | S1 removed, remaining `overrides` emptied | `scope-1` and `on-time-standard-local`: `actual: null`, `deciding: []`, `missing: []` |
| undecided (draft) | S1 `status: draft` | same fields. A draft default cannot decide |
| draft inert | add a draft rule that matches everything, decides `manual_review` and overrides S1, S2, RegionalCredit | report identical to the unmodified policy |
| conflict | add approved C1 (late, remote, `manual_review`, overrides S1) | `late-priority-remote`: `actual: null`, `missing: []`, `deciding` = C1 and S2 with exact sources. `scope-1` is a plain `reversed` by C1 |
| no conflict when overridden | C1 overrides S1 and S2 | `late-priority-remote` is `reversed`, deciding `[C1]` |
| missing-input (eager) | add declared inputs `tier`, `carrier`, used by no rule | all 4 rows `missing-input`, `actual: null`, `deciding: []`, `missing: ["carrier","tier"]` |
| missing-input (one key) | delete `zone` from `scope-1` facts | `missing: ["zone"]`, `deciding: []`. `repair` stays `upheld` |
| out-of-domain | `scope-1` fact `zone: "mars"` | see below |
| signature and exit | report with reversed and missing-input rows | reversed: non-null `actual`, non-empty `deciding`, `missing: []`. missing-input: null `actual`, empty `deciding`, non-empty `missing`. CLI exit 0, empty stderr in every run |

## Observed out-of-domain behavior (exact)

Input: `scope-1` with `zone: "mars"`, later domain `["local","remote"]`.
Output row fields: `status: "missing-input"`, `actual: null`, `deciding: []`, `missing: ["zone"]`, `facts` unchanged (`zone: "mars"`), and an extra string field
`explanation: "Incompatible value: input \"zone\" value \"mars\" is not in the later domain [\"local\",\"remote\"]"`.
CLI exit 0.

Comparison with the owner's stated contract wording ("out-of-domain later values are reported as incompatible inputs"):

- Consistent: the value is not evaluated and the row is not upheld or reversed. The input is named.
- Different or ambiguous: there is no distinct status such as `incompatible-input`. The status is `missing-input`, so a consumer reading only `status` and `missing` cannot tell an absent key from an incompatible value. Only the `explanation` text separates them.
- `explanation` is not in the field list of Requirement 9.2 (`id`, `facts`, `expected`, `status`, `actual`, `deciding`, `missing`). `docs/CHECKER.md` documents it. `BRIEF.md` does not mention it.
- Not changed: code, spec, `expected` values. This is a finding for the owner (task 5.1). No assertion was weakened. The test pins the observed output.

## Reconciliation of two contract notes

1. **Eager `missing-input` (resolves the tasks.md Overview mismatch).** `BRIEF.md` and `BUILD-WITH-KIRO.md` say: "a missing required input returns `missing-input`" and, in the status table, "An original case lacks a required later input", with `missing` listing the missing keys. `src/audit.mjs` (`auditCase`) checks every declared later input before evaluating any rule, so an input that no rule uses still yields `missing-input`. The test "missing-input (eager)" shows this. `requirements.md` Open Question 2 proposed lazy detection, which the first-checker brief does not ask for and the code does not implement. Treat 5.1 and 5.2 as informed by the brief: **brief-sourced, evidence-based; no new approval recorded.** The questions stay open and unchecked.
2. **Partial-case consultation is a separate behavior (Milestone 5).** Asking only for the facts a decision needs is not part of the promise checker. It is not tested here. `README.md` lists `consult_policy` and `calc consult` as other modules. This test does not claim anything about them.

## Findings

1. Out-of-domain handling: see above. Status is `missing-input` plus an `explanation`; the contract wording suggests an "incompatible" report. Needs an owner answer (5.1).
2. No assertion was found wrong about the contract. No assertion was adjusted after the first run. All 11 passed on the first run.
3. Whole-workspace `node --test` is not green on this machine. The failures are in browser tests under `web/test/` (`calculation-tools.browser.test.mjs`: "Timed out waiting for recomputed row"; `browser.test.mjs`: "no .html download"). They differ between runs, and `scripts/test-all.mjs` also reports failed. The root suite (`test/*.test.mjs`) passes 55 of 55. These tests belong to other sessions' work and were not touched or diagnosed here. Cause unknown.
4. Side observation for task 1.8 (not marked complete): `samples/previous.review.json` and `test/fixtures/protected/previous.review.json` have the same SHA-256, `31EDE9D371E98A51034876421E2C242B94B5A236340B8AA7A1DC70D4C8757054`. `node --test test/protected-promise.test.mjs`: 1 test, 1 pass.
