#!/usr/bin/env node
import { run } from '../cli.mjs';
process.exitCode = run(['quote', ...process.argv.slice(2)]);
