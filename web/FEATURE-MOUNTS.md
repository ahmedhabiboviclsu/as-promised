# Feature mount convention

The shell (`public/js/app.mjs`) mounts one panel per route. The route table is `public/js/routes.mjs`: it is the only place where a route, its panel file and its nav entry are declared. The server reads the same table for the app-shell paths (`SHELL_PATHS`). Every panel named in the table below exists in this checkout. This file is the contract between the shell and a panel.

## Panels and routes

| Route (hash) | Panel file | Core modules it may import |
| --- | --- | --- |
| `#/promises` (landing) | `public/js/pages/promises.mjs` (owned by the shell) | `/core/audit.mjs` |
| `#/review`, `#/review/new` | `public/js/features/review-workbench.mjs` | `/api/review/*` |
| `#/tables` | `public/js/features/table-panel.mjs` | `/core/finite/*` |
| `#/consult` | `public/js/features/public-consult.mjs` (rule-book interview) | `/api/consult/*` |
| `#/consult/check` | `public/js/features/replay-compat.mjs` (paste and legacy case checker) | none (portable engine in the panel) |
| `#/calculations` | `public/js/features/public-calculation.mjs` (the public calculator: consult, review, author, probe, share; opens the library example). The native calculator, `calculation-panel.mjs`, is its `nativeModule` and the section `#/calculations#consultation/tools/desk` | `/api/public-calculation/*`, `/core/calculations/*` |
| `#/calculations#consultation/...` | `public/js/features/public-calculation.mjs` (a foreign fragment shows the native desk inside it) | `/api/public-calculation/*` |
| `#/expenses` | `public/js/features/expense-panel.mjs` | `/core/expenses/*` |
| `#/imports` | `public/js/features/import-panel.mjs` | `/core/interchange/*`, `/api/import/*` |
| `#/release` | `public/js/features/release-panel.mjs` | none on the server. The browser reads GitHub only after the reviewer presses "Collect from GitHub" (the one extra `connect-src` host is `api.github.com`). |
| `#/guided` | `public/js/features/guided-panel.mjs` | `/api/guided/*`, `/api/chat` |

The path form (`/tables`, `/consult`, `/calculations`, `/imports`, `/promises` and so on) is also served as the shell and redirected to the hash form, so a pasted link works. `/booking`, `/bookings` and `/desk` are aliases of `#/guided`.

## Public links (`#loom-case/v1/...`)

A public link is a fragment. The server never sees it.

- An interview link (`#loom-case/v1/interview/...`) always opens `#/consult`, wherever it was pasted. A link written after a page (`/consult#loom-case/v1/interview/...`, `/expenses#...`) is shown as the bare link (`canonicalHash` in `routes.mjs`). The consult panel reads `location.hash` itself.
- A public expense link (`#loom-case/v1/expense/...`) always opens the expense desk (`#/expenses`, `expense-panel.mjs`), wherever it was pasted. A link written after another page is shown as `#/expenses#loom-case/v1/expense/...`. The desk verifies it before it shows any amount. It never opens the generic case viewer.
- Any other legacy case link opens the `linkModule` of the page it came with. `/consult` and `/expenses` both use `replay-compat.mjs` for legacy `loom-case` packages.
- A route can name a fragment-specific panel with `fragmentModules`. `#/calculations#consultation/...` opens `public/js/features/public-calculation.mjs`; the route's `nativeModule` (`calculation-panel.mjs`) is the last fallback, used only when the public panel file is missing.

## What a panel exports

```js
export async function render(main) { /* fill `main`, return when the first view is ready */ }
```

- `main` is the empty `<main id="main">` element. Replace its children; do not touch anything outside it.
- The shell loads the file with a dynamic `import()` each time the route is opened (cached by the browser per page load). A panel that is missing or throws never affects other routes.
- `render` may return an object with `destroy()`. The shell calls `destroy()` when the user leaves that page, before the next panel mounts. The panel must stop its window listeners there. `public-consult.mjs` does this.
- The shell sets `document.title` and moves focus to the first `h1` inside `main` after `render` resolves. Give your first heading `tabindex="-1"` and make it the page's only `h1`.
- Read route details from `location.hash`: `#/tables/anything?x=1` gives the panel everything after the area name in `location.hash`. The shell does not parse it. Use `new URLSearchParams(location.hash.split('?')[1] ?? '')`.
- If `render` rejects, the shell shows the error message in an `alert` region and keeps navigation working. Prefer rendering your own error state for expected problems.
- Announce changes with `document.getElementById('announce').textContent = '...'` (a polite live region). `import { announce, h, download } from '../lib/dom.mjs'` is available. `h` never parses markup; use it or `textContent` for any data from policy files.
- Do not mock. If a core module lacks something, say so in the panel with the module name.

## Files the server will serve

| URL | Maps to | Allowed |
| --- | --- | --- |
| `/core/audit.mjs` | `src/audit.mjs` | the public checker, unchanged. Use it for any receipt or verdict. |
| `/core/finite/<path>` | `finite/<path>` | `.mjs`, `.js`, `.json` |
| `/core/calculations/<path>` | `calculations/<path>` | `.js`, `.mjs`, `.json` under `src/`, `examples/` |
| `/core/interchange/<path>` | `interchange/<path>` | `.js`, `.mjs`, `.json` under `src/`; `.json` and `.csv` under `fixtures/` |
| `/core/expenses/<path>` | `expenses/<path>` | `.mjs` under `src/`, `data/` |
| `/api/samples/<name>` | `samples/` | the two sample files |
| `/api/capabilities` | | which core areas exist |

Never served: `test/`, `bin/`, `scripts/`, `node_modules/`, `package.json`, README files, anything outside the table above. Pages and the feature APIs are `GET`/`HEAD`; `POST` is accepted only under `/api/`. Panel code must be a browser module: no `node:` imports, no `fs`, no `process`. Relative imports inside a core module must stay within the allowed files above.

If a panel needs another file served, add it to `CORE_MOUNTS` in `server.mjs` with a test in `web/test/mounts.test.mjs` rather than working around it.

## Feature APIs under `/api/`

`web/server.mjs` finds each feature API file by name when a request arrives under `/api/`. A file is mounted on its next request, and a file that fails to load affects only its own paths.

| Path | File | Contract |
| --- | --- | --- |
| `/api/import/*` | `web/features/import-api.mjs` | `handleNodeRequest(req, res)`; read-only endpoints, only when the file exists |
| `/api/review/*` | `web/features/review-api*.mjs` | `handleNodeRequest(req, res)` |
| `/api/public-calculation/*` | `web/features/public-calculation-api.mjs` | `handleNodeRequest(req, res)`; computes replies for the public calculator and writes nothing to the workspace |
| `/api/consult/*` | `web/features/public-consult-api.mjs` | exports `API_PREFIXES = ['/api/consult/']` and `handleNodeRequest(req, res)`; `GET /books` (GET and HEAD), `POST /query` and `POST /verify` (POST with a JSON body). It computes its replies and writes nothing. |
| `/api/guided/*`, `/api/chat` | `guided/handler.mjs` | injectable provider |
| any other `/api/…` | `web/features/*-api*.mjs` | a file may export `API_PREFIXES` to limit its paths |

The contract of each file: `export async function handleNodeRequest(req, res)` returns `true` when it replied and `false` for "not mine". It checks `Content-Type`, `Origin` and body size itself. It computes and replies, and it must not write to the workspace. `interchange/src/*` imports Node built-ins in places, so browser code reaches interchange through `/api/import/*` rather than importing `/core/interchange/*` directly.

`/api/consult/*` runs on the rule books in `catalog/` and `workspace/src/public-consult.mjs`. Its reply objects are documented in `web/PUBLIC-CONSULT-HANDOFF.md`.

The `consult` row of `/api/capabilities` reports whether the replay checker is installed. The route table selects the interview panel at `#/consult` and the checker at `#/consult/check`.

## Checks the shell runs on every panel

`web/test/mounts.test.mjs` opens the Tables, Calculations and Imports areas in a real browser, by link and by pasted path. For each delivered panel it confirms the module graph loads, one `h1`, no console errors, no horizontal overflow at 390 px, and labelled controls. A missing panel file is reported as "not delivered", never as a pass. `/consult` is covered by `web/test/consult-shell.browser.test.mjs` instead: real clicks on the nav and the skip link, keyboard focus, a shared interview link, and the checker at `/consult/check`. `web/test/ui-router.test.mjs` checks the route table, the link and fallback rules, and that this document names every route and file.
