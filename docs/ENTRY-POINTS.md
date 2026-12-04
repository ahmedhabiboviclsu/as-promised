# Entry points

Run these from the checkout root with Node 22.12 or later. None of them installs a package or makes a network call.

## npm scripts

| Script | Runs | What it does |
| --- | --- | --- |
| `npm run loom -- <words>` | `scripts/repo-loom.mjs` | The front door (`bin/as-promised.mjs`) with this checkout's catalog as the rule book folder. |
| `npm run check` | front door `check` | Checks every book in `catalog/rulebooks`. Prints one JSON array. Exit 1 if a book has a finding. |
| `npm run drift` | front door `drift` | Compares each book's rules with its Markdown source. |
| `npm run decide -- LA-482` | front door `decide` | Shows a sample booking decision with its cited rules. |
| `npm run decide -- --book B --set input=value` | `workspace decide` | Decides one fact set against one book. |
| `npm run impact -- --book B --candidate FILE` | `workspace impact` | Compares a candidate with the current book. Writes nothing. |
| `npm run approve -- --book B --candidate FILE --digest HEX --reviewed-by NAME` | `workspace approve` | Replaces a book. The workspace module documents a refusal for books from the packaged catalog (`workspace/README.md`). An identical candidate is a no-op. Run it only for an approval the owner gave. |
| `npm run guard` | `bin/loom-guard-hook.mjs` | Kiro hook. Reads one hook event on stdin. Exit 2 blocks. It blocks every event until its guard files are installed (see below). |
| `npm run mcp` | `bin/as-promised-mcp.mjs` | Read-only Kiro Power MCP server on stdio. |
| `npm run pr-report -- BASE HEAD` | front door `pr-report` | Read-only review of two commits with the `legacy` profile. Exit 0 pass, 1 findings, 2 usage, 3 could not run. |
| `npm run power:local` | `power/scripts/build.mjs`, `power self-check`, `power path` | Regenerates the Power's vendored code, checks it against its manifest, and prints the folder to import into Kiro. |

`check` and `drift` run every book. `decide`, `impact` and `approve` need `--book` when more than one book exists.

A bare `npm run loom -- check previous.json later.json` keeps the old two-file promise check (`promise-audit`). The `check` script never uses that path.

## Policy review workflow

`.github/workflows/policy-review.yml` runs on `pull_request`, with `contents: read`.

- It checks out the base commit and runs `project-adopt/bin/pr-report.mjs legacy` from that checkout. The reviewer and its profile come from the base, never from the pull request.
- The pull request head is fetched as git objects. It is never checked out or run.
- Policy files reviewed: `catalog/rulebooks/*.json` with `catalog/policies/*.md`, and `calculation-policies/*.json` with their `.review.json` files. The step fails before the review if one of those folders is missing on the base.
- The report goes to the job summary, followed by the reviewer's exit code. Any code other than 0 fails the job.

Verified locally on throwaway git objects in a temporary repository (see `test/policy-review-workflow.test.mjs`):

- A change that makes unused standard fares refunded in full reverses the base promise `preserve`. Exit 1, `FAIL`.
- A formatting-only change to `catalog/rulebooks/engineering.json` passes. Exit 0, `PASS`.
- A change to `catalog/README.md` is not reviewed as policy. Exit 0.

Not verified: GitHub has not run this workflow. Its action references use version tags (`@v4`), not commit SHAs, because no SHA could be checked without network access.

## Kiro workflow guard

`npm run guard` needs `loom/guard/` files in the project it protects. Create them with `node integration/bin/loom-integrate.mjs setup --target <project> --kiro-guard --apply`. Until then the hook blocks with `unusable-guard-files`. That is the intended fail-closed behavior. This checkout does not install the guard.
