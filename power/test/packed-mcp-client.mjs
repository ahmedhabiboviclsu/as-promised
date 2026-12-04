// Only the child test suites launched against a packed Power get a longer RPC deadline.
import { McpStdioClient as StdioClient } from '../scripts/mcp-client.mjs';
export { DEFAULT_SERVER } from '../scripts/mcp-client.mjs';

const detached = Boolean(process.env.LOOM_POWER_UNDER_TEST);
const packedTimeoutMs = Number(process.env.LOOM_POWER_TEST_RPC_TIMEOUT_MS ?? 15_000);
if (detached && (!Number.isInteger(packedTimeoutMs) || packedTimeoutMs < 1_000 || packedTimeoutMs > 60_000)) {
  throw new RangeError('LOOM_POWER_TEST_RPC_TIMEOUT_MS must be an integer from 1000 to 60000');
}

export class McpStdioClient extends StdioClient {
  request(method, params, timeoutMs) {
    return super.request(method, params, timeoutMs ?? (detached ? packedTimeoutMs : undefined));
  }
}
