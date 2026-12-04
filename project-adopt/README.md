# project-adopt

Two things for a team adopting As Promised in its own project. Node 22.12 or later for this module, Node 20 for the generated starter. No dependencies, no network, no model calls. This module never stages, commits, pushes or publishes.

| Command | What it does |
| --- | --- |
| `init-pack <slug> <destination>` | Writes a standalone starter into a destination that does not exist. |
| `pr-report <profile> <base> <head>` | Reads two revisions and prints a plain Markdown review of changed policy files. |

Entry points: `bin/project-adopt.mjs` (subcommands), `bin/init-pack.mjs`, `bin/pr-report.mjs`. The root dispatcher routes `init-pack` here (`as-promised init-pack ...`) and the public words `pr-report BASE HEAD`, bare `setup` and `import-table CSV NAME NEW_DIRECTORY` through `bin/public-delegate.mjs` (see `docs/PUBLIC-ENTRY.md`, Project adoption). `pr-report` there accepts any Git revision `git rev-parse` resolves, not only full SHAs.

Run the tests with `npm test` in this folder (`node --test "test/*.test.mjs"`). They create and remove their own temporary folders.

## init-pack

```
node bin/init-pack.mjs shipping-credit ../my-shipping
cd ../my-shipping
node cli.mjs check
node cli.mjs serve        # http://127.0.0.1:4180/
```

- `<slug>` is lowercase letters, digits and hyphens. A malformed slug or an unknown pack exits 2. `parcel-credit` is accepted as an older name of `shipping-credit`. `--target DIR` may replace the positional destination. `--list` prints the packs.
- The destination must not exist. An existing directory (even empty), file, symbolic link, or a destination below a file is refused with exit 1 and nothing is written. If a write fails part-way, only what this call created is removed.
- The starter has no `node_modules` and needs no install. `lib/audit.mjs` is a byte-for-byte copy of the repository's `src/audit.mjs`.

### The starter (`packs/shipping-credit`)

Eight scenarios: `service` standard/priority, `arrival` on_time/late, `zone` local/remote. There is no fourth question. Priority and late earns `service_credit` by clause S2 in either zone (2 of 8 scenarios). The other six give `no_credit` by S1.

| File | Content |
| --- | --- |
| `rulebooks/<name>.json` | Checked document `{sha256, book}`. `sha256` is SHA-256 of `JSON.stringify(book)`. The book holds the inputs, the rules and two protected examples (`late-priority-remote` expects `service_credit`, `on-time-standard-local` expects `no_credit`). |
| `policies/<name>.md` | `# <name>`, then one `ID. sentence` paragraph per rule. S1 and S2 are quoted exactly. |
| `matrix/service-by-arrival.csv` | A two-axis table for the CSV workflow. |
| `cli.mjs`, `lib/`, `web/`, `test/` | CLI, server and page, and the starter's own 17 tests. |

CLI (stdout is JSON; exit 0 ok, 1 a check says no, 2 bad usage): `list`, `check`, `promises`, `cases` (all 8 decisions), `consult --set fact=value`, `seal FILE` (prints the file with its checksum refreshed, writes nothing), `matrix check|export|import|adopt`, `serve [--port N]`. `--rulebook NAME` picks a rulebook; the default is the first in name order.

### Server contract

Loopback only, never writes a file. Every request looks at `rulebooks/` and `policies/` again and reads the file contents, with no cache and no size or timestamp shortcut. A second rulebook (a sealed JSON plus its Markdown) appears in the selector without a restart.

| Route | Reply |
| --- | --- |
| `GET /api/rulebooks` | `{rulebooks:[{name, state, digest, rules, promises, problems}]}`. Always 200. `state` is `ok`, `drift`, `altered` or `invalid`. |
| `GET /api/rulebook?name=` | View with inputs, quotes and promise results. |
| `GET /api/cases?name=` | All input combinations with decision and deciding clauses. |
| `POST /api/consult` `{name?, facts}` | Consult result with `name` and `digest`. |

For the last three: 409 when a rule's quote no longer equals its sentence in the Markdown (`source-drift`, `source-missing`, `source-extra`, `source-title`; an edit of equal length with the timestamp restored is still seen), or when the book no longer matches its `sha256` (`rulebook-altered`); 422 for an unreadable or rejected rulebook or bad facts; 404 unknown name; 400 bad name or body; 403 foreign Host or Origin; 413 body over 4096 bytes; 415 wrong content type. The page ignores any reply that arrives after a newer question and compares the `digest` of each answer with the loaded rulebook. `?rulebook=NAME&service=priority&arrival=late&zone=remote` preselects.

### CSV import and adoption (explicit steps)

- `matrix import FILE.csv --out DRAFT.json` writes draft rules (`status: draft`) and refuses to overwrite.
- `matrix adopt DRAFT.json --name NEW` writes `rulebooks/NEW.json` and `policies/NEW.md` with exclusive create. Every rule stays `draft`, so it decides nothing and `check` reports the gaps until the owner approves rules by editing them and running `seal`. This module records no approval.

## pr-report

```
node bin/pr-report.mjs legacy <base> <head> [--repo DIR] [--summary FILE] [--max-combinations N]
```

`<base>` and `<head>` are each a folder, or a full 40-character commit or tree SHA read with `rev-parse`, `ls-tree` and `cat-file` from `--repo` (default `.`). A repository with zero commits works with folders or tree ids. The report writes no commit, index entry or ref, and appends to a file only when `--summary` is given. Exit 0 pass, 1 findings, 2 usage, 3 could not run (an unavailable revision, or the typed reviewer failed to load).

Output starts with `## Project adopt review: PASS|FAIL|NOT RUN`, then the profile footprint (counts per kind, files outside the footprint that differ), each reviewed file with its promises, and the findings. Untrusted text is escaped or placed in inline code spans.

### Profile `legacy` (data in `src/profiles.mjs`, documented in `integration/templates/project-adopt-profile.json`)

The profile is read from this module on the base revision, so a pull request cannot change how it is reviewed. Files may sit under any folder prefix.

- Finite: `rulebooks/<name>.json` with its source in `policies/<name>.md`. The JSON may be a checked document `{sha256, book}`, a raw book `{name, inputs, rules, precedents}`, or `{book, source}`. The Markdown is the source; an embedded `source` is used only when no Markdown exists. CRLF is accepted.
- Calculation: `calculation-policies/<name>.json` with `<name>.review.json`. A policy with `format: "loom-typed-1"` is reviewed by `typed/public-review.mjs` (`reviewPublicTyped`) with the profile `{mode, cases}`; any other policy is the native dialect with a `calc-cases/1` review file.

Only files that differ between base and head are reviewed. The base side supplies the protected expectations.

Rejected (exit 1): a rule with `status: "draft"` that the base did not already hold (`draft-rule-open`: a draft decides nothing, so CI never activates it silently; review it with `as-promised preview`, and the owner approves it in a follow-up change; a draft identical in the base is the warning `draft-rule-pending`, a draft approved in the head the warning `draft-rule-activated`); the optional `calculation-policies/<name>.rates.csv` deleted, unreadable, with a protected or expected case removed or edited, a protected rate altered, an expected case unmet, or no longer matching the typed policy's rates table or the review file (see Rates CSV); a rulebook or policy deleted; a protected precedent or case removed; a protected expectation edited; a rule change that makes a base promise fail; a quote that differs from the Markdown, a missing Markdown file, or a stale `sha256` in the head; a typed change with no expected value that adjudicates it; a typed review mode relaxed from exhaustive to examples. Accepted: no change, formatting-only change, a new rulebook whose own promises hold, and a typed numeric change that the head's review file adjudicates with expected values.

### Rates CSV (optional companion of a calculation policy)

`calculation-policies/<name>.rates.csv` is the rates CSV of `typed/public-author-rates.mjs` (`type,name,category,from,through,current,proposed,date,expected,...`). It is evidence the owner approved, so it is reviewed whenever it, its policy or its review file changes (also when it is the only file left). Findings: `rates-csv-removed`, `head-rates-csv-malformed`, `rates-protected-removed`, `rates-protected-edited`, `rates-protected-rate-altered` (a `protected` row must still get its amount from the head rates, before and after), `rates-expected-removed`, `rates-expected-unmet`, `rates-csv-policy-stale` (the policy's `rates` table equals neither the CSV's current nor its proposed amounts; skipped, with an info note, when the policy has no `rates` table) and `rates-csv-profile-stale` (a review case of the same name no longer has the CSV case's facts or amount). A changed amount of an `expected` row is the warning `rates-expected-changed`. A base CSV that does not parse protects nothing and is a warning.

### Case provenance

A review case may carry members beyond `id`, `facts`, `expected`, `deciding` (for example `source`, `approvedBy`). The typed reviewer accepts only the four, so the rest is read here and not passed on. If the head changes such a member or deletes it, the report says so (`base-case-provenance-changed`, `base-case-provenance-removed`, warnings) and the promise row's state is `evidence-changed` with `holds` true. Deleting the case is still `base-promise-removed`.

Typed review files are the one place where a changed `expected` is a warning (`base-case-expectation-changed`), not an error, because that is how a reviewed change is recorded. Dropping an expected key, changing facts or removing a case is an error. The owner should confirm such warnings; no approval is recorded.

## Limits

- The module's own git source reads one full SHA per side and rejects branch names and short SHAs. The root `pr-report` resolves such a name to its full commit id first, with read-only `git rev-parse`, and passes that id on.
- Whole-space comparison of a finite rulebook runs only up to `--max-combinations` (default 20000); beyond it only named promises are checked and the report says so.
- Calculation policies are compared only through named promises and cases, not exhaustively (typed `exhaustive` mode excepted).
- If the typed review module (`typed/public-review.mjs`) cannot load, the report exits 3 instead of passing.
- The starter's server has no authentication and no TLS. It is meant for a local machine.
- Browser parity is tested with headless Edge or Chrome and is skipped, visibly, when none is installed. The page was not tested with Firefox or Safari.
- Not tried here: running the GitHub workflow template on GitHub.
