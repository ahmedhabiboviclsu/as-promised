# Disruption-reimbursement desk

Pure library, CLI, MCP handlers and a browser panel for reimbursing meals and lodging after a delay or cancellation. No dependencies. Only `cli.mjs` and `bin/` use Node built-ins; `src/` and `data/` run in the browser unchanged.

## Rules

- Receipt: `disruption` (`delay`, `cancelled`, `on_time`), `expenseType` (`meals`, `lodging`), `claimedCents`, `voucherCents` (integers 0..1000000). Exact keys only.
- Schedule: `version` (1-32 chars of letters, digits, `.`, `_`, `-`) and `terms.{meals,lodging}.{rateBps 0..10000, capCents 0..1000000}`. Exact keys only.
- Eligible on `delay` and `cancelled` only. Payable = claim x rate, rounded half-cent up, then capped, then minus vouchers, never below zero.
- `WL-2026.1`: meals 100% up to 7500, lodging 80% up to 18000. `WL-2026.2`: meal cap 5000.

Ledger clauses (each line has `deltaCents`, `runningCents`, `text`, `source`, `sourceLabel`; the deltas sum to the payable amount):
W1 eligibility, W2 rate, W3 claimed, W4 rate applied (rounded down), W5 half-cent round up, W6 cap, W7 vouchers, W8 payable.

## Contracts

`src/index.mjs` (browser-safe):

| Export | Behavior |
| --- | --- |
| `quote(receipt, schedule)` | `{ schedule:{version,fingerprint}, receipt, eligible, payableCents, ledger[8], balance:{sumCents,payableCents,balanced} }` |
| `compareReceipt(receipt, base, proposed)` | `{ receipt, base/proposed:{version,eligible,payableCents}, deltaCents, eligibilityChanged, amountChanged, explanationChanged, kind, divergesAt, changedClauses, clauseChanges, ledgers }`. `kind` is `eligibility`, `amount`, `explanation` or `none`. `divergesAt` is the first clause whose running total differs. A changed clause is one whose delta or text differs. |
| `compareSchedules(base, proposed)` | `{ base, proposed (version+fingerprint), identical, termChanges[{path,from,to,clauses}] }`. Throws `SAME_VERSION_CHANGED` when one version label has different terms. |
| `compareOne(receipt, base, proposed)` | `{ kind:'receipt', ...compareSchedules, result }` |
| `comparePortfolio(base, proposed, receipts = portfolio())` | `{ kind:'portfolio', ...compareSchedules, summary, changes[] }`; `summary` has `amountChanged`, `eligibilityChanged`, `explanationOnly`, `unchanged`, `increases`, `decreases`, `totalDeltaCents`, `clauseCounts` |
| `portfolio()`, `PORTFOLIO` | The 180 receipts: 3 disruptions x 2 types x claimed `0,1,4999,5000,5001,7500,7501,10000,18000,22501` x vouchers `0,2500,7500` |
| `validateReceipt`, `validateSchedule`, `scheduleFingerprint`, `diffSchedules`, `checkVersions` | Validation returns a plain copy or throws `ExpenseError` |
| `buildReview`, `reviewLink`, `reviewFragment`, `reviewFile`, `openReview` | One-review share. `openReview` accepts a link, `review=` text, a `#/expenses?review=` fragment, a URL, or review-file text. It checks the fingerprint, then replays and compares to the recorded outcome. |
| `BASE_SCHEDULE`, `REVISED_SCHEDULE`, `SAMPLE_RECEIPT`, `bundledSchedule(v)` | Public data (`data/schedules.mjs`; `examples/*.json` mirror it) |

Error codes (`ExpenseError.code`): `INVALID_RECEIPT`, `INVALID_SCHEDULE`, `SAME_VERSION_CHANGED`, `BAD_REVIEW`, `TAMPERED`, `REPLAY_MISMATCH`, `INPUT_TOO_LARGE`, `UNKNOWN_SCHEDULE`, `USAGE`, `BAD_INPUT` (CLI only).

Review link format: `exp1.<base64url canonical JSON>.<sha256 hex>`. Review file: `{ "format": "expense-review-file/1", "fingerprint", "review" }`.

> The public contract (four-line cited quotes, compare, portfolio, public CLI and MCP tools) is in [public-contract.md](public-contract.md). The sections below describe the native routes: `quote`/`compare*` in `src/index.mjs`, CLI `native-quote` and `native-compare-expenses`, MCP `native_quote_reimbursement` and `native_compare_reimbursements`.

### CLI (in-process, `cli.mjs`)

```
native-quote <receipt.json> [schedule.json] [--json]
native-compare-expenses [<base.json> <proposed.json> [<receipt.json>]] [--json]
```

`run(argv, io?)` takes `argv[0]` as the command and returns the exit code (no `process.exit`, no child process). `io` may override `stdout`, `stderr`, `readFile`. `bin/quote.mjs` and `bin/compare-expenses.mjs` are two-line wrappers; `package.json` exposes them as `quote` and `compare-expenses`. Exit 0 done (a change is a finding), 1 invalid input, unreadable file or same-version change, 2 usage. Files over 256 KB are refused.

### MCP handlers (`mcp.mjs`)

`TOOLS` is `[{ name, description, inputSchema, annotations:{readOnlyHint:true}, handler }]` for:

- `native_quote_reimbursement { receipt, schedule? }`
- `native_compare_reimbursements { base?, proposed?, receipt? }` (portfolio when no receipt)

Schedules are objects or the bundled version string. `nativeQuoteReimbursement(args)` and `nativeCompareReimbursements(args)` return data or throw `ExpenseError`; `callTool(name, args)` returns `{ content, structuredContent, isError }` and turns expected errors into `{ error:{code,message,detail} }`. Nothing is written or fetched.

### Browser panel

`web/public/js/features/expense-panel.mjs` exports `render(main, opts?)` (`opts`: `coreBase`, `location`, `clipboard`, `fresh`) and resolves `{ ok }`. Helpers: `expense-engine.mjs` (loads the library and prices drafts, `createPricer`), `expense-forms.mjs` (editors), `expense-views.mjs` (tables and sections), `expense-public-link.mjs` (public links), `expense-panel.css`.

- The page shows the public four-line ledger of `src/public-ledger.mjs` (W1-W3, W4/W5, W6/W7, W8, each with its cited policy text) for the base and the proposed schedule, and the public portfolio (`total`, `amountOnly`, `eligibilityChanges`, `changes`). The native eight-clause ledger and its portfolio facts sit in a separate section, "Native diagnostics", which says that its W1-W8 are not the public ones. Native table test ids (`ledger-base`, `ledger-proposed`, `pf-explanation`, `pf-unchanged`) are kept; the public ones are `public-ledger-base`, `public-ledger-proposed`, `pf-amount`, `pf-eligibility`, `pf-unchanged-payout`.
- A receipt edit prices one receipt and writes the table cells that differ. The schedule facts and the 180-receipt portfolio are rebuilt only when the validated schedules change, so focus, typed text and an opened receipts list are not disturbed.
- Links: `#/expenses?review=<exp1 link>` (unchanged) and the public link `#loom-case/v1/expense/<percent-encoded payload>/<digest>`. The shell opens any expense link on the desk (`/expenses`), wherever it was pasted, and never on the generic case viewer. The payload is compact `{baseline, schedule, expense}`; `baseline` is the SHA-256 of a released schedule's compact JSON in the public key order (`version`, `terms`, `meals` then `lodging`, `rateBps` then `capCents`; the released WL-2026.1 hashes to `0febeee5042968b1a5fcd0a380295aea686d79e8b1df1b59d369996c49310e72`). `schedule` is the proposed schedule: a new link writes it with `capCents` before `rateBps` for meals and lodging, and a verified link may carry either order. The digest is the SHA-256 of compact `["v1","expense",<payload text>,<public four-line compare>]`. Opening recomputes the comparison and the digest and refuses any difference before any amount is drawn. The desk keeps the incoming link text and digest until an edit; each real edit issues a new public link from the edited state, and an edit that cannot be issued (invalid, or a base that is not a released schedule) withdraws the link. A `#loom-case/v1/<package>` link is handed to `replay-compat.mjs`.

The app loads the expense panel at `#/expenses`. The local server serves its pricing modules under `/core/expenses/src/` and its schedules under `/core/expenses/data/`. The Kiro Power exposes the public `quote_reimbursement` and `compare_reimbursements` tools. The release package includes this module and runs its tests in the `expenses` suite. [Open the expense desk](https://ahmedhabiboviclsu.github.io/as-promised/#/expenses) · [Public CLI and MCP contracts](public-contract.md)

## Tests

```
node --test expenses/test/*.test.mjs
```

`core.test.mjs` (rules, ledger, portfolio 24/0, same-version rejection, tamper, replay, file fallback, browser-compat check), `cli-mcp.test.mjs` (in-process CLI and handlers), `panel.browser.test.mjs` (real Chromium-family browser over a private harness with the production CSP; skipped with a reason when none is installed). Temp directories are removed in `after`. `public-link.test.mjs` (public link digests and the pricer, in Node), `panel-public.browser.test.mjs` (the real `web/server.mjs` shell at `/expenses`: public lines against the library, native section separate, public link make/verify/reopen/refuse, receipt edits leave the portfolio and focus alone). `panel-harness.mjs` is a helper, not a test. Run each browser file on its own: `node --test expenses/test/panel-public.browser.test.mjs`.

Benchmark (needs `LOOM_BROWSER`): `node expenses/bench/panel-edit-bench.mjs [--pairs 15] [--old <dir of an earlier panel copy>]` prints first-load and five-edit medians for the real shell and the harness.

## Limitations

- The fingerprint is a plain SHA-256, not a signature. It catches edits; anyone can create a new self-consistent review.
- Eligibility is fixed by disruption (delay, cancellation). A schedule cannot change it, so eligibility changes between schedules are always zero for this schema.
- Currency is not modelled; amounts are cents, shown with `$`.
- The panel keeps drafts in memory only (lost on reload), and links carry one receipt, not the portfolio.
- Browser tests use the automation Chromium executable named by `LOOM_BROWSER`.
