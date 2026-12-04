# As Promised web application

The browser app compares saved decisions against a revised policy. Its opening example shows one broken shipping promise and the three that still hold. The hosted app includes the repair editor, consultations, calculations, CSV import and saved review verification. [Open the full app](https://ahmedhabiboviclsu.github.io/as-promised/) · [Try the shipping review](https://ahmedhabiboviclsu.github.io/as-promised/shipping/)

## Published browser app

The GitHub Pages build runs the feature handlers in the tab. It serves bundled rulebooks and samples from an in-memory filesystem and processes uploaded policies and case facts there. The submission preflight contacts the public GitHub API when a visitor requests a repository check. [Browser walkthrough](../docs/DEMO.md)

To reproduce the Pages build, run these commands from the repository root with a fresh destination for the generated site.

```sh
npm ci --prefix scripts/hosted-app
node scripts/hosted-app/build.mjs ../as-promised-site
```

Serve the output with a static HTTP server. It supports both a domain root and a project path. To check a deployment, set `LOOM_BROWSER` to an automation Chromium executable and run `node scripts/hosted-app/test-hosted.mjs <site-url>`.

## Local development

Use Node.js 22.12 or later. From the repository root, run the following.

```sh
node web/server.mjs
```

Open the address on the `LOOM_WEB_READY` line. The default is `http://127.0.0.1:4170/`. Use `--port 0` for any free port. For QA, `node web/server.mjs --qa` uses port 4173 and exits if that port is occupied. With that server running, `http://127.0.0.1:4173/#/promises?load=samples` opens the bundled shipping cases.

The server binds to loopback by default, checks the host header on loopback and reads the workspace without changing it. Static resources accept GET and HEAD. Feature APIs also accept POST requests to calculate or verify results. Local guided chat can contact an OpenAI model for intent classification when the operator sets `OPENAI_API_KEY`. Policy decisions run in the application. [Guided desk](../guided/README.md)

## Reviewing a promise

1. The landing page compares the two sample files. Choose **Start blank** to load an earlier review and a later policy of your own.
2. Each case shows its facts, promised and current outcomes, and deciding sources. The page groups the cases to fix and those to protect.
3. For a reversed promise, record whether to keep the earlier promise or ask the policy owner. A changed selection clears its confirmation.
4. **Download offline review** saves an HTML file containing the documents, the checker and the answers so far. Opening the file recalculates every case and checks the fingerprints. A reviewer can continue answering and download a progress file.
5. **Resume an unfinished review** opens an offline review or progress file after verifying it. Answers that fail verification are refused.

The offline review checks internal consistency against the embedded checker. Its unkeyed SHA-256 fingerprints can detect altered evidence, but anyone who replaces both the verifier and its data can create a different file. In-progress answers in the main app are kept in browser local storage under the document fingerprints.

## Tests and source

Run `node scripts/test-all.mjs --only web --require-prereqs` from the repository root with `LOOM_BROWSER` set for the browser tests. The suite checks server behavior, keyboard navigation, narrow screens, downloadable reviews, tamper detection and other review workflows.

| Path | Purpose |
| --- | --- |
| [server.mjs](server.mjs) | Serves local pages, samples and feature APIs. |
| [Route definitions](public/js/routes.mjs) | Lists the workflows, direct links and aliases. |
| [Browser shell](public/js/app.mjs) | Handles navigation and loads the relevant panel. |
| [Promise check](public/js/pages/promises.mjs) | Compares an earlier review with a later policy. |
| [Review display](public/js/lib/review.mjs) | Formats the checker’s decision and citations. |
| [Offline review builder](public/js/lib/artifact.mjs) and [viewer](public/js/lib/viewer.mjs) | Export and reopen portable reviews. |
| [Feature integration](FEATURE-MOUNTS.md) | Describes API and panel entry points. |
