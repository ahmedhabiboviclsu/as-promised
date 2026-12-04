#!/usr/bin/env node
// Namespaced native entry: replay-compat <case-reference|open-reference|case-package|replay> [args]. Same output and exit
// codes as the four single-purpose bins; the root front door uses it for `replay-compat ...` and `native replay ...`.
import { runCli, COMMANDS } from '../src/cli.mjs';

const [name, ...args] = process.argv.slice(2);
if (!name || !Object.hasOwn(COMMANDS, name)) {
  process.stderr.write(`usage: replay-compat <${Object.keys(COMMANDS).join('|')}> [args]\n`);
  process.exitCode = 2;
} else {
  process.exitCode = await runCli(name, args);
}
