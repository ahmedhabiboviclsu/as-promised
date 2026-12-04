---
name: setup
description: Install the As Promised guard in the current Kiro project. It adds a read-only save check, an optional draft hook and a draft-only agent, and never overwrites an existing file.
---

# Set up the guard in a project

`<power>` below means the folder of this Power, the one that contains `plugin.json`.

## What the guard does

- Check on save (enabled): `.kiro/hooks/loom-check-on-rule-save.json` runs when a rule book (`rulebooks/<name>.json`, `*.book.json`) or its labeled source (`policies/<name>.md`, `<name>.source.md`) is saved. It only reads. It exits 1 for a book that does not load, an approved rule whose sentence differs from its source paragraph, or an approved promise that the later policy reverses. Other findings are reported to the owner.
- Redraft on source change (off by default): `.kiro/hooks/loom-redraft-on-source-change.json` writes a draft file to the drafts directory when a labeled source is saved. It never approves a rule. Set `enabled` to `true` only if the owner wants it.
- Draft-only agent: `.kiro/agents/loom-drafter.json`. It can read and check rule books. Its only write is `save_draft`, which asks first. It has no file write, shell or web tools.

## Install

1. Plan first. From any directory, run `node <power>/scripts/install-kiro.mjs --target <project>`. It lists each file as `create`, `unchanged` or `conflict`. Nothing is written.
2. Apply with `node <power>/scripts/install-kiro.mjs --target <project> --apply`. It writes only files that do not exist. If any file is a conflict, nothing is written. Move the conflicting file aside, or keep it, and run the plan again.
3. Start a new Kiro session in the project. Confirm that the save check and the drafter agent are listed.

Installation writes only inside `<project>/.kiro`. It does not change the Power, the global Kiro settings, or any rule book.

## Reviewer routine

- The policy owner approves rules and decides expected outcomes. A reviewer records nothing on the owner's behalf.
- Check a draft with `verify_draft` on the draft server, and read every finding.
- When a save is refused, read the case, the expected and actual outcome, and the deciding rule. Send the case to the owner. Do not edit the expected value to get past the check.

## Check the guard

Run the check by hand on a rule book in the project:

```
node <power>/scripts/check-on-save.mjs rulebooks/<name>.json
```

Exit code 0 means no error-level finding. Exit code 1 means the save would be refused. Add `--json` for the machine-readable result. The check only reads the file.

## Draft-only routes

Drafting is covered by the `draft-rules` skill, and the review of an amendment by the `review-amendment` skill.
