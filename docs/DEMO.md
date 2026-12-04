# Try As Promised

Open the browser app to see what happened to four shipping promises after a policy amendment. The examples use fictional data and require no account or setup. [Open As Promised](https://ahmedhabiboviclsu.github.io/as-promised/)

## Build your own policy in Decision studio

Start with a blank shipping policy and build the rule yourself. A single field is enough to see the studio check every possible case. [Open Decision studio](https://ahmedhabiboviclsu.github.io/as-promised/#/review/new)

1. Under **Owner**, enter your name for the example approvals. Add a yes/no field called **Late delivery** and two outcomes, **Credit** and **No credit**.
2. Add a rule for late deliveries with outcome **Credit** and the wording “A late delivery earns a credit.” Add another for deliveries that are not late, with outcome **No credit** and the wording “An on-time delivery receives no credit.” Approve the rules under your name.
3. Inspect the combinations and settle the suggested cases. Approve the baseline to save the policy and protected cases in your browser. An edit that reverses a protected decision is rejected.

## Follow a shipping promise

1. On **Promise check**, find `scope-1` under the cases to fix. A late, standard shipment to a remote zone previously earned a service credit. The revised policy denies it under clause **S1**. The other three approved outcomes still hold.
2. Select **Try shipping review**. Keep the service and arrival the same and change **zone** from **remote** to **local**. Both editions now award the credit. The later edition cites **RegionalCredit**, the exception for late local shipments. [Interactive shipping review](https://ahmedhabiboviclsu.github.io/as-promised/shipping/)
3. In **Tables and repair**, load the shipping example, open **Repair a case** and select **Find rules that fit both cases**. Both candidates protect the on-time delivery. Enter a name in **Your name (recorded with approvals)** and choose **no credit** for the late remote shipment. One option remains: grant the credit for late local shipments. [Tables and repair](https://ahmedhabiboviclsu.github.io/as-promised/#/tables)

## Try another policy

| Example | What to try |
| --- | --- |
| Booking refund | The first row shows a private booking costing 30.00 USD, with two of three hours unused. Change the price to 31.00 USD. The refund changes from 20.00 USD to 20.67 USD, alongside the booking terms. [Booking worksheet](https://ahmedhabiboviclsu.github.io/as-promised/#/calculations#consultation/tools/desk) |
| Share a library calculation | Choose **book**, select **Apply answers** and then **Create case link**. Open the link in a new tab and answer the return-date question with **2026-04-04**. The fee is 1.50 USD under **L2**. [Library calculator](https://ahmedhabiboviclsu.github.io/as-promised/#/calculations#consultation/library/after) |
| Import a decision table | Select **Load the PNG 1.0 example** and check that all 25 decisions match the source CSV. [Import and preflight](https://ahmedhabiboviclsu.github.io/as-promised/#/imports) |
| Review an amendment | Open the shipping example to inspect the baseline, proposal and saved cases. A proposal that drops a protected case blocks approval. [Shipping amendment](https://ahmedhabiboviclsu.github.io/as-promised/#/review?fixture=shipping) |

## Run the checks locally

Extract the source ZIP and, from the folder containing `bin`, run the following commands with Node.js 22.12 or later. The first prints six offline checks. The second prints the four shipping decisions and their citations as JSON. A completed audit exits 0 even when it finds a reversal. [Download the app](https://github.com/ahmedhabiboviclsu/as-promised/releases/latest/download/as-promised-src.zip)

```sh
node bin/as-promised.mjs demo
node bin/promise-audit.mjs samples/previous.review.json samples/later.policy.json
```

For the local browser app, run `node bin/as-promised.mjs start` and open the address it prints. To inspect the 18 read-only Power tools and the example reversal, run `node power/scripts/handshake.mjs`. [Run instructions](RUN.md) · [Kiro Power setup](../power/README.md)

## Reproduce the decision timing

From the checkout root, first compare the interpreter and the prepared policy against the same expected decisions. Then time the two implementations on identical seeded inputs.

```sh
node --test --test-reporter=tap workspace/test/fast-decide.test.mjs workspace/test/prepare.test.mjs
node workspace/src/fast-bench.mjs --rounds 5 --reps 12 --seed 1 --json --no-cold
```

On December 3 at 18:35 Central, an independent runner on Windows x64 with an AMD Ryzen 5 3600 and Node 24.15.0 passed all 34 functional checks. The benchmark used two warmups, five paired rounds, twelve repetitions and seed 1. It alternated execution order and excluded process startup.

| Workload | Interpreter median | Prepared median | Median paired speedup |
| --- | --- | --- | --- |
| Repeated decisions across 146 fact sets | 3,234 ns | 700 ns | 4.89× |
| Previously unseen assignments with a two-entry cache | 2,733 ns | 1,004 ns | 2.63× |
| Complete cited JSON with ordinary serialization | — | — | 2.38× |

For repeated decisions the 90th percentiles were 3,756 ns and 941 ns, respectively. The speedups are the median of the within-round ratios on that machine. The recorded release suite and the optional browser timings are listed separately. [Release verification](https://github.com/ahmedhabiboviclsu/as-promised/releases/latest/download/verification.txt)

## Kiro build and test evidence

The save-hook exercise passed after a harmless rename, failed when the protected `repair` shipment lost its credit, and passed when the credit returned. The recorded failure names the original facts and the later clause, `HarmlessRename`. A separate guard exercise in a fresh Kiro workspace allowed a team-setting edit and blocked an edit to a protected expectation. [Recorded hook results](evidence/local-verification.json)

An authenticated Kiro CLI session listed seven rulebooks and found the disputed shipping promise under **S1**. For an equipment loan due April 1 and returned April 3, it calculated two late days under **L1** and 300 cents under **L3**. In an earlier attempt, Kiro rejected the calculation result because its published tool schema omitted a result mode. The schema correction is covered by the Power interoperability tests. [Build evidence](BUILD-EVIDENCE.md) · [Kiro development record](SUBMISSION.md#how-i-used-kiro)
