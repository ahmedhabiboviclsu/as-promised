# Expense reimbursement API

Everything here is under `expenses/`. Public = the four-line, source-cited view. Native = the extended eight-clause diagnostic ledger. Amounts are integer cents; `currency` is `USD`.

## Browser-safe exports (`src/index.mjs`, no Node built-ins)

| Export | Signature and result |
| --- | --- |
| `quoteReimbursement(schedule, expense)` | `{ version, currency:'USD', expense, eligibility:'eligible'\|'ineligible', payableCents, lines[4] }` |
| `compareReimbursements(before, after, expense)` | `{ before: <full quote>, after: <full quote>, deltaCents, amountChanged, eligibilityChanged, amountOnly, changedClauses }` |
| `compareReimbursementPortfolio(before, after)` | `{ scope:'Declared receipt examples', total:180, amountOnly, eligibilityChanges, changes:[{ expense, beforeCents, afterCents, deltaCents }] }` |
| `publicQuote({ expense, schedule? })` | Adapter over `quoteReimbursement`. |
| `publicCompare({ before?, after?, expense? })` | Adapter: `compareReimbursements` with `expense`, otherwise the portfolio. |
| `publicClauseText(id, terms)`, `PUBLIC_CLAUSE_IDS`, `PUBLIC_LINE_LABELS`, `PUBLIC_CURRENCY`, `PORTFOLIO_SCOPE`, `resolveSchedule` | Helpers and constants. |

`expense` is `{ disruption:'delay'|'cancelled'|'on_time', expenseType:'meals'|'lodging', claimedCents, voucherCents }` (integers 0..1000000, exact keys). `schedule` is `{ version, terms:{ meals:{rateBps,capCents}, lodging:{rateBps,capCents} } }`. Adapters also accept the bundled version strings `"WL-2026.1"` / `"WL-2026.2"`. Defaults: schedule and `before` = WL-2026.1, `after` = WL-2026.2. Adapter aliases: `receipt` = `expense`, `base` = `before`, `proposed` = `after` (giving both an alias and its name is `USAGE`). Unknown keys are `USAGE`.

Direct imports for a bundler or browser: `expenses/src/public-ledger.mjs`, `expenses/src/public.mjs` (also needs `src/schedule.mjs`, `portfolio.mjs`, `errors.mjs`, `hash.mjs`, `data/schedules.mjs`).

## Lines

Each quote has four lines `{ id, label, source, beforeCents, afterCents, deltaCents }`; each line starts at the previous line's `afterCents`, so the deltas sum to `payableCents`.

| Position | Label | `id` | `afterCents` |
| --- | --- | --- | --- |
| 1 | Eligible amount | W1 delay, W2 cancelled, W3 on_time | claim if delay or cancelled, else 0 |
| 2 | Coverage adjustment | W4 meals, W5 lodging | claim x rateBps / 10000, half cent rounded up |
| 3 | Expense cap | W6 meals, W7 lodging | min(previous, capCents) |
| 4 | Voucher deduction | W8 | max(0, previous - voucherCents) |

Exact `source` text (`<pct>` is `rateBps / 100` with trailing zeros dropped, e.g. 100, 80, 87.5, 33.33; `<cap>` is USD with thousands commas, e.g. `$75.00`):

- W1 `A carrier delay qualifies the expense for review.`
- W2 `A carrier cancellation qualifies the expense for review.`
- W3 `An on-time journey receives no disruption reimbursement.`
- W4 `Cover <pct>% of eligible meals expenses. Round half cents up to a whole cent.`
- W5 `Cover <pct>% of eligible lodging expenses. Round half cents up to a whole cent.`
- W6 `Cap the meals reimbursement at <cap> per receipt.`
- W7 `Cap the lodging reimbursement at <cap> per receipt.`
- W8 `Subtract previously issued vouchers after the cap, down to a minimum payout of $0.00.`

## Compare semantics

- `changedClauses`: IDs of the compared expense's four lines whose `source` text differs between the two schedules, even when no amount changes (for example a lower cap absorbed by a voucher still lists `W6`).
- `amountOnly` = `amountChanged && !eligibilityChanged`. Eligibility depends only on the disruption, so `eligibilityChanged` is always false for this schema.
- Two schedules with the same `version` but different terms throw `SAME_VERSION_CHANGED` (single expense and portfolio), regardless of whether the sample payout changes. Identical content with the same version is allowed.
- Portfolio `amountOnly` counts expenses whose payout changed with eligibility unchanged; `eligibilityChanges` counts eligibility flips; `changes` lists expenses whose payout changed. Bundled WL-2026.1 -> WL-2026.2: `total 180, amountOnly 24, eligibilityChanges 0`.
- Schedules are re-validated on every call, so a mutated schedule object is always priced from its current content.

## Errors

`ExpenseError` with `code`: `INVALID_RECEIPT`, `INVALID_SCHEDULE`, `SAME_VERSION_CHANGED`, `UNKNOWN_SCHEDULE`, `USAGE`, `INPUT_TOO_LARGE`, `BAD_INPUT` (CLI files only).

## CLI (`cli.mjs`, `run(argv, io?)` returns the exit code)

| Command | Output |
| --- | --- |
| `quote <expense.json> [schedule.json]` | public quote JSON (default schedule WL-2026.1) |
| `compare-expenses` | public portfolio JSON, WL-2026.1 vs WL-2026.2 |
| `compare-expenses <before.json> <after.json> [<expense.json>]` | public compare JSON with an expense, otherwise portfolio JSON |
| `native-quote <receipt.json> [schedule.json] [--json]` | native W1-W8 ledger, text or JSON |
| `native-compare-expenses [<base.json> <proposed.json> [<receipt.json>]] [--json]` | native comparison, text or JSON |

Public commands always print JSON (`--json` is accepted and has no effect). Exit 0 done, 1 invalid input/unreadable file/same-version change, 2 usage. Wrappers: `bin/quote.mjs`, `bin/compare-expenses.mjs`, `bin/native-quote.mjs`, `bin/native-compare-expenses.mjs`.

## MCP (`mcp.mjs`)

`TOOLS` (read-only, each with `handler`) and `callTool(name, args)` -> `{ content, structuredContent, isError }`; expected errors return `{ error:{ code, message, detail? } }` with `isError: true`.

| Tool | Arguments | Result |
| --- | --- | --- |
| `quote_reimbursement` | `{ expense, schedule? }` | public quote |
| `compare_reimbursements` | `{ before?, after?, expense? }` | public compare, or portfolio without `expense` |
| `native_quote_reimbursement` | `{ receipt, schedule? }` | native quote (`schedule`, `receipt`, `eligible`, `payableCents`, `ledger[8]`, `balance`) |
| `native_compare_reimbursements` | `{ base?, proposed?, receipt? }` | native comparison (`kind`, `summary`, `changes`, clause counts, ledgers) |

Direct handlers: `quoteReimbursement(args)` and `compareReimbursements(args)` (public, same as `publicQuote`/`publicCompare`), `nativeQuoteReimbursement(args)`, `nativeCompareReimbursements(args)`.

## Native routes

`quote`, `compareReceipt`, `compareOne`, `comparePortfolio`, `compareSchedules` and the review-link functions in `src/index.mjs` are unchanged. The browser panel shows the public four-line ledger first and keeps these native routes in its separate "Native diagnostics" section. Their W1-W8 IDs mean different things from the public W1-W8 IDs; do not mix the two.

## Application entry points

Open `#/expenses` for the reimbursement desk. The local server serves the browser modules under `/core/expenses/`. The root CLI accepts `as-promised quote` and `as-promised compare-expenses` with the arguments listed above. In the Kiro Power, use `quote_reimbursement` for a single claim and `compare_reimbursements` to compare the schedules.
