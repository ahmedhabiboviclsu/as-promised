#!/usr/bin/env node
// Command line for typed workflows. All behaviour lives in src/router.js; this file only supplies file access.
import { readFile, writeFile, mkdir, access } from 'node:fs/promises';
import { dirname } from 'node:path';
import { runCommand, COMMANDS } from '../src/router.js';
import { loadTypedRuntime } from '../src/node.js';

const argv = process.argv.slice(2);
if (!argv.length || argv[0] === '--help' || argv[0] === '-h') {
  process.stdout.write(`typed-workflows <command> [options]\n\n${Object.entries(COMMANDS).map(([k, v]) => `  ${k.padEnd(14)} ${v.summary}`).join('\n')}\n\nOptions per command: typed-workflows <command> --bad-option\nExit codes: 0 done, 2 bad input, 3 a verification failed.\n`);
  process.exit(argv.length ? 0 : 2);
}
const io = {
  readText: (p) => readFile(p, 'utf8'),
  writeText: async (p, t) => { await mkdir(dirname(p), { recursive: true }); await writeFile(p, t, { encoding: 'utf8', flag: 'w' }); },
  exists: (p) => access(p).then(() => true, () => false),
  runtimeSource: async () => loadTypedRuntime(),
  now: () => new Date().toISOString(),
};
const out = await runCommand(argv, io);
const body = out.ok || out.result !== undefined ? out : { ok: false, error: out.error };
if (out.ok && out.result && typeof out.result.content === 'string' && out.command.endsWith('export')) process.stdout.write(out.result.content);
else if (out.ok) process.stdout.write(`${JSON.stringify(out.result, null, 2)}\n`);
else process.stderr.write(`${JSON.stringify(body, null, 2)}\n`);
process.exitCode = out.exitCode;
