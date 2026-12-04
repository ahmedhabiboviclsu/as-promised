#!/usr/bin/env node
import { run } from '../cli.mjs';
process.exitCode = run(['native-compare-expenses', ...process.argv.slice(2)]);

