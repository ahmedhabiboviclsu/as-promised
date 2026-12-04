# catalog

Built-in finite policy catalog: five rulebooks, their policy text, two prior-versus-proposed amendment exhibits, and a small generic helper. Node 22+, no dependencies, no network. Run `npm test` in this directory (102 tests).

Every policy is fictional or illustrative. No file records an approval by a person (`approvedBy` is `null`, `approvals.recorded` is `false`).

## Files

| Path | Content |
|---|---|
| `rulebooks/<slug>.json` | `{ sha256, book }`. `sha256` is SHA-256 of `JSON.stringify(book)` (compact, UTF-8, keys in the stored order `name, inputs, derived, rules, precedents`). |
| `policies/<slug>.md` | `# <slug>`, then one `ID. source` paragraph per rule. Each line equals the rule's `source`. |
| `amendments/<slug>.json` | `catalog-amendment/1`: sealed `prior`, `broad` and `scoped` books and the `scenario` (`repair` = disputed case, `protect` = case that must keep its outcome). `airline-refunds`, `kiro-workspace-demo`. |
| `exhibits/<slug>.json` / `.html` | `catalog-exhibit/1` document and its static HTML (no script, no external resources). |
| `assignments.json` | All 146 assignments: `{slug, n, facts, kind, outcome, deciding[]}`, row-major in input order. |
| `index.json` | Slug, title, notice, digest, rule and assignment counts, file paths. |

All of these are generated from `src/definitions.mjs` by `node cli.mjs build --write`. A test fails if any file drifts from the generator.

Which variant is which:

- **Active** (the checked books the catalog answers with): `rulebooks/<slug>.json`, with their Markdown in `policies/`.
- **Historical or proposed** (never the active book): `amendments/*.json`. Each holds a `prior` book, a `broad` proposal and a `scoped` proposal. The airline `broad` candidate reverses protected case LA-204, so it is a finding, not an approval.
- **Exhibits** (static views of the books): `exhibits/*.html`, with the same content as `exhibits/*.json`.

Related documents: the [project README](../README.md), [product overview](../docs/PRODUCT-OVERVIEW.md) and [demo script](../docs/DEMO.md).

## Policies (146 assignments)

| Slug | Inputs | Assignments | Rules |
|---|---|---|---|
| `airline-refunds` | `fare`, `disruption`, `cancelled_within_24h` (bool), `ticket_state` | 96 | R1..R11, cases LA-204, 317, 482, 516, 629 |
| `engineering` | `action` | 7 | E1..E7 |
| `kiro-workspace-demo` | `target` | 2 | K1, K2 (baseline) |
| `kiroween-prizes` | `requested`, `holds_main` (bool), `all_students` (bool) | 16 | P1..P5 |
| `png-1997` | `colour_type`, `bit_depth` (strings) | 25 | T1..T25, row-major |

Outcome totals, read from `assignments.json` (146 rows, checked against the generator by the tests):

| Slug | Outcomes (count) | Total |
|---|---|---|
| `airline-refunds` | full_refund 51, no_refund 28, partial_refund 8, escalate 6, points_returned 2, travel_credit 1 | 96 |
| `engineering` | allow 3, deny 4 | 7 |
| `kiro-workspace-demo` | deny 2 | 2 |
| `kiroween-prizes` | eligible 10, ineligible 6 | 16 |
| `png-1997` | allowed 15, invalid 10 | 25 |


### Interpretation choices to check

- Evaluation: all matching rules apply; a matching rule suppresses the rules it `overrides` even when it is itself suppressed; surviving decisions must agree; every survivor is cited as deciding, in book order.
- Airline precedence, from the checked rulebook. R5 (cancelled within 24 hours) and R7 (delay of 3 hours or more) override R1..R4 and R11. R6 (cancelled) also overrides R10. R9 (cancelled and partly used) overrides R1..R6 and R11. R10 (no-show) overrides R1..R5, R7 and R11. R8 overrides R2 and R11. R11 is the catch-all and every other rule overrides it.
- Consequence to review: a cancelled partly used ticket cites **R9 only** and gets `partial_refund`, inside 24 hours (4 assignments) and outside 24 hours (4 assignments). R9 overrides R5 and R6, so they do not also apply.
- A basic no-show ticket (not cancelled, not within 24 hours) cites **R10 only** and gets `no_refund` (3 assignments). R10 overrides R1, so R1 is not cited.
- Unused-only rules: R2, R3, R4 and R8 need `ticket_state=unused`. R5 and R7 apply to partly used tickets too. A partly used, non-cancelled standard, flex or award ticket (18 assignments) gets `full_refund` from R5 or R7 in 12 of them and reaches R11 (`escalate`) in 6. R10 applies to no-shows of any fare.
- Airline tally (96 assignments): full_refund 51, no_refund 28, partial_refund 8, escalate 6, points_returned 2, travel_credit 1.
- Prizes: `holds_main` means the team already holds a main (overall or category) prize. P1/P2 award a main prize only when it is false; P3 awards a bonus regardless; P4 awards a student bonus only when `all_students`; P5 declines everything else. Every P rule says "bounded illustrative contest scenario".
- PNG: source text quotes the RFC 2083 section 4.1.1 table row (colour type code, allowed depths, interpretation) and states whether the bit depth is listed. The names `grayscale`, `truecolour`, `indexed`, `grayscale-alpha`, `truecolour-alpha` map to codes 0, 2, 3, 4, 6. The existing `interchange/` PNG fixture (numeric codes, `rejected`) is untouched.
- Airline amendment: the prior book's R8 only derives `delay_effect = fare_terms_unchanged`. The scoped (catalog default) R8 refunds an unused standard ticket on a short delay and changes exactly one assignment. The broad R8 refunds every unused short-delay ticket and reverses protected LA-204. LA-317 is the disputed case, so it is not an expectation of the prior book. Both candidates are proposals only.
- Kiro setting: baseline denies both targets; the narrow K3 allows only `documentation` (overrides K1); the broad K3 allows everything and reverses the protected `settings-baseline` case. The catalog default is the baseline.

## Module contract (`src/index.mjs`)

Pure (`src/core.mjs`, `src/exhibit.mjs`; only `node:crypto`):

- `digestBook(book)`, `sealBook(book)` -> `{sha256, book}`
- `renderPolicyMarkdown(book)`, `parsePolicyMarkdown(text)` -> `{title, entries[{id,text}], stray[]}`
- `validateBook(book)` -> `string[]` (empty = valid); `verifyEntry(entry)` -> `{ok, problems[]}`. A rule's `then` is exactly one of `decide`, `derive` or `set`; `set` is the public checker's name for `derive` (same shape and meaning), a book keeps whichever key it was written with, and `evaluate` treats both alike. The historical airline baseline and broad books use `set` (`src/historical.mjs`).
- `evaluate(book, facts)` -> `{kind: 'decided'|'conflict'|'undecided'|'missing-input', outcome?, deciding[{id,source}], derived, missing?}`
- `domainSize(book)`, `enumerateFacts(book, {limit=50000})` (throws `RangeError` above the limit), `assignments(book)`, `checkPrecedents(precedents, book)`
- `compareBooks(a, b)` -> per-assignment outcome and deciding changes, `diffRules(a, b)`, `editBook(book, {rule?, remove?})` (returns a copy)
- `buildExhibit(def, {notice})`, `renderExhibitHtml(exhibit)` (escapes all text)

Node only (`src/store.mjs`): `CATALOG_DIR`, `generateFiles()`, `writeCatalog(dir)`, `checkCatalog(dir)` -> `{ok, missing, different, extra}`, `loadCatalog(dir)`. Also exported: `CATALOG`, `AMENDMENTS`, `PNG_CITATION`.

## CLI

`node catalog/cli.mjs list | verify | show <slug> | decide <slug> --set k=v... | assignments [slug] | exhibit <slug> [--html] | build [--write]`. Stdout is JSON (HTML for `--html`). Exit 0 ok, 1 a valid report that says no (verify problems, no decision, drift), 2 bad usage with `{ok:false,error}` on stderr. `build --write` is the only command that writes, and only into the catalog directory.

## Tests

`test/integrity.test.mjs` (files, digests, markdown, domains, IDs, source truth, tamper detection), `test/assignments.test.mjs` (all 146 assignments against independent oracles in `test/oracles.mjs`, plus a cross-check with the repository's `src/audit.mjs` when present), `test/amendments.test.mjs` (prior/broad/scoped, exhibits, HTML escaping, edit demonstrations), `test/cli.test.mjs` (CLI and drift check in a temporary directory that is removed).

## Limitations

- The root gate (`node scripts/test-all.mjs`) runs these 102 tests, and the root `loom-catalog` command (`bin/loom-catalog.mjs`) starts this CLI.
- The oracles are written by the same author as the rules; the outside reviewer's comparison is the independent check, especially the precedence choices listed above.
- Exhibits use the `catalog-exhibit/1` format, not `finite-exhibit/1`; books use the `{book}` audit format, not `finite-table/1`.
- Source text for PNG rows is the RFC table row quoted from the specification as the author knows it; it was not re-fetched.
- Evaluation mirrors `src/audit.mjs` semantics but is a separate implementation; decision order of `deciding` is book order, whereas `audit.mjs` sorts IDs as strings (`R1, R10, R11, R2`).
