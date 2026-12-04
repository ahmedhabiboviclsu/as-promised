# Public typed examples

Seven independent business examples in the public `loom-typed-1` dialect, evaluated by `typed/public-runtime.mjs`
and reviewed by `typed/public-review.mjs`. Node 22+, no dependencies, offline.

    node --test "typed/examples-public/test/*.test.mjs"
    node typed/bench-examples.mjs [iterations]        # timing over every named case, plus one review per example
    node typed/bench-examples.mjs --write-reviews     # regenerate calculation-policies/*.review.json
    node typed/bench-examples.mjs --check-reviews     # exit 1 when a review file is stale

## Files

| Path | Content |
| --- | --- |
| `calculation-policies/library-lending.json` | Library baseline (required) |
| `calculation-policies/invoice-payment.json` | Invoice baseline (required) |
| `calculation-policies/travel-reimbursement.json` | Travel baseline (required; also the rounding baseline) |
| `calculation-policies/filing-deadlines.json`, `electricity-billing.json`, `freight-charges.json` | Optional baselines |
| `calculation-policies/<baseline>.review.json` | Generated review document for each baseline above |
| `typed/examples-public/definitions.mjs` | Patches, sample facts, profiles, the independent reimbursement reference |
| `typed/examples-public/index.mjs` | Public entry points (below) |
| `typed/bench-examples.mjs` | Benchmark and review-file writer |
| `calculation-policies/test/` | Interchange tests: an independent strict reader of the published documents, oracles, both dialects (`node --test calculation-policies/test/interchange.test.mjs`) |

## Policy shape (public dialect)

`{ format: "loom-typed-1", name, primaryGoal, inputs, steps: [{ id, source, expr }], outputs: { outputName: stepId }, calendars?, precedents }`

- Raw values: money and quantities are integers (cents; quantity in 1/`scale` units, `scale` is a denominator such as 1000), dates are `YYYY-MM-DD`.
- A date input may declare a finite range with `min` and `max` (inclusive, both real dates). Library (`due` 1 date, `returned` 4 dates) and calendar (`filed` 4 dates) declare one, so each has 2 x 1 x 4 and 2 x 4 = 8 assignments. A range is enforced like an integer bound.
- Money literal `{ money: 150, currency: "USD" }` (no `op`). Positional `args` for `if` (`[cond, then, else]`), `daysBetween`, `addWorkingDays` and `rateBps` (`[amount, bps]`; the document carries only `op` and `args`, rounding is half up).
- Predicates use ordinary equality: `eq` in `choose` and `if`, `where: { field, equals }` in aggregates. The documents contain no `ne`.
- `tierPrice` and `convertQuantity` take a singular `arg`. `tierPrice` carries `basis: { dimension, unit, scale }` and every tier states `upTo`, the last as `null`. `convertQuantity` has `from` and `to` as `{ dimension, unit, scale }` (freight: both `mass`).
- `choose`: `{ op: "choose", branches: [{ when, clause: "<stepId>" }], fallback: "<stepId>" }`. The first true branch wins. `deciding` names the winning leaf step.
- `convertQuantity` uses unit objects: `from: { unit, scale }`, `to: { unit, scale, dimension }`.
- List items map each field name to its type: `items: { category: {type:"enum",...}, amount: {type:"money",...} }`. Invoice: input `amount`, outputs `payableCents`, `serviceCount`, `hasHardware`. Calendar: output `dueOn`. Aggregates use `where: { field, equals }`.
- Each calendar resource has `version`, `source`, ISO `weekend` (`[6, 7]` = Saturday, Sunday) and `holidays`.
- Precedents: `{ id, facts, expected?: { output: value }, deciding?: { output: stepId } }` and nothing else. Embedding a precedent protects it. `protected` and `note` are not accepted by the independent reader (`calculation-policies/test/strict-reader.mjs`). The review engine still reads a legacy `protected: false` as an opt-out. Patches never touch precedents.
- Travel: `W1`, `W2` and `W3` are the strings `eligible`, `eligible` and `ineligible`. `Gate` chooses among them by `disruption` and is the `eligibility` output (`eligible` or `ineligible`, as in `expenses/public-contract.md`). `Basis` is `if(eq(Gate, "eligible"), claimedCents, 0)`.

## Entry points (`typed/examples-public/index.mjs`)

| Export | Contract |
| --- | --- |
| `PUBLIC_EXAMPLE_NAMES` | `['library','reimbursement','invoice','rounding','calendar','energy','freight']` |
| `SECTIONS` | `['title','description','before','after','broad','profile','facts']` |
| `listPublicExamples()` | `[{ name, title, description, baseline, sections, reviewFile \| null, expect }]`. `expect.after` is `{ total, changed, explanationOnly, passed }`. |
| `loadPublicExample(name)` | `{ name, title, description, before, after, broad?, profile, facts }`. Only `library` has `broad`. |
| `loadPublicExample(name, section)` | One section. `before`/`after`/`broad` are policies. `profile` is exactly `{ mode, cases: [{ id, facts, expected?, deciding? }] }`. `mode` is `'exhaustive'` for library (4 named assertions over 8 assignments) and calendar (3 over 8), and `'examples'` for the others. `facts` is one raw fact object. |
| `evaluatePublicExample(name, facts?, variant='before', options?)` | `compilePublicTyped(variant).evaluate(facts ?? sample facts, options)` -> `{ outputs, deciding, trace }` |
| `reviewPublicExample(name, 'after' \| 'broad', options?)` | `reviewPublicTypedDetailed(before, variant, profile)` -> `{ report, evidenceDigest, coverage, fingerprints }` |
| `buildReviewDocument(name)` / `formatReviewDocument(doc)` | The review file content (see below) and its exact text |
| `loadReviewDocument(name)` | `{ document, before }`. Checks the baseline fingerprint. |
| `reviewDocumentPath(name)`, `baselinePolicyPath(name)` | Absolute paths. `reviewDocumentPath('rounding')` is `null`. |
| `registerPublicExampleWorkflows(register?, options?)` | Registers `example-<name>` (and `example-library-broad`) with the public review workflow registry. Returns the names. Nothing registers at import. |
| `applyPatch(policy, { steps?, calendars? })` | New policy. Only existing steps and calendars can be patched. Each calendar needs a `source`. |

Errors are `TypedError` with code `UNKNOWN_EXAMPLE`, `UNKNOWN_SECTION`, `NO_SUCH_SECTION`, `BAD_PATCH`, `NO_REVIEW_FILE` or `STALE_REVIEW`. Every call returns fresh copies.

Review file (`loom-typed-example-review-1`): `{ format, example, title, description, before: { file, fingerprint }, after, broad?, facts, profile }`. `fingerprint` is `hashJson(before)` from `typed/public-review-hash.mjs`. To replay without this module, run `reviewPublicTyped(<before file>, after, profile)`.

## Examples and the counts their review gives

| Example | Change | Cases | Outcome changed | Explanation only |
| --- | --- | --- | --- | --- |
| library | L2 only: books get two free days | 8 (exhaustive) | 3 (book-day-1/2/3) | 1 (the unnamed on-time book return) |
| library, broad | free days on L2 and L3 | 8 | 6 | 2. Fails with `PROMISE_BROKEN` on `equipment-two-days` |
| reimbursement | meals cap $75.00 -> $50.00 (W6) | 180 | 24 | 66 |
| invoice | service cap $100.00 -> $80.00 (I4) | 3 | 1 (mixed-invoice) | 2 |
| rounding | meals 50% -> 51% with a $1.00 cap | 181 | 1 (delay-meals-50-v0: 25 -> 26) | 90 |
| calendar | north 2026-A -> 2026-B (25 Dec holiday) | 8 (exhaustive) | 2 (north Dec 23 -> Dec 28, Dec 24 -> Dec 29) | 2 (unnamed: north Dec 22 and Dec 25) |
| energy | none (after = before) | 5 | 0 | 0 |
| freight | none (after = before) | 4 | 0 | 0 |

Where the expectations come from:
- library, invoice, calendar, energy and freight: values stated by the owner's brief.
- reimbursement and rounding: `reimbursementReference(facts, terms)` in `definitions.mjs`, a plain-JS formula applied to the schedule terms in `expenses/data/schedules.mjs`. The tests cross-check it against `expenses` `quote()` on all 180 receipts. The receipt grid is checked against `expenses` `portfolio()`.

`definitions.mjs` does not import any evaluator, and a test enforces that.

## Tests

- `test/examples.test.mjs`: registry and sections, public-dialect shape checks, review counts for every example, per-domain values, independence of the reimbursement expectations, review files current and fingerprinted, workflow registration, bench smoke test.
- `test/interop.test.mjs`: the alternate path (`exchange-input.mjs` with default options -> native `analyze.mjs`) must match the public runtime's outputs and deciding steps for all seven examples. There are no `todo` tests. Facts are translated using the declared input types only.
- `calculation-policies/test/interchange.test.mjs` (with `strict-reader.mjs`): an independent strict reader accepts every published document and rejects each documented violation; plain-JS oracles recompute outputs in both dialects; embedded precedents protect without a flag; review files are current; the adapter forms and date ranges the documents need.

## Limitations

- The `rounding` example changes its baseline before review, so it has no review file.
- Electricity assumes the current reading is not below the previous one. A lower reading fails with `BAD_QUANTITY`.
- The date range makes library and calendar finite: a library return before the due date, or a calendar filing outside 22-25 December 2026, fails with `BAD_INPUT`.
- The package test script (`typed/package.json`) only runs `typed/test/`.
