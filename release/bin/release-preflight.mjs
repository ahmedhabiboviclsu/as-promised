#!/usr/bin/env node
// Standalone entry for the submission preflight. Shared entry points should call route() from ../cli.mjs instead.
import { route } from '../cli.mjs';

process.exitCode = await route(process.argv.slice(2));
