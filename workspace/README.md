# workspace

Local discovery, decision, explanation, review and approval for finite rule books, plus two MCP servers. Node 22+, no dependencies, no network, no model calls. Run `npm test` here.

The library entry point is `src/index.mjs`.

## Where books live

The first location that holds a `*.json` book is used (a location with no book is skipped, and an env directory that is set but empty adds a warning):

1. `AS_PROMISED_RULEBOOKS=DIR`, with sources in `DIR/../policies/*.md`
2. `./rulebooks`, with sources in `./policies/*.md`
3. the package's `catalog/rulebooks` and `catalog/policies` (read-only)

To add default books, drop files into `catalog/` (see `catalog/README.md`). No code change is needed.

## File formats

| Shape | Notes |
| --- | --- |
| checked `{sha256, book}` | `sha256` is the SHA-256 of the compact UTF-8 JSON of `book`, in property order. Verified against the text as written (so integer-like keys and `\u` escapes verify). A mismatch is `checksum-mismatch`. |
| `{book, source?}` | Embedded source. A sibling `policies/<id>.md` wins if present. |
| raw `{name, inputs, derived, rules, precedents, fieldLabels?}` | |

Book: `inputs` map names to non-empty arrays of strings or booleans. `derived` is `{}`, `{name: [values]}` or a list of names. A rule is `{id, source, when, then, overrides, status}` with `then` equal to `{decide: "x"}` or `{set: {derived: value}}` (`derive` is accepted as an alias), and `status` is `approved` or `draft`. Drafts are inert. Rule ids contain no whitespace.

Labeled source is Markdown: `# name`, then one paragraph per rule, `ID. exact sentence`. Drift codes: `source-drift` (text differs), `source-missing`, `source-duplicate-label` (errors), `source-orphan` (warning), `source-absent` (warning, no document).

## Semantics

Same as `src/audit.mjs` (`test/engine.test.mjs` compares them on every input combination): approved rules only, a matching rule suppresses its `overrides`, `set` rules forward-chain until stable, disagreeing survivors are a `conflict`, no surviving decision is a `gap`. Row order never matters.

`decide` result: `{book, kind: 'decision'|'conflict'|'gap', outcome|null, deciding: [ids], facts, derived, trace: [{id, source, round, matchedFacts, effect, overriddenBy, survives, deciding}]}`. Trace order is the round a rule first matched (derivations before decisions), then id.

## CLI

`node bin/loom-workspace.mjs help` (or `help <command>`). Commands: `list`, `decide`, `explain`, `consult`, `check`, `drift`, `impact`, `preview`, `approve`, `draft`, `drafts`, `bench`.

Stdout is JSON. Exit 0 = ok, 1 = a valid report that says no (gap or conflict from `decide`, failed `check` or `drift`, a non-promotable `preview`, a refused `approve`), 2 = bad usage or unusable input (JSON error on stderr, nothing on stdout).

## Review and approval

`preview` re-checks every promise of the current book by its **facts** (case ids do not matter), lists decision changes, and returns blockers plus a `digest` that names the exact base, candidate and source bytes. Blockers: invalid candidate, `name-changed`, `expectation-edited`, `promise-not-upheld`, `gaps`, `conflicts`, `unreachable-*`, `incomplete-check`, `source-drift`/`source-missing`. A removed precedent is a warning and is still checked. Expectations are never edited; the current book's `expected` wins.

If no source is supplied for the candidate, the current `policies/<id>.md` is checked against the candidate's rules, so a stale source blocks.

`approve` needs the digest and `--reviewed-by NAME` or `--explicit-reviewed`. Under a lock (`rulebooks/.loom-lock`, stale locks taken over) it recomputes the preview, then replaces the book, its `policies/<id>.md` and `rulebooks/.approvals/<id>-<sha12>.json` together, restoring all of them if any rename fails. Retrying after success returns `already-applied`. The file keeps its format (checked books are re-sealed). The record says `attestation: {source: 'invoker', verified: false}`: the name is recorded as given, not verified. Catalog books cannot be approved.

Candidates may be checked, raw or `{book, source}` files, `loom.workspace-draft/1` drafts, or `loom.policy-draft/1` drafts from `integration/`.

## MCP

| Executable | Tools | Writes |
| --- | --- | --- |
| `bin/loom-workspace-mcp.mjs` | `list_books`, `decide`, `explain`, `consult` | nothing |
| `bin/loom-workspace-draft-mcp.mjs` | `save_draft`, `list_drafts`, `preview_draft` | only `./.loom-drafts` (or `AS_PROMISED_DRAFTS`) |

Both read the project from the server's working directory and environment, accept no paths, and expose no approve tool. Promotion is the CLI `approve`.

## Cache

`PreparedCache` (`sharedCache` is shared by the CLI and both servers in a process) is keyed by file path plus SHA-256 of the book bytes and the source bytes. A change of any byte makes a new key and drops the old entry for that file. Bounded by entries (32) and estimated bytes (32 MiB), least recently used first. The exhaustive enumeration is memoized per prepared book, so a warm `check` reads and hashes the files but does not enumerate (`stats().enumerations` shows it). Measured on a 14-input boolean book (16,384 combinations): cold check 173 ms, one uncached enumeration 114 ms, warm check about 1 ms median.

## Preparation (checked, once)

Every path that takes a book it has not seen (the workspace loader behind the CLI and both MCP servers, `prepareCandidate` for reviews and drafts, and `preparePublicConsult`) calls `prepareBook` in `src/prepare.mjs`. It runs the full structural validation, and only when there is no error compiles the book, sharing the derived-fact table the validator already built. Nothing is skipped: the diagnostics are exactly what `validateBook` returns (fields, values and order; `test/validate-differential.test.mjs` and `test/prepare.test.mjs` compare them with the original validator), an invalid book is never compiled, and the native error (`invalid-book` with `details.diagnostics`) is unchanged.

- The loader copies the book, prepares the copy, then freezes it, so the compiled book, the diagnostics and the kept snapshot describe the same bytes and a caller editing its own object afterwards changes none of them. `prepareBook` itself keeps nothing of its argument and remembers nothing between calls; an edited book is checked again.
- Freshness is unchanged: the cache key is the SHA-256 of the book bytes and of the source bytes, read on every lookup, so a same-size, same-mtime edit is a new preparation, and source drift still stops `decide`, `explain` and `consult`.
- A freshly compiled book answers its first lookup without preparing anything, builds one prepared decider on the second, and never rebuilds it (`test/prepare.test.mjs`). Longer one-shot phases were measured and rejected (see below).
- `guided/catalog-model.mjs` and `fast-bench.mjs` still validate and compile separately. The first builds three sealed books once per amendment file content and is not on a per-request path; the second is a benchmark. Both could call `prepareBook` later.

Measure it with `node src/fast-checked-bench.mjs --rounds 21 --iters 40` (add `--json` for the full per-round distributions). Each side validates and compiles a fresh clone inside the clock and traces 1, 16 or 256 distinct fact sets with JSON output; sides alternate which runs first, and each ratio is the median of paired per-round ratios. On the author's machine (Node 24, Ryzen 5 3600, 21 rounds of 40 policies, three workloads including eight unseen 61-rule programs): original validator + compile over checked prepare was 1.37 to 1.44 at 1 decision, 1.07 to 1.16 at 16 and 1.00 to 1.03 at 256. The whole entry (`prepareCandidate` with its copy and freeze, against the previous order of operations) was 1.15 to 1.18 at 1, 1.10 to 1.11 at 16 and 1.02 to 1.03 at 256. The 256-decision rows are a tie within noise (single rounds range 0.72 to 1.64). A one-off sweep of the one-shot lookup count (0, 1, 2, 3, 4, 8, 16) kept 1: a longer phase helped a policy used exactly 2 or 3 times by 7 to 19 percent but cost 3 percent (2 lookups) to 24 percent (16 lookups) at 16 decisions, and 0 cost 1.1 to 1.5 times at a single decision. Timings vary run to run; rerun before relying on them.

## Limits

- Enumeration is capped at 50,000 combinations (`--limit`). Past it `check` is `complete: false` and fails; nothing is sampled. `preview` then blocks with `incomplete-check`.
- Locks work on one machine's file system. Readers do not lock, so a reader can see a new book next to an old source (reported as drift) for the few milliseconds between the renames.
- Files above 5 MiB, more than 1,000 books, or more than 200 drafts are refused or truncated with a warning.
- Domains hold strings and booleans only. Derived facts need not declare a domain, but a declared one is enforced.
- `--cross-check` uses `../finite` when it is present and says `unavailable` otherwise.
