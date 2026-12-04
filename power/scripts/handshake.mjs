#!/usr/bin/env node
// External smoke test: spawn the server, do the MCP handshake, list the tools and run the
// bundled example. Usage: node scripts/handshake.mjs [path/to/server/index.mjs]
// Exits 0 when every step succeeds, 1 otherwise.
import { McpStdioClient, DEFAULT_SERVER } from './mcp-client.mjs';

const client = new McpStdioClient({ serverPath: process.argv[2] ?? DEFAULT_SERVER });
let ok = false;
try {
  const init = await client.handshake();
  const list = await client.listTools();
  const call = await client.callTool('check_disputed_promise', {});
  const result = call.result;
  ok = !result.isError && result.structuredContent.case.status === 'reversed';
  process.stdout.write(`${JSON.stringify({
    ok,
    server: init.result.serverInfo,
    protocolVersion: init.result.protocolVersion,
    tools: list.result.tools.map((t) => t.name),
    example: result.structuredContent ?? result,
  }, null, 2)}\n`);
} catch (e) {
  process.stderr.write(`handshake failed: ${e.message}\n${client.stderr}`);
} finally {
  await client.close();
}
process.exit(ok ? 0 : 1);
