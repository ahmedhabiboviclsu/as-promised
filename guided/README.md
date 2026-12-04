# Guided airline refund decision desk

Pick one of five registered bookings and see its outcome under the original and the repaired policy, a broad against a scoped exception, the fix-and-preserve cases, the corrected supporting sentence, the source, the trace, all eleven live clauses, the nearest one-fact change, a signed link to share the verdict, the protected regression and downloads. An optional chat explains the selected booking. It works offline.

Open the desk from the home page or go directly to `#/guided`. To run the desk locally, start the app with `node bin/as-promised.mjs start` and open that route at the address printed by the server.

## Data and decisions

Real data, nothing duplicated or made up:

| What | Where it comes from |
| --- | --- |
| Bookings (ref, route, facts) | `BOOKINGS` in `catalog/src/released-data.mjs` |
| Repaired (current) policy, its source text, drift check | the workspace resolver on `catalog/` (`createWorkspace({cwd: catalog, env: {}, catalogDir: catalog})`, `selectBook('airline-refunds')`, `requireSourceInSync`, `driftOf`): the same one the public `decide LA-xxx` command uses |
| Original and broad policy, repair and protect cases | sealed books and scenario in `catalog/amendments/airline-refunds.json` (checksums verified, books validated) |
| Decisions and trace | `decide` and `compileBook` from `workspace/src/engine.mjs`. This module compares and formats and never decides. |
| Signed verdict links | the review desk's archive (`web/features/review-api.mjs` and `web/public/js/features/review-workbench/archive.mjs`), the same code a recipient's replay uses |

Registered bookings: LA-204 Chicago to Boston, LA-317 Seattle to Denver, LA-482 Austin to Chicago, LA-516 Denver to Seattle, LA-629 Boston to Austin (all outside the 24-hour window). Outcomes today: full_refund (R6), no_refund (R1), full_refund (R8; travel_credit by R2 under the original policy), points_returned (R4), partial_refund (R9, published label "Partial refund").

Expected outcomes. The repair target's expectation is the catalog scenario's (`full_refund`). Every other booking is expected to keep the outcome it gets under the original policy. The catalog records no approval by a person, and the desk says so. Nothing here edits an expectation.

Changed files are honored on every request. Nothing is cached by size or modification time. The workspace hashes the exact bytes of the book and its Markdown on each lookup; this module hashes the amendment and `released-data.mjs` the same way. A same-size, same-time edit is therefore seen (tested). A book whose Markdown no longer matches its rules is refused with `catalog_source_drift`; a book that fails its checksum with `catalog_checksum_mismatch`.

Active root: `createGuidedHandler({ root })` reads `catalog/` and `workspace/` under `root` (default: this checkout).

### Ordering

Rule ids and trace rows are in plain lexicographic order: R1, R10, R11, R2 … R9. This is the order `as-promised decide` prints (`bin/public-workspace.mjs`), and the desk matches it field for field (tested for every ref). `overriddenBy` lists are sorted the same way. The rule-book order is not used for public output.

### Nearest one-fact change

`decision.counterfactual` is the one-fact change, with every other fact fixed, whose outcome (kind or outcome) differs from the selected decision. Among those, the one with the smallest public index wins. The public index is the Cartesian position the share links use: inputs in declaration order, the last input varying fastest. Each index is unique, so there are no ties to break.

This is a definition, not a distance. A numeric distance between domain values would pick a different alternative for LA-204: the one-step change ticket `partly_used` also changes the outcome (to partial refund), and it would win over disruption to none. The five picks are LA-204 disruption to none (no refund), LA-317 cancelled within 24 hours to true (full refund), LA-482 fare standard to basic (no refund), LA-516 fare award to basic (no refund) and LA-629 disruption cancelled to none (refer to a reviewer).

### Counterfactual map

`decision.counterfactual.changes` maps each changed fact name to its alternative value, for example `{ cancelled_within_24h: true }` for LA-317. It is taken from the computed nearest result (false, 0 and empty values are kept) and is `null` when no single-fact change gives a different outcome. `change` (`{field, from, to}`) stays beside it as a diagnostic. Both are in the desk view and in every `/api/chat` answer, with or without a provider.

### Signed links

`share` is the verdict link of the selected facts: `/review#loom/airline-active/verdict/<index>/<fingerprint>`. The fingerprint is the review receipt sealed from the archived active book, its Markdown and the facts. `decision.counterfactual.share` is the same for the alternative.

Sharing is refused with a reason when the data is synthetic, when the archived review cannot be read, or when the live policy is not the archived one (the link would not replay). A refused share never changes the decision.

### Synthetic fallback

Only when a required real file does not exist at all (`catalog/src/released-data.mjs`, `catalog/rulebooks/airline-refunds.json`, or `workspace/src/{workspace,engine,book}.mjs`) the desk uses `guided/data/airline-refunds.fallback.json` with `integration/runtime/decide.mjs`. Every view then says `data.kind: "synthetic-fallback"`, `data.synthetic: true`, a title ending "(synthetic fallback)" and a visible "Synthetic data" notice. A catalog that exists but is broken is a 503 with the reason, never the fallback. `allowFallback: false` turns "missing" into a 503 too.

## HTTP contract (`guided/handler.mjs`)

`handleNodeRequest(req, res)` returns `true` when it replied and `false` for paths that are not its own (`/api/guided/*`, `/api/chat`). `createGuidedHandler(options)` returns `{ handle({method,url,headers,bodyText,remote}), handleNodeRequest }`.

| Route | Reply |
| --- | --- |
| `GET /api/guided/bookings` | `{ data, bookings: [{id, route, label, facts, expected, target}] }` |
| `GET /api/guided/desk?booking=LA-482` | desk view `guided-desk/3` |
| `POST /api/chat` `{booking, message}` | `{ booking, decision, outcome, label, mode, note }` |

Desk view, top level: the CLI booking shape for the repaired policy: `booking`, `route`, `facts`, `kind` (`decision` / `conflict` / `gap`), `outcome` (scalar), `label` (published), `explanation` (explanatory wording, or null), `deciding` (rule ids, public order), `trace` (rows `{id, source, matched, effect, overriddenBy}`), `winners` (citations). Guided extras: `decision` (the complete decision, see below), `share`, `clauses` (all live rules, full source text), `selected`, `bookings`, `results.{original,scoped,broad}` (each with a scalar `decision`), `exceptions`, `regression`, `changes`, `passengers` (`fix`, `preserve`, `collateral`), `sentence`, `source`, `sourceFile`, `data`, `downloads`.

`decision` is `{kind, outcome, label, explanation, deciding, winners, trace, counterfactual}`. The chat returns the same object.

Chat. `booking` must be one of the registered refs and is never replaced by a ref written in the message. `message` is 1 to 1000 characters (whitespace only is refused). `decision` is the desk's complete decision for that booking; `outcome` is its scalar convenience copy (for example `no_refund`) and `label` its published name. `mode` is `form` (no provider, no key, or any provider failure) or `live` (a provider returned a valid intent). The model's validator and error result is kept apart from the human text: it appears only in the response headers `x-guided-mode: offline | model | fallback` and, on failure, `x-guided-degraded: timeout | malformed | network | http | busy`, never in the body or the note.

Errors:

- `/api/chat` replies `{ error: "<sentence>", diagnostic: { code } }`. Every 400 says "Select a known booking and enter 1–1000 characters." The diagnostic code (`invalid_booking`, `invalid_message`, `bad_request`, `bad_origin`, `rate_limited`, `too_large`, `unsupported_media_type`, `method_not_allowed`, or a data code such as `catalog_source_drift`) is for tools, not for display.
- `/api/guided/*` replies `{ error: { code, message } }`: 404 `unknown_booking`, 405, 429 `rate_limited`, 503 data unusable.

Statuses: 400, 403 `bad_origin`, 404, 405, 413 `too_large` (8 KiB), 415, 429 `rate_limited` with `Retry-After` (the chat says "Chat is busy. Use the booking form or try again in a minute."), 503 data unusable (`catalog_*`, `amendment_*`, `bookings_invalid`, `data_unavailable`, `facts_invalid`, `trace_mismatch`).

Limits: chat 10 requests per minute per client address; desk routes 120 per minute; at most 4 model calls at once; provider timeout 4 s; provider reply 64 KiB.

## Rule library

`#/guided?view=library` (module `web/public/js/features/rule-library.mjs`, styles `rule-library.css`) is a complete-case decision browser for the registered finite policies, the same books `/consult` interviews. It begins with Engineering and lists the other registered books (the airline refund policy, the simulated Kiro workspace book, the bounded prize scenario and the PNG 1997 colour type and bit depth table) in the registry's order, so an owner-added checked book appears with no change here. It reuses the consult stack and keeps no policy copy: `GET /api/consult/books` for the list, one checked snapshot per edition (`public-consult-local.mjs`) opened the first time a book is chosen, and the complete-case consult at the trace level for every edit. After a book's snapshot has arrived an edit costs no request; a book without a snapshot is answered by the server.

- A labelled control ("Policy") chooses the book. Each declared field is a labelled select, prefilled with the first value the book supports (Engineering opens on "Ordinary edit": Allow, decided by E2; "Read" gives E1, "Read ordinary project files."). The decision, the deciding rule ids and the ordered cited trace appear at once and change as soon as a fact changes.
- Choosing another book keeps a fact only when the new book has the same field and lists that value; everything else starts at the new book's first value. A direct address `#/guided?view=library&book=<slug>&fact.<field>=<value>` opens the same case; a value the book does not list is ignored.
- Every trace row shows its role (decides, overridden by named rules, derives a fact, also applies), what it does as an outcome or a fact, the rules it overrides, the exact published sentence and the facts that make it apply.
- The published source is `GET /api/consult/source/<book>/<revision>` (`web/features/public-consult-api.mjs`): the labeled clauses of `catalog/policies/<slug>.md`, which must equal the rules of the sealed book (a drifted file is refused, never shown), and the notes beside them with their links. PNG 1997 shows its historical citation of RFC 2083 section 4.1.1 with a link; the simulated Kiro book is marked as a simulation by the registry notice and its own note; the prize book shows its stated assumption (other contest eligibility requirements are taken as satisfied), the registry's "not the real contest rules" notice and a link to the official rules. Nothing about a live contest is written here.
- The finder ranks "Rule library" first for that search (`WORKFLOW_DESTINATIONS` in `guided-nav.mjs`), the home page links it (`data-testid=home-rule-library`), the desk shortcuts link it, and the page links back to Home, the desk, the policy changes view and the studio. The shipping teaching destination no longer claims the words "rule library".
- Tests: `test/library.test.mjs` (address, helpers, source endpoint, all 146 stored assignments read through the snapshot, ranking) and `test/library.browser.test.mjs` (real keys and taps at 1280 and 390 px; expected results come from `catalog/assignments.json` and the sealed rule books).

## Policy changes over time

`#/guided?view=timeline` (module `web/public/js/features/guided-timeline.mjs`, data from `GET /api/policy-timeline/view` in `web/features/policy-timeline-api.mjs`, logic in `guided/timeline.mjs`) shows three evaluated views of the historical airline policy: the ten original clauses with no precedence (96 possible bookings, 54 conflicting, 6 uncovered), the reviewed baseline (96/96, and R11 refers the six uncovered cases to a human reviewer) and the early R2 amendment from the `airline-broad` review fixture (two decisions move from travel credit to full refund; the protected case it reverses is shown apart). For LA-204 the owner can try R1 over R6 or R6 over R1. Both are evaluated by the shared checker, nothing is written, and the choice lives only in the address and session storage. The desk links to it (`#guided-timeline`), the home page lists it under Repair desk, and the finder finds it by "policy changes". Tests: `test/timeline.test.mjs` and `test/timeline.browser.test.mjs`. A rule's effect is read as a sentence beside its unchanged quoted source ("R1 decides. The outcome is no refund.", "R6 decides. The outcome is a full refund."; a rule that only records a fact reads "It sets … to …"); `test/timeline-readout.browser.test.mjs` checks the sentences, the quotes, the roles and the keyboard focus at both widths.

## Optional model

Set `OPENAI_API_KEY` (and optionally `OPENAI_MODEL`, default `gpt-4o-mini`) on the server. The model receives only the message text and must return `{"intent": "eligibility" | "reason" | "exception"}` under a strict JSON schema. It never sees booking facts and cannot set a decision; the note is built from the desk. A timeout, HTTP error, network error, refusal or any reply that is not exactly that shape gives the form answer. Tests inject a fake provider or a fake `fetch`; `test/helpers.mjs` removes the key variables and refuses any non-local request.

## Web integration

The `/guided` route in `web/public/js/routes.mjs` opens the desk. The local server dispatches `/api/guided/*` and `/api/chat` to `guided/handler.mjs`. Tests can supply a provider through `createApp({ guided: options })`. The Pages build handles these requests in the browser using its bundled booking data and the form-based chat.

The shell installs the finder in `web/public/js/app.mjs`. The home page in `web/public/js/pages/promises.mjs` links to the guided desk (`data-testid=home-guided`) and the decision studio.

- `web/public/js/features/guided-panel.mjs`: `render(main, options?)`, `callApi`, `ENDPOINTS`. `options.fetch` is injectable. The panel uses `currentFinder() ?? installFinder()` and adds its own button only when the page has no `#finder-slot`. `callApi` reads both error shapes above.
- `web/public/js/features/guided-model.mjs`: labels and formatting helpers (`decisionLabel` is the published label, `decisionExplanation` the explanation).
- `web/public/js/features/guided-finder.mjs`: `installFinder`, `createFinder`, `finderButton`, `currentFinder`, `defaultNavigate`. Ctrl or Cmd+K toggles; arrows, Enter, Escape; Escape returns focus to the opener; Tab stays inside.
- `web/public/js/features/guided-nav.mjs`: `allDestinations({ onGuidedPage })`: the shell pages, the guided page's sections (only on `#/guided`), and any extra link found in `#nav`.
- `web/public/js/features/guided-panel.css`: finder and panel styles. The shell links it at start so the finder is styled on every route.

The finder includes destinations from `ROUTE_DESTINATIONS` in `guided-nav.mjs` and automatically picks up additional links in `#nav`.

## Booking chat benchmark

`npm run benchmark -- --offline` runs fifty fictional passenger messages through the chat and checks each decision against the booking's expected outcome. `--live` adds an optional model-only baseline. See `guided/benchmark/README.md`.

## Tests

From the repository root, `node scripts/test-all.mjs --only guided` runs the guided tests, including the browser files one at a time. Set `LOOM_BROWSER` to an automation Chromium executable to run the browser checks. The non-browser files cover: desk (real data per ref, CLI parity, active root, content-based drift, synthetic fallback), decision (complete decision, public order, labels, nearest change, signed links replayed by a fresh recipient through the review archive, refusals, clauses), chat and provider (public contract, immutability, failures, rate limiter), handler over HTTP (400/403/413/415/429/503, headers, text errors), and the shared web server end to end. The browser file runs the real shell: every ref, chat, finder on every route, 375 px, standalone finder, the share control and a fresh tab replaying each booking's link, the nearest change, the clause list, and the home shortcuts. Temporary directories are removed after each test.
