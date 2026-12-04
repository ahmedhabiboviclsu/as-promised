# As Promised

**Policies change, promises shouldn't. As Promised rechecks every decision you already made, shows what broke and why, and helps you fix it, whether it's refunds, HR, finance, or any set of rules.**

In practice, you save the cases you approved. When the policy changes, As Promised replays those facts and shows which clause now decides each case.

Business owners, HR teams, finance reviewers and operations leads can use their own rules. The guide includes a four-case expense intake policy you can paste into the browser and change. [Who it is for](docs/PRODUCT-OVERVIEW.md#who-it-is-for) · [Bring your own policy](docs/PRODUCT-OVERVIEW.md#bring-your-own-policy)

## Try As Promised

**First visit?** Select **Start guided demo** to follow one promise through a policy change, try a repair, and calculate a booking refund. The guide shows what to click and what result to expect at each step. The sample policies are already included. [Start the guided demo](https://ahmedhabiboviclsu.github.io/as-promised/#/promises?demo=1)

The video was recorded before the final visual polish and step-by-step guide were added for judges and new users. The shipping, repair, and refund workflows shown in it work the same way in the live app.

**[Open As Promised in your browser](https://ahmedhabiboviclsu.github.io/as-promised/)**. Start with the four saved shipping promises, select **Try shipping review**, and change the zone from **remote** to **local**. The same late shipment earns a credit in the local zone, and the app names the exception that grants it. You can also repair a table, calculate a booking refund, and reopen a saved review in the browser. No account or installation is required. [Judge walkthrough](docs/SUBMISSION.md#where-to-look-in-the-full-app)

**Build your own policy in Decision studio.** Define a field such as “late delivery,” add outcomes and write the rule that connects them. The studio shows gaps and conflicts before you approve a baseline and protect example decisions. [Open Decision studio](https://ahmedhabiboviclsu.github.io/as-promised/#/review/new) · [Decision studio walkthrough](docs/DEMO.md#build-your-own-policy-in-decision-studio)

**To run locally or use the CLI and Kiro Power**, [download the full app ZIP](https://github.com/ahmedhabiboviclsu/as-promised/releases/latest/download/as-promised-src.zip). Extract the ZIP, open a terminal in the folder containing `bin`, and run these commands with Node.js 22.12 or later. No package installation or API key is needed.

```sh
node bin/as-promised.mjs demo
node bin/as-promised.mjs start
```

The first command checks six examples and exits. The second starts the local app. Open the address it prints and keep that terminal open. [How I used Kiro](docs/SUBMISSION.md#how-i-used-kiro)

## Example (fictional shipping desk)

When a case changes, As Promised names the promised outcome, the new outcome and the exact policy sentence that caused the change. It shows cases to **fix** beside cases to **protect**. The owner decides what the outcome should be.

An earlier review promised a service credit for a **late, standard, remote** delivery. A later policy was approved. The checker reports:

| Case | Promised | Now | Status | Deciding clause |
| --- | --- | --- | --- | --- |
| late-priority-remote | service_credit | service_credit | upheld | S2 |
| on-time-standard-local | no_credit | no_credit | upheld | S1 |
| repair | service_credit | service_credit | upheld | RegionalCredit |
| scope-1 (late, standard, remote) | service_credit | no_credit | **reversed** | S1: "A shipment earns no service credit unless a listed exception applies." |

Cases are matched by their facts, not by ID, so renaming a rule or case does not hide or fake a result.

## What is in the package

| Area | What it does | Where |
| --- | --- | --- |
| Promise check | Earlier approved cases against a later policy. Upheld, reversed, conflict, undecided, missing input. | `src/`, `bin/promise-audit.mjs` |
| Decision tables (`finite`) | Define a table of conditions and outcomes, find gaps and overlaps, consult it one missing fact at a time, teach an exception and see which cases it would change, accept it, review a proposed table against saved promises, and verify sealed files. | `finite/cli.mjs` |
| Calculations (`calc`) | Exact money, quantity, date and rounding with cited clauses. Also consultation (`consult`, `whatif`), saved cases (`draft-case`, `save-case`), revision review (`compare`), links and receipts (`link`, `receipt`, `verify`), and a standalone HTML artifact. | `calculations/cli.js` |
| Import (`interchange`) | A two-axis CSV matrix (what a spreadsheet exports) becomes a decision table, with a runnable starter. The 25-cell PNG 1.0 table. Release preflight and two-revision review. | `interchange/bin/interchange.js` |
| Opt-in team integration | A local Kiro workflow guard, a read-only pull-request review workflow and draft-only policy changes. Nothing installs unless you name it. | `integration/` |
| Web app | Check promises, review amendments, repair tables, consult cases, run calculations, import CSV matrices and verify saved reviews. | `web/` |
| Kiro Power | Read-only MCP server with 18 tools, all annotated read-only. | `power/` |

**Authoring.** In the web app, "Tables and repair" builds a table by choosing values from lists for each condition and outcome (tabs: Define, Review, Repair a case, Ask, Save and reopen). "Import and preflight" takes a CSV matrix pasted or chosen from a file. That is how a table kept in a spreadsheet gets in: export or paste it as CSV. Reading `.xlsx` workbooks directly is not implemented.

**Fix versus protect.** Every promise check, table review and draft policy change separates what must change (a promise now reversed) from what must stay (promises still upheld). `finite review` rejects a table edit that reverses a protected case, and `policy preview` refuses to promote a draft that would. The tools never edit expected outcomes.

## Local setup

The local app and CLI run on Node.js 22.12 or later with bundled examples. The guided desk can optionally use an OpenAI model for intent classification when the operator sets `OPENAI_API_KEY`. Policy decisions run locally. The setup guide covers the source ZIP, local npm package, test prerequisites and troubleshooting. [Run instructions](docs/RUN.md)

## Commands

From the source folder, run `node bin/as-promised.mjs <command>`. An installed package also provides `as-promised`. [Complete CLI reference](docs/ENTRY-POINTS.md)

| Command | Runs | Purpose |
| --- | --- | --- |
| `start` (`web`) | `web/server.mjs` | Local web app. Options `--port N` (0 picks a free port), `--host`, `--qa`. |
| `check <previous> <later>` (`audit`) | `bin/promise-audit.mjs` | Promise check. JSON report. Exit 0 even with reversals, 2 for bad input. |
| `finite <command>` | `finite/cli.mjs` | `exhibits inspect analyze decide consult alternatives teach accept review policy verify`. Exit 1 is a valid "no"; 2 is bad input. |
| `calc <command>` (`calculations`) | `calculations/cli.js` | `run prove counter check facts sheet consult whatif draft-case save-case compare fingerprint link open-link receipt verify artifact`. |
| `interchange <command>` (`import`) | `interchange/bin/interchange.js` | `matrix png scaffold preflight review verify`. |
| `integrate setup ...` | `integration/bin/loom-integrate.mjs` | Opt-in install into your project: `--kiro-guard`, `--github-review`. Dry run unless `--apply`. |
| `policy <draft\|preview\|promote>` | `integration/bin/loom-policy.mjs` | Draft-only policy changes. The live policy is only read. |
| `pr-review --base SHA --head SHA` | `integration/bin/pr-review.mjs` | Read-only review of two commits. Exit 0 pass, 1 not honored, 3 could not run. |
| `power [path\|handshake\|self-check]` | `power/` | `path` prints the folder to import in Kiro. `handshake` starts the MCP server and runs the bundled example. |
| `demo` | all of the above | Six checks against bundled fictional data. Exit 0 only if all pass. |
| `test [--verbose] [--require-prereqs]` | `scripts/test-all.mjs` | One test run for the root and every module. |
| `status` | `bin/lib/meta.mjs` | Checks core entry points and reports the other modules it finds. |

The package also installs `promise-audit`, `loom-integrate` and `loom-policy` as commands. The original `node bin/promise-audit.mjs previous.review.json later.policy.json` is unchanged.

## Tests

The release run passed 2,789 tests in 18 modules with zero skips. Three optional browser benchmarks also passed. To repeat the full suite, set `LOOM_BROWSER` to the absolute path of an automation Chromium executable and run `npm run test:prereqs`. Without that prerequisite, `npm test` reports the browser checks it skipped. [Release verification](https://github.com/ahmedhabiboviclsu/as-promised/releases/latest/download/verification.txt)

Run `node scripts/test-all.mjs --list` to list test files by module. Use `--only <module>` or `--file <path>` for a focused run. With `LOOM_BROWSER` set, `node scripts/hosted-app/test-hosted.mjs https://ahmedhabiboviclsu.github.io/as-promised/` exercises the deployed app in a clean browser profile. [Run instructions](docs/RUN.md)

## Using the Power in Kiro

1. From the extracted app, run `node bin/as-promised.mjs power path`. In the Kiro Powers panel, choose **Add Custom Power** and import that folder.
2. Ask: "check the disputed late, standard, remote promise."

Tools, 18 in total, all annotated read-only: `check_promises`, `check_disputed_promise`, `check_team_edits`, `list_policies`, `consult_policy`, `teach_exception`, `preview_change`, `replay_receipt`, `evaluate_calculation`, `compare_calculations`, `list_books`, `decide`, `explain`, `consult`, `preview_amendment`, `quote_reimbursement`, `compare_reimbursements`, `review_calculation`. [Power documentation](power/README.md).

## Development and verification

I supplied the expected behavior and fictional cases. Kiro CLI implemented the initial promise checker and added a regression after an independent test exposed a valid derived-fact rule it rejected. On December 4, 2026, I reviewed the requirements, design and tasks and approved nine checker decisions. My development record describes the earlier prototype, the code integrated during compatibility work and the assistance I used for testing, release packaging and the GitHub Pages adapter. [How I used Kiro](docs/SUBMISSION.md#how-i-used-kiro) · [Owner decisions](.kiro/specs/as-promised/release-decisions.md)

The December 3 verification records a clean offline tarball install, a call to the Power from Kiro CLI and a team guard that blocked an edit to a protected expectation. The December 4 release includes the expanded test results, source ZIP and checksums. [Recorded development checks](docs/evidence/local-verification.json) · [Build evidence](docs/BUILD-EVIDENCE.md) · [Release files](https://github.com/ahmedhabiboviclsu/as-promised/releases/latest)

## License and attribution

MIT, copyright 2026 As Promised contributors. [License](LICENSE)

The 25-cell PNG table in `interchange/` encodes section 4.1.1 of PNG 1.0 (RFC 2083, <https://www.rfc-editor.org/rfc/rfc2083#section-4.1.1>; W3C Recommendation <https://www.w3.org/TR/REC-png-961001>). The standard and its documentation belong to their authors and publishers. The MIT License covers this project's own files, not those standards. Samples are fictional.

## Documentation

| Guide | What it covers |
| --- | --- |
| [Judge walkthrough](docs/SUBMISSION.md) | Hosted workflows, Resurrection background and Kiro development record. |
| [Product overview](docs/PRODUCT-OVERVIEW.md) | Who uses the app, the workflows and their limits. |
| [Demo examples](docs/DEMO.md) | Shipping, booking, library and CSV examples with expected results. |
| [Run instructions](docs/RUN.md) | Local setup, installation, testing and troubleshooting. |
| [Checker reference](docs/CHECKER.md) | Input format, result statuses and policy semantics. |
| [Working with the source release](docs/RESUME.md) | Package layout, launcher checks and dated verification. |
| [Kiro spec](.kiro/specs/as-promised/), [build evidence](docs/BUILD-EVIDENCE.md) | Requirements, design, tasks and recorded tests. |
