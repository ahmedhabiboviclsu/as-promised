# Calculation worksheet

The booking worksheet opens at `#/calculations#consultation/tools/desk`. The public calculator at `#/calculations` opens the library late-fee example and loads the worksheet when the desk is selected.

## Worksheet panel

`web/public/js/features/calculation-panel.mjs` exports `render(main, options?)`.

`render(main, options?)` is `async`. It replaces the children of `main`, resolves to `{ ok: true }` once the sample ledger is on screen, or `{ ok: false, error }` after showing a plain alert when the engine cannot be loaded. It never throws for a missing mount. Options (all optional, used by tests):

| Option | Default | Meaning |
| --- | --- | --- |
| `base` | `/core/calculations/` | URL prefix relative to the application root, including the project directory on GitHub Pages (trailing slash added if missing) |
| `storage` | `window.localStorage` | `Storage`-like object for "Save in this browser"; `null` disables it |
| `now` | `() => new Date()` | clock used for the saved-at time |
| `engine` | loaded from `base` | already-imported engine module (skips the import) |
| `fetchJson` | `fetch` | `(url) => Promise<object>` used for example policies |

The page uses the shell's `#announce` live region when present, `h`/`download`/`announce` from `lib/dom.mjs`, `lib/format.mjs`, `lib/kit.mjs` and `lib/sha256.mjs`, and loads `calculation-panel.css` from next to the module (same-origin `<link>`, so the strict CSP still holds). `MOUNT_CONTRACT` is exported from the module for the same information.

## Calculation assets

The worksheet loads the engine from `core/calculations/src/index.js` and the selected policy from `core/calculations/examples/<id>.json`, relative to the application root. The bundled policies are `booking`, `library`, `ceiling-voucher`, `deadline` and `half-cent`.

On the local server, `CORE_MOUNTS` in `web/server.mjs` allows GET and HEAD for `.js`, `.mjs` and `.json` files under `calculations/src/` and JSON files under `calculations/examples/`. The Pages build copies those assets under its project directory. The worksheet evaluates each row in the browser.

## Working with the worksheet

- First run loads the booking example with three sample rows; results, deciding sources and rounding appear with no clicks.
- Example policies, or five no-code forms (dated rate, tiers, pro rata refund with exceptions, late fee with grace and cap, ceiling then credit) built by the engine's `authoring.js` helpers. Exact rounding mode is chosen on the form.
- Ledger: editable rows with typed fact inputs, line-item tables, dates, "Unknown" per fact (engine `prove`), an optional expected result (engine `counterexamples`), and totals added by the engine per currency.
- Save in this browser (`localStorage` key `loom.calculations.saved/1`) or download `*.calculation.json` (`loom-calculation/1`, SHA-256 fingerprint, form values, inputs, recorded results). Opening verifies the fingerprint, validates the policy and recalculates every row; a failed check refuses the file, a changed result opens with a warning. A bare policy JSON also opens.

## Tests

```
node --test web/test/calculation-panel.test.mjs     # pure modules against the real engine
node --test web/test/calculation-browser.test.mjs   # uses the automation Chromium named by LOOM_BROWSER
node --test calculations/test/*.test.js             # core
```
