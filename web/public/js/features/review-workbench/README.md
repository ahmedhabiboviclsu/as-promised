# Owner decision and amendment desk (`/review`, `/review/new`)

One module, two screens. `/review` checks what an amendment does to every case and saves it only when every earlier promise still holds. `/review/new` builds a policy from nothing, finds its gaps, and keeps an approved baseline in the browser. An owner never writes structural code: every control is a form, a list or a button. Every control and every action also exists as a plain function, so tests and other callers can drive the same work without a DOM.

Nothing here approves anything by itself. An approval is recorded only when a person types a name and presses an Approve button (or presses Enter in the name field, or calls `approve(name)` with a non-empty name), and only while the review on screen passes right now. A blank review ("Build a proposal first"), a failing one and a verified denial refuse it: the button is off and `approve` answers `approval-not-ready` or `denied-receipt`. Expected results are never defaulted: the owner enters both the repair expectation and the protect expectation.

### What an approval covers

An approval is `{ by, at, digest }`. `digest` is the fingerprint of the exact review it was given for (`reviewIdentity()` in `session.mjs`, `approvalDigest` in `receipt.mjs`): the baseline book and Markdown, the proposal book and its Markdown, the repair and protected expectations, every recalculated verdict, the change counts and the status. A name and a time alone are never authority.

- Any real change to those things (a case, an expectation, the baseline, the wording, the proposal), a different reviewer name, opening another receipt or starting a new review withdraws the approval at once and leaves `approvalNote` saying so. A changed policy that passes still needs a fresh, explicit approval. Restoring an earlier version gives that version's fingerprint back but not its approval. Whitespace that leaves the book and the Markdown unchanged is not a change.
- The view applies a pending editor change (the 120 ms debounce) before Approve and Save, so both act on the text on screen.
- `save()` recomputes the fingerprint. An approval for any other version is dropped, never sealed. `buildReceipt` refuses a name for a review that does not pass and a `digest` that is not the receipt's own.
- A sealed receipt records `approval: { recorded, by, at, digest }`. Reopening it recalculates the fingerprint from its own evidence. Only a matching one on a passing review comes back as `S.approval`, and the desk shows who approved that sealed version. Receipts with a name and a time but no version (older files), a failing review or a different version stay readable and authentic, are reported as "not authority for this version", and can only be replaced by a fresh approval of a passing review.
- `loadExample` answers from a slower or older request are dropped. `links` and `offlineHtml` do not hand out results built for work that changed meanwhile.

## Files

| File | Role |
| --- | --- |
| `../review-workbench.mjs` | Panel entry. `render(main, opts)` is the shell contract. Also re-exports the pieces below. |
| `../review-workbench.css` | Styles (`rw-*`), loaded by the views. Uses the shell's variables. |
| `book.mjs` | Reading baselines (checked, raw, document, finite table/exhibit/policy), digests, labeled Markdown helpers. |
| `engine.mjs` | Adapter over `../replay-compat-engine.mjs`: prepare, decide, explain, compare every assignment, structure. |
| `scope.mjs` | Repair planning: every candidate scope, plausibility, owner choices with Undo, suggested conditions, proposal building. |
| `amend.mjs` | `assess()`: proposal vs baseline, exhaustive impacts, expectations, source drift, public-checker agreement, blockers. |
| `receipt.mjs` | Sealed receipts, recalculating verification, the approval fingerprint (`reviewBody`, `approvalDigest`, `approvalOf`), comparing current files with a receipt. |
| `link.mjs` | History links `#loom/<fixture or edition>/verdict-or-amendment/index/sha256`: parse, build, replay. Reads both link forms (below). |
| `archive.mjs` | Archive links and the historical replay helper: the public assignment index, the link factory, receipt resealing, owner totals. Browser and Node, no Node built-ins. |
| `intent.mjs` | `readIntent(location)`: the `?fixture=<id>&teach=1` bookmark, read from the query or from the hash route's query. |
| `offline.mjs` | The standalone interactive HTML page. |
| `session.mjs` | `createReviewSession(env)`: the `/review` desk without a DOM. |
| `builder-session.mjs` | `createBuilderSession(env)`: the `/review/new` builder without a DOM, on the finite engine. |
| `review-view.mjs`, `builder-view.mjs`, `scope-view.mjs`, `ui.mjs` | The DOM. |
| `../../../features/review-api.mjs` | Server side: read-only `/api/review/*`. |

## Mount

```js
import { render, mountReview, mountBuilder } from '/js/features/review-workbench.mjs';

await render(main);                       // shell contract; picks the screen from the location
await render(main, { view: 'builder' });  // or 'review'
const desk = await mountReview(el, opts); // { session, root, destroy(), focusTitle() }
const bld  = await mountBuilder(el, opts);
```

`render` shows the builder when `opts.view === 'builder'`, when the query has `view=review-new`, or when the location contains `/review/new`. Otherwise it shows the desk. The panel owns everything inside `main`, has exactly one `h1` (`tabindex="-1"`), announces through `#announce`, and sets `main.dataset.reviewReady` / `main.dataset.builderReady` to `"true"` when the first view is drawn. A history link in `location.hash` (or `?loom=`) is replayed on mount and again on `hashchange`. `?fixture=<id>&teach=1` opens a registered fixture and its teach interaction on mount (see Legacy bookmarks).

`opts` (all optional):

| Option | Meaning |
| --- | --- |
| `fetchJson(path)` | Used for `/api/review/*`. Default: `fetch` + `res.json()`; throws an error with `status` on HTTP failure. |
| `checker` | The public checker module (`preparePolicy`). Default: `import('/core/audit.mjs')`; `null` = engine only. |
| `checkerUrl`, `finiteBase` | Where to load the checker and `finite/` from. |
| `eng` | The finite engine API (builder only). Default: `loadEngine()` from `table-engine.mjs`. |
| `storage` | Storage-like or `null`. Default `localStorage`. |
| `now()` | ISO time source, for deterministic receipts. |
| `download(name, text, type)` | Default `lib/dom.mjs` `download`. |
| `engineSource()` | Async text of `replay-compat-engine.mjs` for the offline page. |
| `hash` | Text to replay instead of `location.hash`. |
| `fresh` | Builder: discard the state kept while moving between pages. |

Server requirements: `/core/audit.mjs` (public checker), `/core/finite/` and `/core/src/audit.mjs` (builder), `/api/review/*` (`handleNodeRequest` from `web/features/review-api.mjs`). Without the API the desk says so and still accepts files. Without `/core/finite/` the builder says exactly which mount is missing.

### Pasted history links

`/review#loom/airline-refunds/verdict/17/<sha256>` must reach the panel with its fragment intact. The shell keeps it as `location.hash === '#/review#loom/…'`; `?loom=edition/kind/index/sha` inside the route query also works.

## Handler API: `createReviewSession(env)`

`env = { fetchJson, checker, storage, now, engineSource }`. Returns an object with `state` (read it, do not write it) and `subscribe(fn)` (`fn(what, state)`; `what` is one of `baseline, mode, facts, cases, scope, wording, proposal, assessment, approval, saved, replay, reopen, comparison, message`). Actions return `{ ok: true, … }` or `{ ok: false, error, code }` and never throw for owner mistakes; they also put the text in `state.error` / `state.notice`.

| Action | Does |
| --- | --- |
| `listExamples()`, `loadExample(id)` | `shipping`, `airline-broad`, `airline-narrow`, `kiro-narrow` (listed); `airline-active` is also served. Sets baseline, cases and (for amendments) the proposal and its Markdown. |
| `openFixture(id, {teach})`, `openTeach()` | Open a registered fixture and, with `teach`, open the teach interaction (`state.teachOpen`): the scope chooser with every candidate scope listed. An unknown name is refused (`unknown-fixture`). Loading anything else closes it. |
| `importBaseline(text, name)`, `importBaselineSource(md)` | Checked `{sha256, book}`, raw book, `{book, source}`, finite table/exhibit/policy. A checked file whose book no longer matches `sha256` is refused (`digest-mismatch`). Without Markdown the wording is generated from the book (`state.baseline.sourceFrom`). |
| `importProposal(text)`, `importProposalSource(md)` | Optional proposal files. |
| `setMode('verdict' \| 'amendment')`, `setFact(name, value)`, `setFacts(facts)` | Verdict view. |
| `setCase('repair' \| {protect: i}, {facts, expected, id})`, `addProtect()`, `removeProtect(i)` | Choose the cases. `expected: ''` means "owner has not chosen" and no plan is made. |
| `chooseScope(field, 'keep' \| 'apply' \| null)`, `undoScope()`, `resetScope()` | Owner scope. `keep` = the field stays a condition (other values unchanged). `apply` = any value. |
| `scopeSummary()`, `suggestions()` | `{count, plausible, changedMin, changedMax, changedExact, single, sameBehaviour, fieldStates}` and plain sentences. |
| `setRuleWording(text)`, `useScope(key?)` | Build the proposal book and append the rule's paragraph to the Markdown. `key` picks one listed scope (for example `arrival+zone`). Without `key` the narrowest survivor is used only when every survivor changes the same decisions; otherwise `{ok:false, code:'scope-open'}`. |
| `editProposal(text)`, `editSource(md)`, `regenerateSource()` | Independent editors for the book JSON and the Markdown. Both recompute `state.assessment`. |
| `adjudicateChange(facts, {id?})` | The owner's explicit decision that one listed unadjudicated assignment gives the result the proposal gives: adds a case naming exactly those facts to the proposal. Refused (`not-open`, `no-decision`, `case-contradicts`) otherwise. Records no approval. |
| `approve(name)`, `withdrawApproval()` | Empty name: refused. |
| `save()` | Refused with the first blocker while `assessment.canSave` is false. On success: `state.saved = {receipt, candidateText, sourceText}` and a copy in `localStorage` (`loom.review.saved.v1`, newest 20). |
| `files('candidate' \| 'source' \| 'receipt')` | `{name, text, type}`. Candidate and source exist only after a save. `receipt` before a save is a *finding* receipt with `status: "blocked"`. |
| `offlineHtml()` | The interactive standalone page (needs a save). |
| `links()` | `{verdict?, amendment?}` public links. A loaded fixture whose books are unchanged gets archive links (the verdict link follows the chosen facts, the amendment link is for the repair case). A published edition that is not a fixture gets the earlier edition links. Otherwise none. |
| `replay(text)` | Replay a history link; result in `state.replay`. |
| `openReceipt(text \| object)`, `reopenSaved(id)`, `listSaved()` | Verifies by recalculation, then restores both books, Markdown, cases and approval. |
| `compareFiles({baselineText, proposalText, baselineSource, proposalSource})` | `same`, `changed` or `not-provided` per file against the open receipt. |
| `explainFacts(facts)`, `verdictFor(facts)`, `factsAtIndex(i)` | Explanations: `winning`, `matching`, `overridden`, `label`. |

`assess({baseline, proposal, cases, checker})` is the pure core behind `state.assessment`. `canSave` is false while any `blockers[]` entry exists. Codes: `proposal-invalid`, `bad-json`, `digest-mismatch`, `source-drift`, `source-missing`, `source-duplicate-label`, `source-missing-file`, `cases-contradict`, `promise-reversed`, `promise-unmet`, `repair-not-met`, `new-break`, `engines-disagree`, `bound-exceeded`, `baseline-invalid`, `unadjudicated-assignment`, `inputs-changed`. Orphan Markdown paragraphs are warnings, and so is a case the owner chose on the desk (not saved in either book) that is not met. Every saved or claimed precedent (the baseline's, and the proposal book's own) must be met by the proposal: one that is not is `promise-unmet` and blocks approval and saving, even when it was never met before.

**Every changed assignment is the owner's to decide.** An assignment whose result differs between the baseline and the proposal is adjudicated only by a case of the proposal book that names exactly its facts and expects the result the proposal gives, whether the baseline never listed it (a new value) or decided it differently (a rule that overrides the default for a shared value). Each one left without such a case is listed in `assessment.unadjudicated` and named by an `unadjudicated-assignment` blocker (`assessment.unadjudicatedNew` is the subset outside the previous domain). An explanation-only change (another quoted sentence, the same results) needs nothing. This is the contract of the public `preview` command and of the offline `precedent-loom/review-1` verifier, so the desk, the sealed receipt, a recipient's recalculation and the replay command agree. The desk never adds the expectation for the owner: `adjudicateChange(facts)` records it only when the owner asks (the button "Expect <result>" in the impact table), for a listed unadjudicated assignment, with the result the proposal gives; a case that already names those facts with another result is refused (`case-contradicts`), not replaced.

### Builder: `createBuilderSession({ eng, storage, now })`

`addField({name, kind: 'choices' | 'yesno', values, prompt})` (any name; yes/no stores `true`/`false`), `removeField`, `addOutcome`, `addRule({id?, when, outcome, source})` (starts as a draft), `updateRule`, `removeRule`, `approveRule(id)`, `setPriority(winner, loser)`, `clearPriority`, `setApprover(name)`, `review()` (diagnostics, explicit `precedence`, `cycles`, finite `analysis` with `overlaps`, `unreachable`, gaps and conflicts), `suggestCases()` (combinations that need a decision; never carries an expectation), `saveCase({facts, expected})`, `setCase('repair' \| 'protect', …)`, `chooseScope/undoScope/resetScope`, `teach()`, `answerTeach(expected)`, `useCandidate(id)`, `applyRepair()`, `approveBaseline()`, `forgetBaseline()`, `startBlank()`, `exportPolicy()` (returns `{ok, file}`; the file carries an `approval` field and is produced only for an approved baseline that passes the gate), `gate()`, and `approval()` (`status` is `none`, `changed`, `lapsed` or `current`, recomputed on every call).

**Approval gate** (`builder-gate.mjs`). Approving the baseline, saving it, exporting it as approved and promoting a repair (`applyRepair`) all require `gate().ok`. Every finite assignment must have exactly one deciding approved row. Two rows that give the same outcome still block, because the trace must cite one row, and the blocker names both rows with their sources. Nothing may be undecided, in conflict, or unreachable, and every saved protected case must hold under its deciding row. Each blocker says what to change. Drafts, rule edits, cases and priorities stay editable while approval is blocked. Restoring a saved baseline recomputes the gate, so a stored baseline that fails it is not restored. A table above 50,000 assignments is refused, never sampled.

Rules: approving a rule, a priority, a case, a repair or the baseline needs `state.approver`. `applyRepair()` adds the new rule as approved with its priorities and saves both cases, all or nothing. `approveBaseline()` stores `{format:'loom-builder-baseline/1', table, policyId, approvedBy, approvedAt, seal}` under `loom.review.builder.v1`; the next visit restores it only if the seal and the policy id still match. From then on, every edit that would make a protected case reverse (or become a gap or conflict) is refused with the case, the facts and the clause, and the table stays as it was.

## Server API: `web/features/review-api.mjs`

Read-only. `handleNodeRequest(req, res)` returns `true` when it replied (`GET`/`HEAD` only, `405` with `Allow` otherwise). `handleReviewApi({method, path})` is the pure form. Bodies are deep copies, so callers cannot change the cached books.

| Endpoint | Reply |
| --- | --- |
| `/api/review/examples` | `{examples:[{id, title, mode, edition, summary}]}` (the four listed examples) |
| `/api/review/example/<id>` | `{id, title, mode, edition, notice, baseline:{book, source, sha256}, proposal:{book, source, sha256, label}\|null, scenario:{repair, protect}, comparison, adoption, approvals?}`. `<id>` is a fixture id. A repair fixture (`shipping`, `airline-active`) has `proposal: null`: the owner teaches the exception. |
| `/api/review/archive` | `{fixtures:[{id, title, edition, mode, assignments}]}` |
| `/api/review/archive/<id>` | `{format:'review-archive/1', id, title, edition, mode, notice, verdict:{book, source, sha256}, amendment:{label, base, candidate}, scenario, comparison:{total, counts, reversedProtected, candidateContradicts, repair}, adoption, approvals}`. What an archive link replays from. Books and Markdown only. |
| `/api/review/editions` | `{editions:[{edition, title, sha256, assignments, amendment}]}` |
| `/api/review/edition/<edition>` | `{edition, title, notice, rulebook:{sha256, book}, policy, assignments\|null, amendment\|null}` |

`<edition>` is a catalog slug, `shipping`, or the rulebook fingerprint (12 to 64 hex characters). The examples and the archive are `historicalReview(id)` from `catalog/src/historical.mjs`, the registered historical fixtures, rebuilt from the released books each time the server starts; the editions still come from the released `catalog/` files and `finite/exhibits/shipping.json`. Nothing is written and nothing is called over the network. The historical airline baseline and broad books keep R8 as `then: {set: …}` (the public checker's effect key); the wire never rewrites it to `derive`. The shipping proposal names its third clause `Exception` and its new protected case `repair`; its Markdown reads `Exception. Late local shipments earn a service credit.`

## History links

Two forms live under `/review#loom/<name>/<verdict|amendment>/<index>/<sha256>`. A link is read as an archive link when `<name>` is a fixture and its fingerprint fits the receipt; otherwise, when `<index>` is at least 1, it is read as an edition link.

### Archive links (the form this desk shares)

`/review#loom/<fixture>/<verdict|amendment>/<index>/<fingerprint>`

* `fixture`: `shipping`, `airline-broad`, `airline-narrow`, `kiro-narrow` or `airline-active`.
* `index`: **zero-based** position in the public Cartesian numbering, inputs in declaration order with the last input varying fastest (`catalog/assignments.json` `n` minus one).
* `fingerprint`: the `fingerprint` of the replay-compat `precedent-loom/review-1` receipt for that fixture and that assignment: `SHA-256` of the receipt's compact JSON without `fingerprint`. It is neither a book digest nor a one-based index.
* A **verdict** is a base-only receipt of the fixture's reference book (its baseline; for `airline-active` the active released airline book). An **amendment** is a base-and-candidate receipt of the fixture's baseline and its proposal (for `airline-active` the historical airline baseline and the active book, which is the same pair as `airline-narrow`).

Replay (`replayArchive`, `replayLink`) never reads an answer for a fingerprint. It fetches the books, checks each book against the fingerprint recorded next to it and each Markdown against its book, seals the receipt again with the portable engine (evidence recomputed over every assignment), and accepts the link only when its fingerprint equals the one just computed. It then decides the selected assignment with the public checker too, and compares the owner totals the archive records with its own recalculation. Refusal codes: `bad-link`, `unknown-edition` (no such fixture or edition), `no-amendment`, `evidence-altered` (a book differs from its recorded fingerprint), `source-drift`, `invalid-book`, `bad-index` (outside `0 … total-1`), `link-changed` (the fingerprint is not this receipt's, which is what a changed digit, a shifted or one-based index, the wrong kind or a book digest produce), `engines-disagree`, `evidence-differs`. A reversed protected promise is a finding, not a refusal.

`archiveLinkFor(archivePayload, {kind, index | facts})` is the link factory: `{link, fingerprint, index, facts, receipt}`. Give it the checked books and the selected case (an index, or complete facts) and it seals the receipt again; `archiveReceipt`, `resealReview`, `publicFactsAt`, `publicIndexOf` and `buildArchiveLink` are its parts.

### Edition links (earlier form, still replayed)

`/review#loom/<edition>/<verdict|amendment>/<assignment-index>/<sha256>`

* `verdict`: `sha256` is the edition rulebook's fingerprint (SHA-256 of `JSON.stringify(book)`). `assignment-index` is the 1-based row-major position (last input varies fastest), the same numbering as `catalog/assignments.json` `n`.
* `amendment`: `sha256` is the fingerprint of the candidate book (`broad` or `scoped`). `assignment-index` selects the assignment shown before and after. The full impact list is shown for every amendment link.

Replay recomputes every fingerprint, decides the assignment again with the portable engine and the public checker, and compares with the recorded history. Codes: `bad-link`, `unknown-edition`, `link-changed`, `evidence-altered`, `bad-index`, `invalid-book`, `no-amendment`, `engines-disagree`, `evidence-differs`. An index that is valid in both readings (for example `shipping/verdict/3/…`) is tried as an archive link first, then as an edition link; when both fail the archive refusal is shown with a note about the second reading.

## Legacy bookmarks

`/review?fixture=<id>&teach=1` and `/#/review?fixture=<id>&teach=1` (the shell turns the first into the second) select the fixture and open the teach interaction on arrival, with no click: the "Where should the new rule apply?" section is shown, marked `data-teach="open"`, focused, with its list of candidate scopes expanded (`main.dataset.teach === "open"`). `fixture` is any registered fixture; `teach` is on for any value except `0`, `false`, `no`, `off`. Without `teach` the fixture opens and the teach interaction stays closed. An unknown fixture is reported and nothing is opened. `/review`, `/review/new`, `?view=`, `?loom=` and `#loom/…` behave as before.

## Owner totals

The impact panel recalculates every assignment and reports, from the same pass (`data-total`, `data-changed`, `data-explanation-only`, `data-winner-changed`, `data-reversed` on `[data-testid=impact-summary]`):

* **outcomes changed**: the result differs (or a conflict or gap appears).
* **explanation-only**: the result is the same and the explanation differs in any of: the winning rules, the matching rules (including reworded ones), which rules were overridden and by whom, the derived facts. Every such assignment is listed with what differs.
* **winner-change subset**: the explanation-only assignments whose winning rules differ. The replay-compat receipt's `evidence.explanationOnly` counts every explanation-only assignment (the full ordered trace), not only this subset.
* **reversed protected cases**.

Historical figures (96 assignments for the airline fixtures, 8 for shipping, 2 for Kiro): airline broad 2 outcomes changed, 6 explanation-only (0 with another winner), 1 saved case reversed (`preserve`); airline narrow 1 changed, 23 explanation-only (1 with another winner), 0 reversed; shipping 1 and 1; Kiro narrow 1 and 0.
## Reopening a receipt of an extended domain

A `precedent-loom/review-1` amendment may select a value only the proposal lists (the owner added `online` to `channel`). The page verifies it against the proposal, restores the selection, and describes the baseline's answer for it as `outside previous domain` (`explainWhereDefined`) instead of failing. When no case of the proposal names a new assignment, the receipt is authentic and denied: the denial panel lists those assignments (`[data-testid=denial-unadjudicated]`) and approving or saving stays off. The rules are in `replay-compat/README.md` ("A candidate that extends a domain"). Tests: `replay-compat/test/expanded-domain.test.mjs` and, in a real browser, `web/test/expanded-domain-receipt.browser.test.mjs` (run it alone).

## Live domain extension

A proposal that keeps every input name and every baseline value and only adds values is a domain extension (`isDomainExtension`). The desk then compares every assignment of the proposal (`compareExtended`). The baseline decides the assignments it can represent exactly as before. An assignment it cannot is **newly reachable**: it counts in `impacts.changed` (before kind `unavailable`, labelled `outside previous domain`), it is listed in `impacts.newlyReachable`, and the desk shows the count as `[data-testid=newly-reachable]`.

Each newly reachable assignment needs a case of the proposal that names exactly its facts and expects the result the proposal gives. Each one without such a case is a blocker `unadjudicated-assignment` that names it. Removing a value, renaming an input or adding an input is a blocker `inputs-changed`: that is a separate migration review. Approval and saving follow these blockers, and an approval stays bound to the exact version as described above.

The offline replay of the same review (`precedent-loom/review-1`, `replay-compat/`) counts the same changes and records `before: null` for the selection the baseline cannot decide. Tests: `web/test/review-domain-extension.test.mjs` (no browser) and `web/test/review-domain-extension.browser.test.mjs` (run it alone).

## Files an owner can take away

* **Candidate** `<name>.candidate.json`: checked file `{sha256, book}`.
* **Source** `<name>.candidate.md`: labeled Markdown, one `ID. wording` paragraph per rule; wording must equal the book's `source` exactly.
* **Receipt** `loom-review-receipt/1`: fingerprints, cases, the verdict of every expectation before and after, the number of changed assignments, the approval (or `recorded:false`), and the evidence (both books and both Markdown files) so it can be recalculated alone. Sealed with SHA-256 over canonical JSON. `verifyReceipt` recalculates everything, so a receipt with a wrong verdict fails even if its hash was recomputed.
* **Offline page** `<name>.review.html`: one file with the replay-compat engine inlined. Opened from disk it shows a selector per input and recomputes baseline and proposal for any facts, with winning, matching and overridden rules and the saved expectations. It loads nothing and sends nothing.

## Decision studio and table editor

The decision studio (`#/review/new`) uses `finite/`, `table-engine.mjs` and `table-core.mjs`. Both the studio and the table editor (`#/tables`) can author policies.

| Tables and repair | Decision studio |
| --- | --- |
| No yes/no field type (only typed choices) | "Yes or no" kind (`true`/`false`). |
| Incomplete combinations are counted, not offered as cases to settle | "Cases to settle": each gap or conflict with a result chooser and a named approver. |
| Priorities and cycles are folded into other messages | Explicit lists: priorities with approver, cycles, overlaps by kind, unreachable rules. |
| Work is saved to the browser on every change, approved or not | A baseline is saved only on "Approve baseline", sealed, and restored only if the seal holds. |
| Edits after approval are not checked against earlier promises | Every edit goes through `reviewEdit`; anything that breaks a protected case is rejected. |
| The repair view asks for facts; scope choice is one question at a time | Same scope chooser as `/review`, with Undo and live counts; the engine's teaching candidates can be adopted. |

## Tests

```
node --test web/test/review-domain-extension.test.mjs             # a domain extension on the live desk: new values and their cases
node --test web/test/review-same-domain-adjudication.test.mjs     # five owner products, both directions, on the desk, the sealed receipt, replay and preview
node --test web/test/review-same-domain.browser.test.mjs          # the Phone rule and the claimed case in a real browser, desktop and phone width
node --test web/test/review-workbench.test.mjs                     # logic, API, links, receipts, builder session
node --test replay-compat/test/expanded-domain.test.mjs            # receipts of an extended domain: both selections, both verdicts, tamper and binding
node --test web/test/review-archive.test.mjs                       # archive links, link factory, replay helper, totals, fixtures on the wire
node --test web/test/review-workbench.browser.test.mjs             # /review in a real browser (real DOM, same CSP)
node --test web/test/review-archive.browser.test.mjs               # legacy bookmarks, totals, approval gate and links, through the real server and shell
node --test web/test/review-workbench-builder.browser.test.mjs     # /review/new in a real browser
node --test web/test/review-workbench-builder-gate.test.mjs        # /review/new approval gate: logic, edits, reopening
node --test web/test/review-workbench-builder-gate.browser.test.mjs # /review/new approval gate: mouse, keyboard, mobile, reopening
LOOM_BENCH=1 node --test web/test/review-workbench-bench.browser.test.mjs   # CPU and interaction benchmarks (skipped otherwise)
node --test catalog/test/*.test.mjs                                # includes effects.test.mjs: `set` and `derive`, historical books
```

Set `LOOM_BROWSER` to an automation Chromium executable to run the browser tests. `review-workbench*.browser.test.mjs` use `web/test/review-workbench-harness.mjs`, which stands in for the server. `review-archive.browser.test.mjs` starts the real `web/server.mjs` app. `web/test/archive-oracle.mjs` builds a receipt with the workspace engine and `node:crypto` only, so the fingerprint is checked against code that shares nothing with `archive.mjs`.

## Limits and assumptions

* **Archive link fields.** The archive uses the replay-compat `precedent-loom/review-1` receipt with the fixture, kind, zero-based public index and receipt fingerprint described above. No fingerprint produced outside this checkout was available to compare with, so byte equality with externally generated links is by construction (same books, same field order, same hash rule), not observed. If an external generator chose other books for `verdict`, or for `airline-active`, those links are refused as `link-changed`, never guessed.
* **replay-compat's source rule.** `replay-compat/bin/replay.mjs` reports an amendment that rewords a retained clause and refuses it only with `--strict-source`. The historical airline broad (R2) and Kiro narrow (K1) amendments do, on purpose; their receipts verify, and under `--strict-source` only the `source` check fails.
* **Uploaded v1 receipts.** `openReceipt` also accepts an archived `precedent-loom/review-1` receipt. It is recomputed with the portable engine (`rcVerifyV1Receipt` in `replay-compat-model.mjs`); a receipt whose evidence was altered and re-sealed is refused, and only a verified one restores its books and selected facts. A verified receipt whose recomputed review failed is a denial: it is restored, the checks and a "Verified denial" notice list what blocks adoption, `save()` refuses with `denied-receipt` until the proposal or its Markdown is edited, and no approval is recorded. "Compare current files with the receipt" holds each slot to the v1 receipt's own `base` and `candidate` (Markdown with CRLF read as LF), so the proposal placed in the baseline slot reads as changed. Native `loom-review-receipt/1` receipts keep their own path.
* **Edition links.** The earlier edition form uses a catalog slug or rulebook fingerprint for the edition, the rulebook or candidate book fingerprint for `sha256`, and a 1-based row-major index. A link made with a different convention is refused as `link-changed`, `unknown-edition` or `bad-link`, never guessed. Amendment edition links exist only for the catalog's `broad` / `scoped` candidates, whose prior airline R8 uses `derive`; the examples and archive use the historical books with `set`.
* **Teach interaction.** In `/review` the teach interaction is the scope chooser (the same candidate method the finite engine's teaching uses), not the builder's "Ask the engine to teach" button. For a fixture that already satisfies its repair case (`airline-active`) the section opens with the reason instead of scopes.
* **Reversal.** The historical broad airline amendment reverses the saved case `preserve` (travel credit for an unused standard fare with no disruption). The desk reports it and blocks the save; the earlier expectation is never edited. The catalog README's `LA-204` case belongs to the released catalog amendment, not to these fixtures.
* Everything runs on the main thread. A book at the 50,000-assignment limit takes about 0.7 s to assess and about 1.8 s to list 64 scopes (see the benchmark). Books above the limit are refused (`bound-exceeded`), never sampled. Scopes are listed for up to 12 fields.
* Rules added by a scope use `decide` only. Derived facts can be imported and are evaluated, but the builder has no form for them.
* The `loom-case/v1` consult links of `replay-compat-codec.mjs` are not produced or opened here.
* `localStorage` can be cleared by the browser; the receipt and policy files are the durable copies.