#!/usr/bin/env node
import { runCli } from '../src/cli.mjs';

process.exitCode = await runCli('open-reference', process.argv.slice(2));
