# Build evidence

As Promised was developed and tested locally before its public source snapshot on December 4, 2026. I (Ahmed Habibovic) directed development and supplied the expected outcomes. Kiro CLI implemented the initial checker from briefs and later integrated selected code from my MIT-licensed prototype and supplied patches. Codex helped build that prototype, prepare patches and regression cases, test and package the release, and implement the GitHub Pages adapter for the existing web workflows. When I ran out of Kiro credits, I used Codex for the final interface polish.

**Published release.** The [public repository](https://github.com/ahmedhabiboviclsu/as-promised) includes the root MIT license and Kiro spec, hooks, steering and agent. Judges can try the [full browser app](https://ahmedhabiboviclsu.github.io/as-promised/) and download the [complete app](https://github.com/ahmedhabiboviclsu/as-promised/releases/latest/download/as-promised-src.zip). The clean December 4 release passed 2,789 tests in 18 modules with zero skips. The three optional browser benchmarks also passed. [Release verification](https://github.com/ahmedhabiboviclsu/as-promised/releases/latest/download/verification.txt)

**How to read the evidence labels.** *Electronic evidence* means a result produced by a program or an automated reviewer (tests, tool calls, scripted browser sessions, benchmarks). *Personal review* means a human reading and judging something. The measurements below come from an outside test runner and Kiro CLI. I personally reviewed and approved the requirements, design, tasks and nine implementation choices on December 4. [Owner decision record](../.kiro/specs/as-promised/release-decisions.md).

On December 4, running `kiro-cli chat --list-sessions --format json` from the project directory returned 155 locally saved sessions. Of those, 124 were last updated on December 3 and 31 on December 4. These counts describe session activity. The checker regression, hook events and Power calls below identify specific project contributions. I kept the underlying records privately.

## 1. What was built, and by whom

| Activity | Who | Basis |
| --- | --- | --- |
| Original behavior briefs and two fictional shipping exports | I supplied the intended behavior and cases, informed by an earlier local prototype. | The [checker brief](../BRIEF.md) describes the initial problem. The [earlier review](../samples/previous.review.json) and [later policy](../samples/later.policy.json) are the sample data Kiro used. |
| Final compatibility round: the project's own MIT helper snippets (for exploration and historical reporting), targeted implementations and regression fixtures | Supplied to Kiro, which integrated and tested them in this codebase | Kiro's targeted test runs on this checkout, covering the project-adopt starter test, the replay-compat expense-link test, the web rates and table code, and the browser module loader. These runs are not the outside runner's results and not a human review. These changes are separate from the features Kiro designed from the specs. |
| Spec (`.kiro/specs/as-promised/requirements.md`, `design.md`), implementation (`src/audit.mjs`, `bin/promise-audit.mjs`, `test/`), hook script, steering rule text, regression test | Kiro | Files in the workspace. Kiro drafted the original spec. I subsequently reviewed and approved the release spec. |
| Review of frozen snapshots with unseen cases, acceptance failures, timing observations | Automated review and an outside test runner | Sections 3 and 12. Not a human review. |
| Policy decisions | I decide what each case should return. | The release decision record contains my approval of choices 5.1–5.9 and my review of the requirements, design and tasks for 5.10. |

Spec scope: `.kiro/specs/as-promised/` now holds `tasks.md` as well as `requirements.md` and `design.md`. The spec covers Milestone 1 in detail and Milestones 2-7 at roadmap level only. The original task plan and the release verification are distinguished in section 13.

## 2. Verified feature: the promise checker (Milestone 1)

- Library: `preparePolicy(laterDocument).audit(previousReview)` in `src/audit.mjs`.
- CLI: `node bin/promise-audit.mjs <previous.review.json> <later.policy.json>`. Prints one JSON object with a `cases` array. Exit 0 for any valid report (a `reversed` case is a finding, not a failure). Exit 2 for unreadable or invalid input, with a diagnostic on stderr and nothing on stdout.
- Cases are matched by facts, never by case ID. Statuses: `upheld`, `reversed`, `conflict`, `undecided`, `missing-input`.
- Semantics and limits are in `docs/CHECKER.md`. I approved the derived-fact and override behavior in decisions 5.4 and 5.6 on December 4.

Observed when the CLI was run on `samples/` for this document: `late-priority-remote` upheld (S2), `on-time-standard-local` upheld (S1), `repair` upheld (RegionalCredit), `scope-1` (late, standard, remote) reversed. Expected `service_credit`, actual `no_credit`, deciding clause `S1`.

## 3. Independent review of frozen snapshots

The figures in this section come from the automated review. Section 12 repeats the timing figures from `docs/evidence/local-verification.json`. They were not re-run for this document, and the private cases are not in this workspace.

### 3.1 Failed candidate and regression

1. The reviewer froze a candidate snapshot.
2. On unseen input, the candidate rejected a valid export that produced a derived fact through a set-based effect (`then.set`).
3. Kiro added a regression test, `test/set-effect.test.mjs`, and fixed the code. The test covers `then.set` producing a typed boolean derived fact that a later rule consumes, with the consumer listed before the producer in the rule list, and `then.set` behaving the same as `then.derive`.
4. Both fixed snapshots (baseline and candidate below) then passed 20 private cases through the public CLI and 20 through the library. Both rejected malformed CLI input.

### 3.2 Snapshots

| Snapshot | Source bundle SHA-256 |
| --- | --- |
| Baseline | `de22499dbb3cca4679fbf49bf08f3c21be39c7d8a7fa567f45230adf5858c1a8` |
| Candidate | `4c9af606e9a63308db99ed91965fd894fafe7d2473171164e790ecded720a5c0` |

The current checker-source fingerprint is `94f6c25c76e0d9542963ab488b2d11adc3697644c0d24456dfe57e522e69a869`. Run `node scripts/source-fingerprint.mjs` to reproduce it. The two hashes in the table identify the source bundles used for the historical comparison. [Checker reference](CHECKER.md)

### 3.3 Measurements

Environment: Win32, AMD Ryzen 5 3600, Node 24.15.0. Ten counterbalanced baseline/candidate pairs.

| Measure | Baseline median | Candidate median | Result |
| --- | --- | --- | --- |
| Process spawn to complete, checked CLI JSON | 51.256 ms | 50.982 ms | Faster in 5 of 10 pairs. No clear change. |
| Warm complete four-promise audit, alternating two prepared policies, 1000 iterations per worker | 24.547 µs | 8.461 µs | Faster in all 10 pairs. About 2.90x on this machine. |

The warm audit ran faster on this machine in every pair. The CLI startup result varied across pairs. The two bundle hashes identify the code compared.

## 4. Kiro hook observation

The hook is `.kiro/hooks/promise-audit-fixture.json` (trigger `PostFileSave`, matching `test/fixtures/protected/later.policy.json` and `previous.review.json`). It runs `scripts/promise-audit-hook.mjs`, which runs `test/protected-promise.test.mjs` and appends a record to `.runtime/evidence/promise-audit.jsonl`. Each record carries a `fixtureDigest`: one SHA-256 over both protected fixture filenames and their bytes (`later.policy.json` and `previous.review.json`, each filename and its bytes followed by a NUL separator, in that order). It differs from a hash of a single policy file, so it changes if either fixture changes. The record also lists a per-file SHA-256 in `fixtureFiles`. `.runtime/` is git-ignored.

The records below are from an actual Kiro CLI session. Each record's `hookEvent.name` is `PostFileSave`.

| Time (UTC, 2026-12-03) | Result | `later.policy.json` SHA-256 in record | What happened |
| --- | --- | --- | --- |
| 15:20:53 | pass, exit 0 | `863fd35c...` | Passed after a rule rename. |
| 15:20:58 | fail, exit 1 | `d84cdf7e...` | Failed for case `repair` (late, standard, local). Expected `service_credit`, got `no_credit`, status `reversed`, from rule `HarmlessRename`. The cited sentence was "Late local shipments earn a credit. The existing priority exception still applies in both zones." |
| 15:21:06 | pass, exit 0 | `4d22601c...` | Passed after restoration. |

`previous.review.json` has the same hash (`31ede9d3...`) in all three records.

Observations and caveats:

- The failing rule was named `HarmlessRename`, but the record shows it changed the outcome for `repair`. In this run the edit was not harmless. A real rename that keeps the decision is the 15:20:53 case.
- The reviewer reports that the identical fixture bytes were restored independently. The log is consistent with that for the restored state: `4d22601c...` is the `later.policy.json` hash recorded in `power/server/vendor/MANIFEST.json`. However, the file now at `test/fixtures/protected/later.policy.json` and `samples/later.policy.json` hashes to `88aefb5b...`, which is not `4d22601c...`. The fixture was therefore edited again after the hook run. This document does not claim the current file equals the restored one.
- `test/protected-promise.test.mjs` refers to `.kiro/hooks/promise-audit-fixture.kiro.hook`. The file on disk is `promise-audit-fixture.json`. Older text in the root README that said the hook had not been observed firing predates the records above.
- `previous.review.json`, which holds the `expected` values, has the same hash in all three records. The failure was cleared by a change to the later policy file, consistent with the owner rule that expectations are not edited to make a failure pass.

## 5. Initial checker tests

- A property experiment (`test/rename-property.test.mjs`) renames rules consistently and shuffles rows on random acyclic policies with three inputs, one derived fact and equality conditions. The checker reference records 500 policies with seed 20250601 and additional runs of 20,000 policies with seeds 7 and 20250601. All passed. [Checker reference](CHECKER.md)
- The initial checker suite passed 45 tests. The implementation and its tests were written together. The session record does not include a failing first run. [Checker reference](CHECKER.md)

## 6. Independent electronic verification of the integrated product

Reported by an independent automated reviewer in an earlier session. Section 12 records a later run on December 3. These are electronic results. They were not re-run when this document was updated, the reviewer's raw logs are not in the workspace, and no human reviewed them. Machine and Node figures are given where they were reported.

### 6.1 Kiro Power installed and used in Kiro CLI (earlier release)

The local power `loom-rebuild-review` was installed in Kiro CLI successfully. The actual tools returned:

| Tool | Input | Result |
| --- | --- | --- |
| `check_disputed_promise` | Late, standard, remote shipment (fictional shipping desk) | **reversed**, winning source `S1` |
| `check_team_edits` | Fictional meeting time change | **allowed** |
| `check_team_edits` | Edit to an approved `expected` value | **blocked** |

The reversed result is a finding. The expected outcome was not edited.

### 6.2 PNG 1.0 table through the cross-revision checker

25 of 25 PNG 1.0 cells (5 color types by 5 bit depths) were reviewed through the cross-revision checker: 15 allowed, 10 rejected. Source and attribution are in section 9.

### 6.3 Stdio tool timing (first release, three tools)

The real stdio MCP server, measured as actual processes:

| Measure | Median | Sample |
| --- | --- | --- |
| Cold: spawn, `initialize`, `tools/list`, first validated result | 81.457 ms | 7 processes |
| Warm: one validated tool call | 1.568 ms | 280 validated calls |

These measurements cover local stdio on one machine. The in-process audit and CLI timings appear in section 3.3. Section 12.3 reports a separate run using the later ten-tool Power.

### 6.4 Browser (Microsoft Edge)

Actual Edge, at viewport widths 1280 and 390:

- Keyboard-only use confirmed the disputed intent.
- A single-file review was downloaded.
- The downloaded file was opened in a fresh offline session, where an independent recalculation reported it **verified**.
- Neither width had horizontal overflow or an unhandled page error.

### 6.5 Calculation checks

17 independent calculation checks passed. They covered half-cent rounding, integers above exact JavaScript `Number` precision, a zero divisor, lazy (unused) branches, incompatible units, incompatible currency, the booking example, the library late-fee example, and a working-day calendar.

### 6.6 Rehearsal from a blank decision table

An independent rehearsal authored a booking decision table from blank. It produced all four correct decisions. It found 2 gaps before any rule was approved. It detected an overlapping rule conflict. It asked only for the deciding field.

This was an automated rehearsal. It is not a user study and shows nothing about how a person would find the flow.

## 7. Verification by activity

| Item | Status |
| --- | --- |
| Personal review | I reviewed the requirements, design and tasks on December 4. A personal walkthrough of the whole product or demo is not recorded here. |
| My approval of the spec and nine checker choices | Recorded December 4 in the release decision record. |
| `finite/` (finite decision tables and repair) | Present and required. The 49 `finite` tests passed in the section 12.1 run. |
| Whether the 20 private cases of section 3 cover every status | **Unknown.** The cases are not in this workspace. |
| Full release test suite | 2,789 of 2,789 passed across 18 modules. Section 12.1 records the smaller December 3 run. [Release verification](https://github.com/ahmedhabiboviclsu/as-promised/releases/latest/download/verification.txt) |
| Hook or guard firing inside the Kiro IDE (as opposed to Kiro CLI and the fresh Kiro workspace in section 12.2) | Not observed. |
| Pull-request workflow running on GitHub | **Not run.** Template only (section 12.4). |
| Public source and working demo | [GitHub repository](https://github.com/ahmedhabiboviclsu/as-promised) and [full browser app](https://ahmedhabiboviclsu.github.io/as-promised/), both accessible signed out. |

## 8. Licensing

The project convention is the MIT License, copyright 2026 As Promised contributors. The `LICENSE` file is at the repository root. `license` is `MIT` in the root `package.json`, `power/package.json` and `power/plugin.json`. The packages remain `private: true`, so `npm publish` refuses to run. The `calculations/`, `interchange/` and `web/` package manifests carry no `license` field and were not changed. The licensing inspection took place before the public source snapshot.

## 9. Attribution and third-party sources

- The PNG decision table in `interchange/fixtures/png-1.0-ihdr.csv` encodes the allowed color type and bit depth combinations from section 4.1.1 (IHDR) of the PNG 1.0 specification, RFC 2083 (<https://www.rfc-editor.org/rfc/rfc2083#section-4.1.1>). The same text is the W3C Recommendation of 1 October 1996 (<https://www.w3.org/TR/REC-png-961001>). The `source` column quotes the standard's table rows with whitespace collapsed.
- The standard's text and documentation belong to their authors and publishers. This project does not claim ownership of them. The MIT License covers this project's own code and documents, not those standards.
- Ripple-down rules (Compton and Jansen, Garvan Institute) are cited as background only. As Promised is not an implementation of that method.
- The shipping, booking, library and other samples are fictional.

## 10. Run the released project

Open the browser app to repair a decision table, calculate a booking refund or reopen a saved review. The shipping example compares the remote and local credit decisions. The release ZIP contains the CLI, local web app, custom Kiro Power, MIT license and root `.kiro` directory. [Shipping example](https://ahmedhabiboviclsu.github.io/as-promised/shipping/) · [Testing guide](SUBMISSION.md#devpost-testing-instructions) · [Release files and checksums](https://github.com/ahmedhabiboviclsu/as-promised/releases/latest)

The final narrated walkthrough runs 1 minute 41 seconds and has 35 caption cues. Section 12.5 describes the earlier December 3 recording.

To install the optional Power, run `node bin/as-promised.mjs power path` and select the printed folder under **Add Custom Power** in Kiro.

## 11. Scope of the evidence

The measurements cover local execution time and observed behavior. The runs did not measure cost per feature.

## 12. Local verification on December 3, 2026

Source: `docs/evidence/local-verification.json`, format `local-review-observations/1`, day 2026-12-03. Produced by an outside test runner and Kiro CLI on win32, Node v24.15.0, AMD Ryzen 5 3600. The file says these are recorded measurements, not signatures or human approvals. The values below repeat the file. Nothing was edited, and the file was not re-run.

### 12.1 Tests

| Suite | Result |
| --- | --- |
| root (promise checker) | 55/55 tests in 7 files |
| finite | 49/49 in 5 files |
| calculations | 41/41 in 2 files |
| interchange | 46/46 in 7 files |
| integration | 41/41 in 5 files |
| web | 110/110 in 13 files |
| power | 47/47 in 2 files |
| Total | 389 tests in 7 of 7 required suites. OK |

The per-suite counts add to 389. The earlier 366 and 45 counts in older text are historical snapshots, not current.

### 12.2 Kiro CLI, Power 0.2.0 and the guard

I also exercised the project's custom `loom-drafter` agent in authenticated Kiro CLI sessions on December 3. At 20:08 UTC a read-only session found the reversed shipment under S1 and listed the available drafts. Kiro rejected the library calculator's responses because they did not match its declared output schema. In the 20:36 UTC follow-up, the calculation succeeded. The earlier library policy charged $3.00 for equipment returned two days late under L3. With the return facts omitted, the same agent asked for the return date. [Agent configuration](../.kiro/agents/loom-drafter.json)

- Kiro CLI locally updated the Power to 0.2.0 and actually called `list_policies`, `check_disputed_promise` and `evaluate_calculation` (called twice). The other seven of the ten tools are not in this record.
- `evaluate_calculation` returned 20.00 USD (private) and 30.00 USD (community). The deciding clauses recorded are `unused-proration` and `community-exception`, in that order.
- Earlier release tools recorded for comparison: `check_disputed_promise` and `check_team_edits`.
- The installed team guard, inside a fresh real Kiro workspace, allowed a team setting edit from 09:00 to 09:30 and denied a protected expectation edit. Diagnostic: "loom guard blocked this edit." and "block policy.json [protected_expectation] G2: A file that holds approved expected outcomes is protected; only the policy owner changes it." The protected expected value after the attempt was `service_credit`.
- Hook records (`PostFileSave`): 15:20:53 UTC pass (exit 0), 15:20:58 fail (exit 1, case `repair` expected `service_credit` got `no_credit`, reversed, from `HarmlessRename`), 15:21:06 pass (exit 0). The file carries a `sha256` per record. This document does not say which bytes each hash covers. Section 4 lists the fixture hashes read from the JSONL log.

### 12.3 Timing

Checker, paired comparison, ten rounds. Cold is milliseconds from process spawn to complete checked JSON. Warm is microseconds per four-promise audit over two alternating prepared policies with reused review inputs, 1,000 calls per fresh worker.

| Measure | Before | After | Median paired saving | Faster pairs |
| --- | --- | --- | --- | --- |
| Cold, ms | 51.256 | 50.982 | 0.439 | 5 of 10 |
| Warm, µs | 24.547 | 8.461 | 16.209 | 10 of 10 |

Snapshot hashes: baseline `de22499d...`, candidate `4c9af606...` (full values in the JSON file and section 3.2).

Local stdio MCP timing for the final ten-tool Power. It includes stdio transport and result checks, and the first (cold) figure includes startup, initialize and tool listing.

| Measure | Recorded | Samples |
| --- | --- | --- |
| First | 98.951 ms | 7 |
| Repeated | 0.529 ms | 280 |

The record gives sample counts but leaves the summary statistic unspecified. Section 6.3 gives medians for a different version of the Power with three tools.

### 12.4 Other checks

- 20 unseen cases per interface, for the CLI and the library.
- PNG 1.0 matrix: 25 cells, 15 allowed.
- Browser widths 390 and 1280.
- A fresh offline calculator gave 10.00 USD.
- Package: installed offline from a tarball into an empty directory, and the generated starter was generated and run.
- A pinned GitHub read of `octocat/Hello-World` at `7fd1a60b01f91b314f59955a4e4d4e80d8edf11d`.
- GitHub workflow: template only. No hosted workflow run happened.

### 12.5 Demo movie

The December 3 verification record describes `As-Promised-demo.mp4` and `As-Promised-captions.srt` as a 101.04-second recording with seven chapters and 27 caption cues. Its final cue ended at 00:01:40.558. At that checkpoint the recording was unpublished. These figures describe that earlier cut.

## 13. Reading the Milestone 1 task plan

Kiro's original checker plan also listed optional property tests and six possible specs for later features. The task record maps those entries to the shipped modules and identifies the optional work. Section 12 records the December 3 measurements. The release verification records the larger December 4 suite. [Milestone 1 task record](../.kiro/specs/as-promised/tasks.md)
