# shipping-credit

A small standalone rulebook. Needs Node.js 20 or later. No install step, no dependencies, no network.

Three questions, eight scenarios: `service` (standard, priority), `arrival` (on_time, late), `zone` (local, remote). A late priority shipment earns `service_credit` in either zone (clause S2). Everything else is `no_credit` (clause S1). Two protected examples record outcomes the policy owner approved; `node cli.mjs check` fails if the rules stop honoring one.

## Files

| File | Holds |
| --- | --- |
| `rulebooks/<name>.json` | `{sha256, book}`: inputs, rules, protected examples. `sha256` is the SHA-256 of `JSON.stringify(book)`. |
| `policies/<name>.md` | The policy sentences, `ID. sentence`. Each rule's `source` must equal its sentence here. |
| `matrix/service-by-arrival.csv` | A two-axis table you can edit in a spreadsheet. |

`lib/audit.mjs` is a byte-for-byte copy of the promise checker this starter was generated with. Do not edit it.

## Commands

```
node cli.mjs list                       # rulebooks found now and their state
node cli.mjs check                      # quotes match the Markdown, all 8 combinations decide once, protected examples hold
node cli.mjs cases                      # all 8 scenarios with decision and deciding clause
node cli.mjs consult --set service=priority --set arrival=late
node cli.mjs seal rulebooks/x.json      # prints the file with a fresh sha256; writes nothing
node cli.mjs serve                      # http://127.0.0.1:4180/
npm test
```

Exit codes: 0 ok, 1 a check says no, 2 bad usage or input.

## Add a second rulebook

Put `rulebooks/<name>.json` and `policies/<name>.md` next to the first. The running server finds them on the next request and the page offers them in the selector. If a quote in the JSON stops matching the Markdown, or the book no longer matches its `sha256`, the server answers HTTP 409 for that rulebook straight away, even when the edit keeps the same file size and timestamp.

## Change a rule safely

1. Edit the sentence in `policies/<name>.md` and the same text in the rule's `source`.
2. Run `node cli.mjs seal` on the file and save the output.
3. Run `node cli.mjs check`. A failing protected example is a finding for the policy owner, not something to edit away. Only the owner decides that an expected outcome should change.

## CSV workflow

```
node cli.mjs matrix check matrix/service-by-arrival.csv
node cli.mjs matrix export --rows service --cols arrival --set zone=remote
node cli.mjs matrix import matrix/service-by-arrival.csv --out draft.json   # draft rules; refuses to overwrite
node cli.mjs matrix adopt draft.json --name from-csv                        # explicit step; writes a new rulebook, rules stay draft
```

Import adopts nothing. Adoption writes only new files and leaves every rule `draft` (inert) until the owner approves them.
