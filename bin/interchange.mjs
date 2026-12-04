#!/usr/bin/env node
// Installed bin link: runs the "interchange" entry of its sibling module, or exits 3 when that module is not delivered.
import { shim } from './lib/run.mjs';

await shim('interchange');
