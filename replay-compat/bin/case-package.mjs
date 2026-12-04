#!/usr/bin/env node
import { runCli } from '../src/cli.mjs';

process.exitCode = await runCli('case-package', process.argv.slice(2));
