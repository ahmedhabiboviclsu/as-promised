---
name: review-amendment
description: Compare a policy amendment with a disputed decision and a protected precedent. Read-only. The policy owner decides the outcome.
---

# Review a policy amendment

Use this to check whether a proposed change to a rule book changes only the outcomes the owner intends. Every tool here is read-only. Nothing is applied or promoted.

## Steps

1. Call `list_books` and find the approved book by name. Pass `source` if two sources hold a book with that name.
2. Ask the policy owner which outcome should change, which nearby outcome must stay the same, and the exact facts of both cases.
3. Call `decide` with the book and the disputed case's `facts`. Its deciding rule id is the incumbent: the rule that decides the case today.
4. Call `teach_exception` with `book`, `fix` (every input fact of the case to change), `preserve` (every input fact of the case that keeps its outcome), `expected` (the new outcome for `fix`, as the owner stated it) and `incumbent`. With no answers yet, the result has status `question`, with `question.id`, a prompt, and the `keep` and `apply` options. Show the question to the owner. Do not choose for them.
5. Call `teach_exception` again with the same arguments and `answers`: one `{ question_id, change }` for each question so far, in order. Use `change: true` when the owner chooses apply, and `change: false` when the owner chooses keep. The server keeps no state, so send the full history each time. Repeat until the status is `agreed`. An answer out of order or to an old question is refused with `details.code` `wrong-question` or `out-of-order`.
6. When agreed, read the `changed` and `preserved` totals. Page through the changed scenarios with `offset`, using `next_offset` from each page (10 rows a page). Have the owner review them.
7. Write the candidate rule book as JSON and its labeled source as Markdown. Call `preview_amendment` with `book`, `candidate_json`, `source_markdown` and `include_explanations: true`.
8. Report every unexpected outcome change, every failed precedent, every source issue, and the number of trace-only changes. For each group, call `explain` with the book and the witness facts, and check both versions of its explanation.
9. To recheck an exported review, call `replay_receipt` with `receipt_json` and `book`.
10. Give the reviewer the cited source language, and ask them to reconcile it. A maintainer adopts a reviewed candidate outside this Power.

## Rules

- The policy owner decides the intended outcome. Never invent an answer, an approver's name or a source sentence. Pass only what the owner actually said.
- Quote sources exactly as the tools return them.
- If a precedent fails, report its facts, its expected outcome, the deciding rule and the conflict. Do not edit the precedent or loosen a check.
