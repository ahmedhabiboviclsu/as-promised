#!/usr/bin/env node
// Runs the As Promised front door against this checkout's reviewed catalog (catalog/rulebooks, sources in
// catalog/policies). Every argument goes to bin/as-promised.mjs unchanged, so its routing and exit codes apply.
//
//   node scripts/repo-loom.mjs check            every catalog book (workspace check, one JSON array)
//   node scripts/repo-loom.mjs decide --book B --set input=value
//
// The workspace command reads ./rulebooks, then AS_PROMISED_RULEBOOKS, then its own package catalog, which is
// empty in this checkout. This wrapper sets AS_PROMISED_RULEBOOKS to catalog/rulebooks unless the caller already
// set it. Nothing is written by the wrapper.
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const frontDoor = join(root, 'bin', 'as-promised.mjs');
if (!process.env.AS_PROMISED_RULEBOOKS && !process.env.PRECEDENT_LOOM_RULEBOOKS) process.env.AS_PROMISED_RULEBOOKS = join(root, 'catalog', 'rulebooks');
const args = process.argv.slice(2);
// Explicit named-book operations use the workspace form. Bare commands keep the public CLI contract.
if (['decide', 'impact', 'approve'].includes(args[0]) && args.includes('--book')) args.unshift('workspace');
// Give the front door the same argv and environment as direct node execution.
process.argv = [process.execPath, frontDoor, ...args];
await import(pathToFileURL(frontDoor).href);
