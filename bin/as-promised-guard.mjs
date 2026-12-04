#!/usr/bin/env node
// Installed bin link (legacy name of loom-guard-hook): runs the "guard" entry of its sibling module, or exits 3 when that module is not delivered.
import { shim } from './lib/run.mjs';

await shim('guard');
