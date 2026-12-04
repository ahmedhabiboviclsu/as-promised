# Launch and run

The hosted app includes the shipping review, repair editor, calculators and shared cases. The public examples require no installation or API key. [Open As Promised](https://ahmedhabiboviclsu.github.io/as-promised/) · [Browser walkthrough](DEMO.md)

## Run from a checkout or release ZIP

Use Node.js 22.12 or later. After extracting the ZIP, open a terminal in the folder containing `bin` and run these commands. The app has no runtime packages to install. [Download the app ZIP](https://github.com/ahmedhabiboviclsu/as-promised/releases/latest/download/as-promised-src.zip)

```sh
node bin/as-promised.mjs demo
node bin/as-promised.mjs start
```

The first command runs six offline checks and exits. The second runs the local server. Open the address on the `LOOM_WEB_READY` line and keep the terminal open. The default is `http://127.0.0.1:4170/`. Stop the server with Ctrl+C. If the port is in use, run `node bin/as-promised.mjs start --port 0` and open the address it prints. The server listens on loopback by default and reads your files without changing them.

For automated checks that need a fixed port, use `node bin/as-promised.mjs start --qa`. It uses port 4173 and exits if that port is occupied. With the server running, `http://127.0.0.1:4173/#/promises?load=samples` opens the shipping example.

## CLI examples

Run these commands from the checkout or extracted folder. The first prints the four shipping decisions. The second checks the 25-cell PNG decision table. The third prints the folder to add as a custom Kiro Power.

```sh
node bin/promise-audit.mjs samples/previous.review.json samples/later.policy.json
node bin/as-promised.mjs interchange png
node bin/as-promised.mjs power path
```

The Power also supports `power handshake` to list its tools and check the bundled example, and `power self-check` to check its bundled files. For project integration, `integrate setup --target <directory> --kiro-guard` previews the changes in an existing project directory. Add `--apply` when ready to create the files. [CLI reference](ENTRY-POINTS.md) · [Power setup](../power/README.md)

## Run the tests

| Command | What it checks |
| --- | --- |
| `node scripts/test-all.mjs --list` | Lists the test files assigned to each of the 18 required modules. |
| `npm test` | Runs the correctness suite. A missing browser prerequisite is reported as a skip. |
| `npm run test:prereqs` | Runs the same suite and fails if a required browser check skips. |
| `node scripts/test-all.mjs --only workspace` | Runs the workspace module. Use `--file <path>` for a single file. |
| `node scripts/test-all.mjs --verbose` | Prints each test process’s output. |

For the full suite, set `LOOM_BROWSER` to the absolute path of an automation Chromium executable before running `npm run test:prereqs`. For example, set `$env:LOOM_BROWSER` in PowerShell or export `LOOM_BROWSER` in a POSIX shell. The runner starts browser test files one at a time. A regular visit to the app uses your own browser. [Release test results](https://github.com/ahmedhabiboviclsu/as-promised/releases/latest/download/verification.txt)

## Install the package into a clean directory

To exercise the npm package, run the following from the checkout. These commands create a sibling directory named `as-promised-install` and install the local tarball there. Choose a fresh directory for this example.

```sh
mkdir ../as-promised-install
npm pack --pack-destination ../as-promised-install
cd ../as-promised-install
npm init -y
npm install --offline ./as-promised-0.1.0.tgz
npx as-promised status
npx as-promised demo
npx as-promised start
```

Use `npm pack --dry-run` from the checkout to list the package contents. The package includes source, samples, web assets, Power, tests, docs, MIT license and root `.kiro` configuration. [Package manifest](../package.json)

## Troubleshooting

| Symptom | Action |
| --- | --- |
| The server reports `EADDRINUSE`. | Use `node bin/as-promised.mjs start --port 0` and open the printed address. |
| A command reports a missing module. | Run `node bin/as-promised.mjs status` from the source folder or reinstall the full package. |
| Browser tests skip. | Check that `LOOM_BROWSER` points to an existing automation Chromium executable in the current shell. |
| A relative file path fails. | Resolve it from the terminal’s current directory. |
| Kiro cannot start the Power. | Follow the [Power setup and portability notes](../power/README.md). |
