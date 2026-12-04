#!/usr/bin/env node
// init-pack <slug> <destination>: thin entry over src/cli.mjs. All behavior lives in the module, so the root dispatcher and direct runs agree.
import { run } from '../src/cli.mjs';

process.exitCode = await run(['init-pack', ...process.argv.slice(2)]);