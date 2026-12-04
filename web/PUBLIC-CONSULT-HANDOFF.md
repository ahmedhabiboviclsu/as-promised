# Public rule-book consultation

At `#/consult` a reviewer answers questions about one of the five bundled catalog rule books. The interview shows which outcomes remain possible and which policy clauses support them.

## Implementation

| File | Role |
| --- | --- |
| `web/features/public-consult-api.mjs` | Server handler over `workspace/src/public-consult.mjs` |
| `web/public/js/features/public-consult.mjs` | Screen: `mount(main, options)` and `render(main)` |
| `web/public/js/features/public-consult-link.mjs` | Share-link codec, digest, receiver verification (pure, browser-safe) |
| `web/public/js/features/public-consult-model.mjs` | API client with revision-keyed cache, snapshot cache, interview helpers (pure) |
| `web/public/js/features/public-consult-local.mjs` | The interview logic over a checked per-edition snapshot: `checkSnapshot`, `createLocal` (pure, no request per edit) |
| `web/public/js/features/public-consult.css` | Styles, loaded by `mount` through a `<link>` |
| `web/test/public-consult-api.test.mjs`, `-link.test.mjs`, `-model.test.mjs`, `.browser.test.mjs`, `-edit.browser.test.mjs`, `-harness.mjs` | Scoped tests and the keyboard edit benchmark |

## Routing

The shell loads `public-consult.mjs` from `web/public/js/routes.mjs` for `#/consult` and for shared `#loom-case/v1/interview/...` links. Expense links open the expense desk. The separate `#/consult/check` route and legacy case packages on the consultation route use `replay-compat.mjs`.

The local server discovers `web/features/public-consult-api.mjs` by its `API_PREFIXES` declaration. The Pages build dispatches the same consultation requests inside the browser against its bundled catalog.

## Server contract (`web/features/public-consult-api.mjs`)

```js
export const API_PREFIXES, CONSULT_PREFIX, BOOKS_FORMAT, RESULT_FORMAT, MAX_BODY_BYTES
export function handleConsultApi({ method, path, body }, { catalogDir? }) // pure -> { status, body, allow? }
export async function handleNodeRequest(req, res, { catalogDir? })        // -> true when replied, false for "not mine"
export function resetConsultApiCache()
```

| Endpoint | Reply |
| --- | --- |
| `GET /api/consult/snapshot/<book>/<revision>` | `{ format:'public-consult-snapshot/1', book, revision, digest, snapshot }`. One edition's finite outcomes (see "Normal route"). 409 `stale_revision` for a revision that is not current, 404 `no_snapshot` for a book over 4096 assignments. |
| `GET /api/consult/source/<book>/<revision>` | `{ format:'public-consult-source/1', book, revision, title, notice, clauses:[{id,text}], notes:[{parts:[{text,href?}]}] }`. The published source: the labeled clauses of `catalog/policies/<slug>.md` (they must equal the sealed rules, else 409 `source_drift`) and the notes beside them with their http(s) links split into parts. 404 `no_source` for a book with no file. Used by the Rule library. |
| `GET /api/consult/books` | `{ format, books:[{ slug, title, notice, revision, rules, total, inputs, details }], problems:[{slug,message}], initial }`. `initial` is the first book's consult with no answers. |
| `POST /api/consult/query` `{ book, detail, facts, revision? }` | `{ format, book, revision, detail, facts, result }`. `result` is `consult(facts, detail)` of the shared module, unchanged. |
| `POST /api/consult/verify` same body | as `query` plus `check:{ engine:'catalog/src/core.mjs', ok, completions, outcomes, winning, problems }`: every compatible completion re-evaluated by a second engine and compared with the shared result's counts. |

- Registry: `catalog/index.json` and `rulebooks/<slug>.json`. A book is served only if `sha256(JSON.stringify(book))` equals both the file's `sha256` and the index entry. A failing book is withheld and listed in `problems`. `revision` is that SHA-256. Files are re-stat'ed per request; a change reloads the registry and empties the result cache.
- Facts: plain object; keys must be inputs; values must be exactly one of the input's values (string or boolean). `null` is refused. Unknown body keys are refused. A `revision` that is not current gives 409 `stale_revision`.
- POST needs `Content-Type: application/json`, same-origin `Origin` (when present) and at most 16 KiB. Errors are `{ error:{ code, message } }` with 400, 403, 404, 405, 409, 413 or 415. Read-only; nothing is written.

## Screen contract (`public-consult.mjs`)

```js
export async function mount(main, { fetch?, location?, history?, apiBase?, clipboard?, prefetch?, neighbours? })
  -> { ready, stats:{hits,misses,requests,invalidated,prefetched,promoted,joined}, getState(), update(), idle(), destroy() }
export async function render(main)   // shell contract; calls mount(main)
```

`mount` replaces the children of `main`, sets `main.dataset.consultReady` (`'true'` when no request is pending), and resolves after the first consult or the link verification is on screen. It has one `h1` (`tabindex="-1"`). Test hooks are `data-testid` attributes.

Behaviour: book radios; evidence radios (Outcome, Deciding rules, Complete trace); the engine's suggested next question first, every other open field still answerable; answers can be edited (select) or removed; Clear answers; "Refine" moves to the next evidence level and keeps the facts. Shown: compatible and total assignment counts, possible outcomes with counts, a citation table with matching and winning counts, and, when settled, deciding rules and the exact ordered trace (decided and derived clauses, matched facts, overriding rules). Changing anything retires an existing share link. All rule text is set with `textContent`; no inline styles or scripts.

Speed: the book list carries the first consult (one request on a cold page). Results are cached per `(revision, detail, facts)`; identical in-flight questions share one request. After each settled screen the page warms a bounded list of likely next questions in the background, one request at a time: the values of the suggested question, and the values either side of the field the user last changed (one keypress reaches each). A keypress that asks one of them is answered from the cache, with no waiting state, and a question the user is already waiting for is moved to the front of the background queue. A new settled screen replaces the queued list. Turn prefetch off with `prefetch:false`, or keep only the suggested questions with `neighbours:false` (the earlier behaviour). Each list is capped at 24 questions (`PRELOAD_LIMIT`). A `stale_revision` reply reloads the books, drops cache entries of any revision no longer served, keeps answers that still fit and says so.

## Share link

```
<origin>/consult#loom-case/v1/interview/<encoded payload>/<digest>
payload text   = JSON.stringify({ book, revision, detail, facts })   keys in that order, fact keys sorted
<encoded payload> = one of two encodings, both accepted when opening a link:
                    percent    encodeURIComponent of the payload text (what the screen writes, e.g. %7B%22book%22%3A...)
                    base64url  unpadded base64url of the UTF-8 payload text (legacy, read only)
digest         = lowercase hex SHA-256 of UTF-8( JSON.stringify(['v1', 'interview', <payload text>, <evidence>]) )
evidence       = the exact `result` object of the shared module's consult(facts, detail)
whole fragment = at most 4096 characters, prefix and digest included
```

Each encoding is accepted only in its canonical form: the decoded text must re-encode to exactly the text in the link (upper-case `%XX`, no escapes beyond what `encodeURIComponent` gives, no padding in base64url). The digest is the same for both encodings of one payload. Example: airline-refunds at revision `0f5f3605…c12cd`, detail `outcome`, facts `{disruption:'cancelled'}` gives digest `0a359e53b1c03a5034d70a46c6d7bc68f107e66236319fae40e45b120b2b3251`. That is computed by the same evaluator and digest as every other link, not special-cased.

The link is created only on the "Create share link" button. The button first asks the server again, uncached and cross-checked (`/verify`), and writes the link only when the reply has the same revision and the same `result` as the screen, and `check.ok` is true. Otherwise no link is written, the screen shows the refreshed answer and asks the user to create the link again. The link is written to the field and to the address bar with `history.replaceState` (no `hashchange`, so the shell does not re-render). On open or restart the receiver: parses strictly (shape, length cap, digest, canonical encoding, exact keys, sorted facts, text or boolean facts only); checks registered content (listed book, current revision, known fields, exact domain values); calls `/verify` (never cached); requires the reply to echo the payload and `check.ok`; recomputes the digest from the fresh evidence and compares. Any failure shows "This consult link was not accepted, so no result is shown." with the reason code and a "Start a new consult" button. No verdict element is rendered in that state.

Decisions: links are written percent-escaped (`encodeURIComponent` of the canonical payload text). A recipient with the older reader rejected base64url links although the evidence digests matched, so base64url is now read only (legacy fixtures in the tests). For the canonical cancelled booking the payload starts `%7B%22book%22%3A%22airline-refunds%22` and the last segment is `0a359e53b1c03a5034d70a46c6d7bc68f107e66236319fae40e45b120b2b3251`. "Exact evidence" is the whole consult `result`, so a rule-text or count change under the same revision still breaks the digest.

## Normal route: snapshot in the browser

An ordinary edit of a loaded, checked, published edition costs no request. `GET /api/consult/books` lists, per book, `snapshot:{ digest, bytes }` (null for a book over `SNAPSHOT_CELL_LIMIT` = 4096 assignments). After the first screen is painted the page fetches `GET /api/consult/snapshot/<book>/<revision>` for the selected edition only and keeps it by `revision|digest`. The body is the finite outcomes of the book: every complete assignment's evidence id, the distinct evidence records (outcome, deciding rules, trace rows) and the rule list. `public-consult-local.mjs` then runs the same counting, citation, trace and next-question code as `workspace/src/public-consult.mjs` over it; it evaluates no rule. All 1176 packets (every partial fact set of the five books at three evidence levels) are byte-identical to the server's (`public-consult-local.test.mjs`).

- Sizes: airline-refunds 21 KB, png-1997 7.6 KB, kiroween-prizes 2.9 KB, engineering 2 KB, kiro-workspace-demo 0.7 KB (uncompressed JSON). Only the selected edition is fetched, once; the other 1176-packet answer documents are never sent.
- Checks before use: format, book, revision equal to the listed one, digest equal to the digest the book list promised and to the SHA-256 of the body, fields and domains equal to the listed book, tables consistent. Any failure refuses the snapshot and that edition is answered by the live server (once, no retry loop).
- The page reports not ready (`data-consult-ready="false"`) until the snapshot has arrived or been refused, so an edit made after ready is local. An edit made earlier is answered by the server.
- A book without a snapshot (private, unpublished by the registry, or too large) uses the live server with the cache and prefetch described above. `mount(main, { snapshots:false })` (test query `?nosnap`) forces that path.
- Staleness: edits are answered for the edition that was loaded. Create share link and opening a link still run an uncached, cross-checked `/verify`. A `409 stale_revision` there reloads the book list, drops the old snapshot, keeps answers that still fit, says so, and writes no link. A rule book changed without resealing is withheld by the server and never has a snapshot.
- The page checks for a changed edition when sharing or reopening a link, fetching a snapshot or sending a question to the API.

## The answer-edit path

Changing the value of an answer that is already on screen (the select in "Your answers") takes a narrow path: `editFast` in `public-consult.mjs`. Nothing else on the page depends on that value, so the page keeps every control (headings, book and evidence pickers, the other answers and their options, the value buttons of the open fields, the share bar) as it is, and writes only what is computed from the new answer: the compatible count and status line, each outcome row, the citation rows (rows are added, removed and reordered by rule id, their two counts written in place), the deciding rules and trace when they changed, and the open questions only when the engine suggests another one. The edited `<select>` keeps its element, its focus and its value.

It runs only when the answer comes from the checked snapshot with no request and nothing but the value changes: same book, same evidence level, same set of answered fields, no pending or failed answer, no share link, notice or received-link banner on screen. Anything else (a book or evidence change, an answer added or removed, a book without a snapshot, a link) takes the comprehensive render, which builds the whole view and morphs it into the page. The `data-consult-ready` attribute is still written after every settled screen, and the live region is announced as before.

`mount()` returns `built()`, the number of elements the views have built so far, so a test can compare an edit with a comprehensive render (`web/test/public-consult-incremental.browser.test.mjs`: about 2 to 27 elements per edit against 106 to 154 for a full render, for books of 1 to 4 fields). Measured there with trusted key events and the in-page clock, alternating two values of one answer on the airline book (35 edits per width): median key to exact census (compatible count, each outcome count, every citation count) 2.3 ms desktop and 2.6 ms phone before, about 0.5 to 0.6 ms after, against 0.2 ms for a minimal select-and-text page in the same browser; page script time per edit about 2.0 ms before and 0.35 ms after. These are one machine's figures from the diagnostics the test prints, not thresholds.

## Tests

```
node --test web/test/public-consult-api.test.mjs web/test/public-consult-link.test.mjs web/test/public-consult-model.test.mjs web/test/public-consult-local.test.mjs   # no browser
node --test web/test/public-consult.browser.test.mjs web/test/public-consult-snapshot.browser.test.mjs                          # Chromium-family browser
node --test web/test/public-consult-edit.browser.test.mjs                                                                     # keyboard edit benchmark (prints numbers)
node --test web/test/public-consult-incremental.browser.test.mjs                                                              # the answer-edit path: exact census, narrow updates, trusted-key timing
```

The browser tests use their own harness (`public-consult-harness.mjs`: shell CSP, real API handler, request counter, reply bytes). Temporary catalog copies are created under the OS temp directory and removed. The edit benchmark runs 5 books, 4 modes (snapshot = normal route, live, live-next-only, live-off) and 2 scenarios (pairs, sweep). In snapshot mode it asserts zero page requests and zero server requests during the edits. It checks every settled screen against a direct API answer and prints per-scenario numbers as diagnostics. It asserts no timing threshold.

## Verification and limits

- Opening a share link requires the matching catalog revision. The `/verify` handler cross-checks the result using `catalog/src/core.mjs` on the local server or in the Pages bundle.
- `/verify` evaluates every compatible completion with the second engine; fine for the five books (at most 96 assignments), linear in the product of the open domains for larger ones.
- The cache is in memory per page; nothing is stored in `localStorage`. Reload restores state only through a share link.
