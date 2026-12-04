# Working with the source release

For a first visit, the browser walkthrough opens directly on the four shipping promises. This guide covers the source checkout and package. [Open As Promised](https://ahmedhabiboviclsu.github.io/as-promised/) · [Browser walkthrough](DEMO.md)

## Check the installation

From the folder containing `package.json`, run the following commands with Node.js 22.12 or later.

```sh
node bin/as-promised.mjs status
node bin/as-promised.mjs demo
node scripts/test-all.mjs --list
```

The launcher checks for the core entry points and reports other modules it finds. The six demo checks cover the disputed shipment, eight shipping combinations, all 25 PNG entries, a 20.00 USD booking refund, the team guard and a Kiro Power call. The test plan lists the files in all 18 required modules. [Run and test instructions](RUN.md)

## Where the code lives

| Task | Source |
| --- | --- |
| Check a promise from its recorded facts | [Checker and file format](CHECKER.md) |
| Find the entry point for a command | [CLI reference](ENTRY-POINTS.md) and [launcher registry](../bin/lib/registry.mjs) |
| Check package contents or the six demo results | [Launcher checks](../bin/lib/meta.mjs) |
| Inspect the suite and its browser prerequisites | [Test runner](../scripts/test-all.mjs) |
| Rebuild the Power after changing bundled code or samples | [Power build instructions](../power/README.md) |

For package testing, `npm pack --dry-run` lists the files npm would include. The package includes the source layout used by the server, the tests, docs, MIT license and root `.kiro` configuration. The Power carries its own bundled modules. [Package manifest](../package.json)

## Recorded checks

The December 3 development snapshot passed 389 tests in seven suites. Kiro CLI exercised three tools in the ten-tool Power available at that point. The recorded examples include 20.00 USD and 30.00 USD refunds for private and community bookings. The December 4 release verification covers 2,789 tests in 18 modules with zero skips, plus three optional browser benchmarks. [December 3 record](evidence/local-verification.json) · [Release verification](https://github.com/ahmedhabiboviclsu/as-promised/releases/latest/download/verification.txt)

The owner supplied expected outcomes and approved the release spec and nine checker decisions. The development record identifies Kiro’s work on the checker and integrations, the earlier prototype, and the assistance used for implementation patches, testing and packaging. [Kiro development record](SUBMISSION.md#how-i-used-kiro) · [Owner decisions](../.kiro/specs/as-promised/release-decisions.md)
