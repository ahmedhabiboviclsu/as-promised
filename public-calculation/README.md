# Public calculator (`/calculations#consultation/...`)

A browser calculator for public `loom-typed-1` policies (inputs, cited steps, outputs), built on the browser-safe runtime
`typed/public-runtime.mjs`, the explore layer `typed/public-explore*.mjs` and the review engine `typed/public-review*.mjs`.
It runs in the page. The server only hands out bundled policies and runtime files and can replay a case or a returned proof
as a second opinion. Node 22.12+, no dependencies, no network beyond the local server, no model calls.

| Part | Files |
| --- | --- |
| Adapter helpers (pure, browser-safe, imported by the page, the offline file and the tests) | `public-calculation/*.mjs` |
| Server half | `web/features/public-calculation-api.mjs` (mounted by `web/server.mjs` by name) |
| Page | `web/public/js/features/public-calculation*.mjs` and `public-calculation.css` |
| Tests | `public-calculation/test/*.test.mjs`, `web/test/public-calculation-api.test.mjs`, `web/test/public-calculation.browser.test.mjs`, `web/test/public-calculation-binding.browser.test.mjs` (archived binding, codes, packages, lists, finder, offline, native routes; desktop and mobile) |

```
node --test public-calculation/test/*.test.mjs web/test/public-calculation-api.test.mjs   # 38 tests, no browser
node --test web/test/public-calculation.browser.test.mjs                                  # 17 tests, automation Chromium (LOOM_BROWSER), skips with a reason if none
```

## URLs

The calculator is the `/calculations` page (`routes.mjs` of the shell points that route at `public-calculation.mjs`; the native desk, `calculation-panel.mjs`, is its `nativeModule` and the Native desk section). The bare page opens the same view as `consultation/` and keeps its address. A normal pasted URL works
(`/calculations#consultation/...` is rewritten by the shell to `#/calculations#consultation/...`).

| URL fragment | Opens |
| --- | --- |
| `consultation/` | Consult, default example (library, after) |
| `consultation/<example>/<section>` | Consult a bundled policy. `<example>` is one of the seven names, `<section>` is `before`, `after` or `broad` |
| `consultation/<example>/<section>/<code>` | The same, reopened from a case code. The code must verify against that exact policy document |
| `consultation/native/<example>/<section>[/<code>]` | The deliberate separate choice: the native exhibit (`typed/examples-public/index.mjs`) with the native code of `case-code.mjs`. A code of one edition is refused by the other |
| `consultation/draft/current` | Consult the working policy (see Author) |
| `consultation/tools/<tool>[/<example>/<section>]` | `review`, `author`, `probe`, `share` on a subject, or `desk`. `.../<tool>/native/<example>/<section>` keeps the native edition |

Any other fragment under `consultation/` shows the native calculation desk, so an old or foreign link never hides it.
`public-calculation/routes.mjs` parses and formats these (`parseFragment`, `formatFragment`, `parseHash`, `hashFor`).

## Sections

One sub-navigation (`public-calculation-subnav.mjs`, importable on its own) links all six. Sections are separate files and load on first use.

- **Consult.** Facts and a goal are reopened, the exact next question is shown with the step that asks it, the answer is cited
  (deciding step and its source text, and whether it was run on the facts or holds in every tested completion), unused
  branches on request. Answering until nothing is left to ask finishes the case. A case opened from a code can return a proof. A finished case can be kept as an owned precedent.
- **Review.** The seven bundled before/after examples (and the library `broad` variant) and the owner's own amendments.
  Shows verdict, losses (protected precedents and profile expectations the amendment breaks), changed outputs, evidence-only
  changes (same output, different deciding step), changes no expectation authorizes, and the reach of the edit: which cases
  exercise each edited step and each changed rate row or calendar, and anything no case reaches. Lists page 25 at a time.
- **Author.** A no-code form (fixed, full, percentage, percentage with minimum and cap, dated percentage, dated amount), a form file
  (several outputs, variants by case), a CSV of effective-dated rates (up to 20,000 rows), a JSON editor that compiles with the real runtime, amendments
  (reword a step, add or replace a rate row, replace a rate table from a CSV) and import of a policy file or a verified portable case.
  The result is the working policy, kept in this page and in `localStorage` under `loom.publicCalculation.draft/1` together with the named cases (the review profile) and, for a rates file, the result that produced it. Coming back to Author, reloading, or opening Review against its base shows those cases and the downloads again; editing the policy keeps the named cases while its base is unchanged and drops the result that no longer describes it. The owner form (below) is the no-code way to write paired conditional calculations.
- **Probe.** What would change the answer (one or two inputs, optional wanted value), what one input does with exact boundaries,
  and a search over two inputs for counterexamples where changing both gives an answer neither change explains. The owner picks the
  intended outcome per counterexample and may save it as a precedent; nothing is saved by the search itself.
  **Paired probe** (in the same section, below). The before and after revisions run on the same probes at once, with the
  ordered probe (`typed/public-explore-ordered.mjs`, the search the typed-probe CLI runs). Pairs of inputs are optional and start
  with the pairs used in an edited clause. It shows tried, changed, unchanged and evaluation-error totals and the witnesses, with the
  outputs that changed and the deciding clause the engine reports for each output, including outputs whose value stayed the same. A
  witness opens in Consult. The owner may save a witness as a named case: the expected value is typed by the owner for any output of
  the after policy and is stored as typed. The case is added to the working review profile only, never changing a saved case, and
  an expectation the policy does not give is kept and the review reports it as lost. The working review downloads as JSON.
  Helpers: `public-calculation/pair-probe.mjs` (typed parsing, add-only named cases, deciding-clause comparison).
- **Share.** A compact case code, a validated portable case, one offline HTML calculator, and checking a returned proof.
- **Native desk.** `calculation-panel.mjs`, unchanged, with its five no-code forms, inside the same sub-navigation. Its own page `#/calculations` is untouched.

## Editions and case codes

An example name resolves to the **archived edition** by default: the owners' authored policies of `typed/examples-public/archived.mjs`
(`loadArchivedPublicExample(name, section)`), the exact documents the archive digests, the shared codec and the CLI/MCP adapters use.
`GET /api/public-calculation/example/<name>` serves them (`?edition=native` serves the current authored exhibit). The review profile and
sample facts are the registry's; the archived documents answer them the same way.

A **case code** is the shared replay-compat reference code (`web/public/js/features/replay-compat-codec.mjs`: `rcEncodeCase`,
`rcDecodeCase`). `reference-code.mjs` is the adapter (`encodeCase(policy, { facts, goal })`, `decodeCase`, `tryDecodeCase`, `openPackage`)
and implements nothing: it maps the shared reader's refusals to `NOT_AUTHENTIC`, `OUT_OF_DOMAIN`, `BAD_FACT`, `BAD_ARGUMENT`, `BAD_CODE`. The tag
covers the exact bytes of the policy document, so another version (`before`/`after`/`broad`), another edition, one changed character of
policy text, an edited or non-canonical code and a value outside the declared domain are all refused; the answer is recomputed after every
decode. Two real examples: `library/after/bQDv0wnX6M6UzEJe9c-yMhA` (no answers; asks for `returned`) and
`library/after/MfAnrKSbxuy5CtzaDQ_YFxEBAQ` (`kind=book`, goal `feeCents`). The server serves the three shared files under
`/api/public-calculation/m/web/public/js/...` (an explicit allow-list) so the page and the offline bundler resolve their relative imports.

A code with no goal means every output; the goal picker has an *Every output* choice. A fresh start asks about the example's main output.
`consultView(program, facts, goal, { allOutputs })` treats a goal of `null` as the person's choice of every output only with `allOutputs: true` (the panel and the offline page always pass it); without it `null` still means the policy's default goal. A signed case with no goal therefore stays on every output in the offline page (goal picker *Every output*, all outputs listed, the question and completion count for all of them, "Finished" only when nothing is left to ask for any output). An authored question carries its prompt and reason and, only when its owner wrote one, a `clause`; the step it was reached through is `evidence` and is shown apart ("Execution evidence, not a citation by the question's author"), never as "Asked by".

**Loading.** Opening a bare chooser loads only `model`, `controls`, `routes` and the three typed consult modules (`public-explore-prepare`, `-consult`, `-detail`) with their dependencies. The case codecs (`reference-code`, native `case-code`), the return proof (`share`) and the probe, what-if and case-sealing engines are separate `closures` groups (`codec`, `native`, `return`, `probe`, `share`) announced and imported only when a code is opened or made, a proof is returned or that section opens.

**Editing.** The consult form, the answer panel and the next question are drawn once. An edit moves values into the same controls (`sync` in `controls.mjs`), rewrites only the outputs, citations and counts that changed, and keeps the input, the *Apply answers* button, their focus and the caret.

The **native code** (`case-code.mjs`, the earlier bit-packed layout, 24 characters for a library case) stays for the deliberate native edition only
(`consultation/native/...`, the *Open the native exhibit and its native code* control in Consult). It is not used for the public edition.

## Lists

A list input has three states, and the editor keeps them apart: a blank field is *not answered* (the fact is missing and the policy asks for it),
`No items` ticked (or `[]` typed) is the *known empty list* (the fact is `[]`: the invoice gives USD 0.00 by I4, 0 services by I2, no hardware by I3),
and lines are the items. A reopened case, a code, a sealed case and the offline file keep the difference.
## Sharing

- **Case package** (`package.mjs`): `readSharedCase(textOrObject)` reads a `loom-typed-case-1` or a `loom-case-package-1` (the shared reader expands the packed policy and checks its code), seals it, replays it and returns the computed answer. A damaged file is refused with the failing check named and no answer. The Share section's *Check a case you were sent* shows the answer with its citations.
- **Portable case** (`share.mjs`): `portableCase(policy, facts, { goal })` seals a `loom-typed-case-1` (`typed/public-case.mjs`) and replays it
  before returning it. `readPortableCase(text)` replays an incoming one (`shape`, `fingerprint`, `policy`, `goal`, `facts`, `answer`) and
  never trusts the recorded answer. `caseId(c)` reads `fingerprint` (current) or `hash` (earlier format).
- **Offline calculator** (`bundle.mjs`, `offline-app.mjs`): `collectModules('public-calculation/offline-app.mjs', readText)` walks the import
  graph (typed runtime and explore, `model.mjs`, `controls.mjs`, `share.mjs`; no review engine, no node adapter) and `buildOfflineHtml({ title, policy, case?, request? }, files)`
  returns one HTML file (about 215 KiB). A classic inline script turns each module into a blob URL in dependency order and imports the page; a
  CSP meta tag allows no network. Opened from `file://` the page verifies the fingerprint and the case, shows the exact next question with its
  citation, lets the recipient answer and finish, recomputes with new inputs, and writes a return proof. An optional part that is absent (for example the completion count of a policy with open inputs) is left out of the page, never printed as the text `null`.
- **Return proof** (`share.mjs`): `requestOf({ sealed } | { code, example, section, policy })` names what was sent; `buildReturn(request, finishedCase)`
  gives `loom-public-calculation-return-1 { format, request, response, proof }`; `verifyReturn(proof, { policy, sent })` lists the checks `shape`,
  `proof`, `response` (replay), `policy`, `owner-policy`, `goal`, `facts-kept`, `finished`, and `origin` when `sent` is given. The digest is unkeyed SHA-256: it
  detects editing and accident and does not identify the recipient.

## Authoring (`forms.mjs`)

`authorPolicy(form, { csv })` -> `{ policy, fingerprint, notes }`. The form has the fields of the typed-workflows form (`name`, `currency`, `rounding`,
`facts`, `outputs[{ id, source, amount | percent + of | rates, floor, cap, capSource, variants }]`) and the same CSV header
(`output,from,to,amount,percent,source`), so one file feeds both authoring paths. Differences in the public dialect, all refused with a reason: rounding
`up` and `half_down` do not exist; a gap between dated rows is an error (typed-workflows only warns); percentages are exact (`amount x percent x 10^4 / 10^6`, one rounding).
Each amount, floor, cap and rate row keeps its own source; the final step is a `choose` that selects the floor or cap only when it binds, so `deciding` names what really decided.
`typed-workflows/` is used only by a test that evaluates every template through both authoring paths over a grid and compares the amounts.
`amendPolicy(policy, { steps, rates })`, `importRates(policy, table, csv)` change sources and dated rows and never the schema.

## Owner form (`owner-form.mjs`, `public-calculation-owner.mjs`)

The Author section opens with **Paired calculation, no code**: labelled controls for a calculation and a change to it that applies to
some cases and not others. A person names the policy, the result, the money amount (currency from a list, rounding from a list),
the category and its options, and the part, the whole and the unit of a proportion; writes the current and the proposed source text;
sets the proposed rule's scope (one option, or all of them); and enters Changed and Protected cases with the expectation of each.
No JSON, no code, and no wording, amount, category or unit is built in: the blank form is empty and an expectation is never filled
in from a calculation.

`owner-form.mjs` is the adapter (pure, browser-safe): `buildOwnerWorkspace(form)` returns the same `{ title, description?, before, after,
profile, facts }` workspace `typed-author` writes. `before` is `money x part / whole` rounded once (`scaleByRatio`, cited with the current
text); `after` keeps that step and adds the full amount (cited with the proposed text) chosen by a `choose` where the category is in the
scope. Both declare exactly the same four inputs (category enum, money, part, whole as integers). Protected cases are precedents of
both policies; changed cases are profile cases the proposal must meet. Field names are derived from the labels (`Fee paid` becomes
`Fee_paid`, with the label kept in `fieldLabels`). `ownerFormProblems(form)` lists what is missing per control, `describeOwnerWorkspace`
and `compareFacts`/`tryValues` give the actual answers of both policies (never an expectation), and `formFromWorkspace(ws)` recovers
the form from a workspace it wrote (a rebuild must reproduce the workspace member by member, otherwise the answer is `null`).
The numbers, the review and the receipt are the shared ones (`typed/public-runtime.mjs`, `typed/public-author.mjs`).

After **Build and review** the proposed policy is the working policy with the current one as its base and the named cases as its review
profile, so Consult, Review (it judges those named cases), Probe and Share open with it. The panel shows the review, a before-and-after
table of every case on the same four facts (expected, current, proposed, deciding sentence), a "Try other values" comparison, and
downloads: the workspace JSON and the review receipt (read by `typed-author`, `typed-init`, `typed-replay`), the offline calculator
(one HTML file, the proposed policy with its runtime) and the before-and-after calculator page of `typed-init`. A workspace the form
wrote opens in the form again from the Import control.

**Approval** is the owner's own act: a name and a button, only while the review passes. It covers one revision (the receipt
fingerprint, which covers both policies, their wording and the expectations). A failing review blocks it ("Approval blocked"); after any
edit the status says the form changed since the review, and a rebuilt revision shows "Requires approval" next to the last saved
approval (who, when, which revision) so the next reviewer can tell it does not cover this revision. The record is kept in this
browser's local storage and means nothing more than that. Limits: the part and the whole are whole numbers of the unit (the public
dialect's `scaleByRatio` takes integers), the category has at least two options, and the proposed rule is the full amount.

## Review helpers (`amend.mjs`)

`summarizeReview(result)`, `reviewAmendment(before, after, profile?)`, `sampleProfile(policy, { limit, also })` (finite domains in full, open numbers at their bounds and
thresholds, open dates at every rate-row and holiday boundary, rows edited by the amendment never thinned away), `markIntended(profile, changes)`,
`addPrecedent(policy, { id, facts, expected })`. A precedent that disagrees with the policy today is saved and reported as lost until the policy is fixed.

## Server API (`web/features/public-calculation-api.mjs`)

`export const API_PREFIXES = ['/api/public-calculation/']`, `export async function handleNodeRequest(req, res)` (true when it replied). Read-only.

| Request | Reply |
| --- | --- |
| `GET /examples` | `{ format, examples[{ name, title, description, sections, expect, inputs, outputs, primaryGoal, fingerprints }], modules{ base, typed, helpers }, closures{ consult, codec, native, return, probe, review, author, share } }`. `closures` lists the modules each part needs, dependencies first, for `modulepreload` |
| `GET /example/<name>` | `{ format, name, title, description, sections, policies{ before, after, broad? }, fingerprints, profile, facts }` |
| `GET /m/typed/<file>.mjs`, `GET /m/public-calculation/<file>.mjs` | The module (`text/javascript`, `ETag`, `Cache-Control: no-cache`, 304 on `If-None-Match`). Only `typed/public-*`, `errors`, `numeric`, `dates` without a `node:` import, `process` or `require`, and every `public-calculation/*.mjs` except `*-node.mjs` |
| `POST /replay` `{ case }` | `{ ok, checks, refused, subject, engine }` (`replayTypedCase` on the server) |
| `POST /verify-return` `{ proof, policy?, sent? }` | `{ ok, checks, outputs, deciding, engine }` |

POST needs `Content-Type: application/json`, a same-origin `Origin`, at most 8 MiB. Errors are `{ error: { code, message } }` with 400, 403, 404, 405, 413, 415 or 422.

## Mount contract (shell side)

```js
import { render, mount } from './features/public-calculation.mjs';
await render(main);                       // shell contract; resolves with { ready, ctx, getState(), destroy() }
```

`mount(main, { fetch?, location?, history?, storage?, runtime? })`. One `h1` (`Public calculations`, `tabindex="-1"`; in the desk view the native `h1` is the only one).
The panel adds no window or document listener; `destroy()` removes its stylesheet link (`#pcalc-css`) and its `modulepreload` links. Test hooks are `data-testid`
attributes and `main.dataset.publicCalculation` (`loading`, the section id or `error`), `main.dataset.pcReady` (`'true'` when the section is on screen) and `main.dataset.pcBoot` (ms to first section).

The shell opens `public-calculation.mjs` at `#/calculations`. A `#consultation/...` fragment selects an example or a tool. The worksheet at `#/calculations#consultation/tools/desk` loads `calculation-panel.mjs`. The finder lists the examples and tools in `CALCULATOR_DESTINATIONS`. [Web routes](../web/FEATURE-MOUNTS.md)

On the local server, `web/features/public-calculation-api.mjs` handles `/api/public-calculation/*`. GitHub Pages uses the same handler in the browser. The npm package includes `public-calculation/`, and the repository test runner includes its suite. Run it from the root with `node scripts/test-all.mjs --only public-calculation`.

## Limits and what is not claimed

- Compact codes cover the declared domains; a list of many items still encodes but is no longer compact (up to 4 KiB). Facts must be inside the declared bounds.
- A policy can be reviewed up to 1,000,000 bytes (roughly 9,000 rate rows) and 8,192 cases; the sample profile samples at most 2,000 cases, so a review of a large table checks the rows the amendment touched and an even spread of the rest, not every row. A rate table of up to 20,000 rows can be built.
- Review compares `before` and `after` over a finite profile. For a bundled example that profile is the example's own (exhaustive for library and calendar). For the owner's amendments it is a sample, and "reach" says which edited source or row a sample case exercised.
- Fingerprints, case digests and return proofs are unkeyed SHA-256. They detect accident and editing; a replay recomputes the answer so an edited answer fails even with a recomputed digest. They do not authenticate a person.
- The offline file runs the bundled runtime copy. It proves itself consistent (fingerprint and replay), not that the runtime is right.
- "Intended" and "my precedent" are the browser user's choices, kept in this page. They are not recorded as anyone's approval, and a protected precedent cannot be marked intended from the review.
- The panel depends on the typed explore contract as of this checkout: `consultPreparedTyped` (compact public answer), optional `consultDetailedTyped` (outcome partitions and the engine's question text), `probeTyped`, `whatIfTyped`, `sealTypedCase` with only `{ goal }`, and the case digest key `fingerprint`. A change there needs the matching change in `model.mjs`/`share.mjs`.
