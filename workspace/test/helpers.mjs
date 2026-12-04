import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { sealBook, renderSource } from '../src/book.mjs';
import { createWorkspace } from '../src/workspace.mjs';
import { PreparedCache } from '../src/cache.mjs';

export const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const bin = (n) => path.join(PKG, 'bin', n);

/** Run fn with a fresh directory. Always removed afterwards, and checked. */
export async function withTmp(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'loom-workspace-test-'));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    if (existsSync(dir)) throw new Error(`temporary directory was not removed: ${dir}`);
  }
}

export const clone = (v) => structuredClone(v);

export const shipping = () => ({
  name: 'shipping-credit',
  inputs: { service: ['standard', 'priority'], arrival: ['on_time', 'late'], zone: ['local', 'remote'] },
  derived: {},
  rules: [
    { id: 'S1', source: 'A shipment earns no service credit unless a listed exception applies.', when: {}, then: { decide: 'no_credit' }, overrides: [], status: 'approved' },
    { id: 'S2', source: 'A late priority shipment earns a service credit in either zone.', when: { service: 'priority', arrival: 'late' }, then: { decide: 'service_credit' }, overrides: ['S1'], status: 'approved' },
  ],
  precedents: [
    { id: 'late-priority-remote', facts: { service: 'priority', arrival: 'late', zone: 'remote' }, expected: 'service_credit' },
    { id: 'on-time-standard-local', facts: { service: 'standard', arrival: 'on_time', zone: 'local' }, expected: 'no_credit' },
  ],
  fieldLabels: { zone: 'Delivery zone' },
});

/** Shipping plus a derived-fact chain and a boolean input. */
export const chained = () => ({
  name: 'chain',
  inputs: { arrival: ['on_time', 'late'], vip: [true, false] },
  derived: { eligible: [true, false], tier: ['gold', 'basic'] },
  rules: [
    { id: 'C0', source: 'Nobody gets a credit by default.', when: {}, then: { decide: 'none' }, overrides: [], status: 'approved' },
    { id: 'C1', source: 'A late arrival is eligible.', when: { arrival: 'late' }, then: { set: { eligible: true } }, overrides: [], status: 'approved' },
    { id: 'C2', source: 'A vip is gold tier.', when: { vip: true }, then: { set: { tier: 'gold' } }, overrides: [], status: 'approved' },
    { id: 'C3', source: 'An eligible gold customer gets a full refund.', when: { eligible: true, tier: 'gold' }, then: { decide: 'full' }, overrides: ['C0', 'C4'], status: 'approved' },
    { id: 'C4', source: 'An eligible customer gets a partial refund.', when: { eligible: true }, then: { decide: 'partial' }, overrides: ['C0'], status: 'approved' },
    { id: 'C5', source: 'Draft: everybody is refunded.', when: {}, then: { decide: 'full' }, overrides: ['C0'], status: 'draft' },
  ],
  precedents: [{ id: 'p1', facts: { arrival: 'late', vip: true }, expected: 'full' }],
});

export const md = (book) => renderSource(book);

/** Write rulebooks/ and policies/ under dir. books: {id: book}; checked by default. */
export function layout(dir, books, { format = 'checked', sources = true } = {}) {
  mkdirSync(path.join(dir, 'rulebooks'), { recursive: true });
  mkdirSync(path.join(dir, 'policies'), { recursive: true });
  for (const [id, book] of Object.entries(books)) {
    const body = format === 'checked' ? `${JSON.stringify(sealBook(book), null, 2)}\n` : format === 'raw' ? `${JSON.stringify(book, null, 2)}\n` : `${JSON.stringify({ book, source: md(book) }, null, 2)}\n`;
    writeFileSync(path.join(dir, 'rulebooks', `${id}.json`), body);
    if (sources && format !== 'book-source') writeFileSync(path.join(dir, 'policies', `${id}.md`), md(book));
  }
  return dir;
}

export const write = (file, text) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); };
export const read = (file) => readFileSync(file, 'utf8');
export const listing = (dir) => (existsSync(dir) ? readdirSync(dir, { recursive: true }).map((p) => String(p).split(path.sep).join('/')).sort() : []);

export const newWs = (cwd, extra = {}) => createWorkspace({ cwd, env: {}, cache: new PreparedCache(), catalogDir: path.join(cwd, '__no_catalog__'), ...extra });

export function node(script, args, { cwd, env, input } = {}) {
  const r = spawnSync(process.execPath, [script, ...args], { cwd, input, encoding: 'utf8', env: { ...process.env, PRECEDENT_LOOM_RULEBOOKS: '', PRECEDENT_LOOM_DRAFTS: '', ...env } });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

/** Talk to an MCP server executable: send lines, resolve with parsed responses. */
export function mcp(script, messages, { cwd, env } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [script], { cwd, env: { ...process.env, PRECEDENT_LOOM_RULEBOOKS: '', PRECEDENT_LOOM_DRAFTS: '', ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', () => resolve({ responses: out.split('\n').filter(Boolean).map((l) => JSON.parse(l)), err }));
    p.stdin.end(`${messages.map((m) => JSON.stringify(m)).join('\n')}\n`);
  });
}
export const init = [
  { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } },
  { jsonrpc: '2.0', method: 'notifications/initialized' },
];
export const callMsg = (id, name, args) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
