# Integration for a team adopting As Promised

Optional, opt-in templates for a business team that wants As Promised's promise check inside its own project. Nothing here runs or installs by itself. Node.js 22.12 or later, no dependencies, no network use by any command in this folder.

| Piece | What it is | Installed by |
| --- | --- | --- |
| Kiro workflow guard | A local `PreToolUse` hook plus a project-owned finite decision policy. It authorizes a harmless team-setting edit and blocks edits to files that hold approved expected outcomes. | `setup --kiro-guard` |
| Pull-request review | A read-only GitHub Actions workflow that runs the existing interchange reviewer against fixed base and head commits and writes a summary and exit status. | `setup --github-review` |
| Draft policy changes | `loom-policy.mjs draft / preview / promote`. Proposed rules stay inert until a named person reviews a preview. | Nothing to install. Run from this checkout. |

Status: built and tested here with synthetic events and in-memory git doubles. The hook has not been observed firing inside Kiro, and the workflow has not been run on GitHub. No deployment anywhere is claimed.

## Setup and dry run

From a As Promised checkout:

```
node integration/bin/loom-integrate.mjs setup --target ../my-project --kiro-guard --github-review
```

This is a dry run. It prints one line per file (`create`, `skip-identical`, `skip-exists-differs`, `skip-not-a-file`) and writes nothing. Add `--apply` to create the files marked `create`.

- Nothing installs unless you name a component. There is no "install everything" default.
- Existing files are never overwritten, merged or deleted. A file that already exists and differs is reported so you can merge it by hand. Files are created with exclusive-create, so a file that appears mid-run is kept.
- A clean, empty project works. Setup creates directories as needed, does not run git, and does not stage or commit.
- A destination that resolves outside `--target` through a symlink or junction is refused.
- `--policy-path` (default `policy.json`) names the project's policy file that holds approved expected outcomes. `--loom-dir` (default `tools/loom`) names where the As Promised checkout lives on your base branch, used only by the workflow.

Files created by `--kiro-guard`: `loom/guard/{decide.mjs,guard-hook.mjs,policy.json,config.json}` and `.kiro/hooks/loom-workflow-guard.json`. By `--github-review`: `.github/workflows/loom-pr-review.yml`. Installing the workflow into a project is the owner's choice. This repository does not contain one.

## Kiro workflow guard

Kiro hook files live in `.kiro/hooks/*.json` (format `v1`, CLI V3 and IDE). For `PreToolUse`, Kiro runs the command in the project root and sends this on standard input:

```json
{ "hook_event_name": "PreToolUse", "cwd": "...", "session_id": "...", "tool_name": "fs_write", "tool_input": { "path": "..." } }
```

Per the Kiro hooks documentation, a non-zero exit blocks the tool call and standard error goes to the agent. The guard exits 2 to block and 0 otherwise. The template matcher is `write` (all built-in write tools).

For each path in the tool input the guard picks a class from `loom/guard/config.json`, then asks `loom/guard/policy.json` what to do:

| Class | Decision | Clause |
| --- | --- | --- |
| `team_setting` (`teamSettings`, exact-case match) | `authorize` | G1 |
| `protected_expectation` (`protectedExpectations`) | `block` | G2 |
| `control_file` (`controlFiles`: the guard, its hook, the workflow) | `block` | G3 |
| anything else, or outside the project | `defer` to Kiro's own permission controls | G0 |

Config entries are project-relative paths: an exact file, or a directory ending in `/`. Protected matches ignore case, resolve `..`, absolute paths and symlinks. Several paths in one call: any block blocks the call.

Behavior to know:

- It supplements host controls. `defer` and `authorize` print a note and exit 0, so Kiro's permission prompts and policies still apply. Adding `--emit-allow` to the hook command also prints a `permissionDecision: "allow"` JSON for authorized edits. The Kiro documentation names that field for Pre Tool Use but does not document its values, so check it in your Kiro version before relying on it.
- It fails closed. An unreadable event, an unusable policy or config, a tool call with no path, or a decision other than `authorize`, `block` or `defer` all block. To switch the guard off, set `"enabled": false` in the hook file.
- It does not inspect shell commands or tools that change files without a path argument. Keep Kiro's permission settings on.
- `loom/guard/decide.mjs` is a standalone evaluator for `when` equality and `then.decide` rules. `test/decide-parity.test.mjs` checks it against the canonical audit. Policies with `set`/`derive` rules are rejected.
- The class decisions are in the project's policy, so the team can change them. The expected outcomes in the template (`team-setting-edit` authorize, `expectation-edit` block, and so on) are starting values. The policy owner must confirm them; setup records no approval.

Try it without Kiro, using the synthetic events in `examples/events/`:

```
node integration/bin/loom-integrate.mjs setup --target ../demo --kiro-guard --apply
cd ../demo
node loom/guard/guard-hook.mjs < ../loom/integration/examples/events/team-setting-edit.json        # exit 0, authorized by G1
node loom/guard/guard-hook.mjs < ../loom/integration/examples/events/protected-expectation-edit.json   # exit 2, blocked by G2
```

## Pull-request review

Copy-in template: `templates/github-workflow.yml`, installed to `.github/workflows/loom-pr-review.yml` by `setup --github-review` (or by hand).

Design:

- Trigger `pull_request` (not `pull_request_target`). `permissions: contents: read`. No comments, labels, artifacts or pushes.
- Base and head are the full commit SHAs from the event. The reviewer rejects branch names and short SHAs, and rejects a revision that resolves to a different commit.
- Only the base revision is checked out, so the reviewer code (your As Promised checkout at `--loom-dir`) comes from the base branch. The PR head is fetched as git objects and verified against the event SHA. It is never checked out, installed, built or run. The reviewer reads the policy file from it with read-only git plumbing (`rev-parse`, `ls-tree`, `cat-file`, `show`).
- Event values reach shell steps through `env`, not through `${{ }}` inside scripts.
- The reviewer is `integration/bin/pr-review.mjs`, a thin layer over `reviewRevisions()` from `interchange/`.

Output: a Markdown summary appended to the job summary, and the exit status.

| Exit | Meaning |
| --- | --- |
| 0 | Every expectation in the base policy still holds in the head. |
| 1 | An expectation is not honored, or the review found another error. |
| 2 | Usage error (bad SHA, bad policy path). |
| 3 | The review could not run (unreadable revision or policy file, invalid document). The job fails. |

The summary lists each expectation from the base revision: facts, expected outcome, the base clause (id and text) that decided it, the head decision and the head clause. A head that edits or deletes the saved expectation does not change this, because the base value is used. Policy text is untrusted, so it is HTML-escaped and truncated in the summary. The check never edits a policy or an expectation. The owner decides what a case should result in.

Before installing: commit As Promised (with `interchange/`, `src/` and `integration/`) to your base branch at the `--loom-dir` path, and your policy file at the `--policy-path`. The first pull request that adds them fails with exit 1 (reviewer not found), which is the intended fail-closed behavior. Pin `actions/checkout` and `actions/setup-node` to commit SHAs if your organisation requires it; the template uses version tags.

Run the same review locally against two commits:

```
node integration/bin/pr-review.mjs --base <40-hex SHA> --head <40-hex SHA> --repo . --policy policy.json
```

## Draft policy changes

A draft proposes new rules without touching the live policy. Existing rules and expectations cannot be changed through it. To change an outcome, propose a new rule that overrides the old one.

Real CLI example with the bundled fictional returns-desk policy (run from the As Promised checkout; `<scratch>` is any folder you own):

```
node integration/bin/loom-policy.mjs draft   --policy integration/examples/policy.json --change integration/examples/change-safe.json --out <scratch>/draft.json
node integration/bin/loom-policy.mjs preview --policy integration/examples/policy.json --draft <scratch>/draft.json
node integration/bin/loom-policy.mjs promote --policy integration/examples/policy.json --draft <scratch>/draft.json \
     --digest <digest printed by preview> --reviewed-by "Name of the person who read the preview" --out <scratch>/policy.proposed.json
```

1. `draft` writes the proposed rules as `status: "draft"`. Draft rules never decide, so the draft file behaves like the live policy.
2. `preview` checks the promoted policy against every expectation in the live policy and prints `verdict`, the changed decisions, any unmet expectation with its base and later source clause, and a digest. Exit 0 pass, 1 an expectation would not be honored. Nothing is written.
3. `promote` needs `--reviewed-by` and the digest of the current preview. It writes a new policy file with the rules approved and `<out>.promotion.json` recording the name and digest. It refuses when the preview fails, when the live policy changed since the draft, when the draft was edited by hand, and when an output file exists. The live policy is never written.

The tool cannot know whether a person really reviewed the preview. The reviewer name is recorded as `attestation: { source: "invoker", verified: false }`. Only run `promote` for an approval that someone actually gave. `examples/change-unsafe.json` shows the refusal: it would make the saved `opened-within` case decide `no_refund`, and preview reports expected `store_credit`, clause R2 against R4.

The promoted file is for a normal pull request that replaces the live policy, where the review check above runs again.

## Tests

```
cd integration
npm test
```

Tests cover the decision engine against the canonical audit, the guard with synthetic events (including path spelling, symlinks and fail-closed cases), setup (dry run, clean project, preserved files, idempotence, unsafe options), the workflow template's safety properties, the review summary and exit codes with in-memory git doubles, and the draft workflow through the real CLI. Every test directory is created under the OS temp folder and removed in a `finally` block. No test stages, commits, pushes or contacts a network.

The module tests use Git test doubles. The [build evidence](../docs/BUILD-EVIDENCE.md) records separate checks of the Kiro guard and Power.
