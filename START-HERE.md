# Try As Promised

A shipping policy changes after a customer has already been promised a service credit. As Promised replays the customer's original facts against the new policy and shows the sentence that now decides the case.

[Open the browser app](https://ahmedhabiboviclsu.github.io/as-promised/) or [go directly to the shipping example](https://ahmedhabiboviclsu.github.io/as-promised/shipping/). With **standard** service, a **late** delivery and a **remote** destination, the customer loses the promised credit under clause **S1**. Change the destination to **local** to see the exception that restores it. The app runs without an account or installation.

**Bring your own rules.** An HR team can enter an expense policy, a business owner can model a refund, and an operations lead can import a service-credit matrix. Start from a blank form or use your own CSV. [Open Decision studio](https://ahmedhabiboviclsu.github.io/as-promised/#/review/new) · [Try the four-case HR example](docs/PRODUCT-OVERVIEW.md#bring-your-own-policy)

For a first visit, follow the four-step guide in the app. It shows the original promise, lets you change the shipment, then takes you through a repair and refund calculation. [Start guided demo](https://ahmedhabiboviclsu.github.io/as-promised/#/promises?demo=1)

## Run locally

From the checkout or extracted release ZIP, run these commands with Node.js 22.12 or later.

```sh
node bin/as-promised.mjs demo
node bin/as-promised.mjs start
```

The first command runs six offline checks. The second starts the full web app and prints its local address. The [testing guide](docs/SUBMISSION.md) links directly to the repair editor, booking worksheet, library case and PNG import example.

## How the project uses Kiro

The first feature was a read-only checker for promises carried between two revisions. The inputs were a behavior brief and two fictional shipping exports. Kiro CLI produced the initial checker and its spec. The steering rule reserves changes to expected outcomes for the policy owner. In a recorded Kiro CLI session, the save hook caught a change that removed a protected credit.

Later work added decision tables, typed calculations, portable reviews and a custom Kiro Power. The compatibility work also drew on selected code from the project's earlier MIT-licensed prototype, along with supplied implementation patches and regression cases. The design and verification records identify those contributions and the scope of the original checker spec.

- [Checker brief and shipping inputs](BRIEF.md)
- [Checker interface and Kiro artifacts](BUILD-WITH-KIRO.md)
- [Kiro spec and implementation tasks](.kiro/specs/as-promised/tasks.md)
- [Build evidence and development attribution](docs/BUILD-EVIDENCE.md)
- [Product capabilities and limits](docs/PRODUCT-OVERVIEW.md)
