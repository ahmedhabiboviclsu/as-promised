#!/usr/bin/env node
// Copy ONLY the distributable Power into a new directory, then verify the copy.
//
//   node scripts/pack.mjs <destination>      destination must not exist (or be empty)
//
// What is copied is the production allow-list below: the manifests, the skill and instructions, the server with its
// generated closure (server/vendor, server/data), the hook and agent resources, and the few scripts that run
// without the source repository. Tests, the build script and the developer notes stay behind. The copy is then
// checked with its own `server/index.mjs --self-check`, so a copy that is missing or altering a generated file is
// reported here and not by a user later. Nothing outside the destination is written, and no repository path is read
// except the Power's own folder.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Paths (relative to the Power folder) that make up a distributable Power. */
export const PRODUCTION = [
  'plugin.json', 'mcp.json', 'package.json', 'README.md', 'dev.kiro', 'skills', 'hooks', 'agents', 'server',
  'scripts/handshake.mjs', 'scripts/mcp-client.mjs', 'scripts/text-caller.mjs', 'scripts/check-on-save.mjs', 'scripts/redraft.mjs', 'scripts/install-kiro.mjs', 'scripts/kiro-config.mjs',
];

export function pack(destination) {
  const dest = resolve(destination);
  if (existsSync(dest) && (!statSync(dest).isDirectory() || readdirSync(dest).length > 0)) throw new Error(`${dest} exists and is not an empty directory`);
  if (relative(pluginRoot, dest) === '' || !relative(pluginRoot, dest).startsWith('..')) throw new Error('the destination must be outside the Power folder');
  mkdirSync(dest, { recursive: true });
  for (const rel of PRODUCTION) {
    const from = join(pluginRoot, ...rel.split('/'));
    if (!existsSync(from)) throw new Error(`${rel} is missing from the Power`);
    cpSync(from, join(dest, ...rel.split('/')), { recursive: true, errorOnExist: true });
  }
  const self = spawnSync(process.execPath, [join(dest, 'server', 'index.mjs'), '--self-check'], { encoding: 'utf8', cwd: dest });
  if (self.status !== 0) throw new Error(`the packed copy fails its self-check:\n${self.stdout}${self.stderr}`);
  return { destination: dest, files: readdirSync(dest, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => relative(dest, join(e.parentPath, e.name)).split(sep).join('/')).sort() };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.argv[2];
  if (!target) {
    process.stderr.write('usage: node scripts/pack.mjs <destination>\n');
    process.exit(2);
  }
  try {
    const r = pack(target);
    process.stdout.write(`packed ${r.files.length} files into ${r.destination}\n`);
  } catch (e) {
    process.stderr.write(`pack: ${e.message}\n`);
    process.exit(1);
  }
}
