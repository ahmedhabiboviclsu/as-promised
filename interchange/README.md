# interchange

Import and release-preflight tools for finite policy books. Node 20+, no dependencies. Run `npm test` in this directory.

The tools use the book + source format: `{ book: {name, inputs, derived, rules, precedents}, source }`, where `source` is `# name` followed by one `ID. text` paragraph per rule and each rule's `source` equals its line exactly.

Every decision, citation and promise check comes from the project's canonical promise checker, `../src/audit.mjs`, through `src/engine.js`. That covers `then.set` / `then.derive` derived facts, overrides, drafts and conflicts exactly as the public checker sees them. `src/kernel.js` only parses source text, checks structure and sizes the input space. Outcomes are `decision`, `conflict`, `undecided` or `missing-input`, each with the winning clauses as `{id, source}`.

## CLI

```
node bin/interchange.js <command>
```

| Command | Purpose | Exit codes |
|---|---|---|
| `matrix file.csv --name N [--out F] [--strict] [--starter DIR]` | Import a two-axis CSV matrix, optionally as a starter | 0 ok, 1 errors (or gaps with `--strict`) |
| `png [--json]` | Show the 25 PNG 1.0 decisions | 0 |
| `scaffold DIR --name N --axis a=x,y [--axis ...] [--default D]` | Generate a runnable starter with tests | 0, 1 on refusal |
| `preflight --candidate REV [--base REV] [--repo DIR] [--policy PATH] [--attest k=v] [--timestamp] [--out F] [--max N]` | Read-only preflight receipt | 0 pass, 1 fail, 3 incomplete |
| `review --base REV --candidate REV [--max N]` | Compare two pinned revisions | 0 pass, 1 fail, 3 unavailable |
| `verify receipt.json` | Recompute the receipt digest | 0 match, 1 mismatch |

Exit 2 is a usage error. `REV` is a local Git revision or a public `https://github.com/OWNER/REPO/commit/SHA` or `.../tree/REF` URL.

## CSV matrix format

```
color_type\bit_depth,1,2,4,8,16,source
0,allowed,allowed,allowed,allowed,allowed,"0 1,2,4,8,16 Each pixel is a grayscale sample."
```

- Cell A1 is `rowAxis\colAxis`. Remaining header cells are column values. An optional last header cell `source` holds the exact source text for each row.
- Each cell is a decision (`[A-Za-z0-9_.-]+`) and becomes a rule `M<row>x<col>` with `when` set to both axis values. Source text is used verbatim and must be one line.
- An empty cell is a coverage gap: no rule, one `uncovered_cell` warning, and it is listed in `coverage.uncovered`. Errors (`ok: false`, no document): bad header, duplicate or blank axis values, ragged rows, bad decision text, missing or multi-line source, invalid CSV.

## PNG 1.0 demonstration

`fixtures/png-1.0-ihdr.csv` encodes the 5 color types x 5 bit depths as 25 decisions (15 allowed, 10 rejected). Standard: PNG 1.0, RFC 2083 section 4.1.1, <https://www.rfc-editor.org/rfc/rfc2083#section-4.1.1> (same text as the W3C Recommendation, <https://www.w3.org/TR/REC-png-961001>). Row source text is the standard's table row with whitespace collapsed. `test/png.test.js` checks all 25 against an oracle written from the standard's prose (color type as a sum of palette 1, color 2, alpha 4; palette needs depth <= 8; color or alpha needs depth >= 8), not from the table.

## Starters

`scaffold` (or `matrix --starter`, or `scaffoldPolicy({dir, document})`) writes `policy.json`, `policy.test.js`, and a local bundle: a byte-for-byte copy of `src/audit.mjs` plus `engine.js` (its one audit import repointed to `./audit.mjs`) and `kernel.js`. The starter needs nothing else and runs with `npm test`. Its tests fail on any undecided or conflicting combination, naming the facts, so a CSV gap is never a silent pass. Above the expansion limit the coverage test shows as skipped with the combination count; the precedent test still runs.

## Expansion limit

The input space size is computed from the declared value lists before anything is built (`domainSize`). Above `maxCombinations` (default 20000, `--max N`), review reports an `expansion_skipped` warning and `decisionChanges: null`, preflight lists `coverage` under `unavailable`, and `enumerateFacts` throws `RangeError`. Saved promises are checked in every case. A 20-field yes/no table (1,048,576 combinations) is in the tests.

## Preflight receipt

`preflight()` never writes, stages, commits or changes Git settings. Local Git uses only `rev-parse`, `show`, `ls-tree` and `cat-file` with `GIT_OPTIONAL_LOCKS=0`. GitHub uses unauthenticated GETs. Files are read at the resolved commit SHA, not the moving ref.

The receipt (`interchange.preflight-receipt/1`) has separate sections:

- `observed`: facts this tool read (commit, tree, policy SHA-256, document errors including audit rejections, rule count, failing precedents with citations, decision coverage, review summary).
- `attestations`: entrant `key=value` claims, always `verified: false`.
- `unavailable`: data it could not read (network failure, rate limit, unknown revision) plus items it never reads (`ci_status`, `commit_signature`).

`verdict` is `fail` when an observed check fails, `incomplete` when needed data is unavailable, else `pass`. `digest` is SHA-256 over canonical JSON of the rest. It detects edits and is not a signature. No timestamp is included unless `--timestamp`, so receipts are reproducible.

## PR review

`reviewRevisions()` reads the policy at both pinned commits. `reviewDocuments()` checks every baseline precedent against the candidate's rules with the canonical audit, including precedents the candidate removed or edited. The baseline `expected` value wins. Each promise reports status, decision and winning citations under both baseline and candidate. Findings: `baseline_expectation_unmet` (error, with citations), `baseline_precedent_edited` (error), `baseline_precedent_removed` (warning), `candidate_precedent_unmet` (error), `expansion_skipped` / `inputs_changed` (warning). Within the limit the result lists every input combination whose decision changed, with citations before and after.

## API

Exported from `src/index.js`: `importMatrix`, `parseCsv`, `scaffoldPolicy`, `pngDocument`, `PNG_STANDARD_URL`, `localGitSource`, `githubSource`, `parseGitHubUrl`, `openRevision`, `reviewDocuments`, `reviewRevisions`, `preflight`, `verifyReceipt`, `canonicalJson`, `parseAttestations`, `starterBundle`, the engine (`prepare`, `validate`, `coverage`, `AuditInputError`) and the kernel (`domainSize`, `enumerateFacts`, `validateDocument`, `parseSource`, `renderSource`, `DEFAULT_MAX_COMBINATIONS`). Revision sources are `{resolve(), readFile(path)}` objects; pass your own via `sources` or `exec`/`fetchImpl` for tests.

## Limits

`src/engine.js` imports `../src/audit.mjs`, so this directory runs inside this build; generated starters carry their own copy. GitHub `tree/REF` URLs treat everything after `/tree/` as the ref. The local-Git tests use a fake `git` runner because the workspace repository has no commits. A real commit read is not exercised.
