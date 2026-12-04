# calculations

Self-contained exact calculation engine. Policies are plain JSON; the core (`src/exact.js`, `src/engine.js`,
`src/authoring.js`) is dependency-free ES modules and runs in Node 22+ and browsers (BigInt only; no `node:` imports).
Only `cli.js` and the tests use Node APIs.

## Run

    cd calculations
    npm test                                            # node --test
    node cli.js run examples/booking.json facts.json    # cited result + arithmetic
    node cli.js prove examples/library.json known.json  # partial facts, bounded completions
    node cli.js counter examples/booking.json known.json --expect "20.00 USD"
    node cli.js sheet ratesheet.json                    # rate sheet -> policy JSON
    node cli.js check|facts <policy>

Errors print `{"error":{"code","message"}}` on stderr and exit 2.

## API (for browser and MCP)

    import { prepare, rateSheetToPolicy, prorationPolicy, lateFeePolicy, capThenCreditPolicy } from './src/index.js';
    const p = prepare(policyJson);          // validates and compiles once; throws CalcError (code) on any bad policy
    p.run(facts)                            // -> { display, value, deciding, executed, references, arithmetic }
    p.prove(knownFacts, { limit })          // -> { status: determined|depends|undetermined|incomplete, scope, needed, outcomes }
    p.counterexamples(known, expectedText | fn, { limit, max })  // -> { complete, checked, found:[{assignment,outcome}] }
    p.describeFacts()                       // field list for generating forms

Result sections: `deciding` = clauses, rates and calendar closures on the path that produced the value;
`executed` = evaluated but not on that path (guards use none of it, a losing `min`/`max` operand does);
`references` = clauses that appear only in branches that were skipped. `arithmetic` lists exact steps, each rounding with mode, places and tie flag.

## Policy shape

`facts` (typed, with optional `min`/`max`/`domain`), `clauses` (`id -> {source,text}`), `defs` (named expressions, lazy, memoised),
`schedules` (dated rates), `tiers` (graduated pricing), `calendars` (weekend + closures), `units`, `currencies`, `result`.
Expressions: literals (`{"money":"30.00 USD"}`, `{"qty":"3 h"}`, `{"rate":"0.5 USD/day"}`, `{"date":"2024-02-29"}`, numbers),
`fact`, `ref`, `var`, and `op` nodes: add sub mul div neg abs min max intdiv mod pow round convert qty money amount
eq ne lt le gt ge not and or if cases makeDate addDays addMonths diffDays weekday year month day
isWorkday addWorkdays roll workdaysBetween lookup tiered sum count get. Any node may carry `"cite":"<clause id>"`.

Rules: numbers are exact rationals; money is not rounded implicitly and a final money result that is not whole minor units fails
(`UNROUNDED_RESULT`). `round` requires `mode` (floor ceil down up half_up half_down half_even). Dates are signed proleptic Gregorian
(year 0 exists). JSON numbers beyond 2^53 are rejected; send big integers as strings. `addMonths` needs `overflow: clamp|error`.
`addWorkdays` with n=0 returns the date unchanged. `sum` needs `max` and, for possible empty lists, `empty`.

## Proof scope

`prove` runs lazily. If the answer never touches an unknown fact it is `determined` with scope `known-facts`. Otherwise it branches
only over facts the evaluation actually needs, using each fact's declared `domain` (bool and enum are implicit; ints use a list or
`{min,max,step}`), and reports `bounded-completions` with the count and domains. A needed fact without a declared domain gives
`undetermined`; more than `limit` completions gives `incomplete`. A proof never covers values outside the declared domains.

## Amendment, consultation and sharing (all in `src/`, browser-compatible except `node.js`)

| Module | Public functions |
| --- | --- |
| `amend.js` | `compareRevisions(oldPolicy, newPolicy, cases)`: cases are `{id, kind:'fix'\|'preserve', facts, expected}`. Per case: outcome in each revision, `reached` (deciding/executed clauses, rates, closures with source) vs `referenceOnly`, `changedReachedSources`, status `fixed/already-correct/still-failing/preserved/broken`. Also changed clauses (`reachedBy` cases vs reference text only), schedule diffs with coverage gaps and `reachedBy`. Invalid revisions throw `INVALID_REVISION`. A case may also carry `newFacts`: facts only the new revision is given (the ones it declares and the old revision does not). Without them a case that lacks a fact the new revision needs reports `MISSING_FACT` on the new side; nothing is filled in. The desk asks for them per case. |
| `consult.js` | `consult(p, known, {target})` -> `answered` (basis: known facts, or every bounded completion) / `question` (prompt, reason, source from policy `questions`) / `target-excluded`. `answer`, `retract`. `whatIf(p, facts, {target, maxInputs 1\|2, limit, candidates})` with `limits` listing skipped facts and scope. `draftCase` + `saveCase(file, draft, {expected, kind, chosenBy})`: throws `EXPECTED_REQUIRED` unless a person supplies `expected`; never defaults to the observed result, never overwrites a case. |
| `share.js` | `caseLink`/`openCaseLink` (`calc1.<policy fp 16>.<facts>.<checksum>`, `LINK_CORRUPT`, `STALE_POLICY`), `makeReceipt`/`verifyReceipt` (hash, policy, independent recompute), `makeState`/`openState`, `policyFingerprint`. |
| `artifact.js` | `createArtifact({policy, runtimeSource, known, history})` returns one offline HTML file (policy, engine, UI). `artifactDownload(html, name)` -> `{filename, mimeType, content}` for the owner panel: `new Blob([d.content], {type: d.mimeType})`. `runtimeSource` comes from `await fetchRuntimeSource(baseUrl)` in a browser (fetches the five module files next to `artifact.js`) or `loadRuntimeSource()` from `src/node.js`. |
| `authoring.js` | adds `setQuestion(policy, fact, {prompt, reason, source})`. |

Policy `questions`: `{ "<fact>": { "prompt", "reason", "source" } }`. Without an entry the question reads "What is <fact>?".

CLI: `consult`, `whatif`, `draft-case`, `save-case`, `compare`, `link`, `open-link`, `receipt`, `verify` (exit 3 on a failed check), `artifact`, `fingerprint`. Facts files or `--set fact=<json|text>`.

### What the checks mean
- Fingerprints, link checksums and receipt hashes are unkeyed SHA-256. They catch corruption and a changed policy. They do not authenticate: anyone can edit a receipt and recompute its hash.
- `verifyReceipt` therefore also re-evaluates the policy on the stated facts and compares the verdict (value and cited terms). This catches a wrong verdict whose hash was recomputed. It uses the same engine, not a second implementation, and cannot tell who issued a receipt.
- The artifact needs no network. "Download progress" saves a new HTML file with the current facts embedded; it can be reopened in a fresh browser.

## Not covered (actual gaps)

- The [web app](../web/README.md) includes the booking worksheet. This module also generates a standalone HTML calculator. Its runtime has automated checks in Node.
- `compareRevisions` evaluates only the named cases, and does not diff tiers or calendars beyond a changed flag.
- `whatIf` varies only declared domains (bool, enum, int lists/ranges) and supplied candidates; list facts are never varied; no search beyond two inputs; dates/money/quantities need caller candidates.
- Consultation asks the first fact the evaluation needs; it does not choose a question that minimizes remaining questions.
- Tiers take one quantity (no dated tiers); schedules are dated only. Calendars: weekend + listed closures only. No unit exponents.
- No property-based tests, no performance measurements, no signature scheme.
