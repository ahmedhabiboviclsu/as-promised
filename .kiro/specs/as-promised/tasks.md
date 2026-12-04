# As Promised implementation and verification tasks

This is the December 4 release record for the Milestone 1 checker spec. Kiro wrote the original implementation plan. That plan contained 50 checkboxes, including optional test ideas and prospective specs for later milestones. Fifteen boxes were checked in that snapshot. The release checks below combine the original evidence, later automated runs, and my decisions. [Original task 1.5 results](evidence/task-1.5.md)

## Checker and release verification

| Original tasks | Release status | Evidence |
| --- | --- | --- |
| 1.1–1.3, public shipping example | Verified. The original four cases are checked even when two disappear from the later book. The remote case reverses under S1. Renaming RegionalCredit preserves the local repair case and its source sentence. | `samples/`, `test/audit.test.mjs` and the public promise-audit CLI. The release review also exercised a rename in memory. |
| 1.4–1.6, outcomes and draft rules | Verified. The checker reports the competing winners, distinguishes each status, and ignores matching draft rules. | `test/audit.test.mjs`, `test/spec-gap-conflict.test.mjs` and `test/set-effect.test.mjs`. |
| 1.7–1.8, CLI errors and protected cases | Verified. Malformed JSON in each input, missing rules, missing precedents, an unknown override and an override cycle each exited 2 with empty stdout and unchanged input files. The protected earlier fixture matched the sample byte for byte. | `bin/promise-audit.mjs`, `test/cli.test.mjs` and `test/protected-promise.test.mjs`. |
| 2, 6 and 9, test checkpoints | Verified by the complete release suite. All 2,789 tests in the 18 required modules passed, with zero skips. | [Release verification](https://github.com/ahmedhabiboviclsu/as-promised/releases/latest/download/verification.txt). Reproduce with `node scripts/test-all.mjs --require-prereqs` and an automation Chromium configured as `LOOM_BROWSER`. |
| 3.1–3.2, checker contract and source identity | Verified. The checker reference covers result fields, error handling, scope, and the reproducible source fingerprint. | [Checker reference](../../../docs/CHECKER.md) and `node scripts/source-fingerprint.mjs`. |
| 3.3, save hook | Recorded Kiro CLI exercise passed after a harmless rule rename, failed after removal of a protected credit and passed after restoration. | [Build evidence, section 4](../../../docs/BUILD-EVIDENCE.md). |
| 4.1–4.2, override and conflict semantics | The owner-approved behavior and matching/unmatched override cases are exercised in the existing checker tests. | `test/audit.test.mjs`, `test/spec-gap-conflict.test.mjs` and [decision 5.4](release-decisions.md). |

## My decisions

- [x] 5.1 Out-of-domain inputs
- [x] 5.2 Missing declared inputs
- [x] 5.3 Override cycles
- [x] 5.4 Override chains and conflicts
- [x] 5.5 Rule status
- [x] 5.6 Derived facts
- [x] 5.7 Accepted input forms
- [x] 5.8 Dependency-free property tests
- [x] 5.9 Local source fingerprint
- [x] 5.10 I personally reviewed and approved the requirements, design and tasks.

The [decision record](release-decisions.md) contains my exact approval and the implemented answer for each question.

## Optional properties and later milestones

Task 7 proposed twelve optional property-testing extensions. The shipped suite includes a seeded rename-and-reorder property test in `test/rename-property.test.mjs`. Focused tests cover additional properties, including conflict, missing input, derived-fact ordering, and prepared-policy reuse. The twelve proposed standalone test files were not all created. The original plan identifies them individually.

Task 8 proposed six additional written specs. The repository contains one detailed checker spec. The later features shipped through their respective modules, with coverage in the full release suite.

| Original task | Shipped capability | Source |
| --- | --- | --- |
| 8.1 | Teach a policy exception and inspect affected cases | `finite/` |
| 8.2 | Import and review decision tables | `interchange/` |
| 8.3 | Calculate money, quantities and dates with source citations | `calculations/` and `calculation-policies/` |
| 8.4 | Consult a case and export a review for offline replay | `replay-compat/` and `web/` |
| 8.5 | Run the app, save hooks and Kiro Power | `web/`, `integration/` and `power/` |
| 8.6 | Verify, benchmark and package the release | `scripts/test-all.mjs` and the [public release](https://github.com/ahmedhabiboviclsu/as-promised/releases/latest) |

[Approved checker design](design.md) · [Requirements](requirements.md) · [Judge walkthrough](../../../docs/SUBMISSION.md)
