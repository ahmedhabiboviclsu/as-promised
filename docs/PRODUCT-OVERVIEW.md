# Product overview

A policy owner approves a change and saves example cases with their expected outcomes. When the next revision arrives, As Promised rechecks those cases and shows the exact clause behind each result. The hosted app opens on a fictional shipping policy where one customer lost a promised credit. [Open As Promised](https://ahmedhabiboviclsu.github.io/as-promised/) · [Browser walkthrough](DEMO.md)

**Decision studio lets a policy owner build a policy from scratch.** Define fields, outcomes and rules, inspect the combinations they cover and save example decisions to protect against future edits. [Open Decision studio](https://ahmedhabiboviclsu.github.io/as-promised/#/review/new) · [Try the walkthrough](DEMO.md#build-your-own-policy-in-decision-studio)

## Who it is for

| Who | An example of a decision they could model | A case worth protecting |
| --- | --- | --- |
| Business owner or customer support lead | When a cancellation qualifies for a refund | A booking made under the earlier terms still gets its agreed refund. |
| HR or people operations | Which internal expense claims need a receipt before review | A change to travel expenses keeps the existing rule for training expenses. |
| Operations or logistics lead | When a late shipment earns a service credit | A local-delivery exception preserves the approved decision for a remote delivery. |
| Finance or procurement | Which dated rate, fee or reimbursement schedule applies | A rate change for new transactions preserves the total approved under an earlier schedule. |
| Engineer or policy reviewer | Whether a proposed rulebook change preserves approved examples | A pull request that reverses a protected example reports its facts and deciding clause. |

The policy owner supplies the rules and expected decisions. Decision studio provides the forms. A reviewer can inspect a proposed change and keep a receipt. An engineer can run the same checks from the CLI or from the project's Power in Kiro. Shipping, bookings, lending and expenses have bundled examples. The HR expense-intake policy below is an example you can enter yourself.

## Bring your own policy

- **Starting with a handbook or a list of rules?** Open Decision studio. Enter the facts that determine the decision, define possible outcomes and add rules with their source sentences. Check the suggested cases, record the answers you expect, then approve the baseline. For a plain-language document or PDF, enter the relevant rules through the form. [Open Decision studio](https://ahmedhabiboviclsu.github.io/as-promised/#/review/new) · [Step-by-step example](DEMO.md#build-your-own-policy-in-decision-studio)
- **Starting with a spreadsheet?** Export a two-axis decision table as CSV. In Import and preflight, give your policy a name, then choose the CSV file or paste the matrix. Each filled cell represents one decision. An empty cell flags a missing case. [Open Import and preflight](https://ahmedhabiboviclsu.github.io/as-promised/#/imports) · [CSV format](../interchange/README.md#csv-matrix-format)
- **Already have a review?** In Promise check, choose the earlier review JSON and later policy JSON. The checker replays the earlier approved facts against the new policy. The two sample files show the accepted structures. [Open Promise check](https://ahmedhabiboviclsu.github.io/as-promised/#/promises) · [Earlier review](../samples/previous.review.json) · [Later policy](../samples/later.policy.json)

For a small HR example, name the policy **Expense intake** and paste this CSV in Import and preflight.

```csv
expense_type\receipt,provided,missing,source
travel,review,request_receipt,Travel claims need a receipt before review.
training,review,review,Training claims go to review with or without a receipt.
```

Importing it produces four decisions and zero gaps. A travel claim with a missing receipt gets `request_receipt`. A training claim with the same missing receipt gets `review`. Delete the last `review` cell in the training row and import again to see which combination lacks a decision.

## What it does

1. **Promise check** (`/promises`, `promise-audit`). Reads an earlier review with its approved cases and a later policy. For each case it reports the facts, the promised outcome, the current outcome, and the deciding clause with its exact source sentence. Statuses are `upheld`, `reversed`, `conflict`, `undecided` and `missing-input`. The checker evaluates the original facts, so it still checks a case dropped from the later document and can cite a renamed rule.
2. **Review a change** (`/review`, `/review/new`). Compares a baseline with a proposal. Every saved case must hold. A decision that changes needs a named case with the new result, or the change is refused. Approve and Save stay off until the review passes. An approval is tied to the exact version on screen. The page can download an offline review and a receipt that recalculates from its own evidence.
3. **Tables and repair** (`/tables`). The owner builds a decision table from lists of values, finds gaps and overlaps, answers one missing fact at a time, teaches an exception, and sees which saved cases the exception would change. CSV matrices come in through `/imports`. Direct `.xlsx` reading is not implemented.
4. **Consult a case** (`/consult`, `/consult/check`). Asks only for the facts the selected outcome needs. Shows whether an answer follows from the facts already known or from testing every bounded completion. Share links carry the policy's identity and are checked again by the receiver. `/consult/check` checks a pasted case against a policy.
5. **Calculations and expenses** (`/calculations`, `/expenses`). Exact money, quantities, dates, rates, working-day calendars and tiers. Each step names its clause. Typed policies support conditional expressions, date and calendar arithmetic, quantities with units, dated rate tables and line items. Expense reimbursements can be compared with the schedule each case cites.
6. **Release preflight** (`/release`). Reads a pinned revision and a receipt, and separates facts seen at that revision, owner attestations and data that is not available. GitHub is read only when the reviewer presses "Collect from GitHub".
7. **Guided refund desk** (`/guided`, with aliases `/booking`, `/bookings` and `/desk`). A worked airline refund case in plain questions.
8. **Team adoption, opt-in.** A local Kiro guard that allows harmless team-setting edits and blocks edits to files that hold approved expected outcomes. The repository’s pull-request workflow reviews changes read-only. An installable template provides the same type of review for other projects. Draft-only policy changes that need a named reviewer and a digest. Setup shows a dry run first and writes only with `--apply`.
9. **Kiro Power.** `power/` is a custom Power with a skill and an MCP server. The server exposes 18 tools, and every one is annotated read-only. Its tools check promises, check team edits, consult policies, teach exceptions, preview changes, replay receipts and evaluate or compare calculations. A separate draft server writes only into the draft area.

## Before, after and preserve (shipped sample)

`samples/previous.review.json` is an earlier review with four approved cases. `samples/later.policy.json` is a later policy. `node bin/promise-audit.mjs samples/previous.review.json samples/later.policy.json` returns exit 0 and this report:

| Case | Facts (service, arrival, zone) | Promised | Later policy | Status | Deciding clause and source |
| --- | --- | --- | --- | --- | --- |
| `scope-1` (before) | standard, late, remote | `service_credit` | `no_credit` | reversed | `S1`: "A shipment earns no service credit unless a listed exception applies." |
| `late-priority-remote` (preserve) | priority, late, remote | `service_credit` | `service_credit` | upheld | `S2`: "A late priority shipment earns a service credit in either zone." |
| `repair` (preserve) | standard, late, local | `service_credit` | `service_credit` | upheld | `RegionalCredit`: "Late local shipments earn a credit. The existing priority exception still applies in both zones." |
| `on-time-standard-local` (preserve) | standard, on_time, local | `no_credit` | `no_credit` | upheld | `S1` |

The exit code stays 0 when a reversal is found. A reversal is a finding for the owner. The tool does not edit the promised outcome.

## Arithmetic case

A library lends equipment. It is due on 1 April 2026 and returned on 3 April 2026. The policy counts two whole days late (`L1`) and charges the equipment rate of $1.50 per day (`L3`), so the fee is 300 cents. The saved case `equipment-two-days` in `calculation-policies/library-lending.json` holds that expectation. `node --test` on `calculation-policies/test/interchange.test.mjs` checks it, and the full set of 19 tests in that module passes in this checkout.

## How it is used

- Demo in one command: `node bin/as-promised.mjs demo`. It runs six checks against bundled examples and prints a summary.
- **Browser.** Start with the four saved shipping promises, then explore the tables, consultations and calculators from the navigation. [Open the hosted app](https://ahmedhabiboviclsu.github.io/as-promised/)
- **Local copy.** From the source folder, run `node bin/as-promised.mjs start` and open the address the server prints. [Setup instructions](RUN.md)
- Command line: `node bin/promise-audit.mjs previous.review.json later.policy.json` prints JSON. `README.md` lists the other commands.
- Kiro Power: `node bin/as-promised.mjs power path` prints the folder. In Kiro, open the Powers panel, choose Add Custom Power, and import that folder.
- Team project: `node integration/bin/loom-integrate.mjs setup --target <dir> --kiro-guard` shows a dry run. Add `--apply` to write files. Existing files are not overwritten.

## Scope and bounded behaviours

- Finite rule books have enumerated domains. Each input has a listed set of values. The default enumeration limit is 50,000 combinations, or 5,000 for teaching. Typed consultation can also report an open amount without a declared domain: the program does not require every amount or date to be pre-enumerated. Typed calendars scan at most 200,000 days. Typed numeric inputs must stay within JavaScript’s safe integer range.
- Rules use equality conditions and explicit `overrides`. I approved the derived-fact conflict behavior in [decision 5.6](../.kiro/specs/as-promised/release-decisions.md).
- A decision that changes needs a named case with the new result. Wording-only changes and unchanged policies can pass review. A saved promise that a proposal removes or renames blocks approval in the CLI, the browser and the signed receipt.
- The reviewer enters their name on a promoted draft. The receipt records that name without authenticating the reviewer.
- The hosted app evaluates policies in the browser tab. Its preflight can read public GitHub data on request. The local app runs the examples offline. When the operator sets `OPENAI_API_KEY`, local guided chat can use a model to identify what the user is asking. The policy engine determines the outcome.
- Browser tests run only in the automation Chromium named by `LOOM_BROWSER`. Without it they skip with a reason, and `--require-prereqs` makes that skip a failure.
- The guard checks file edits and leaves shell-command permissions to Kiro. The recorded demonstrations exercised the hook and guard from the CLI and in a fresh Kiro workspace. [Build evidence](BUILD-EVIDENCE.md)
- The sample policies and their customer cases are fictional. The owner’s approvals of the software requirements and checker choices are documented separately. [Owner decisions](../.kiro/specs/as-promised/release-decisions.md)
