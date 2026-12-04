#!/usr/bin/env node
// project-adopt (init-pack, pr-report): thin entry over src/cli.mjs. All behavior lives in the module, so the root dispatcher and direct runs agree.
import { run } from '../src/cli.mjs';

process.exitCode = await run([...process.argv.slice(2)]);