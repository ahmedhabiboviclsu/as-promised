# Booking chat policy QA benchmark

Fifty fictional passenger messages, five families of ten, each sent to one of the five registered bookings. The benchmark checks whether the guided chat's decision matches the booking's stored expected outcome. It can also run a live model-only baseline for comparison.

## Run it

```
npm run benchmark -- --offline     engine-guided answers only; no provider, no network (the default)
npm run benchmark -- --live        also the live model-only baseline, three rounds of 50
npm run benchmark -- --out DIR     write under DIR/offline or DIR/live instead of guided/benchmark/results
```

`--live` needs `OPENAI_API_KEY` in the environment, and optionally `OPENAI_MODEL` (default `gpt-4o-mini`). The key is read from the environment only. The command never reads a key from a file and never prints it. With no key, `--live` reports that live mode is unavailable, makes no call, writes nothing and exits 2.

## Two answers, kept apart

- **Engine-guided answer** (`answerChat` in `guided/chat.mjs`, the same function as `POST /api/chat`). The decision comes from the checked engine through the desk. A provider, when present, only chooses the intent of the explanation. Each row's `mode` is `form` (no provider, or the provider failed) or `live` (the provider returned a valid intent).
- **Live model-only baseline** (`--live` only). The model reads the policy text and the booking facts and must return one outcome under a strict JSON schema. No engine is involved. Three rounds run over all fifty cases. Rows have `mode: "baseline"` and a `round`.

Both groups are compared with the booking's `expected` outcome from `catalog/src/released-data.mjs`.

## Files

Each mode writes to its own folder (`offline/` or `live/`):

| File | Contents |
| --- | --- |
| `transcripts.json` | An array of trials in case order. Each engine trial stores the passenger message and full chat response, including the decision and ordered trace. Live baseline trials follow each engine trial with their round number and actual exchange. |
| `diagnostics.json` | `groups.engine.rows` (50 rows) and `groups.baseline.rounds` (3 × 50 rows, or `status: "not_run"`) |
| `summary.json` | counts, the baseline failures per round, mean, worst, errors, models |
| `results.md` | the short human summary, written last |

Files are written to a temporary name and then renamed, so an interrupted run does not leave a half-written result. A file this benchmark did not write is never replaced. The grouped report records the SHA-256 of the transcript array. A rerun can replace its own previous results and refuses a transcript array edited since publication.

## How to read the results

- **Matched**: the decision equals the booking's expected outcome. Mismatches are findings, not crashes, so the command exits 0 when the run finishes.
- **Failed trial** (baseline): a wrong outcome, or an error such as `http_500`, `timeout`, `network` or `malformed`. Errors count as failed trials.
- **Unavailable**: live mode did not run (no key). It is not a result and has no numbers.
- The expected outcomes are the catalog's stored values: the repair and protected precedents, and the outcome the original policy gives for the other bookings. The catalog records no approval by a person. A match therefore checks the engine against those stored expectations.

## Offline result (one run, this checkout)

Run with `npm run benchmark -- --offline --out <scratch>`, date 2026-12-04:

- 50 cases in 5 families (10 each); dataset sha256 `d32f2519…`.
- Engine: 50 of 50 matched the expected outcome. Answer modes: 50 `form`, 0 `live`.
- Provider calls: 0. Errors: 0. Baseline: not run.

The offline match only shows that the engine's decision agrees with the stored expectations. It says nothing about how well a model answers. For that, run `--live` with a key.

## Attribution

The fifty messages and their families come from the MIT-licensed fictional refund-conversation benchmark of the earlier Precedent Loom prototype. The project-owned copy is `cases.json`, and its `attribution` field gives the credit line. No real person, airline or account appears in the data.

## Tests

`guided/test/benchmark.test.mjs` runs offline: the dataset, the offline run with no provider or network call, live runs with fake provider and baseline, a failed provider call, a failed baseline call, the unavailable path, separate mode folders, the overwrite guard, the baseline client's request and failure codes, and CLI parsing.
