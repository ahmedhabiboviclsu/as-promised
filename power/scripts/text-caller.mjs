#!/usr/bin/env node
// A small caller that reads ONLY the first text content of a tool result, the way clients of the earlier server do.
//   node scripts/text-caller.mjs <tool> '<arguments as JSON>' [serverPath]
// It prints content[0].text exactly as received, then exits 0 for a result and 1 when the tool reported an error.
// structuredContent is never read, so what it prints is the published JSON and nothing the native renderer adds.
import { DEFAULT_SERVER, McpStdioClient } from './mcp-client.mjs';

const [tool, argsText = '{}', serverPath = DEFAULT_SERVER] = process.argv.slice(2);
if (!tool) {
  process.stderr.write("usage: node scripts/text-caller.mjs <tool> '<arguments as JSON>' [serverPath]\n");
  process.exit(2);
}
const client = new McpStdioClient({ serverPath, cwd: process.cwd() });
let failed = false;
try {
  await client.handshake();
  const { result, error } = await client.callTool(tool, JSON.parse(argsText));
  if (error) throw new Error(`${error.code}: ${error.message}`);
  process.stdout.write(`${result.content[0].text}\n`);
  failed = result.isError === true;
} catch (e) {
  process.stderr.write(`${e.message}\n`);
  failed = true;
} finally {
  await client.close();
}
process.exit(failed ? 1 : 0);
