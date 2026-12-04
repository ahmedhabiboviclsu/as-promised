# Exchange input adapter (`typed/exchange-input.mjs`)

Turns public `loom-typed-1` documents into the native shape that `typed/analyze.mjs` accepts, and shapes native
results back into the public form. Pure ES module, imports only `./errors.mjs` and `./index.mjs`. No files, network or
globals. Native documents (the `fixtures/*.policy.json` shape) pass through unchanged.

## API

```js
import { normalizeExchange, prepareExchange, evaluateExchange } from './typed/exchange-input.mjs';

normalizeExchange(docOrJsonText, { scale?: 'auto'|'denominator'|'digits' })
  -> { policy, meta }   // policy: plain native document for prepareTyped. meta: { chooseSteps: string[], outputs: {name: stepId} }

prepareExchange(docOrJsonText, options?)
  -> { prepared, policy, meta, evaluate(inputs, opts?) }   // prepared = prepareTyped(policy)

evaluateExchange(exchange, inputs, { outputs?, evidence?: 'result'|'deciding'|'full' })   // default 'full'
  -> { name, fingerprint, outputs, types, deciding?, decidingPath?, trace? }
```

Errors are `TypedError` with code `BAD_POLICY` and a path prefix (`steps[0](Flat).expr<choose>.branches[1]: ...`), or
`BAD_ARGUMENT`. Anything the adapter passes on is validated again by `analyze`.

### Result shape
- `outputs`: money is flattened to minor units (`pay: 33`). Dates are `YYYY-MM-DD`. Quantities stay `{scaled, unit, scale, dimension}`.
- `types`: output name to type text, e.g. `money(CAD)`. Use it to recover the currency.
- `deciding[output]`: ID of the selected leaf clause (a step ID). A step that is not a `choose` is its own winner.
- `decidingPath[output]`: chain from the output step to that leaf, e.g. `['Fee','Tier','Huge']`.
- `trace`: `[{id, source, value, evidence?}]` for steps that actually ran. Unselected branches never run, so they are absent.
  `sum/count/any` evidence rows (`{index, matched, value?}`) gain `id` and `resource` copied from the input item when present.

## Accepted public forms

| Area | Form |
| --- | --- |
| Money literal | `{money: 33, currency: 'CAD'}` (also `{minor, currency}`, `cur`). Integer minor units only. |
| Date literal | `{date: '2024-02-29'}` |
| Quantity literal | `{quantity: '2.5' \| 2, unit, dimension?, scale?}` or `{scaled: 2500, unit, scale}`. A number means whole units. Unit may be `{name, dimension, scale}` or looked up in top-level `units: {kg: {dimension, scale}}`. Missing dimension defaults to the unit name. |
| Scale | Denominator: `1000` means 3 decimals. Default `auto`: a document that has any scale of 10 or more is read entirely as denominators (so `1` is denominator 1, whole units); a document whose scales are all 0..9 is read as native digit counts. `{scale:'denominator'}` and `{scale:'digits'}` force a reading. |
| Reference | `{ref: 'name'}` |
| Arithmetic, logic, compare | `add sub mul min max eq ne lt le gt ge and or not` with positional `args` (alias `terms`, `operands`) |
| Dates | `daysBetween` and `addDays` with `args: [from, to]` / `[date, days]`; `workingDaysBetween`, `addWorkingDays`, `isWorkingDay` accept `args` too; `lookup` accepts `args: [key, date]` |
| Weekday | `{op:'weekday', args:[date]}`, ISO 1..7, Sunday = 7. Expanded to `daysBetween` / floor `divide` / `sub` / `add`, so the date expression is evaluated twice and one `arithmetic` evidence row appears. Calendar `weekend` numbers use the same ISO numbering (7 is Sunday; 0 is also Sunday). |
| Choose | `{op:'choose', branches:[{when, clause:'StepId'}], fallback:'StepId'}`. First true branch wins. `then` is optional and defaults to the clause step. Native `cases` pass through. |
| Aggregates | `{op:'sum', list:'lineField', field:'col', where?}`, `count`, `any`. `where`: `{field, equals \| notEquals \| in \| gt \| gte \| lt \| lte}`, `{field}` for a boolean column, `{all:[..]}`, `{any:[..]}`, `{not:..}`, an array (AND), or any expression using `item`. |
| Conditional | `{op:'if', args:[cond, then, else]}` (exactly three), or `cond`/`then`/`else`. |
| Rates | `rateBps` with only `op` and `args:[amount, bps]` (rounds half up when no `rounding` is given), or `amount` + `bps`/`rate`/`basisPoints`; `rounding` or `mode`. |
| Ratios | `divide` (`args:[num, den]`), `scaleByRatio` (`args:[amount, num, den]`), or `ratio: {numerator, denominator}` / `[n, d]`. |
| convertQuantity | `{arg, from: {dimension, unit, scale}, to: {dimension, unit, scale}, numerator, denominator, rounding}`. `to` names the result unit; `from` must describe the argument's own type or analyze rejects it. Also accepted: `unit: {name, dimension?, scale?}`, `ratio: {numerator, denominator}`, `quantity` for `arg`. |
| Tiers | `tierPrice` (aliases `tier`, `tiered`) with `arg`, `currency`, `tiers:[{upTo\|to\|max\|limit, price\|unitPrice\|rate (integer or money literal), per?}]`, optional `rounding`. `basis: {dimension, unit, scale}` is optional; when present it needs all three and must match the argument's quantity type. The last tier may say `upTo: null`. |
| Rounding names | `floor ceil towardZero halfUp halfEven`, plus `half_up`, `half-even`, `down`, `trunc`. Rounding is never defaulted. |
| Inputs | `inputs` or `fields` (object or array). Types `int`, `bool`, `qty`; money `cur`; list `max`/`limit`, `item`, `columns`. Quantity scale as a denominator. |
| Steps and outputs | `expression` for `expr`; steps as an object keyed by ID; outputs as `{name: id}`, `{name: {step: id}}` or `['id', ...]`. |

## Mounting tips
- Call `prepareExchange(doc)` once per document and keep the result; `exchange.evaluate(inputs)` is cheap and repeatable.
  It accepts `prepared.snapshot(...)` objects too, but then list item `id` enrichment is skipped (raw values are not available).
- To validate-only, call `normalizeExchange` then `prepareTyped(policy)`. To keep the native CLI/web paths unchanged,
  normalize at the edge: `prepareTyped(normalizeExchange(body).policy)`.
- Map `TypedError.code` to 400 for `BAD_POLICY`, `BAD_JSON`, `UNSAFE_NUMBER`, `BAD_INPUT`; the adapter itself throws only `BAD_POLICY`, `BAD_ARGUMENT` and whatever `parseJsonText` throws.
- The package test script (`node --test test/*.test.mjs`) already picks up `test/exchange-input.test.mjs`.

## Coordination and limitations
- Written against `analyze.mjs` / `runtime.mjs` as of 11:04 local time. `public-schema.mjs` (in-flight, not imported by analyze yet) uses `quantity(unit@scale)` with no dimension and denominator scales. If `analyze` moves to that model, the only places to change are `scaleDigits` and `unitInfo` (and delete the dimension default).
- `analyze` requires `where` for `any` (looks unintentional: `op !== 'any'` marks it optional for the others). The adapter emits `where: true` for a bare `any`.
- Winner tracking tags native clause labels as `<stepId>><clauseStepId>` for `branches` choose. Using the normalized policy with plain `evaluate` therefore shows tagged labels in `deciding`; use `evaluateExchange` for the public result. Winner following only applies to a step whose top-level expression is a `choose`.
- The seven public examples (`calculation-policies/*.json` and their variants) all read through this adapter with default options and match the public runtime (`typed/examples-public/test/interop.test.mjs`, `calculation-policies/test/interchange.test.mjs`). Unknown public ops fail in `analyze` with `unknown op`.
- Date inputs may declare `min` and `max` (inclusive); both reach `analyze` unchanged and are enforced there.
- Scale `1` is ambiguous in `auto` mode (read as 1 digit).
