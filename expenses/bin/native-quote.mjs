#!/usr/bin/env node
import { run } from '../cli.mjs';
process.exitCode = run(['native-quote', ...process.argv.slice(2)]);

