# scope-fast: caller adapter notes (web and MCP)

Module: `finite/scope-fast.mjs`. Pure ES module, no I/O, no network, no Node built-ins. Import it directly: `import { prepareScopeInterview } from './finite/scope-fast.mjs'`.

## Contract

```js
const iv = prepareScopeInterview({ book, source }, { fix, preserve, expected }, incumbent?, { ruleId?, limit? }?);
iv.inspect(answers?, { detail? }?)          // pure, repeatable
iv.build(answers, reviewedSource, { saveAnswers?, strict?, confirm? }?)   // -> { book, source }
```

- `book`: policy book (`inputs`, `derived`, optional `outcomes`, `rules`, `precedents`, plus any companion keys, which are kept). Rules use `then` (public) or `effect` (native). Effects: `{decide}`; `{set: {field: value}}` with exactly one field (public nested form) or `{set: "field", value}` (native); `{derive: {field: value, ...}}`. Only `status: "approved"` rules decide. Derived facts feed other rules; a derived cycle is `invalid-book`. `source`: the "ID. statement" text that goes with it, optional.
- `fix`: full input facts of the case to change. `preserve`: full facts of one case that must keep today's decision (it must be decided today). Either may be a bare facts object or `{facts}`; key order is irrelevant. `expected`: the new decision for `fix`. If the book lists `outcomes`, `expected` must be in that list (`unknown-outcome` otherwise). If the book has no list, `expected` is a new outcome that only the new rule decides.
- `incumbent` (optional): rule id, list of ids, or `{id}`. Each must be an approved decision rule that applies to `fix`, survives there and decides something else. Otherwise `ineligible-incumbent`. Omitted: the learner finds them itself (`inspect().proposal.incumbents`).
- `answers`: `[{ index, change: boolean }]`. `index` is the assignment number: input fields sorted by name, values in declared order, last field varies fastest. `change: true` means "the rule's outcome applies here" (the new decision; the `question.after` text); `false` means "keep today's decision". Any assignment may be claimed, not only the one asked.
- `inspect()` returns `{ modeled, viable, resolved, reason, question, candidateCount, scopeCount, proposal{ruleId, expected, overrides, incumbents, scope}, protected{count, alreadyBroken}, source{ok, present, problems}, candidates? }`.
  - `question` is `null` or `{ index, facts, before, after, prompt, change, keep }`. `change` and `keep` are how many remaining candidate behaviours each answer keeps.
  - `candidates` (when at most 4 remain, or with `{detail:true}`): `{ id, scope, equivalentScopes, impact:{count, indices, truncated, changes?} }`. `impact.indices` are the assignments whose decision changes.
  - `viable:false` with `reason`: `satisfied`, `no-valid-scope` (see `blockers`), `answers-rule-out-every-scope`, or, with `modeled:false`, `bound-exceeded`, `too-many-fields`, `too-large`.
- `build()` returns exactly `{ book, source }` (a new book; inputs are never mutated). A non-enumerable `report` (ruleId, scope, overrides, yielded, impact, precedentsAdded, rewritten, review) is attached for display.

## What build does and refuses

- Needs exactly one remaining behaviour (`ambiguous` otherwise, with the open question). `reviewedSource` takes one of two forms (a string, or `{source}` / `{text}`):
  - **Clause**: one sentence with no line break, no heading, and no paragraph of an existing rule. For example `build(answers, 'Apply the reviewed special terms.')`. The module writes `A1. Apply the reviewed special terms.` and appends it to the stored source, which is kept byte for byte. With no stored source it generates `# <name>`, every rule paragraph, then the new one. The stored source must match the book, or the call throws `source-drift`.
  - **Markdown**: a document with a paragraph `A1. <statement>` for the new rule id. It is returned as the new source. Existing paragraphs that changed become new statements (`report.rewritten`). A document that drops an existing rule's paragraph throws `source-dropped-rule`.
  - Anything else throws `needs-reviewed-source`. The module never writes the owner's statement itself: a clause is the owner's text, passed through.
  - `report.mode` says which form was used.
- It also refuses a reviewed source that drops an existing rule's paragraph (`source-dropped-rule`). Paragraph edits to existing rules become those rules' new statements (`report.rewritten`).
- New rule: `status: "approved"`, `when` = the fewest fix-case values that give the chosen behaviour, `overrides` = every approved decision rule that applies to the fix case and decides something else. No `approvedBy` is written anywhere. The approval is the owner's act of sending `reviewedSource`.
- Existing narrower decision rows that disagree and do not apply to the fix case keep priority: the new id is added to their `overrides` (`report.yielded`). Scopes that would close an override cycle, reverse a holding promise, or create a conflict or gap are excluded before any question is asked.
- Saved cases: previous precedents unchanged and first, then `A1-fix` and `A1-keep`. A case already saved with the same facts and outcome is not saved twice. `saveAnswers:true` also saves owner answers.
- `report.review` lists incumbents that lose assignments. `unreviewed` unless their statement was rewritten or listed in `confirm`. `strict:true` turns unreviewed into `stale-explanations`.
- Before returning, the built book is recompiled from scratch and compared on every assignment, every previous promise, both cases and every answer. A mismatch throws `verification-failed` and nothing is returned.

## Web adapter

Stateless, one endpoint per verb. The browser keeps `answers`; the server holds nothing.

1. `POST /scope/inspect {book, source, pair, incumbent?, answers, detail?}` -> `inspect(answers)`. Call it after every click; repeating it is cheap (content-keyed shared cache for the compiled book and the parsed source, both bounded).
2. Render `question.prompt` with two buttons. Push `{index: question.index, change}` onto `answers`. Stop when `resolved`. Show `proposal.scope`, `candidates[0].impact`, `proposal.overrides` and `source.problems`.
3. The owner edits the source text and presses approve. Only then `POST /scope/build {…, answers, reviewedSource}`. This is the human approval step: a UI must not call it automatically.
4. Map `FiniteError.code` to a message. Do not retry `bad-answer`, `ineligible-incumbent`, `not-viable`, `needs-reviewed-source`.
5. Keep the existing detailed editor (`startTeaching` and friends) for advanced work: it can call `prepareScopeInterview` for the fast first question and keep its own session for rejection and candidate listing. Both use the same `expected` and promises.

## MCP adapter

- Read-only tools: `scope_inspect` (wraps `inspect`). Input `{book, source, pair, incumbent?, answers?, detail?}`; output is the returned JSON.
- `build` records an approval, so do not put it in the read-only Power list. Expose it only as a separate tool that requires `reviewedSource` text the human wrote or confirmed in the conversation, and echo the owner's name outside this module.
- Do not guess answers. The model may only forward answers the owner gave.
- All work is local. Large books: the default limit is 50,000 assignments and 14 input fields (`modeled:false` beyond that); `limit` may be raised per call. A 2^fields scope table is capped at 4,000,000 words.

## Limits

- Hypothesis class: one new decision row conditioned on a subset of the fix case's input values (equality only; no ranges, no negation, no derived-fact conditions).
- Question choice is greedy (the answer that splits remaining behaviours most evenly). It is optimal for the benchmark: at most `n` questions for `n` Boolean fields, and at most 4 for four fields of four values.
- Precedents with partial facts are honoured by the same evaluation rules as `finite/engine.mjs` (an unknown fact never matches), but `finite/table.mjs` itself only accepts full-fact precedents.
- Already-broken precedents are reported (`protected.alreadyBroken`), not required to be fixed, unless they expect the new decision and the scope can restore them, in which case the scope must cover them.
