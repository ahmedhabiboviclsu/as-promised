#!/usr/bin/env node
import { runCli } from '../src/cli.mjs';

process.exitCode = await runCli('replay', process.argv.slice(2));
