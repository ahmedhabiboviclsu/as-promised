# Public rate authoring

A rates CSV (or an edited workspace) becomes two generic `loom-typed-1` policies (current and proposed) with a dated lookup
table, a review profile of named cases and sample facts, an offline calculator and a review receipt. It uses only the public
dialect: `typed/public-runtime.mjs` evaluates, `typed/public-review.mjs` reviews and seals. Local, offline, no dependencies.

| File | Role |
| --- | --- |
| `public-author-core.mjs` | `AuthorError`, `LIMITS`, exact signed amounts, RFC 4180 CSV reader and writer (browser-safe) |
| `public-author-rates.mjs` | `readRates`, `formatRatesCsv`, `buildWorkspace` (browser-safe) |
| `public-author-templates.mjs` | `ratesTemplate(name)`: `conservation` (the browser default), `museum`, `minimal`, `fulfillment` (the `typed-template` default; its CSV lines end in CRLF) |
| `public-author.mjs` | the facade: `analyzeRatesCsv`, `authorRates`, `authorWorkspace`, `authorInput`, `sealWorkspace`, `checkWorkspaceReceipt`, `detectRatesFormat`, `draftFromRates` (browser-safe) |
| `public-author-bundle.mjs`, `public-author-browser.mjs` | the standalone browser bundle and its entry (browser-safe) |
| `public-author-page.mjs` | `buildCalculatorHtml` (browser-safe) |
| `public-author-node.mjs`, `public-author-cli.mjs` | file access, all-or-nothing project creation, the three command handlers (Node) |
| `../bin/public-typed-author.mjs` | re-exports `handlers`; `bin/public-entry.mjs` registers `typed-template`, `typed-author`, `typed-init` to it |

## The CSV

    type,name,category,from,through,current,proposed,date,expected,currency,categoryField,dateField,source

| `type` | columns it uses | meaning |
| --- | --- | --- |
| `policy` (exactly one) | `name` (title), `currency` (default USD), `categoryField` (default `category`), `dateField` (default `date`), `source` | the names of the two inputs; `source` cites the schedule as a whole |
| `rate` | `name` (the stable row id, verbatim; blank becomes `rate-N`), `category`, `from`, `through`, `current`, `proposed`, `source` |
| `protected` | `name`, `category`, `date`, `expected`, `source` | an earlier promise: the rate must stay `expected` before and after. It is a protected `precedent` of both policies and a named profile case |
| `expected` | `name`, `category`, `date`, `expected`, `source` | a case whose rate is meant to change; `expected` is the proposed amount (a named profile case) |

Columns may come in any order and are matched case-insensitively; unknown columns are a warning. A row type `#...` is a comment.
Amounts are signed and exact: `6`, `6.00`, `$7.25`, `-1.50`, `+2`, `1,234.50`; more decimals than the currency has are refused
unless they are zeros. Categories are matched as NFC text. A file saved as UTF-16 with a byte order mark (a PowerShell redirect) is read.

Every problem is an issue `{ severity, code, line?, column?, message, ... }`: `BAD_DATE`, `BAD_AMOUNT`, `BAD_WINDOW`, `NO_RATE`,
`MISSING_SOURCE`, `MISSING_CATEGORY`, `OVERLAP` and `GAP` (per category, with the dates, both lines and the sides `current`/`proposed`),
`UNKNOWN_CATEGORY`, `DUPLICATE_CASE_NAME`, `DUPLICATE_CASE_FACTS`, `MISSING_POLICY`, `DUPLICATE_POLICY`, `BAD_FIELD_NAME`, `BAD_CURRENCY`,
`NO_CASES`, `EXTRA_CELLS`, `CSV_MALFORMED`, `TOO_LARGE`, `TOO_MANY_ROWS`, `CELL_TOO_LONG`; warnings `UNKNOWN_COLUMN`, `IGNORED_VALUE`, `NEW_RATE`.
A gap is an error because the public runtime refuses a table with an interior gap. Dates before the first row or after the last open row
are simply "no rate applies" when asked. `bounds` reports the CSV bytes and the byte size of each policy and the profile against `LIMITS`
(CSV 1,500,000 bytes, 5,000 rows, 1,000 cases, 2,000 characters per cell; a policy 1,000,000 bytes and a profile 2,000,000, the review engine's own).

A proposal that breaks a protected case, or an `expected` amount that is not the proposed one, is **not** an authoring error. The
policies are still built and the review (and the receipt) records the failure (`PROMISE_BROKEN`, `EXPECTATION_FAILED`).

## What is built

`authorRates(text)` and `authorWorkspace(obj)` return exactly `{ title, before, after, profile, facts }`.
`before` and `after` have `inputs { <categoryField>: enum of every category, <dateField>: date }`, one cited step `rate`
(`lookup` on table `rates` by category and date), `outputs { rate }`, `tables.rates` (money rows with `key`, `from`, `through`, `value`, `source`) and the
protected cases as `precedents`. `profile` is `{ mode: 'examples', cases: [{ id, facts, expected: { rate } }] }`. `facts` are the first
`expected` case. A workspace may also carry an optional `description` (text of up to 10,000 characters, kept after the title and never part of a review or a receipt); an unknown member or a `description` that is not text is `BAD_WORKSPACE`. `workspace.json` is that object; edit any of it and `typed-author workspace.json` checks it again (both policies compile,
the review runs, the facts fit). A review that fails is still returned; only an unusable workspace is `BAD_WORKSPACE`.

Portable shape of what is built (what a conforming reader can rely on):
- each table has `version`: `current` (before) or `proposed` (after); rows are `{ id, key, from?, through?, value, source }` with `id` the rate's name
- the output `rate` maps to the step `AppliedRate`, a `lookup` on the table by `key: { ref: categoryField }` and `on: { ref: dateField }`
- each precedent and profile case is exactly `{ id, facts, expected: { rate }, deciding: { rate: 'AppliedRate' } }`; the baseline keeps the protected cases, the proposal keeps them and adds the expected cases
- `source` text is kept byte for byte. A duplicate row name is `DUPLICATE_RATE_NAME`.

The three historic currency files (JPY 0 decimals, KWD 3, EUR 2) are in `typed/fixtures/rates` with their workspace and receipt. `typed/test/cold-reader.mjs` reads a workspace on its own.

Conservation charges sample: `category=press`, `serviceDate=2026-09-16` is `$6.00` before and `$7.25` after, with six named cases (five protected, one expected).

## Commands (root: `as-promised <verb> ...`)

    typed-template [name] [--list] [--out FILE]        stdout is the CSV (no name: fulfillment); --list is JSON { default, templates }
    typed-author <rates.csv|workspace.json|-> [--out FILE]   stdout is the JSON above
    typed-init <rates.csv|workspace.json|-> <DIR>       creates DIR with index.html, workspace.json, review.receipt.json and, for a CSV, rates.csv
    typed-init <DIR>                                    the same, from the conservation sample

`typed-init` prints `{ dir, open, passed, cases, fingerprint, verified{ok,file,sha256,digest}, input, title, files[{name,bytes,sha256}], review{passed,total,changed,unchanged,failures}, receipt{format,fingerprint,evidenceDigest}, facts, warnings }`. The first five members are the ones consumers have always read: `dir` as given, `open` the absolute path of `index.html`, `passed` and `cases` of the review, `fingerprint` of the receipt, and `verified` the receipt file that was replayed against the workspace (its name, the SHA-256 of its bytes and its evidence digest); the others are additive.
`rates.csv` is the input byte for byte. A failing review (`passed: false`) is a finding in that summary and in the receipt; the exit code is still 0.

Exit codes: 0 done; 2 bad usage, unusable input, or a target that exists; 1 the review fails (`REVIEW_FAILED`, with the failed cases on stderr; the workspace or project is still written, so the failure can be seen) or an unexpected failure. Errors are `{ ok: false, error: { code, message, details } }` on stderr
(`usage`, `RATES_INVALID` with `details.issues` and `details.bounds`, `BAD_WORKSPACE`, `TOO_LARGE`, `BAD_ENCODING`, `FILE_NOT_FOUND`, `FILE_EXISTS`, `DIR_EXISTS`, `WRITE_FAILED`, `UNKNOWN_TEMPLATE`).
No option overwrites a file or a directory. `typed-init` writes into a hidden sibling directory and renames it into place as its last step; a failure removes that
directory and any parent directory it created. The old native shape (`typed-author --form f`) is a usage error; the native commands are `native typed-template ...` and `typed-workflows template ...`.

`review.receipt.json` is a `loom-typed-receipt-1`: `typed-replay review.receipt.json`, `runReviewCli(['replay', file])` of `typed/public-review-commands.mjs` or `replayTypedReceipt(receipt)` verify it.

## The calculator (index.html)

One file, opened from `file://`, with a CSP that allows no network. It carries the policies, profile, receipt and the browser bundle. It shows the rate before and after for any
category and date (or any input the policies declare) with the cited row, the named cases and the review verdict, and verifies the receipt by replaying the review in the page.
It loads another rates CSV or workspace JSON by file picking or pasting, re-authors, re-reviews and re-seals in the page, and downloads `workspace.json` and `review.receipt.json`.
A bad file is explained with its issue lines and the loaded policy stays.

The bundle (`collectBundle(readText)` + `bundleSource(collected)`) is one classic script that defines `LoomPublicTyped.ready`, a promise of the entry's exports
(`compilePublicTyped` with every public expression, the review and receipt functions, the authoring). `readText` is a file read in Node or `fetch` of the served
`/api/public-calculation/m/typed/<file>.mjs` in a page. Dynamic and side-effect imports are refused.

## For the browser author control

    import * as author from '.../typed/public-author.mjs';
    if (author.detectRatesFormat(text) === 'original') {
      const d = author.draftFromRates(text);        // { policy, base, title, profile, facts, report, analysis, fingerprint, baseFingerprint }; throws AuthorError RATES_INVALID with e.detail.issues
      ctx.setDraft({ policy: d.policy, base: d.base });
    } else { /* 'native': forms.authorPolicy(form, { csv }) as before */ }

`typed/public-author.mjs` passes the calculator's module allow-list, so it is served at `/api/public-calculation/m/typed/public-author.mjs`.
`public-calculation/forms.mjs` is unchanged: its `output,from,to,amount,percent,source` CSV (for example $3.25 in July, $5.75 in August) still works and is told apart by `detectRatesFormat`.

## Limits

- One output (`rate`) and one money table per policy; amounts are minor units of one currency. Percentages, tiers and several outputs are not part of this CSV (edit the policy JSON for those).
- The review profile is `examples` mode (a named case per row); the date input is open, so no exhaustive review.
- The in-page form supports enum, date, integer, money (minor units), quantity and boolean inputs; list inputs are shown as unsupported.
- The receipt and fingerprints are unkeyed SHA-256: they detect editing and accident, they do not identify a person.
