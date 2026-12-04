#!/usr/bin/env node
import { runCli } from '../src/cli.mjs';

process.exitCode = await runCli('case-reference', process.argv.slice(2));
