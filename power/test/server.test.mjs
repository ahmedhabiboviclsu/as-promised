// Tests drive a real spawned server over stdio. Nothing here imports the server modules.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { McpStdioClient } from '../scripts/mcp-client.mjs';

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(pluginRoot, '..');
const inRepo = existsSync(join(repoRoot, 'src/audit.mjs')) && existsSync(join(repoRoot, 'bin/promise-audit.mjs'));

const SOURCE_S1 = 'A shipment earns no service credit unless a listed exception applies.';

let client;
before(async () => {
  client = new McpStdioClient();
  await client.handshake();
});
after(async () => {
  await client.close();
});

const call = async (name, args) => (await client.callTool(name, args)).result;
const ok = async (name, args) => {
  const r = await call(name, args);
  assert.equal(r.isError, false, JSON.stringify(r.content));
  return r.structuredContent;
};
const errorOf = async (name, args) => {
  const r = await call(name, args);
  assert.equal(r.isError, true, 'expected a tool error');
  return JSON.parse(r.content[0].text).error;
};

// A different domain from the shipping samples: refunds with a yes/no field and a derived fact.
const refundPolicy = {
  book: {
    name: 'refund',
    inputs: { delay: ['short', 'long'], flexible: [true, false] },
    derived: { eligible: [true, false] },
    rules: [
      { id: 'R0', source: 'No refund by default.', when: {}, then: { decide: 'none' }, overrides: [], status: 'approved' },
      { id: 'R1', source: 'Long delays make a ticket eligible.', when: { delay: 'long' }, then: { set: { eligible: true } }, overrides: [], status: 'approved' },
      { id: 'R2', source: 'Eligible tickets are refunded.', when: { eligible: true }, then: { decide: 'refund' }, overrides: ['R0'], status: 'approved' },
      { id: 'R3', source: 'Draft: flexible fares are refunded.', when: { flexible: true }, then: { decide: 'refund' }, overrides: ['R0'], status: 'draft' },
    ],
  },
  source: 'R0. No refund by default.\nR1. Long delays make a ticket eligible.\nR2. Eligible tickets are refunded.\n',
};
const refundPromises = [
  { id: 'a', facts: { delay: 'long', flexible: false }, expected: 'refund' },
  { id: 'b', facts: { delay: 'short', flexible: true }, expected: 'refund' }, // draft R3 has no authority
];

describe('protocol', () => {
  test('handshake reports server info and read-only tools with schemas', async () => {
    const c = new McpStdioClient();
    try {
      const init = await c.handshake();
      assert.equal(init.result.serverInfo.name, 'loom-rebuild-review');
      assert.equal(init.result.capabilities.tools.listChanged, false);
    } finally {
      await c.close();
    }
    const { result } = await client.listTools();
    const names = result.tools.map((t) => t.name);
    for (const original of ['check_promises', 'check_disputed_promise', 'check_team_edits']) assert.ok(names.includes(original), original);
    for (const t of result.tools) {
      assert.equal(t.inputSchema.type, 'object');
      assert.equal(t.inputSchema.additionalProperties, false);
      assert.equal(t.outputSchema.type, 'object');
      assert.equal(t.annotations.readOnlyHint, true);
      assert.equal(t.annotations.destructiveHint, false);
      assert.equal(t.annotations.openWorldHint, false);
    }
  });

  test('stdout carries only JSON-RPC lines', () => {
    assert.ok(client.stdoutLines.length > 0);
    for (const line of client.stdoutLines) assert.equal(JSON.parse(line).jsonrpc, '2.0');
  });

  test('unsupported protocol version falls back to the server latest', async () => {
    const c = new McpStdioClient();
    try {
      const r = await c.request('initialize', { protocolVersion: '1999-01-01', capabilities: {}, clientInfo: { name: 'x', version: '1' } });
      assert.equal(r.result.protocolVersion, '2025-06-18');
    } finally {
      await c.close();
    }
  });

  test('requests before initialize are refused, ping works', async () => {
    const c = new McpStdioClient();
    try {
      assert.equal((await c.listTools()).error.code, -32002);
      assert.deepEqual((await c.request('ping')).result, {});
    } finally {
      await c.close();
    }
  });

  test('malformed, batched and unknown requests get JSON-RPC errors and the server keeps running', async () => {
    assert.equal((await client.sendRawExpectingError('{not json')).error.code, -32700);
    assert.equal((await client.sendRawExpectingError('[{"jsonrpc":"2.0","id":1,"method":"ping"}]')).error.code, -32600);
    assert.equal((await client.request('resources/list', {})).error.code, -32601);
    assert.equal((await client.request('tools/call', { arguments: {} })).error.code, -32602);
    assert.equal((await client.request('tools/call', { name: 'nope', arguments: {} })).error.code, -32602);
    assert.deepEqual((await client.request('ping')).result, {});
  });

  test('a request over the size bound is rejected and the next one is served', async () => {
    const c = new McpStdioClient();
    try {
      await c.handshake();
      const huge = JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'ping', params: { pad: 'x'.repeat(16_100_000) } });
      const reply = await c.sendRawExpectingError(huge, 20000);
      assert.equal(reply.error.code, -32600);
      assert.match(reply.error.message, /byte limit/);
      assert.deepEqual((await c.request('ping')).result, {});
    } finally {
      await c.close();
    }
  });
});

describe('bundled example', () => {
  test('disputed promise returns original facts, expected/actual and exact winning source', async () => {
    const r = await ok('check_disputed_promise', {});
    assert.equal(r.documents, 'bundled-sample');
    assert.equal(r.status, 'reversed');
    assert.deepEqual(r.case.facts, { service: 'standard', arrival: 'late', zone: 'remote' });
    assert.equal(r.case.expected, 'service_credit');
    assert.equal(r.case.actual, 'no_credit');
    assert.deepEqual(r.winningSource, [{ id: 'S1', source: SOURCE_S1 }]);
    assert.equal(r.verification.allCitationsVerified, true);
    assert.equal(r.verification.factsMatchOriginalPromise, true);
  });

  test('promise selected by id, and by facts regardless of key order or id', async () => {
    const byId = await ok('check_disputed_promise', { caseId: 'repair' });
    assert.equal(byId.status, 'upheld');
    assert.deepEqual(byId.winningSource.map((s) => s.id), ['RegionalCredit']);
    const byFacts = await ok('check_disputed_promise', { facts: { zone: 'remote', arrival: 'late', service: 'standard' } });
    assert.equal(byFacts.case.id, 'scope-1');
  });

  test('check_promises summarises all four sample promises', async () => {
    const r = await ok('check_promises', {});
    assert.deepEqual(r.summary, { total: 4, upheld: 3, reversed: 1, conflict: 0, undecided: 0, missingInput: 0 });
  });

  test('matches the repository CLI row for row', { skip: !inRepo && 'CLI not present in an installed copy' }, async () => {
    const cli = JSON.parse(
      execFileSync(process.execPath, [join(repoRoot, 'bin/promise-audit.mjs'), join(repoRoot, 'samples/previous.review.json'), join(repoRoot, 'samples/later.policy.json')], { encoding: 'utf8' }),
    );
    const r = await ok('check_promises', {});
    assert.deepEqual(r.cases, cli.cases);
  });
});

describe('structured input for any policy', () => {
  test('a different policy and promise list needs no code', async () => {
    const r = await ok('check_promises', { later: refundPolicy, promises: refundPromises });
    assert.equal(r.documents, 'supplied');
    assert.deepEqual(r.summary, { total: 2, upheld: 1, reversed: 1, conflict: 0, undecided: 0, missingInput: 0 });
    const b = r.cases.find((c) => c.id === 'b');
    assert.equal(b.status, 'reversed'); // the draft rule R3 cannot decide
    assert.deepEqual(b.deciding, [{ id: 'R0', source: 'No refund by default.' }]);
  });

  test('single supplied promise, JSON-string policy, bare book', async () => {
    const r = await ok('check_disputed_promise', {
      later: JSON.stringify(refundPolicy.book),
      promise: { facts: { delay: 'long', flexible: false }, expected: 'refund' },
    });
    assert.equal(r.status, 'upheld');
    assert.equal(r.case.actual, 'refund');
    assert.deepEqual(r.winningSource, [{ id: 'R2', source: 'Eligible tickets are refunded.' }]);
    assert.equal(r.verification.citations[0].foundInPolicyText, null); // bare book carries no policy text
  });

  test('previous review plus caseId on supplied documents', async () => {
    const previous = { candidate: { book: { precedents: refundPromises } } };
    const r = await ok('check_disputed_promise', { later: refundPolicy, previous, caseId: 'b' });
    assert.equal(r.status, 'reversed');
    assert.equal(r.verification.citations[0].foundInPolicyText, true);
  });

  test('a missing input is reported, not guessed', async () => {
    const r = await ok('check_disputed_promise', { later: refundPolicy, promise: { facts: { delay: 'long' }, expected: 'refund' } });
    assert.equal(r.status, 'missing-input');
    assert.deepEqual(r.case.missing, ['flexible']);
  });
});

describe('errors and bounds', () => {
  test('stable codes for bad input', async () => {
    assert.equal((await errorOf('check_promises', { bogus: 1 })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('check_promises', { later: refundPolicy })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('check_promises', { previous: {}, promises: [] })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('check_disputed_promise', { later: refundPolicy, promises: refundPromises })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('check_disputed_promise', { caseId: 'a', facts: {} })).code, 'INVALID_INPUT');
    assert.equal((await errorOf('check_disputed_promise', { later: refundPolicy, promise: { facts: { delay: { x: 1 } }, expected: 'a' } })).code, 'INVALID_INPUT');
  });

  test('invalid documents name the problem', async () => {
    const bad = await errorOf('check_promises', { later: '{oops', promises: refundPromises });
    assert.equal(bad.code, 'INVALID_DOCUMENT');
    const cyc = structuredClone(refundPolicy);
    cyc.book.rules[0].overrides = ['R2'];
    const e = await errorOf('check_promises', { later: cyc, promises: refundPromises });
    assert.equal(e.code, 'INVALID_DOCUMENT');
    assert.match(e.message, /override cycle/);
  });

  test('unknown case and ambiguous case', async () => {
    const e = await errorOf('check_disputed_promise', { caseId: 'nope' });
    assert.equal(e.code, 'CASE_NOT_FOUND');
    assert.ok(e.details.availableIds.includes('scope-1'));
    const dup = [
      { id: 'x', facts: { delay: 'long', flexible: false }, expected: 'refund' },
      { id: 'y', facts: { flexible: false, delay: 'long' }, expected: 'none' },
    ];
    const a = await errorOf('check_disputed_promise', { later: refundPolicy, promises: dup, facts: { delay: 'long', flexible: false } });
    assert.equal(a.code, 'AMBIGUOUS_CASE');
    assert.deepEqual(a.details.matchingIds.sort(), ['x', 'y']);
  });

  test('size limits', async () => {
    const many = structuredClone(refundPolicy);
    for (let i = 0; i < 500; i++) many.book.rules.push({ id: `X${i}`, source: 's', when: {}, then: { decide: 'none' }, status: 'draft' });
    assert.equal((await errorOf('check_promises', { later: many, promises: refundPromises })).code, 'LIMIT_EXCEEDED');
    const promises = Array.from({ length: 1001 }, (_, i) => ({ id: `p${i}`, facts: { delay: 'long', flexible: false }, expected: 'refund' }));
    assert.equal((await errorOf('check_promises', { later: refundPolicy, promises })).code, 'LIMIT_EXCEEDED');
    assert.equal((await errorOf('check_promises', { later: ' '.repeat(500_001), promises: refundPromises })).code, 'LIMIT_EXCEEDED');
  });
});

describe('team workflow guard', () => {
  test('default demonstration: one allowed edit, one protected setting', async () => {
    const r = await ok('check_team_edits', {});
    assert.equal(r.guard, 'bundled-fictional');
    assert.equal(r.readOnly, true);
    assert.deepEqual(r.results.map((x) => [x.setting, x.decision, x.applied]), [
      ['team.standupTime', 'allowed', false],
      ['policy.promises.expected', 'blocked', false],
    ]);
  });

  test('default deny for unlisted settings and unpermitted values; custom guard', async () => {
    const r = await ok('check_team_edits', {
      edits: [
        { setting: 'team.standupTime', value: '03:00' },
        { setting: 'team.lunch', value: true },
      ],
    });
    assert.deepEqual(r.results.map((x) => x.code), ['value-not-permitted', 'unlisted-setting']);
    const c = await ok('check_team_edits', {
      guard: { team: 'T', rules: [{ setting: 'a', effect: 'allow' }, { setting: 'b', effect: 'protect' }] },
      edits: [{ setting: 'a', value: 1 }, { setting: 'b', value: 1 }],
    });
    assert.deepEqual(c.results.map((x) => x.decision), ['allowed', 'blocked']);
    assert.equal((await errorOf('check_team_edits', { guard: { rules: [{ setting: 'a', effect: 'maybe' }] } })).code, 'INVALID_INPUT');
  });
});

describe('portability', () => {
  test('bundled files match the repository sources', { skip: !inRepo && 'not in the source repository' }, () => {
    execFileSync(process.execPath, [join(pluginRoot, 'scripts/build.mjs'), '--check'], { encoding: 'utf8' });
  });

  test('server imports nothing outside its own plugin directory', () => {
    const dir = join(pluginRoot, 'server');
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.mjs'))) {
      for (const m of readFileSync(join(dir, f), 'utf8').matchAll(/from\s+'([^']+)'/g)) {
        assert.ok(m[1].startsWith('node:') || (m[1].startsWith('./') && !m[1].includes('..')), `${f} imports ${m[1]}`);
      }
    }
  });

  test('an installed copy in another directory runs from an unrelated cwd, read-only', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'loom-install-'));
    try {
      const copy = join(tmp, 'a different place');
      cpSync(pluginRoot, copy, { recursive: true });
      const listing = () => readdirSync(copy, { recursive: true }).sort().join('\n');
      const before = listing();
      const c = new McpStdioClient({ serverPath: join(copy, 'server/index.mjs'), cwd: tmp });
      try {
        await c.handshake();
        const r = (await c.callTool('check_disputed_promise', {})).result;
        assert.equal(r.structuredContent.case.actual, 'no_credit');
        assert.equal(r.structuredContent.winningSource[0].source, SOURCE_S1);
      } finally {
        await c.close();
      }
      assert.equal(listing(), before);
      const self = JSON.parse(execFileSync(process.execPath, [join(copy, 'server/index.mjs'), '--self-check'], { encoding: 'utf8' }));
      assert.equal(self.ok, true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('plugin manifest and mcp config are well formed', () => {
    const plugin = JSON.parse(readFileSync(join(pluginRoot, 'plugin.json'), 'utf8'));
    assert.equal(plugin.name, 'loom-rebuild-review');
    assert.match(plugin.version, /^\d+\.\d+\.\d+$/);
    assert.ok(plugin.keywords.length > 0);
    const mcp = JSON.parse(readFileSync(join(pluginRoot, 'mcp.json'), 'utf8'));
    const server = mcp.mcpServers.loom;
    assert.equal(server.type, 'stdio');
    assert.equal(server.command, 'node');
    for (const arg of server.args) {
      assert.ok(!/^([a-z]:|[\\/])/i.test(arg) && !arg.includes('..'), `absolute or escaping path: ${arg}`);
      assert.ok(existsSync(join(pluginRoot, arg)));
    }
    assert.ok(existsSync(join(pluginRoot, 'skills/check-promise/SKILL.md')));
    for (const skill of ['check-promise', 'draft-rules', 'review-amendment', 'setup']) {
      const text = readFileSync(join(pluginRoot, 'skills', skill, 'SKILL.md'), 'utf8');
      assert.match(text, new RegExp(`^---\\nname: ${skill}\\ndescription: .+\\n---\\n`), `${skill} front matter`);
    }
  });
});
