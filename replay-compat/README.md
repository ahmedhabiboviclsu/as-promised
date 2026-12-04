# replay-compat

Case references, case packages and strict replay of historic and typed receipts. Local and offline: no network, no model calls, nothing written except the files you name with `--out` or `--policy-out`.

Rule that governs everything here: **a recorded outcome is never trusted.** A fingerprint or hash that matches only proves the file was not damaged. Every receipt is re-evaluated from its embedded policies, and a forged receipt whose hashes were recomputed is refused.

## Module layout

| Path | Purpose |
| --- | --- |
| `bin/case-reference.mjs`, `open-reference.mjs`, `case-package.mjs`, `replay.mjs` | The four CLIs. |
| `src/` | Node wiring: engines, typed adapters, replay dispatch, standalone HTML, CLI. `src/index.mjs` re-exports everything. |
| `examples/` | A finite policy and a typed policy used by the tests and the examples below. |
| `test/` | `node --test replay-compat/test/*.test.mjs` |
| `web/public/js/features/replay-compat-codec.mjs` | Reference, package and link codecs. Browser and Node. |
| `.../replay-compat-engine.mjs` | Portable finite engine (same semantics as `workspace/src` and `src/audit.mjs`). Browser and Node. |
| `.../replay-compat-verify.mjs` | `precedent-loom/review-1` verification and owner totals. Engines are injected. Browser and Node. |
| `.../replay-compat-expense.mjs` | Historic `#loom-case/v1/expense/...` links. The expense ledger is injected. Browser and Node. |
| `.../replay-compat-model.mjs`, `replay-compat.mjs`, `replay-compat.css` | Shared-case checker at `#/consult/check` and viewer for package links opened on the consultation or expense routes. |

## CLI contract

Exit codes everywhere: `0` verified or done, `1` refused (tamper, mismatch, evidence differs, unavailable engine), `2` usage error or unreadable input. `--json` prints one JSON object; the default is plain text. Add `--help` for usage.

```
node replay-compat/bin/case-reference.mjs --policy <file> [--facts <json|file>] [--set name=value ...] [--goal <output>] [--json]
node replay-compat/bin/open-reference.mjs <reference|-> --policy <file> [--evaluate] [--limit N] [--json]
node replay-compat/bin/case-package.mjs create --policy <file> [--facts ...] [--set ...] [--goal ...] [--out <file>]
node replay-compat/bin/case-package.mjs open <package|link|-> [--evaluate] [--policy-out <file>] [--json]
node replay-compat/bin/case-package.mjs link <package> [--origin <url>] [--route consult|expenses]
node replay-compat/bin/case-package.mjs html <package> [--out <file>] [--title <text>] [--route consult|expenses]
node replay-compat/bin/replay.mjs <file|link|-> [--current <policy> [--current-against baseline|candidate]] [--limit N] [--typed-workflows <module>] [--strict-source] [--json]
```

- `--policy` takes a finite `{book, source?}` (or a bare book), or a typed policy (`format: "loom-typed-1"` with `inputs` and `steps`). A finite document without `source` gets the labeled Markdown that matches its rules.
- `--set name=value` repeats. The value is JSON when it parses (`true`, `-3`, `[1,2]`, `{"minor":700,"currency":"USD"}`), otherwise text. In Windows PowerShell inline JSON loses its quotes; use `--facts <file>` for objects.
- `replay` recognises, by content: `precedent-loom/review-1` receipts (`verdict`, `amendment`), `loom-typed-receipt-1` (the public `typed/public-review` shape and the older `kind`/`base` shape), `loom-typed-case-1`, `loom-case-package-1`, and links: `#loom-case/v1/<package>` (base64url package), `#loom-case/v1/expense/...` (expense comparison, recomputed with `expenses/src/public-ledger.mjs`) and `#loom-case/v1/interview/...` (public consult, verified by `web/features/public-consult-api.mjs`). A link may also be given as the content of a local file.
- `--strict-source` refuses an amendment that rewords a clause it keeps. Without it the rewording is reported in the `source` check and does not refuse.
- `--current` makes the receipt also match an exact current policy; any difference is a refusal that names coverage, precedent or source changes. For a `review-1` amendment (and a base-only receipt) the current policy is compared with the **baseline**, the policy as it stood before the proposal; Markdown with CRLF line ends is the same version, any other change is not. The proposal given as current is refused, with a note that it is the proposal. `--current-against candidate` (library: `currentAgainst: 'candidate'`) is the explicit comparison with the proposal; it needs `--current`, and a base-only receipt has no candidate to compare. A verdict receipt that carries a candidate describes that candidate and is compared with it. The public positional command (`replay <receipt> [book [source]]`) keeps only the baseline contract.
- `--limit` caps enumeration (default 20,000 combinations). Over the cap the command refuses; it never samples.

## Formats

### Case reference

`code = base64url(tag16 ‖ payload)`, unpadded, strict (no `=`, canonical trailing bits).

- `tag16` = first 16 bytes of SHA-256 over the UTF-8 text `loom-case-reference/1 <hex> <base64url(payload)>`, where `<hex>` is the lowercase SHA-256 of the UTF-8 compact JSON of the etched policy: finite `{book, source}` (that order) or the typed document as given.
- `payload` = `0x10` (no goal) or `0x11` + unsigned LEB128 index of the goal among the sorted output keys (typed only; a finite policy has no outputs and refuses a goal). Then, unless every answer is missing, one unsigned LEB128 integer: mixed-radix digits in declared input order, least significant first. Digit `0` = missing. Categorical inputs have digit = index + 1 in their declared values and write no value bytes: enum; any non-list input with explicit `values` (including date, integer, money and quantity), in declared order; boolean with its declared `values`, else `false`, `true`; a date, integer, money or quantity with `min` and `max` spanning at most 64 values (the range in order, `typed/public-explore-core` `maxDomainSpan`). Every other input is open: radix 2, digit 1 = present. An all-zero mask is omitted. After the mask, one value per present open input in declared order: integer, money (minor units) and quantity (1/scale units) as zigzag LEB128; date as the unsigned proleptic Gregorian ordinal with `0001-01-01` = 0; list as LEB128 byte length + compact UTF-8 JSON. Facts use the public `typed/public-runtime` form (money and quantity are integers); `{minor, currency}` and `{scaled, unit}` are accepted on input.
- Decoding is canonical-only: overlong LEB128, an explicit zero mask, digits beyond the inputs, trailing bytes, a non-compact list and out-of-range dates are refused even when the tag is valid.

### Case package

`{"format":"loom-case-package-1","policy":[kind,doc],"code":"<reference>"}`, `kind` is `finite-v1` or `typed-v1`. `finite-v1` doc = `{book, source}`; `book.rules` (typed: `steps`) is packed as `[count, column]` with columns `["v", cells]`, `["=", sharedCell]` or `["t", keys, columns]`. The finite `source` may be `[prefix, separator, suffix]` around all `id. clause` lines only when the separator is a single LF or a single CRLF; any other source (blank-line separated clauses included) is carried as its literal authored string, and a packed source with another separator is refused. Expansion reproduces the authored bytes exactly. Opening a package expands it (bounded: 100,000 items, depth 6, 8 MiB), then re-derives the reference tag from the expanded policy and refuses any difference.

The encoder picks `=` for two or more equal cells, `t` for objects with identical key lists in identical order, else `v` (so emitted property order, which the receipt hashes depend on, is never changed). The decoder accepts any valid combination.

### Share links

`<origin>/consult#loom-case/v1/<base64url(compact package JSON)>`, same for `/expenses`. The fragment never reaches a server. Links over 200,000 characters are refused; share the file instead.

### Finite receipts (`precedent-loom/review-1`)

Properties in emitted order: `verifier, kind, base, baseId, [candidate, candidateId,] selected, evidence, fingerprint`. `base`/`candidate` are `{book, source}`. Version id = SHA-256 of compact `[book, source with CRLF → LF]`. `fingerprint` = SHA-256 of the compact JSON of the receipt without it.

Evidence recomputed by `workspace/src`, by the portable engine, and (outcomes) by `src/audit.mjs`; all must agree, then every recorded field must equal the result. A `verdict` receipt's evidence is the public decision itself, exactly `{kind, outcome, deciding, trace}` of the checked policy, with no summary around it. An `amendment` has exactly `passed, total, changed, explanationOnly, failures, lost, sources, dead, structuralProblems, before, after`, computed with every candidate draft activated. Definitions, checked against `samples/previous.review.json` and the four historical catalog fixtures:

- `total` input combinations of the candidate. `changed` combinations whose outcome label differs between base and candidate. `explanationOnly` same label, different ordered public decision (winners, matched facts, effects, overrides, derived clauses), not only different winners. The CLI also prints the winner-change subset as an owner total; it is not evidence.
- `failures` candidate precedents not upheld (items `{id, expected, actual}`; the native engine's `status` is not v1 evidence). `lost` the ids (strings only) of base precedents the candidate does not carry unchanged (removed, other facts, other expected outcome) or whose outcome the candidate's rules do not give. `sources` one `{id, why, affected}` per rule with a source error: `why` is `missing` (no labeled paragraph) or `changed or duplicated` (the paragraph differs from the declared sentence, or the label is repeated); `affected` is the number of the candidate's assignments whose public trace includes the rule. Orphan labels are warnings, not evidence. `dead` rules that never survive (`{rule, reason}`), `structuralProblems` always 0 (a structurally invalid book is refused).
- `before`/`after` `{kind, outcome, deciding, trace:[{id, source, matched, effect, overriddenBy}]}` for the selected facts. Rule ids (trace records, `deciding`, `overriddenBy`) are in English lexicographic order (`Intl.Collator('en')`, no numeric collation: `R10` before `R2`).
- `fingerprint` is the compact JSON in the receipt's original insertion order; a forged receipt with recomputed hashes is refused because the evidence is recomputed.
- `passed` = no failures, nothing lost, no source error, and no unadjudicated changed assignment (below).

**A candidate that extends a domain.** The candidate may list values an input's base domain never had (the owner adds `online` to `channel` and a rule for it). A selection that names such a value is valid: it is checked against the candidate, which is the edition being reviewed. The base edition decided nothing for those facts, so `before` is literal `null`: no outcome, rule or trace is invented, and the audit (`src/audit.mjs`) must agree that the base cannot decide them (`missing-input`). Exports made before the canonical null carry `{kind: "unavailable", reason: "outside previous domain"}` in that field. The verifier accepts that object only where its own recomputation gives `null`, checks it as the named check `legacy-before`, and never accepts it for a selection the base can decide. New exports write `null`. The same holds for a base input the candidate renamed away. A recorded `before` that names a decision there, or `null` for facts the base does decide, is refused at `evidence`. Every assignment the base cannot represent counts in `changed`. A deleted baseline value or a renamed field is refused at `coverage` for any selection.

**Adjudication of every changed assignment.** An assignment whose result differs between the two editions is the owner's to decide, whether the base never listed it (new ground, above) or listed it and decided it differently (the owner adds a rule that overrides the default for one shared value). It is **adjudicated** only by a candidate precedent that names exactly its facts and expects the result the candidate gives (every precedent that names those facts must expect it, and the candidate must decide it). Any changed assignment left without such a case makes `passed` false, with no other failure needed. This is the `changes[].expected` contract of the public `preview` report, and the review desk applies the same rule (`unadjudicated-assignment`). The receipt is still genuine: it verifies as a denial (`denial: true`, `adoption.blockers` names the first unadjudicated assignments with what changed, `result.unadjudicated` lists them all with `before`: `null` for a new value, the earlier result otherwise), and the review desk shows them under the denial. An assignment that keeps its result and only changes its explanation (another quoted sentence, another winning rule with the same outcome) is counted in `explanationOnly` and needs no case. A candidate precedent that the rules do not give is a `failures` entry; a base precedent the candidate does not honor is `lost`.

A receipt whose review failed is still a genuine receipt. `verify` accepts it when every recorded field equals the recomputation, and says so: `denial: true`, `approved: false`, `adoption: {eligible: false, blockers: [...]}`. Verification never records an approval and never lifts a finding; a removed or changed base precedent is reported by the `precedents` check and carried by `evidence.lost`, and a receipt that records a failing review as passing is refused at `evidence`. The specific source diagnostics (`source-missing`, `source-duplicate-label`, `source-drift`, `source-orphan`, each with its affected count) are in `sourceFindings` and the `source-labels` check. The text report prints `VERIFIED DENIAL` and `Adoption: BLOCKED`; the page prints "Verified denial"; reopening the receipt in `/review` restores its books and keeps saving blocked until the proposal or its Markdown is edited.

Immutable comparisons for an amendment: every base input and value is still covered; every base precedent is present with the same id, facts and expected outcome. Rewording a clause that keeps its id is reported (check `source`) and refused only with `--strict-source` / `strictSource`.

### Expense links

`<origin>/expenses#loom-case/v1/expense/<percent-encoded payload>/<digest>`. The payload is compact JSON `{baseline, schedule, expense}`: `baseline` is the SHA-256 of the baseline schedule's compact JSON in its original key order (the released `WL-2026.1`: `version`, `terms` with `meals` then `lodging`, each `rateBps` then `capCents`). The digest is SHA-256 of compact `["v1", "expense", <payload text>, <compare>]`, where `<compare>` is `compareReimbursements(baseline, schedule, expense)` from `expenses/src/public-ledger.mjs`. The receiver recomputes both. Legacy percent-encoding variants are accepted when they decode to the same compact text. A base64url package is a different route and never reaches this decoder.

### Typed files

- `loom-typed-case-1`: `{format, book, facts, goal, answer, fingerprint}` (the public form). `fingerprint` = SHA-256 of the UTF-8 compact JSON of `{format, book, facts, goal, answer}` in that order, nested property order unchanged, at most 2,000,000 bytes; envelope keys may arrive in any order. `facts` are as supplied and `answer` is the `typed/public-explore` consult answer with evidence `true`. `verifyTypedCase` (`src/typed.mjs`) hands it to `typed/public-case` `replayTypedCase`: after the fingerprint check the answer is re-evaluated and the fingerprint of the recomputed case must equal the recorded one, so an edited answer with a recomputed fingerprint is refused (`answer`). `--current` compares the policy fingerprint. The prior form, with the digest named `hash`, is still read by the native adapter `src/typed-native.mjs`: its answer must equal one recomputation by `typed/public-runtime`, `typed/public-explore` (public or detailed consult) or the native `typed/`; `answer: null` is an open case. `sealTypedCase(program, facts, {goal})` writes the public form; `sealNativeTypedCase({book, facts, goal, answer})` writes the prior form around a supplied answer.
- `loom-typed-receipt-1`: `{format, verifier: "precedent-loom/typed-review-1", kind, base, baseId, [candidate, candidateId,] selected, evidence, fingerprint}`; `fingerprint` = SHA-256 of the sorted-key canonical JSON without it; ids = the `typed/` policy fingerprint. Evidence is recomputed by `typed-workflows/` (below).

## Browser contract

Panel: `render(main)` from `web/public/js/features/replay-compat.mjs` (mount convention in `web/FEATURE-MOUNTS.md`). It reads `#loom-case/v1/...` from `location.hash` (also when the shell nests it, e.g. `#/consult/loom-case/v1/...`), lets people paste a link, package or review receipt or open a file, and has Verify, Clear, Consult with these answers, Copy share link and Copy reference buttons. It verifies finite packages and `review-1` receipts with the portable engine only; typed files are reported `cli-required`, never verified. Pure functions for other callers: `rcAnalyze`, `rcWithAnswers`, `rcRouteLink`, `rcPageKind` (model) and `rcMakePackage`, `rcOpenPackage`, `rcShareLink`, `rcParseShareLink` (codec).

Standalone page: `case-package html` writes one HTML file (CSP `default-src 'none'`, no network) with buttons Verify reference, Consult, Copy share link, Copy reference, Download package. It re-verifies its embedded package on load and refuses to open when the reference does not belong to the policy. Finite policies are consulted in the page; typed policies are verified and left to the CLI.

## Runtime integration

The finite CLI checks use the workspace decision engine and root promise checker. Typed cases use the bundled typed runtime. Public typed review receipts replay through `typed/public-review`. The older receipt form that carries `kind` and `base` requires a module exporting `recomputeReview({kind, base, candidate, selected})`. The bundled `typed-workflows` module lacks that export. Supply a compatible module with `--typed-workflows <path>` to verify that older form.

The browser opens the shared-case checker at `#/consult/check`. An interview link opens the consultation panel, an expense link opens the reimbursement desk, and a case package on either route opens the replay viewer. [Check a shared case](https://ahmedhabiboviclsu.github.io/as-promised/#/consult/check) · [Browser routes](../web/public/js/routes.mjs)

The root CLI dispatches `case-reference`, `open-reference`, `case-package` and `replay`. The package includes `replay-compat/` and the test runner discovers its `test/` directory. [Module entry points](package.json)

## Format conventions

- Date ordinal: proleptic Gregorian, `0001-01-01` = 0 (not days since 1970).
- A finite policy has no output names, so a goal is a typed-only feature. Typed `inputs` shape only (`inputs`/`steps`); the facts/clauses `loom-typed-1` shape of `typed-workflows/` is refused with `unsupported-policy`.
- `loom-typed-case-1`: the public form names its digest `fingerprint`; the prior form names it `hash` and is accepted only through the native adapter, with any one of the typed engines' answers. A digest only detects accidental change; replay always re-evaluates.
- A verdict records the decision directly. Failures carry `{id, expected, actual}`, and `explanationOnly` compares the full trace. The interoperability tests seal historical receipts from catalog fixtures and compare them with the catalog's independent results. The verifier refuses evidence with a different shape.
- `lost` lists case IDs and `sources` records `{id, why, affected}`. Outside the evidence, source or precedent findings appear in the `source-labels`, `precedents` and `coverage` checks.

## Limits

- Browser verification covers finite files with one engine. The CLI is the full check.
- The older `kind`/`base` typed receipt fails the evidence check when its recomputation module is unavailable. The public typed receipt has a bundled verifier.
- `--limit` bounds enumeration; large input spaces need a larger limit or are refused.
- Hashes and fingerprints are unkeyed SHA-256. A verified receipt means "recomputes truthfully", not "issued by a given person".
- `test/panel.browser.test.mjs` drives the panel from the live server in an automation Chromium (`LOOM_BROWSER`): an expense link on `/expenses` verified and a tampered one refused, and a package link on `/expenses`. Keyboard flow, mobile width and other browsers are untested.
- `/review` accepts an uploaded `precedent-loom/review-1` receipt (`rcReadV1Receipt`/`rcVerifyV1Receipt` in the model, called from `review-workbench/session.mjs` `openReceipt`) and checks it with the portable engine only; native `loom-review-receipt/1` files keep their own path.
