# Copy-ready arguments

All data is fictional. Bundled names come from `list_policies`.

## list_policies

```json
{}
{ "kind": "finite", "name": "shipping" }
```

## check_disputed_promise / check_promises

```json
{}
{ "later": { "book": { "inputs": { "delay": ["short", "long"] }, "rules": [
    { "id": "R0", "source": "No refund by default.", "when": {}, "then": { "decide": "none" }, "overrides": [], "status": "approved" },
    { "id": "R1", "source": "Long delays are refunded.", "when": { "delay": "long" }, "then": { "decide": "refund" }, "overrides": ["R0"], "status": "approved" } ] } },
  "promise": { "facts": { "delay": "long" }, "expected": "refund" } }
```

## consult_policy

First call, partial facts (expect `needs-fact`, `requiresSecondCall: true`):

```json
{ "exhibit": "shipping", "facts": { "arrival": "late" } }
```

Second call, after the user answers the question it names:

```json
{ "exhibit": "shipping", "facts": { "arrival": "late", "service": "standard", "zone": "remote" }, "alternatives": true, "record": {} }
```

Your own policy (a finite table):

```json
{ "policy": { "format": "finite-table/1", "name": "late-fees",
    "fields": { "tier": { "values": ["basic", "premium"] }, "region": { "values": ["home", "abroad"] } },
    "derived": {}, "outcomes": ["standard_fee", "waived"],
    "rows": [
      { "id": "F0", "when": {}, "effect": { "decide": "standard_fee" }, "source": "Late payments carry the standard fee.", "overrides": [], "status": "approved", "approvedBy": null },
      { "id": "F1", "when": { "tier": "premium", "region": "home" }, "effect": { "decide": "waived" }, "source": "Premium customers at home have the fee waived.", "overrides": [{ "target": "F0", "approvedBy": null }], "status": "approved", "approvedBy": null } ],
    "precedents": [ { "id": "premium-home", "facts": { "tier": "premium", "region": "home" }, "expected": "waived", "approvedBy": null } ] },
  "facts": { "tier": "premium" } }
```

## teach_exception

```json
{ "exhibit": "shipping" }
```

The reply is `ambiguous` with a question for the owner. After the owner answers (their words, their name):

```json
{ "exhibit": "shipping",
  "answers": [ { "facts": { "arrival": "late", "service": "standard", "zone": "remote" }, "expected": "service_credit", "approvedBy": "<the owner's name>" } ] }
```

## preview_change

When teaching is `resolved`, preview. The owner supplies `approvedBy`, `source`, and the approvals the reply asks for, one round at a time:

```json
{ "exhibit": "shipping",
  "teaching": {
    "answers": [ { "facts": { "arrival": "late", "service": "standard", "zone": "remote" }, "expected": "service_credit", "approvedBy": "<the owner's name>" } ],
    "accept": { "approvedBy": "<the owner's name>", "source": "<sentence the owner approved>", "approveOverrides": true, "staleResolutions": { "S1": { "keep": true } } } } }
```

Explicit edit instead of teaching:

```json
{ "exhibit": "shipping",
  "changeSet": { "addRows": [ { "id": "A1", "when": { "arrival": "late" }, "effect": { "decide": "service_credit" }, "source": "Late shipments earn a credit.", "overrides": ["S1"], "status": "approved" } ] } }
```

## replay_receipt

```json
{ "exhibit": "shipping", "receipt": { "format": "finite-verdict/1", "...": "as returned by consult_policy record or preview_change" } }
```

## evaluate_calculation

```json
{ "example": "booking", "facts": { "price": "30.00 USD", "hoursBooked": "3 h", "hoursUnused": "2 h", "community": false } }
{ "example": "booking", "mode": "prove", "facts": { "price": "30.00 USD", "hoursBooked": "3 h", "hoursUnused": "2 h" } }
{ "example": "booking", "mode": "counterexamples", "expect": "20.00 USD", "facts": { "price": "30.00 USD", "hoursBooked": "3 h", "hoursUnused": "2 h" } }
```

## compare_calculations

```json
{ "before": { "example": "booking" },
  "after": { "policy": { "...": "your edited calc-policy/1 document" } },
  "cases": [
    { "id": "private", "protected": true, "expected": "20.00 USD", "facts": { "price": "30.00 USD", "hoursBooked": "3 h", "hoursUnused": "2 h", "community": false } },
    { "id": "community", "facts": { "price": "30.00 USD", "hoursBooked": "3 h", "hoursUnused": "2 h", "community": true } } ] }
```

## check_team_edits

```json
{}
{ "edits": [ { "setting": "team.standupTime", "value": "10:00" } ] }
```
