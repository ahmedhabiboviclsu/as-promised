# How the promise checker was built with Kiro

I specified a read-only checker that compares a previous policy review with a later policy. The starting material for that feature consisted of a behavior brief and two fictional shipping exports. I set the expected outcomes and specified the Node.js interface. Kiro CLI produced the initial checker and drafted its spec. A later compatibility round integrated selected code from the project's earlier MIT-licensed prototype, implementation patches and regression fixtures. [Development attribution and dated results](docs/BUILD-EVIDENCE.md)

## Try the checker

Run the bundled example from the repository root with Node.js 22.12 or later.

```sh
node bin/promise-audit.mjs samples/previous.review.json samples/later.policy.json
```

The library exposes the same operation as `preparePolicy(laterDocument).audit(previousReview)` in `src/audit.mjs`. Each earlier case contributes its original facts and expected outcome. The checker evaluates those facts against the later approved rules, follows derived facts and explicit overrides, and quotes the winning clauses. A case remains in scope even if the later document omits it.

The command prints JSON. Each row in `cases` contains `id`, `facts`, `expected`, `status`, `actual`, `deciding` and `missing`. Each deciding clause carries its ID and source sentence.

| Status | Interpretation |
| --- | --- |
| `upheld` or `reversed` | The winning clauses select one outcome. The row shows how it compares with the original promise. |
| `conflict` | Winning clauses disagree. The row cites them and leaves `actual` null. |
| `undecided` | No terminal decision applies. The deciding list is empty and `actual` is null. |
| `missing-input` | A later input is missing or incompatible with its declared domain. The row names the affected input and leaves `actual` null. |

A successful report exits 0, including a report containing a reversal. Invalid input exits 2 and writes a diagnostic to standard error. Both input files are read-only. [Checker semantics and limits](docs/CHECKER.md)

## Kiro artifacts

| Artifact | What it records |
| --- | --- |
| [Requirements, design and tasks](.kiro/specs/as-promised/) | The initial checker spec and a roadmap for later milestones. The [decision record](.kiro/specs/as-promised/release-decisions.md) records my December 4 review and approval. |
| [Owner steering rule](.kiro/steering/owner-expectations.md) | The policy owner decides what outcome a case should have. A failing regression preserves the earlier expected value. |
| [Protected-promise save hook](.kiro/hooks/promise-audit-fixture.json) | Runs the focused test on fixture saves. In a Kiro CLI session it passed after a rename, failed after a protected credit disappeared, and passed after restoration. |
| [Draft agent](.kiro/agents/loom-drafter.json) | Creates proposed rules for owner review. |
| [Custom Kiro Power](power/README.md) | Exposes read-only policy and calculation tools. An authenticated Kiro CLI session reproduced the disputed shipment and cited S1. |

An automated review uncovered a valid derived-fact export the first checker rejected. Kiro corrected it and added a [regression test](test/set-effect.test.mjs). The [build evidence](docs/BUILD-EVIDENCE.md) records the frozen snapshots, test results and measurements from later runs.

