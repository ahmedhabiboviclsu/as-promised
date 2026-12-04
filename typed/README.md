# typed

Reader and evaluator for `loom-typed-1` multi-output policies. Local, offline, no dependencies (Node 22+).

    cd typed && npm test
    node cli.mjs <policy.json> <inputs.json|-> [--outputs a,b] [--evidence result|deciding|full] [--compact]

Failures print `{"error":{"code","message","step"?}}` on stderr and exit 2.

## API (`index.mjs`)

    import { prepareTyped, evaluate, evaluateResult, snapshot } from './index.mjs';
    const p = prepareTyped(policyObjectOrJsonText);   // validate + type-check once; deep-copied and frozen
    evaluate(p, inputsOrSnapshot, { outputs?, evidence? })
    evaluateResult(p, inputsOrSnapshot, outputs?)     // result-only path, returns just the outputs object
    snapshot(p, inputs)                               // validate and copy inputs once, reuse many times
    p.stats()                                         // { analyzed, compiled, evaluations, stepEvals }

`evaluate` returns a frozen object:

| `evidence` | keys |
| --- | --- |
| `result` | `name, fingerprint, outputs` |
| `deciding` | + `deciding` (output name -> clause IDs, in evaluation order) |
| `full` (default) | + `trace` (`[{id, source, value, evidence?}]`, dependencies first, only steps actually evaluated) |

Output values: integer/boolean/string as is, date `"YYYY-MM-DD"`, money `{minor, currency}`, quantity `{scaled, unit, scale, dimension}`.
Trace `evidence` items: `{kind:'arithmetic'}` (exact reduced ratio, rounding, increment, result; tierPrice adds `bands`),
`{kind:'items'}` (per-item index, matched, value), `{kind:'table'}` (table, version, key, date, row bounds), `{kind:'calendar'}` (calendar version).

## Format as implemented

The repository holds no published schema, so these shapes are an interpretation of the brief.

- Envelope: `format:"loom-typed-1"`, `name`, `inputs` (object by name, or array of `{name,...}`), `steps [{id,source,expr}]`, `outputs {outName: stepId}`; optional `primaryGoal, questions, fieldLabels, precedents, tables, calendars`. Unknown keys are kept and ignored.
- Inputs: `integer(min,max)`, `money(currency)` given as `{minor,currency}`, `boolean`, `date`, `enum(values)`, `quantity(dimension,unit,scale)` given as `{scaled,unit}` or `{value:"12.50",unit}`, `list(maxItems, items)` where items are `{type:"record",fields}` or a scalar spec. All inputs are required; unknown input names are rejected.
- Expressions: literals (string, boolean, safe integer), `{ref}`, `{op:"money",minor,currency}`, `{op:"date",value}`, `{op:"quantity",dimension,unit,scale,scaled|value}`, `add sub mul min max` (`args`), `eq ne lt le gt ge` (`args`), `and or not`, `if{cond,then,else}`, `choose{cases:[{when,clause,then}],fallback:{clause?,then}}`, `sum{list,where?,value}`, `count{list,where?}`, `any{list,where}` with `{op:"item",field}`, `rateBps{amount,bps}`, `divide|scaleByRatio{amount?,numerator,denominator}`, `convertQuantity{quantity,unit,scale?,numerator,denominator}`, `tierPrice{quantity,currency,tiers:[{upTo,price,per?}],basis?{unit,scale?,dimension?}}`, `lookup{table,key,date,default?}`, `daysBetween`, `addDays`, `isWorkingDay`, `addWorkingDays`, `workingDaysBetween{calendar,...}`.
- Rounding (`floor ceil towardZero halfUp halfEven`) is always explicit and applied once to the exact result, with optional positive `increment`. `halfUp` is ties away from zero (same as the native `calculations` engine, which the tests cross-check).
- Tables: `{version?, type|value|valueType, currency?, rows:[{key|category, from?, to?, value, version?}]}`; bounds inclusive; overlapping rows for a key are rejected.
- Calendars: `{versions:[{from, version?, weekend:[names|0-6], holidays:[dates]}]}` or one flat version. The version is chosen per day. `addWorkingDays` with 0 returns the date unchanged; `workingDaysBetween` counts days in `(from, to]` and is negative when `to < from`.
- Calendar evidence (full trace): `countedDates` lists the first 32 counted working days in walk order, so a backward walk lists them descending. `omittedCount` is the rest. `holidays` is always ascending. Numeric results are unaffected by the cap.
- Questions: optional `questions` is an object keyed by an existing input name (at most 64). Each value is `{prompt, reason, clause?}` with non-blank text of at most 4096 characters; `clause` names an existing step. `consult` shows the owner's prompt, reason and clause in place of the generated ones. `fieldLabels` keys must be inputs or outputs, with labels of 1..200 characters; `primaryGoal` must name an output. All three are part of the policy fingerprint.

## Limitations

Tier bounds for quantity input are in scaled units. Years are limited to 0001..9999. Calendar scans are capped at 200000 days. Numbers beyond 2^53 are rejected rather than widened. Nested lists are not supported.
