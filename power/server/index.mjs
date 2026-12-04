#!/usr/bin/env node
// Entry point for the loom-rebuild-review MCP server (stdio).
//   node server/index.mjs               serve MCP on stdin/stdout
//   node server/index.mjs --self-check  verify the bundled files and exit
// Everything it needs sits beside this file, so the plugin runs from any directory.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, serveStream } from './mcp.mjs';

const here = (rel) => new URL(rel, import.meta.url);
const manifest = JSON.parse(readFileSync(here('../plugin.json'), 'utf8'));

function selfCheck() {
  const bundled = JSON.parse(readFileSync(here('./vendor/MANIFEST.json'), 'utf8')).files;
  const problems = [];
  const files = {};
  for (const [rel, { sha256 }] of Object.entries(bundled)) {
    let actual;
    try {
      actual = createHash('sha256').update(readFileSync(here(`./${rel}`), 'utf8').replace(/\r\n/g, '\n')).digest('hex');
    } catch (e) {
      problems.push(`${rel}: ${e.code ?? e.message}`);
      continue;
    }
    files[rel] = actual;
    if (actual !== sha256) problems.push(`${rel}: hash differs from vendor/MANIFEST.json (run scripts/build.mjs in the source repository)`);
  }
  return { name: manifest.name, version: manifest.version, node: process.version, ok: problems.length === 0, problems, files };
}

if (process.argv.includes('--self-check')) {
  const report = selfCheck();
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exit(report.ok ? 0 : 1);
}

const server = createServer({
  name: manifest.name,
  version: manifest.version,
  write: (message) => process.stdout.write(`${JSON.stringify(message)}\n`),
  log: (line) => process.stderr.write(`${manifest.name}: ${line}\n`),
});
serveStream(process.stdin, server);
