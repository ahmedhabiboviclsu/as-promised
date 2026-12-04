# Check the promises made in a previous policy review

A shipping lead approved a change, then received another policy revision weeks later. The checker answers a question for each agreed case. Given the customer's original facts, does the new policy deliver the promised outcome, and which clause decides it?

## The two inputs

- [Previous review](samples/previous.review.json) contains the earlier candidate policy and the cases the owner approved. Each case records the facts and the expected outcome.
- [Later policy](samples/later.policy.json) contains the fields, rules and source wording for the new decision. An approved rule can produce an outcome, derive a fact for another rule, or explicitly override another rule. Draft rules have no authority over a live decision.

The fictional shipping example includes a standard order delivered late to a remote destination. Its earlier promise was a service credit. The new default in clause S1 gives it no credit. A local delivery with otherwise identical facts still receives a credit under the regional exception. The checker can detect the reversal even if the later revision omits the remote case or renames its rules.

## Checking the result

```sh
node bin/promise-audit.mjs samples/previous.review.json samples/later.policy.json
```

The report checks all four original cases and cites the later policy for each decision. It distinguishes changed outcomes, unresolved conflicts, gaps and missing inputs. The CLI and library both operate locally. The original brief and these two exports were the starting inputs for Kiro's first checker. [Checker interface and Kiro artifacts](BUILD-WITH-KIRO.md) · [Build evidence](docs/BUILD-EVIDENCE.md)
