# As Promised rebuild review

Read-only checks for policy reviews, finite policies and exact calculations. Given an earlier review's approved promises and a later policy, the power reports which promises still hold, which were reversed, and the exact source clause that decides each case. It can also consult a finite policy with partial facts, teach a fix that preserves a protected case, replay a receipt, and evaluate or compare a calculation.

## Tools (MCP server `loom`)

- `list_policies`: the bundled fictional policies, and one full document on request.
- `check_promises`, `check_disputed_promise`: earlier promises against a later policy, with the exact winning source.
- `consult_policy`: facts known so far against a finite policy; a cited decision or one question.
- `teach_exception`, `preview_change`: fix one case, protect another, ask the owner, preview the change against every saved promise.
- `replay_receipt`: recalculate a verdict, amendment or case file without trusting its hash.
- `evaluate_calculation`, `compare_calculations`: exact calculations with reached clauses and protected cases.
- `check_team_edits`: a fictional team guard with one allowed edit and one protected setting.

Every tool is read-only and keeps no state. Results marked `requiresSecondCall` need the user's answer and a second call.

## Where to start

Use the `check-promise` skill; `references/examples.md` in it has copy-ready arguments. The policy owner decides expected outcomes and approvals. A `reversed` promise or a broken protected case is a finding to report, not something to fix by editing the promise.
