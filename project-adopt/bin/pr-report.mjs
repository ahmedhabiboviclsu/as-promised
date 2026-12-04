#!/usr/bin/env node
// pr-report <profile> <base> <head>: thin entry over src/cli.mjs. All behavior lives in the module, so the root dispatcher and direct runs agree.
import { run } from '../src/cli.mjs';

process.exitCode = await run(['pr-report', ...process.argv.slice(2)]);