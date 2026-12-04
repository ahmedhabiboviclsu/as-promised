---
name: draft-rules
description: Convert a policy into a source-linked draft rule book. Draft only. Nothing is approved, and the policy owner decides expected outcomes.
---

# Draft a rule book from policy text

Use this when a policy text changes, or a new policy needs a rule book. A draft has no authority over a decision. A person approves rules outside this Power.

## Which tools

- The read-only `loom` server is always installed. `list_books` finds the book to base a draft on. `decide` and `consult` show what the current rules answer for a case.
- The draft server `loom-draft` runs only for the `loom-drafter` agent that `setup` installs. Its tools are `draft_rules` (builds a draft and writes nothing), `save_draft` (writes one draft file; Kiro asks first), `list_drafts` and `verify_draft` (both read-only).

## Source format

Write the policy as labeled Markdown: an optional `# title` line, then one paragraph per rule, each starting with its ID and a period, for example `R1. Late deliveries receive a credit.` IDs are unique. Copy each sentence exactly. Do not reword it.

## Normal route: draft only

1. Call `list_books` and find the name of the existing book.
2. Call `draft_rules` with `base` set to that name, and `sourceText` (or `sourceFile`, a workspace-relative `.md` or `.txt` path). Read the summary: `unchanged`, `textChanged`, `added` and `removedFromSource`.
3. Show the changed sentences to the policy owner. Call `save_draft` with the same arguments only if the owner asks for a saved draft. It writes `.runtime/drafts/<name>.draft.json`, or a file in `$LOOM_DRAFTS_DIR` when that variable is set.
4. Call `verify_draft` with `name`. Report every finding. A promise that is reversed or undecided goes to the owner. Do not edit its expected outcome.
5. Stop there. A person approves the rules outside this Power.

A draft made without `base` has rules but no inputs, conditions or outcomes. Say so, and ask the owner to define them. Do not guess them.

## Legacy route: a whole rule book

`save_draft` with `name` and `json` (a rule book, raw or as `{ sha256, book }`) writes `rulebooks/drafts/<name>.json`. Use it only when a complete rule book already exists. The call is refused, and nothing is written, unless:

- the whole book compiles;
- a checked rule book with that name already exists in the workspace or the project catalog;
- its `inputs` and `derived` match that book exactly, in the same order;
- every rule has status `draft`;
- each override a rule carries is one that the checked book's rule with the same id already has.

A file already at that path is replaced only when it is an earlier draft. An approved book or any other file is never replaced.

## Never

- Set a rule to `approved`, or write an approver's name.
- Change an input's values, add an input, or add an override the owner has not approved.
- Edit a file under `rulebooks/` or `catalog/`, or change a precedent's `expected` value.
