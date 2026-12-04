# Promise checker reference

This is the original checker README, moved here unchanged except for the hook file name (the file on disk is `.kiro/hooks/promise-audit-fixture.json`) and the heading. The product front page is the root `README.md`.


Checks whether a later approved policy still honors the cases recorded in a previous review. Node.js 22.12+, ES modules, no dependencies, no network.

## Run

```
node bin/promise-audit.mjs samples/previous.review.json samples/later.policy.json
node --test
```

Library: `import { preparePolicy } from './src/audit.mjs'`. `preparePolicy(laterDocument).audit(previousReview)` returns `{ cases }`. Documents may be parsed objects or JSON text. One prepared policy can audit many reviews. Invalid input throws `AuditInputError`.

Exit codes: 0 for any successful report (including reversals), 2 for unreadable or invalid input (diagnostic on stderr, nothing on stdout).

## Result format

Each original case appears once, matched by its facts (never by case ID), with `id`, `facts`, `expected`, `status`, `actual`, `deciding` (`{id, source}` of every winning later clause) and `missing`.

| status | meaning |
| --- | --- |
| `upheld` / `reversed` | One outcome is determined and equals / differs from `expected`. |
| `conflict` | Surviving approved clauses disagree (also conflicting derivations). `actual` is null, all winners are listed. |
| `undecided` | No approved terminal rule applies. |
| `missing-input` | A declared later input is absent, or the old value is outside the later enum. Names are in `missing`. An incompatible value adds an `explanation` string. |

## Semantics and limits

- Source: `candidate.book.precedents` of the previous review. Assumed to be a previously approved, finite-policy review; `kind`, `verifier` and `fingerprint` are not checked.
- Rules: `status` must be `approved` or `draft`. Drafts never match and their `overrides` are ignored.
- `then` is `{decide: value}`, `{set: {fact: value}}` or `{derive: {fact: value}}` (`set` and `derive` are equivalent; use one per rule). Values are strings, numbers or booleans. A `book.derived` entry may declare a domain (array, `{values: [...]}`, `"boolean"` or `{type: "boolean"}`); a produced value outside it is a validation error. Derived facts are resolved by dependency, not row order. Derived facts exist only when a surviving approved rule produces them. An unproduced derived fact is not a missing input; rules that test it do not match.
- A matching approved rule suppresses every rule named in its `overrides`, even if it is itself suppressed. This does not depend on row order.
- Validation errors: unknown status, unknown override target, override cycle, duplicate rule or case id, unknown fact in `when`, derived-fact cycle.
- `deciding` lists terminal clauses only, not the derivations that fed them. A conflicting derivation makes the case `conflict` even if the derived fact is unused by the final decision. `when` is equality only. Extra facts in an old case are kept and ignored.
- Preparation precomputes approved rules (sorted by id), derived-fact names and copied input domains. Nothing is cached by object identity: each `audit` re-reads and re-validates the review, and the report holds copies of the facts. A later mutation of either document never changes a prepared policy or an earlier report.
- Kiro proposed the derived-fact and override behavior where the brief left it open. I approved those choices on December 4 in [decisions 5.4 and 5.6](../.kiro/specs/as-promised/release-decisions.md).

## Initial checker verification on Windows with Node v24.15.0

- `node --test`: 45 tests, 45 pass (includes `test/reuse.test.mjs` for prepared-policy reuse, and `test/set-effect.test.mjs`, the regression for the `then.set` rejection), 0 fail. The tests were written together with the implementation in one pass; no red run was recorded.
- Sample CLI: exit 0. `late-priority-remote` upheld (S2), `on-time-standard-local` upheld (S1), `repair` upheld (RegionalCredit), `scope-1` (late, standard, remote) reversed: expected `service_credit`, actual `no_credit`, cited S1.
- Rename property experiment (`test/rename-property.test.mjs`): consistent rename plus row shuffles on random acyclic policies. Default seed 20250601, 500 policies, passes. Extra runs with 20000 policies for seeds 7 and 20250601: no failures. Scope is limited to 3 inputs, one derived fact and equality conditions.
- The Kiro agent save hook ran on three protected fixture saves: pass after a rename, fail after the credit was removed, and pass after restoration. See `docs/evidence/local-verification.json` and `docs/BUILD-EVIDENCE.md` for the recorded execution and benchmarks.
- Current checker-source fingerprint: `94f6c25c76e0d9542963ab488b2d11adc3697644c0d24456dfe57e522e69a869`. Reproduce it with `node scripts/source-fingerprint.mjs`.
