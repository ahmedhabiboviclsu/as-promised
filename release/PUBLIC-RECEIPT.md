# Public submission receipt (`release/public-receipt.mjs`)

The compact exchange format for the submission preflight, shared by the root CLI (`as-promised preflight ...`)
and the `#/release` panel. The native receipt (`loom.release-receipt/1`, see `release/cli.mjs`) is richer and stays
the format of record inside the tool. A public receipt records evidence. It never says a submission is approved or
eligible, and it says nothing about winning.

## Format (exact)

```
{ "format": "precedent-loom:kiroween-resurrection:2026:v1", "snapshot": {...}, "answers": {...}, "sha256": "<64 lowercase hex>" }
```

- `sha256` = lowercase hex SHA-256 of the UTF-8 bytes of `JSON.stringify({format, snapshot, answers})` (compact,
  keys in that order, nested keys in the order the document has them). White space in the saved file is free;
  key order inside `snapshot` and `answers` is not. The digest is checked against the contents exactly as parsed.
  Nothing is trimmed, re-ordered or normalised before that check, and the receipt that is shown, replayed or
  exported again is that same object.
- `snapshot`: `mode` (`local`|`github`|`example`), `repository` (1 to 200 chars), `revision` (`null` or a full
  lowercase 40 or 64 hex commit SHA), `collectedAt` (ISO 8601 with zone), `issues` (at most 50 plain strings of at most
  1000 chars, written `"<severity>: <message>"`), `observations` (exactly `publicRepo`, `licenseFile`, `githubLicense`,
  `kiroTree`, `readme`, `ignoreReview`, each `{status: found|missing|unknown, detail: string <= 2000}`).
- `answers`: `app`, `youtube` (strings, at most 2048), `seconds` (`null` or any finite number from 0 to 86400,
  both included), `durationSource` (`"entrant"` or `"selected file"`, with or without `seconds`), `kiroEvidence`,
  `notes` (at most 5000), `confirmations` (a **partial map**: any of `appTest`, `videoPublic`, `videoContent`,
  `kiroUse`, `material`, `ignored`, `original`, `devpost`, each `"yes"` or `"no"`).
- A key that is left out of `confirmations` was not answered. It is never read as `"no"` and never written as one:
  a blank or "unsure" answer is simply absent on capture, export, import and display. An explicit `"no"` is a
  declined statement and blocks. A `"yes"` is the entrant's own statement.
- The blank packet is `{"app":"","youtube":"","seconds":null,"durationSource":"entrant","kiroEvidence":"","notes":"","confirmations":{}}`.
- Anything else is denied: extra or missing keys, an unknown confirmation key, wrong types, numbers out of range,
  control characters, over-long text, a wrong digest, more than 64000 decoded characters. Nothing is repaired, and
  a denied file restores nothing.
- The size limit counts decoded characters, not bytes. Files are read as UTF-8, UTF-8 with a byte order mark,
  UTF-16 little endian or UTF-16 big endian (with a byte order mark, or without one when the first byte pair shows
  the order), which is what a Windows shell writes. `decodeReceiptBytes(bytes)` does this in Node and in the browser.

## Summary

A valid receipt gives two assessments. Both are computed from the receipt alone and neither is stored in it.

- `summary` is the **recorded v1 verdict** (`releaseSummary`). Import, browser reopening, offline replay and the CLI
  `preflight-replay` JSON return this one. The rules are in "Recorded v1 verdict" below.
- `healthSummary` is the **current health check** (`summarizePublic`). It can be stricter than the recorded verdict. The
  panel shows it in its own section, and the text output of `preflight --text` and `preflight-replay --text` prints it
  after the recorded verdict. It never changes the recorded status.

Both have the shape `{ status, blockers, unverified, advice }`, three arrays of plain strings. Only the six observations
and the answers count. The mode, the collection issues and a missing commit add nothing to either (the panel and the text
output show an "example" note separately).

### Recorded v1 verdict (`summary`)

| item | recorded result |
|---|---|
| repository facts | `found` passes. A `readme` or `githubLicense` fact that is not found is advice. Any other `missing` fact blocks, and any other `unknown` fact is unverified. `ignoreReview` is skipped when `ignored` is `"yes"`. A found one, including `No root .gitignore.`, is never an obligation |
| answers | each of the eight is judged on its own: `"no"` blocks, an omitted answer is unverified, `"yes"` satisfies it |
| links | a missing app or YouTube link is unverified. A link that fails the format check blocks. `http` and loopback app links pass. The YouTube check accepts watch, youtu.be, shorts and live links |
| Kiro evidence | blank after trimming is unverified |
| length | missing, or 180 seconds or more, adds one advisory. The threshold is fixed at 180 and ignores the panel limit |

The recorded lines use the wording of the signed statements: the eight confirmation statements and the file facts are listed with those exact texts (`recordedFileChecks` and `recordedConfirmations` in `release-public.mjs`). The current health check keeps the native labels. The wording is the same for every answer, whether it was given or omitted.

### Current health check (`healthSummary`)

| list | what goes in it |
|---|---|
| `blockers` | `publicRepo` (`missing`), `licenseFile` or `kiroTree` missing; a root `.gitignore` that is absent, unless the entrant answered `ignored` `"yes"`; an ignore rule hides `.kiro` (`ignoreReview` missing); an invalid or private app URL; an invalid YouTube link; any confirmation that is `"no"` |
| `unverified` | `publicRepo` unknown; `licenseFile` or `kiroTree` unknown; `ignoreReview` unknown (the root `.gitignore` could not be read, or a nested one exists), whatever the `ignored` answer; app URL, YouTube URL or Kiro evidence not entered; every confirmation that is not in the map |
| `advice` | `readme` missing or unknown; `githubLicense` missing or unknown (a separate fact from a license file); an `http` app URL; no video length entered; a length of 180 seconds or more (179 and 179.99 get nothing; 180, 181 and longer get the same recommendation to shorten) |

The root `.gitignore` is an obligation only when the entrant has not reviewed the ignore rules. A missing one blocks
unless `ignored` is `"yes"`. An unreadable one is unverified, and that stays true when `ignored` is `"yes"`. A
recorded file never stands in for the entrant's `ignored` confirmation.

| status | when |
|---|---|
| `Action required` | any blocker |
| `Evidence pending` | no blocker, but something is unverified |
| `Evidence recorded` | neither. It is a record, not an approval. |

Examples: all six observations found, 179 seconds, a valid app URL and YouTube link and all eight confirmations
`yes` give `Evidence recorded` with no blockers, no unverified and no advice. A recorded example with `publicRepo` and
`githubLicense` unknown and the blank packet gives `Evidence pending`, 0 blockers, 12 unverified (four entries and
eight confirmations) and 2 advice (the detected license and the missing length). A missing root license or `.kiro` is `Action required`; a missing README or an
unknown GitHub license is advice. What the tool does not check is stated beside every summary (`NOT_CHECKED`), not
counted in it. Rules: <https://kiroween.devpost.com/rules> (linked in the UI and the text output; never fetched).

## Module contract

`release/public-receipt.mjs` (Node) re-exports the browser-safe core `web/public/js/features/release-public.mjs`
and adds the CLI handlers.

- `PUBLIC_FORMAT`, `RULES_URL`, `LIMITS`, `PUBLIC_LOSSES`, `NOT_CHECKED`, `MAX_RECEIPT_CHARS` (64000; `MAX_RECEIPT_BYTES` is the former name), `PublicReceiptError {code, message, problems[]}`
- `validatePublicReceipt(doc) -> {ok, problems}`, `publicDigest({format,snapshot,answers}) -> hex`, `detectReceiptKind(text) -> 'public'|'native-receipt'|'native-draft'|'unknown'|'invalid-json'`, `decodeReceiptBytes(bytes) -> {text, encoding}`
- `exportPublic(nativeEvidence, nativeEntrant, {now}) -> receipt` (lossy, see below; throws `cannot-export`, including for seconds outside 0 to 86400)
- `importPublic(textOrDoc, {limitSeconds}) -> {receipt, summary, healthSummary, evidence, entrant, losses}`. `summary` is the recorded v1 verdict and `healthSummary` the current check (native-shaped `evidence` and `entrant` so the existing preflight can run on them; throws `invalid-receipt`, `not-json`, `too-large`)
- `releaseSummary(snapshot, answers) -> {status, blockers, unverified, advice}` (the recorded v1 verdict, no options), `validReleaseUrl(value, video?) -> boolean` (format check used by the recorded verdict)
- `summarizePublic(receipt, {limitSeconds}) -> {status, blockers, unverified, advice}` (the current health check), `formatPublicSummary(summary, receipt?, healthSummary?)`
- `replayPublicReceipt(textOrDoc, {recollect?, limitSeconds?}) -> {receipt, summary}`. With the explicit `recollect(receipt) -> nativeEvidence` option it also returns `recollect: {performed, outcome: unchanged|changed|failed, changes, notes, summaryNow}` (`summaryNow` is the current health check of the fresh evidence; the top-level `summary` stays the recorded verdict), and refuses (`not-pinned`) any receipt whose revision is not a full SHA or whose mode is `example`. The receipt itself is never rewritten.
- `handlers.preflight | 'preflight-github' | 'preflight-replay' (ctx, args) -> {exit, stdout, stderr}` (same shape as `bin/public-*.mjs`), `publicRelease(name, args, ctx)`.
  `ctx`: `{cwd, fetch?, runGit?, now?, readFile?, writeFile?, exists?}`. Nothing calls `process.exit`, changes the working directory or reads `process.argv`.

## CLI (public form)

Reached as `as-promised <verb> ...` (the root `bin/as-promised.mjs`, which asks `bin/public-entry.mjs` first), or
`node bin/public-entry.mjs <verb> ...`. `bin/public-release.mjs` passes `cwd` and `fetch` to the handlers and nothing else.

| verb | stdout | network |
|---|---|---|
| `preflight [revision] [--repo dir]` | the signed envelope itself: `{format, snapshot, answers, sha256}` | none |
| `preflight [revision] new-file.json` (or `preflight new-file.json`, or `--save path`) | exactly `{file, revision, sha256}`. The file holds the envelope and is created exclusively: an existing file is kept as it is, nothing is written to stdout and the exit code is 2 (`exists`). | none |
| `preflight-github <owner/repo \| https://github.com/owner/repo> [full 40-hex revision] [--save path]` | the same two forms as `preflight`. | read-only, unauthenticated GET requests to api.github.com through `ctx.fetch` (the runtime's `fetch` from the CLI) |
| `preflight-replay <receipt.json> [--recollect [--repo dir]]` | `{receipt, summary}` (plus `recollect` only with `--recollect`). `--offline` is accepted and changes nothing. | none, unless `--recollect` is given on a GitHub receipt |

- `preflight` reads the committed files of the local repository (HEAD, or the revision) through the read-only git
  allow-list (`rev-parse`, `ls-tree`, `cat-file blob`, `status --porcelain`, `config --get`). A repository with no
  commit works: every file fact is `unknown`, the revision is `null`. A directory that is not a repository exits 3.
  One word is a revision unless it ends in `.json`; two words are `revision file`.
- `preflight-github` without a revision resolves the default branch to one commit SHA, and every later read uses
  that SHA: the tree is the tree of that commit and the `.gitignore` blob comes from that tree. With a full revision
  GitHub must answer with exactly that commit and that commit's tree. Any other answer reads nothing further, writes
  nothing and exits 1 (`revision-mismatch`). Replies are capped at 8 MiB. Rate limits (with the reset time), 5xx and
  network failures are recorded as issues and leave the facts `unknown`.
- `preflight-replay` verifies format, bounds and sha256 offline and prints `{receipt, summary}`. `--recollect`
  re-reads the recorded SHA (github: api.github.com; local: git) and adds `recollect`. A native receipt
  (`loom.release-receipt/1`) is handed to the native replay unchanged.
- `--text` prints the readable summary instead of JSON; `--json` is accepted and changes nothing.
- Entrant input (the three verbs that build a receipt): `--answers file` (the `answers` object), `--entrant file`
  (native), `--app-url`, `--youtube-url`, `--seconds` (0 to 86400), `--duration-source entrant|"selected file"`
  (with or without `--seconds`), `--kiro-evidence`, `--notes`, `--confirm id[=yes|no|unsure]` (repeatable; `unsure`
  and any id you do not give are left out of the receipt), `--confirm-all` (all eight `yes`).
- Exit codes: 0 done; 1 a receipt was refused (invalid, bad digest, wrong commit); 2 bad usage or input (including
  a file that already exists); 3 not a repository, or the release module is not delivered. Errors are
  `{"ok":false,"error":{code,message,details?}}` on stderr.

## CLI (native form)

`as-promised release <verb> ...` and `as-promised native <verb> ...` run `release/cli.mjs` unchanged: a text
report by default, `--json` for the native receipt, `--strict`, `--receipt <file>` (`--force` to replace),
`--answer id=yes|no|unsure`, `--limit-seconds`, `--rev`. The two formats do not mix on the command line, but a
native receipt can be given to `preflight-replay` (it is passed to the native replay), and the panel opens both.

## UI (`#/release`, `web/public/js/features/release-panel.mjs`)

- One file input (`#rl-open`) takes a public receipt, a native receipt or a saved draft, in any of the encodings above.
  `detectReceiptKind` picks the handler: native files keep every native field; public files are checked and restored.
  A refused file changes nothing in the form, focuses `#rl-public-h` and shows the reasons in a `role="alert"`.
- Regions: `#rl-public` (summary, `#rl-public-status`, `#rl-public-example` for the built-in example, `#rl-public-note`,
  `#rl-public-stale`, `#rl-public-health` (current health check, labelled as such), `#rl-public-notchecked`, `#rl-public-replay`), buttons `#rl-download-public` (offline file
  `as-promised-receipt.json`, made on the device; a receipt that was opened and not changed is handed back exactly
  as signed), `#rl-replay` (offline for a public receipt), `#rl-recollect` (explicit; GitHub receipts with a full SHA only;
  local receipts say the CLI is needed), details `#rl-losses`. Only regions that have content are drawn (no stray "null").
- **Save and reload.** "Save in this browser" keeps the form, the evidence, the native receipt and the public receipt.
  An ordinary load of the page brings that saved draft back once, inside `render()`, before anything can be chosen, so it
  can never replace a receipt that was just selected; "Reopen saved" does the same on request. A saved draft that cannot be
  read is reported and the form stays blank.
- **GitHub from the shell.** `Collect from GitHub` and `Look at the pinned GitHub revision again` send read-only GET requests
  without credentials to `https://api.github.com/repos/<owner>/<repo>/...`, only when pressed. `web/server.mjs` serves the
  app shell (`index.html`, the one document every hash route runs in) with `connect-src 'self' https://api.github.com`; every
  other response keeps `connect-src 'self'`. There is no proxy route on the server and no wildcard. Opening, summarising,
  exporting, example and offline replay never touch the network.
- The rules link (`https://kiroween.devpost.com/rules`) is shown under the heading. Everything is reachable and operable from the keyboard; results move focus to a heading and are announced in the live region.
- Native video measurement and the native receipt are untouched. Native `seconds:long` is an `info` note at 180 s or more.

## Evidence in this checkout

- `test/public-release-root.test.mjs`: the verbs through `bin/as-promised.mjs` and `bin/public-entry.mjs` as child
  processes (local read-only git, a fake `fetch` installed with `node --import`, UTF-8/UTF-16 files, exclusive create).
- `release/test/public-receipt.test.mjs`: format, summary rules, export/import, replay and the handlers, with injected git and fetch. It includes the signed divergence fixture (`test/fixtures/public-receipt.divergence.example.json`), where the recorded verdict and the current check differ.
- `release/test/public-receipt.browser.test.mjs` (harness page, desktop and mobile) and
  `release/test/public-receipt.shell.browser.test.mjs` (the real `web/server.mjs` shell, GitHub answered by a mocked
  transport through DevTools request interception, every other request failed). Run each file alone with `LOOM_BROWSER` set.

## Limits

- The genuine historical files are not in this checkout. The format rules above follow the brief for them (partial
  confirmations, seconds from 0 to 86400, either duration source, 64000 decoded characters). A real file that differs
  in another detail will be denied until the rules are changed on purpose.
- Public export is lossy: remote URL, requested revision name, issue codes, the selected file's name, size and type,
  and entrant fields outside the format. Blank and "unsure" answers are not lost as a yes or a no: they are absent.
  The native receipt keeps all of them; use both downloads when that matters.
- `unknown` is never upgraded by any step. `Evidence recorded` means the recorded facts and statements raised no
  blocker and nothing is unverified. It does not verify the app, the video, originality or Devpost.
- GitHub reports public status and the detected license for the default branch, not for a revision, so a pinned recheck
  can differ there without the revision changing; the output says so.
- Collection is only as good as one unauthenticated read: a 404 cannot tell private from missing, and a truncated tree
  turns absence into `unknown`.
- This checkout has no commit, so local `preflight` is tested against it read-only (revision `null`) and against an
  injected git for revisions. Nothing creates a commit.
