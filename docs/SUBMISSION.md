# As Promised

**Policies change, promises shouldn't. As Promised rechecks every decision you already made, shows what broke and why, and helps you fix it, whether it's refunds, HR, finance, or any set of rules.**

Each saved case records the original facts and approved outcome. When a policy changes, the reviewer can see which promises still hold and which sentence changed the answer.

## Devpost testing instructions

**Start here for the guided demo.** The four stops cover the original promise, the shipping decision, a repair, and a booking refund. Each stop tells you what to do and what you should see. The examples run in your browser without an account or files to upload. [Start guided demo](https://ahmedhabiboviclsu.github.io/as-promised/#/promises?demo=1)

**[Open the full web app](https://ahmedhabiboviclsu.github.io/as-promised/)**. No account, API key, or installation is required. The opening screen checks four saved shipping decisions. Select **Try shipping review** and change **zone** from **remote** to **local**. The revised policy restores the service credit. Both results appear beside the clauses that decided them. [Direct shipping review](https://ahmedhabiboviclsu.github.io/as-promised/shipping/)

Continue with the repair editor, booking calculator, or saved reviews using the links below. For the local app, CLI, or Kiro Power, [download the application ZIP](https://github.com/ahmedhabiboviclsu/as-promised/releases/latest/download/as-promised-src.zip). Extract it and open a terminal in the folder containing `bin`. With Node.js **22.12 or later**, run both commands.

```sh
node bin/as-promised.mjs demo
node bin/as-promised.mjs start
```

The first command checks six bundled examples and exits. The second starts the full app. Open the local address it prints and leave that terminal open while testing. The examples require no account, API key or package installation.

## Where to look in the full app

1. Find **scope-1** in Promise check. The saved promise was a service credit for a late, standard, remote shipment. The amended policy gives no credit under S1. Three other commitments still hold. [Promise check](https://ahmedhabiboviclsu.github.io/as-promised/#/promises)
2. In **Tables and repair**, load the shipping example, open **Repair a case**, and select **Find rules that fit both cases**. Both rules preserve the on-time decision. They disagree about a late remote shipment. Enter a reviewer name and choose **no credit** for that shipment. The remaining rule grants credit only for late local deliveries. You can inspect its effect before approving it. [Tables and repair](https://ahmedhabiboviclsu.github.io/as-promised/#/tables)
3. Open the booking worksheet. Its first row starts with a private booking costing 30.00 USD, with two of three hours unused. Change the price to see the refund and its cited booking terms update. [Booking worksheet](https://ahmedhabiboviclsu.github.io/as-promised/#/calculations#consultation/tools/desk)
4. For a calculation you can share, open the library late-fee calculator, choose **book** and select **Apply answers**. Select **Create case link** and open the link in a new tab. Enter **2026-04-04** when asked for the return date. The fee is **1.50 USD** under clause **L2**. The sharing tools can create a portable case and verify it on reopening. [Library calculator](https://ahmedhabiboviclsu.github.io/as-promised/#/calculations#consultation/library/after)
5. In Import and preflight, load the PNG example to check all 25 cells of a CSV decision matrix. [Import and preflight](https://ahmedhabiboviclsu.github.io/as-promised/#/imports)

For your own business or HR policy, use the blank Decision studio to define fields, outcomes and cited rules. If you already have a two-axis decision spreadsheet, import it as CSV. The guide includes a four-cell HR example you can paste and verify. [Open Decision studio](https://ahmedhabiboviclsu.github.io/as-promised/#/review/new) · [Bring your own policy](PRODUCT-OVERVIEW.md#bring-your-own-policy)

## Why Resurrection

Ripple-down rules kept examples that explained why an expert added an exception. As Promised revives that practice for teams editing policies. A preserved decision carries its facts, expected outcome and source wording into later reviews. The owner can correct one decision while watching the consequences for another. The project adds money and date calculations, reusable rulebooks, portable evidence and editor integration. It does not claim to reproduce every historical ripple-down rules algorithm.

## How I used Kiro

I used one Kiro interface for this project, the CLI. My brief included two fictional shipping files. A late delivery earned a credit under the first policy. Which sentence took it away under the second? Kiro built the first checker to answer that question.

**Spec and steering.** A chat prompt could describe one shipment. The spec gave me a way to check how Kiro handled cases beyond that example. Kiro drafted requirements, a design and implementation tasks. One task became 11 CLI tests covering, among other things, what happens when two approved rules disagree or a draft rule attempts to override a live one. I personally reviewed the spec and approved nine checker decisions on December 4. My always-on steering file told Kiro to preserve each approved expectation and bring me the facts and deciding clause when a case failed. [Spec task and test results](https://github.com/ahmedhabiboviclsu/as-promised/blob/main/.kiro/specs/as-promised/evidence/task-1.5.md) · [Owner decisions](https://github.com/ahmedhabiboviclsu/as-promised/blob/main/.kiro/specs/as-promised/release-decisions.md)

**Save hook.** I connected a Kiro save hook to the two protected shipping files. Renaming a rule passed. Removing the late *local* shipment’s credit failed on save and named the affected case. Restoring the credit passed. The expected result stayed the same through all three saves. [Recorded hook events](https://github.com/ahmedhabiboviclsu/as-promised/blob/main/docs/BUILD-EVIDENCE.md#4-kiro-hook-observation)

**Custom agent, MCP and Power.** I used the project’s custom `loom-drafter` agent in Kiro CLI. It can check rules and must ask before saving a draft. Calling the checker through MCP, it found that the late *remote* shipment lost its credit under S1. Testing the agent also exposed a mismatch between the calculator’s result and its declared format. After the fix, the same agent returned a $3.00 fee for equipment two days overdue and cited clause L3. I bundled the tools and guides for drafting rules, reviewing amendments and checking promises in my own Kiro Power, `loom-rebuild-review`. It runs locally without a third-party Power or hosted policy API. [Agent configuration](https://github.com/ahmedhabiboviclsu/as-promised/blob/main/.kiro/agents/loom-drafter.json) · [Power and skills](https://github.com/ahmedhabiboviclsu/as-promised/tree/main/power)

**Property-based testing.** Renaming rules or moving them around should preserve the decision. A seeded test generated policies, renamed the rules and their references, shuffled rows, and compared outcomes, statuses and cited wording. Two runs of 20,000 policies each passed without exposing a bug. A separate test on an unseen policy found that the checker rejected a valid rule that set a fact another rule needed. Kiro fixed it and added a regression test. [Property test](https://github.com/ahmedhabiboviclsu/as-promised/blob/main/test/rename-property.test.mjs) · [Regression test](https://github.com/ahmedhabiboviclsu/as-promised/blob/main/test/set-effect.test.mjs)

I started my MIT-licensed prototype, *Precedent Loom*, on November 29 with help from Codex. Kiro later integrated selected prototype code and patches for compatibility and performance. Codex also helped prepare regression cases, test and package the release, and adapt the web app for GitHub Pages. When I ran out of Kiro credits, I used Codex for the final interface polish. [Build evidence](https://github.com/ahmedhabiboviclsu/as-promised/blob/main/docs/BUILD-EVIDENCE.md)

## Further evidence

- [Build evidence](BUILD-EVIDENCE.md)
- [Feature guide and limits](PRODUCT-OVERVIEW.md)
- [CLI entry points](ENTRY-POINTS.md)
- [Run instructions](RUN.md)
