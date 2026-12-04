#!/usr/bin/env node
// Installed bin link (public MCP alias): runs the "mcp-power" entry, the read-only Kiro Power server with
// every legacy tool, or exits 3 when that module is not delivered. The workspace-only server keeps its
// own name, loom-workspace-mcp.
import { shim } from './lib/run.mjs';

await shim('mcp-power');
