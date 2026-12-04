# As Promised checker decisions

I (Ahmed Habibovic) reviewed the requirements, design, and tasks on December 4, 2026. For decisions 5.1–5.9, I chose to keep the verified checker behavior, use dependency-free property tests, and accept a local SHA-256 source fingerprint. I recorded my approval in these words.

> Approve 5.1–5.9; I have personally reviewed and approve the requirements, design, and tasks

I recorded my review under task 5.10. The table lists what the checker does and where to verify each decision.

| Task | Question | Implemented behavior | Evidence from the repo root |
| --- | --- | --- | --- |
| 5.1 | Out-of-domain value | Report one `missing-input` row. Name the offending input in `missing` and include the incompatible value and domain in `explanation`. Continue checking the other cases. | `src/audit.mjs`, `test/spec-gap-conflict.test.mjs` |
| 5.2 | Absent declared input | Check all later-declared inputs before matching any rules. Report missing inputs even when a particular rule would not use them. A simply absent value needs no extra explanation. | `src/audit.mjs`, `test/spec-gap-conflict.test.mjs` |
| 5.3 | Override cycle | Reject the policy during preparation. Validation includes draft rules, so moving a rule to draft cannot hide a cycle. | `test/audit.test.mjs` |
| 5.4 | Override chain and conflict | Each matching approved rule suppresses its named targets, even when another matching rule suppresses it. An unmatched intermediate rule suppresses nothing. If surviving rules disagree, return one conflict row for the case with the participating winning rules, deduplicated and sorted by ID. | `src/audit.mjs`, `test/spec-gap-conflict.test.mjs` |
| 5.5 | Rule status | Accept only `approved` and `draft`. Reject any other status at preparation. Drafts do not decide an outcome. | `src/audit.mjs`, `test/audit.test.mjs` |
| 5.6 | Derived facts | A declared derived fact without a matching producer has no value. Its consumers do not match. Other matching rules may still decide. Disagreeing surviving producers yield a conflict. A reference to an undeclared fact is a validation error. | `test/audit.test.mjs` |
| 5.7 | Input representation | Accept parsed document objects and JSON text through the public library. Both produce the same report. | `src/audit.mjs`, `test/audit.test.mjs` |
| 5.8 | Property tests | Use the dependency-free seeded generator. Record the seed and retain a failing example when a regression is found. | `test/rename-property.test.mjs`, `finite/test/core.test.mjs` |
| 5.9 | Source fingerprint | Use a deterministic local SHA-256 for the checker source, CLI and root tests. Run `node scripts/source-fingerprint.mjs`. A file fingerprint identifies bytes and cannot establish authorship or approval. | `scripts/source-fingerprint.mjs`, `docs/CHECKER.md` |
