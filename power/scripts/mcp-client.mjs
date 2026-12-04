// Small stdio MCP client for tests and manual checks. No dependencies.
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// LOOM_POWER_UNDER_TEST names a packed copy of the Power (scripts/pack.mjs). The suites that use DEFAULT_SERVER then run against
// that detached copy instead of this folder (test/detached.test.mjs does it).
export const DEFAULT_SERVER = process.env.LOOM_POWER_UNDER_TEST
  ? resolve(process.env.LOOM_POWER_UNDER_TEST, 'server/index.mjs')
  : resolve(dirname(fileURLToPath(import.meta.url)), '../server/index.mjs');

export class McpStdioClient {
  #child;
  #nextId = 1;
  #pending = new Map();
  #buffer = '';
  stderr = '';
  stdoutLines = [];

  // `serverPath` may point at a copy installed anywhere. `cwd` defaults to the plugin root,
  // mirroring mcp.json's relative path.
  // `nodeArgs` are extra node flags (for example the permission model).
  constructor({ serverPath = DEFAULT_SERVER, cwd = resolve(dirname(serverPath), '..'), env, nodeArgs = [] } = {}) {
    this.#child = spawn(process.execPath, [...nodeArgs, serverPath], {
      cwd,
      env: env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.#child.stderr.on('data', (d) => { this.stderr += d; });
    this.#child.stdout.setEncoding('utf8');
    this.#child.stdout.on('data', (d) => this.#onData(d));
    this.exited = new Promise((res) => this.#child.on('close', (code, signal) => {
      for (const { reject } of this.#pending.values()) reject(new Error(`server exited (${code ?? signal}) before replying`));
      this.#pending.clear();
      res({ code, signal });
    }));
  }

  #onData(chunk) {
    this.#buffer += chunk;
    let nl;
    while ((nl = this.#buffer.indexOf('\n')) !== -1) {
      const line = this.#buffer.slice(0, nl);
      this.#buffer = this.#buffer.slice(nl + 1);
      this.stdoutLines.push(line);
      const msg = JSON.parse(line); // a non-JSON stdout line is a protocol violation and should throw
      if (msg.id !== undefined && msg.id !== null && this.#pending.has(msg.id)) {
        this.#pending.get(msg.id).resolve(msg);
        this.#pending.delete(msg.id);
      } else if (msg.id === null) {
        this.#pending.get('null')?.resolve(msg);
        this.#pending.delete('null');
      }
    }
  }

  // Send a raw line (for malformed-input tests) and wait for the id-less error reply.
  sendRawExpectingError(line, timeoutMs = 5000) {
    return new Promise((resolveReply, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out waiting for a reply')), timeoutMs);
      this.#pending.set('null', { resolve: (m) => { clearTimeout(timer); resolveReply(m); }, reject });
      this.#child.stdin.write(`${line}\n`);
    });
  }

  request(method, params, timeoutMs = 5000) {
    const id = this.#nextId++;
    return new Promise((resolveReply, reject) => {
      const timer = setTimeout(() => { this.#pending.delete(id); reject(new Error(`${method} timed out`)); }, timeoutMs);
      this.#pending.set(id, { resolve: (m) => { clearTimeout(timer); resolveReply(m); }, reject });
      this.#child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  notify(method, params) {
    this.#child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  async handshake(protocolVersion = '2025-06-18') {
    const init = await this.request('initialize', {
      protocolVersion,
      capabilities: {},
      clientInfo: { name: 'loom-test-client', version: '0.0.0' },
    });
    this.notify('notifications/initialized');
    return init;
  }

  listTools() {
    return this.request('tools/list', {});
  }

  callTool(name, args) {
    return this.request('tools/call', { name, arguments: args });
  }

  async close() {
    this.#child.stdin.end();
    const timer = setTimeout(() => this.#child.kill(), 3000);
    const result = await this.exited;
    clearTimeout(timer);
    return result;
  }
}
