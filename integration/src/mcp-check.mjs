// Deterministic check of read-only MCP operations over stdio.
// Starts the As Promised Power server as a child process, runs the recipe steps twice
// each, and proves that the answers match their expectations, repeat exactly,
// and leave the project folder unchanged. Local only: no network, no model.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const SKIP = new Set(['.git', 'node_modules']);

/** One line per file: relative path, size and modified time. Used to prove nothing was written. */
export function snapshot(dir) {
  const lines = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue;
      const p = path.join(d, e.name);
      const rel = path.relative(dir, p).split(path.sep).join('/');
      if (e.isDirectory()) { lines.push(`${rel}/`); walk(p); } else if (e.isFile()) { const s = statSync(p); lines.push(`${rel} ${s.size} ${s.mtimeMs}`); }
    }
  };
  walk(dir);
  return createHash('sha256').update(lines.sort().join('\n')).digest('hex');
}

/** Value at a dotted path such as "results.1.code". Undefined when absent. */
export function getPath(value, dotted) {
  let cur = value;
  for (const key of dotted.split('.')) {
    if (cur === null || typeof cur !== 'object' || !(key in cur)) return undefined;
    cur = cur[key];
  }
  return cur;
}

/** Read and validate recipe files from a directory. Returns {recipes, problems}. */
export function loadRecipes(dir) {
  const recipes = []; const problems = [];
  if (!existsSync(dir)) return { recipes, problems: [`recipe folder not found: ${dir}`] };
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
    try {
      const r = JSON.parse(readFileSync(path.join(dir, name), 'utf8'));
      const ok = r && r.schema === 'loom.recipe/1' && typeof r.id === 'string' && Array.isArray(r.steps) && r.steps.length > 0
        && r.steps.every((s) => s && typeof s.tool === 'string' && s.arguments && typeof s.arguments === 'object' && Array.isArray(s.expect)
          && s.expect.every((x) => typeof x.path === 'string' && 'equals' in x));
      if (!ok) problems.push(`${name}: not a loom.recipe/1 document with tool, arguments and expect for every step`);
      else recipes.push(r);
    } catch (e) { problems.push(`${name}: ${e.message}`); }
  }
  return { recipes, problems };
}

const SAFE_ENV = ['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'LANG'];

class Client {
  #child; #next = 1; #pending = new Map(); #buf = '';
  stderr = '';
  constructor(serverPath, cwd) {
    const env = Object.fromEntries(SAFE_ENV.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));
    this.#child = spawn(process.execPath, [serverPath], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.#child.stderr.on('data', (d) => { this.stderr += d; });
    this.#child.stdout.setEncoding('utf8');
    this.#child.stdout.on('data', (d) => {
      this.#buf += d;
      let nl;
      while ((nl = this.#buf.indexOf('\n')) !== -1) {
        const line = this.#buf.slice(0, nl); this.#buf = this.#buf.slice(nl + 1);
        if (line.trim() === '') continue;
        let msg;
        try { msg = JSON.parse(line); } catch { this.#failAll(new Error('server wrote a non-JSON line to stdout')); return; }
        const p = this.#pending.get(msg.id);
        if (p) { this.#pending.delete(msg.id); p.resolve(msg); }
      }
    });
    this.closed = new Promise((res) => this.#child.on('close', (code) => { this.#failAll(new Error(`server exited (${code}) before replying`)); res(code); }));
    this.#child.on('error', (e) => this.#failAll(e));
  }
  #failAll(err) { for (const p of this.#pending.values()) p.reject(err); this.#pending.clear(); }
  request(method, params, ms = 15000) {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.#pending.delete(id); reject(new Error(`${method} timed out after ${ms} ms`)); }, ms);
      this.#pending.set(id, { resolve: (m) => { clearTimeout(t); resolve(m); }, reject: (e) => { clearTimeout(t); reject(e); } });
      this.#child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }
  notify(method, params) { this.#child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`); }
  async close() {
    this.#child.stdin.end();
    const t = setTimeout(() => this.#child.kill(), 3000);
    await this.closed; clearTimeout(t);
  }
}

const check = (id, status, code, message, details) => ({ id, status, code, message, ...(details ? { details } : {}) });

/**
 * @param {{serverPath:string, cwd:string, recipes:object[], readOnlyTools?:string[]}} o
 * @returns {Promise<{checks:object[], cannotRun:boolean}>}
 */
export async function checkMcp({ serverPath, cwd, recipes, readOnlyTools = null }) {
  const checks = [];
  if (!existsSync(serverPath)) {
    return { checks: [check('mcp-server', 'fail', 'server-not-found', `Power server not found at ${serverPath}. Pass --power-dir.`)], cannotRun: true };
  }
  const self = spawnSync(process.execPath, [serverPath, '--self-check'], { cwd, encoding: 'utf8', timeout: 20000 });
  if (self.status === 0) checks.push(check('mcp-self-check', 'pass', 'bundle-current', 'The Power bundle matches its own manifest.'));
  else {
    let problems = [];
    try { problems = JSON.parse(self.stdout).problems; } catch { problems = [String(self.stderr || self.error || 'no output').slice(0, 300)]; }
    checks.push(check('mcp-self-check', 'fail', 'bundle-drift', `The Power bundle differs from its manifest: ${problems.slice(0, 3).join('; ')}`, { problems }));
  }
  const before = snapshot(cwd);
  const client = new Client(serverPath, cwd);
  try {
    let init;
    try {
      init = await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'loom-verify', version: '0' } });
      client.notify('notifications/initialized');
    } catch (e) {
      return { checks: [...checks, check('mcp-start', 'fail', 'server-did-not-start', `${e.message}. ${client.stderr.slice(0, 200)}`)], cannotRun: true };
    }
    checks.push(check('mcp-start', 'pass', 'initialized', `${init.result.serverInfo.name} ${init.result.serverInfo.version}, protocol ${init.result.protocolVersion}.`));

    const list = (await client.request('tools/list', {})).result.tools;
    const names = new Set(list.map((t) => t.name));
    const notRead = list.filter((t) => !(t.annotations?.readOnlyHint === true && t.annotations?.destructiveHint !== true));
    checks.push(notRead.length === 0
      ? check('mcp-tools-read-only', 'pass', 'all-read-only', `All ${list.length} tools declare readOnlyHint and no destructiveHint.`)
      : check('mcp-tools-read-only', 'fail', 'tool-not-read-only', `Not declared read-only: ${notRead.map((t) => t.name).join(', ')}.`));
    if (readOnlyTools) {
      const unlisted = list.filter((t) => !readOnlyTools.some((e) => (e.endsWith('/') ? t.name.startsWith(e) : e === t.name))).map((t) => t.name);
      if (unlisted.length) checks.push(check('mcp-guard-listing', 'warn', 'tool-not-in-guard-config', `The guard config does not list these read-only tools: ${unlisted.join(', ')}. This only matters if the hook matcher is widened beyond write tools.`));
    }

    for (const r of recipes) {
      for (const [i, step] of r.steps.entries()) {
        const id = `mcp-recipe:${r.id}#${i + 1}`;
        if (!names.has(step.tool)) { checks.push(check(id, 'fail', 'unknown-tool', `${step.tool} is not offered by the server.`)); continue; }
        const run = async () => (await client.request('tools/call', { name: step.tool, arguments: step.arguments })).result;
        let a; let b;
        try { a = await run(); b = await run(); } catch (e) { checks.push(check(id, 'fail', 'call-failed', e.message)); continue; }
        if (a.isError) { checks.push(check(id, 'fail', 'tool-error', `${step.tool} returned an error: ${String(a.content?.[0]?.text).slice(0, 200)}`)); continue; }
        const wrong = step.expect.filter((x) => JSON.stringify(getPath(a.structuredContent, x.path)) !== JSON.stringify(x.equals))
          .map((x) => `${x.path}: expected ${JSON.stringify(x.equals)}, got ${JSON.stringify(getPath(a.structuredContent, x.path))}`);
        if (wrong.length) { checks.push(check(id, 'fail', 'unexpected-result', wrong.join('; '), { wrong })); continue; }
        if (JSON.stringify(a) !== JSON.stringify(b)) { checks.push(check(id, 'fail', 'not-deterministic', `${step.tool} gave different answers for the same input.`)); continue; }
        checks.push(check(id, 'pass', 'as-expected', `${step.tool}: ${step.expect.length} expectation(s) hold; a repeat call is identical.`));
      }
    }
  } finally {
    await client.close();
  }
  checks.push(snapshot(cwd) === before
    ? check('mcp-no-writes', 'pass', 'project-unchanged', 'The project folder is unchanged after the calls.')
    : check('mcp-no-writes', 'fail', 'project-changed', 'Files in the project folder changed while read-only tools ran.'));
  return { checks, cannotRun: false };
}
