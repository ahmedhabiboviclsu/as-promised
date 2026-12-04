#!/usr/bin/env node
// Entry point of the SEPARATE draft server (stdio). It is not part of mcp.json: the read-only
// `loom` server stays read-only. A draft-only agent (.kiro/agents/loom-drafter.json) starts it.
//   node server/draft-index.mjs               serve MCP on stdin/stdout
//   node server/draft-index.mjs --self-check  list the tools and the drafts directory, then exit
//
// Environment (all optional): LOOM_WORKSPACE_DIR (default: working directory),
// LOOM_CATALOG_DIR, LOOM_DRAFTS_DIR (default: <workspace>/.runtime/drafts).
import { readFileSync } from 'node:fs';
import { createServer, serveStream } from './mcp.mjs';
import { DRAFT_TOOLS } from './draft-tools.mjs';
import { resolveDraftsDir } from './draft.mjs';

const manifest = JSON.parse(readFileSync(new URL('../plugin.json', import.meta.url), 'utf8'));
const NAME = `${manifest.name}-draft`;

if (process.argv.includes('--self-check')) {
  let drafts;
  try {
    drafts = { ok: true, directory: resolveDraftsDir().dir };
  } catch (e) {
    drafts = { ok: false, problem: e.message };
  }
  process.stdout.write(`${JSON.stringify({ name: NAME, version: manifest.version, node: process.version, ok: drafts.ok, tools: DRAFT_TOOLS.map((t) => t.name), writes: DRAFT_TOOLS.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name), drafts }, null, 2)}\n`);
  process.exit(drafts.ok ? 0 : 1);
}

const server = createServer({
  name: NAME,
  version: manifest.version,
  tools: DRAFT_TOOLS,
  instructions: 'Draft-only As Promised tools. draft_rules builds a draft from labeled policy text and writes nothing. save_draft writes one draft file and nothing else: <name>.draft.json in the drafts directory for the native form, or, for the { name, json } form, the raw rule book itself at rulebooks/drafts/<name>.json (draft rules only; it needs a checked book of that name, must keep its inputs and derived values, and cannot add an override that the rule with the same id in the checked book lacks). verify_draft and list_drafts are read-only. A draft never approves a rule and never changes an expected outcome; a person does that outside this server.',
  write: (message) => process.stdout.write(`${JSON.stringify(message)}\n`),
  log: (line) => process.stderr.write(`${NAME}: ${line}\n`),
});
serveStream(process.stdin, server);