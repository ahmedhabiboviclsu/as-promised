// The hook and agent commands the Power ships must resolve when Kiro launches them from an unrelated project folder.
//
// Two supported ways (scripts/kiro-config.mjs): the launcher form of the files in hooks/, agents/ and this repository's
// .kiro/, which searches for the Power, and the absolute form that scripts/install-kiro.mjs writes into a project. Both are
// run here as Kiro would run them: the hook command through a shell with the event on stdin, the agent's server command as a
// spawned process, always from a project folder that is not the Power and does not hold a `power` folder.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { agentDocument, hookCommand, hookDocuments, serialize } from '../scripts/kiro-config.mjs';
import { SHOP, cleanEnv, json, makeWorld, repoRoot, shopMarkdown, writeBook } from './standalone-fixtures.mjs';

let world;
before(() => {
  world = makeWorld();
  writeBook(world.project, SHOP);
});
after(() => world.cleanup());

const read = (...p) => JSON.parse(readFileSync(join(...p), 'utf8'));
const CHECK = 'check-on-rule-save.json';
const REDRAFT = 'redraft-on-source-change.json';

/** Run a hook command as Kiro does: through a shell, in `cwd`, with the event as JSON on stdin. */
function runHook(command, event, { cwd = world.project, env = {} } = {}) {
  const r = spawnSync(command, { shell: true, cwd, input: json(event), encoding: 'utf8', env: cleanEnv(env), windowsHide: true, timeout: 60_000 });
  return { status: r.status, out: `${r.stdout}${r.stderr}`.trim() };
}

describe('the shipped files are what scripts/kiro-config.mjs generates', () => {
  test('hooks/, agents/ and this repository\'s .kiro/ hold the same generated documents', () => {
    for (const [name, doc] of Object.entries(hookDocuments())) {
      for (const dir of [join(repoRoot, 'power', 'hooks'), join(repoRoot, '.kiro', 'hooks')]) assert.equal(readFileSync(join(dir, name), 'utf8'), serialize(doc), `${dir}/${name}`);
    }
    for (const dir of [join(repoRoot, 'power', 'agents'), join(repoRoot, '.kiro', 'agents')]) assert.equal(readFileSync(join(dir, 'loom-drafter.json'), 'utf8'), serialize(agentDocument()), dir);
  });

  test('the repository settings launch the read server from the checkout and auto-approve only decide and explain', () => {
    const server = read(repoRoot, '.kiro', 'settings', 'mcp.json').mcpServers['as-promised'];
    assert.deepEqual(server, { command: 'node', args: ['power/server/index.mjs'], autoApprove: ['decide', 'explain'] });
    const r = spawnSync(process.execPath, [...server.args, '--self-check'], { cwd: repoRoot, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  });

  test('none of the four commands is a bare relative power path, and each names a script the packed Power contains', () => {
    const commands = [
      read(repoRoot, '.kiro', 'hooks', CHECK).hooks[0].action.command,
      read(repoRoot, '.kiro', 'hooks', REDRAFT).hooks[0].action.command,
      ...Object.values(read(repoRoot, '.kiro', 'agents', 'loom-drafter.json').mcpServers).map((s) => `${s.command} ${s.args.join(' ')}`),
    ];
    assert.equal(commands.length, 4);
    for (const c of commands) {
      assert.doesNotMatch(c, /(^|\s)power[\\/]/, `a path relative to a folder that may not exist: ${c.slice(0, 60)}`);
      const script = c.match(/(scripts\/[\w-]+\.mjs|server\/[\w-]+\.mjs)\s*$/)?.[1];
      assert.ok(script && existsSync(join(world.power, ...script.split('/'))), `${script} is in the packed Power`);
    }
  });

  test('the Power declares what it ships and its manifested command is a path inside the Power', () => {
    const mcp = read(world.power, 'mcp.json');
    assert.deepEqual(mcp.mcpServers.loom.args, ['server/index.mjs']);
    assert.ok(existsSync(join(world.power, 'server', 'index.mjs')));
    for (const f of ['hooks/check-on-rule-save.json', 'hooks/redraft-on-source-change.json', 'agents/loom-drafter.json', 'scripts/install-kiro.mjs', 'scripts/kiro-config.mjs']) assert.ok(existsSync(join(world.power, f)), f);
  });
});

describe('the launcher form finds the Power', () => {
  const check = hookCommand('scripts/check-on-save.mjs');
  const event = { tool_input: { path: 'rulebooks/shop.json' } };

  test('through $LOOM_POWER_DIR, from an unrelated project folder', () => {
    const r = runHook(check, event, { env: { LOOM_POWER_DIR: world.power } });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /check: rulebooks\/shop\.json/);
    assert.match(r.out, /0 error/);
  });

  test('through <project>/node_modules/as-promised/power, and from a folder inside the project', () => {
    const installed = join(world.tmp, 'with-node-modules');
    mkdirSync(join(installed, 'node_modules', 'as-promised'), { recursive: true });
    cpSync(world.power, join(installed, 'node_modules', 'as-promised', 'power'), { recursive: true });
    writeBook(installed, SHOP);
    mkdirSync(join(installed, 'src', 'deep'), { recursive: true });
    for (const cwd of [installed, join(installed, 'src', 'deep')]) {
      const r = runHook(check, { tool_input: { path: join(installed, 'rulebooks', 'shop.json') } }, { cwd });
      assert.equal(r.status, 0, `${cwd}: ${r.out}`);
    }
  });

  test('through a `power` folder of the project (the layout of this repository)', () => {
    const own = join(world.tmp, 'own-power');
    mkdirSync(own, { recursive: true });
    cpSync(world.power, join(own, 'power'), { recursive: true });
    writeBook(own, SHOP);
    assert.equal(runHook(check, event, { cwd: own }).status, 0);
  });

  test('a folder named power that is not this Power is not used; with no Power anywhere the command says so and exits 1', () => {
    const lonely = join(world.tmp, 'lonely');
    mkdirSync(join(lonely, 'power', 'scripts'), { recursive: true });
    writeFileSync(join(lonely, 'power', 'plugin.json'), json({ name: 'something-else' }));
    writeFileSync(join(lonely, 'power', 'scripts', 'check-on-save.mjs'), 'process.exit(0);\n');
    const r = runHook(check, event, { cwd: lonely });
    assert.equal(r.status, 1);
    assert.match(r.out, /loom-rebuild-review Power was not found/);
    assert.match(r.out, /LOOM_POWER_DIR/);
  });
});

describe('the save hook, run from an unrelated project folder', () => {
  const env = () => ({ LOOM_POWER_DIR: world.power });
  const command = hookCommand('scripts/check-on-save.mjs');
  const md = () => join(world.project, 'policies', 'shop.md');

  test('the path of the saved file is read from tool_input.path, tool_input.file_path and path (and file_path), absolute or relative', () => {
    const shapes = [
      { tool_input: { path: 'rulebooks/shop.json' } },
      { tool_input: { file_path: 'rulebooks/shop.json' } },
      { path: 'rulebooks/shop.json' },
      { file_path: 'policies/shop.md' },
      { tool_input: { path: join(world.project, 'policies', 'shop.md') }, cwd: world.project, hook_event_name: 'PostFileSave' },
    ];
    for (const e of shapes) {
      const r = runHook(command, e, { env: env() });
      assert.equal(r.status, 0, `${json(e)}: ${r.out}`);
      assert.match(r.out, /^check: rulebooks\/shop\.json \(workspace\)/);
    }
    assert.equal(runHook(command, { tool_input: { unrelated: 'x' } }, { env: env() }).status, 1, 'an event without a path is an error, not a pass');
  });

  test('allow, deny, restore: a changed approved sentence is refused with the rule, and the restored file passes again', () => {
    const original = readFileSync(md(), 'utf8');
    try {
      const drifted = original.replace('Members ship free.', 'Members ship fees.');
      assert.equal(drifted.length, original.length, 'a same-length edit');
      writeFileSync(md(), drifted);
      for (const e of [{ tool_input: { path: 'policies/shop.md' } }, { tool_input: { file_path: 'rulebooks/shop.json' } }]) {
        const r = runHook(command, e, { env: env() });
        assert.equal(r.status, 1, r.out);
        assert.match(r.out, /source-drift/);
        assert.match(r.out, /S2/);
      }
      writeFileSync(md(), original);
      const back = runHook(command, { tool_input: { path: 'policies/shop.md' } }, { env: env() });
      assert.equal(back.status, 0, back.out);
    } finally {
      writeFileSync(md(), original);
    }
  });

  test('a reversed promise is refused with the case, and the owner\'s expected value is never changed', () => {
    const file = join(world.project, 'rulebooks', 'shop.json');
    const original = readFileSync(file, 'utf8');
    try {
      const reversed = structuredClone(SHOP);
      reversed.rules.find((r) => r.id === 'S2').then = { decide: 'standard' };
      writeBook(world.project, reversed, { form: 'book' });
      writeFileSync(md(), shopMarkdown(reversed));
      const r = runHook(command, { tool_input: { path: 'rulebooks/shop.json' } }, { env: env() });
      assert.equal(r.status, 1, r.out);
      assert.match(r.out, /member/);
      assert.match(r.out, /reversed|free/);
      assert.equal(JSON.parse(readFileSync(file, 'utf8')).book.precedents[0].expected, 'free', 'the hook reads; the promise is as the owner wrote it');
    } finally {
      writeBook(world.project, SHOP);
    }
  });

  test('files that are not rule books, or lie outside the project, are named as ignored and exit 0', () => {
    for (const [path, why] of [['notes.txt', /not a rule book/], [join(world.tmp, 'elsewhere.md'), /outside the workspace/], ['src/app.mjs', /not a rule book/]]) {
      const r = runHook(command, { tool_input: { path } }, { env: env() });
      assert.equal(r.status, 0, r.out);
      assert.match(r.out, /ignored/);
      assert.match(r.out, why);
    }
  });

  test('the redraft hook writes one draft into the drafts directory and nothing else, and approves nothing', () => {
    const before = new Map(['rulebooks/shop.json', 'policies/shop.md'].map((p) => [p, readFileSync(join(world.project, p), 'utf8')]));
    const r = runHook(hookCommand('scripts/redraft.mjs'), { tool_input: { path: 'policies/shop.md' } }, { env: env() });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /nothing is approved/);
    assert.ok(existsSync(join(world.project, '.runtime', 'drafts', 'shop.draft.json')));
    assert.deepEqual(readdirSync(join(world.project, '.runtime', 'drafts')), ['shop.draft.json']);
    for (const [p, text] of before) assert.equal(readFileSync(join(world.project, p), 'utf8'), text, `${p} is untouched`);
    const draft = JSON.parse(readFileSync(join(world.project, '.runtime', 'drafts', 'shop.draft.json'), 'utf8'));
    assert.ok(draft.book.rules.every((x) => x.status === 'approved' || x.status === 'draft'));
    assert.ok(!JSON.stringify(draft).includes('approvedBy": "'), 'no approver is recorded');
  });
});

describe('scripts/install-kiro.mjs writes absolute commands into a project', () => {
  let target;
  const installer = () => join(world.power, 'scripts', 'install-kiro.mjs');
  const run = (...args) => spawnSync(process.execPath, [installer(), ...args], { cwd: world.tmp, encoding: 'utf8', env: cleanEnv() });

  before(() => {
    target = join(world.tmp, 'installed-project');
    mkdirSync(target, { recursive: true });
    writeBook(target, SHOP);
  });

  test('the default is a plan that writes nothing; --apply writes the three files; again it changes nothing', () => {
    const plan = run('--target', target);
    assert.equal(plan.status, 0, plan.stderr);
    assert.match(plan.stdout, /plan only/);
    assert.equal(existsSync(join(target, '.kiro')), false, 'a plan writes nothing');
    const applied = run('--target', target, '--apply');
    assert.equal(applied.status, 0, applied.stderr);
    for (const f of ['hooks/loom-check-on-rule-save.json', 'hooks/loom-redraft-on-source-change.json', 'agents/loom-drafter.json']) assert.ok(existsSync(join(target, '.kiro', f)), f);
    const again = run('--target', target, '--apply');
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, /unchanged: \.kiro\/agents\/loom-drafter\.json/);
  });

  test('an existing file with other content is a conflict: nothing is written, nothing is overwritten', () => {
    const other = join(world.tmp, 'conflict-project');
    mkdirSync(join(other, '.kiro', 'agents'), { recursive: true });
    writeFileSync(join(other, '.kiro', 'agents', 'loom-drafter.json'), '{"mine":true}\n');
    const r = run('--target', other, '--apply');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /nothing was written/);
    assert.equal(readFileSync(join(other, '.kiro', 'agents', 'loom-drafter.json'), 'utf8'), '{"mine":true}\n');
    assert.equal(existsSync(join(other, '.kiro', 'hooks')), false);
    assert.equal(run('--target', join(world.tmp, 'missing')).status, 2);
    assert.equal(run().status, 2);
  });

  test('the installed hook commands resolve from the project with no environment and no search', () => {
    const hook = read(target, '.kiro', 'hooks', 'loom-check-on-rule-save.json').hooks[0];
    assert.match(hook.action.command, /^node "[^"]*loom-rebuild-review\/scripts\/check-on-save\.mjs"$/);
    assert.equal(hook.enabled, true);
    const r = runHook(hook.action.command, { tool_input: { path: 'rulebooks/shop.json' } }, { cwd: target });
    assert.equal(r.status, 0, r.out);
    const redraft = read(target, '.kiro', 'hooks', 'loom-redraft-on-source-change.json').hooks[0];
    assert.equal(redraft.enabled, false, 'the redraft hook stays off until the owner turns it on');
    assert.equal(runHook(redraft.action.command, { tool_input: { path: 'policies/shop.md' } }, { cwd: target }).status, 0);
  });

  test('both modes: the agent\'s two server commands start from the project folder and answer tools/list', async () => {
    for (const [label, file, env] of [
      ['installed (absolute)', join(target, '.kiro', 'agents', 'loom-drafter.json'), {}],
      ['launcher', join(world.power, 'agents', 'loom-drafter.json'), { LOOM_POWER_DIR: world.power }],
    ]) {
      const agent = JSON.parse(readFileSync(file, 'utf8'));
      const names = {};
      for (const [id, s] of Object.entries(agent.mcpServers)) {
        const tools = await listTools(s.command, s.args, target, env);
        names[id] = tools.map((t) => t.name);
      }
      assert.equal(names.loom.length, 18, label);
      assert.ok(names.loom.includes('decide') && !names.loom.some((n) => /save|write/.test(n)), `${label}: the read-only server has no write tool`);
      assert.deepEqual(names['loom-draft'].sort(), ['draft_rules', 'list_drafts', 'save_draft', 'verify_draft'], label);
    }
  });

  test('the drafter agent: normal read-only agent, narrow permissions, the save asks, and its description covers both draft locations', () => {
    const agent = read(world.power, 'agents', 'loom-drafter.json');
    assert.deepEqual(agent.excludedTools, ['write', 'shell', 'web', 'subagent']);
    assert.equal(agent.includeMcpJson, false);
    assert.equal(agent.includePowers, false);
    const rules = agent.permissions.rules;
    assert.ok(rules.some((r) => r.capability === 'fs_write' && r.match[0] === '**' && r.effect === 'deny'));
    assert.ok(rules.some((r) => r.capability === 'shell' && r.effect === 'deny'));
    assert.deepEqual(rules.find((r) => r.effect === 'ask'), { capability: 'mcp', match: ['loom-draft/save_draft'], effect: 'ask' });
    assert.ok(!rules.some((r) => r.effect === 'allow' && /save_draft/.test(json(r.match))), 'save_draft is never allowed without asking');
    assert.match(agent.description, /\.runtime\/drafts\/<name>\.draft\.json/);
    assert.match(agent.description, /rulebooks\/drafts\/<name>\.json/);
    assert.match(agent.description, /legacy \{name, json\} form/);
    assert.match(agent.description, /never writes a book, a policy or a catalog file/);
    const installed = read(target, '.kiro', 'agents', 'loom-drafter.json');
    assert.deepEqual({ ...installed, mcpServers: null, resources: null }, { ...agent, mcpServers: null, resources: null }, 'the installed agent differs only in how it finds the Power');
  });

  test('draft construct, save, verify, save again: only the drafts directory is written and the published bytes are protected', async () => {
    const agent = read(target, '.kiro', 'agents', 'loom-drafter.json');
    const s = agent.mcpServers['loom-draft'];
    const before = new Map(['rulebooks/shop.json', 'policies/shop.md'].map((p) => [p, readFileSync(join(target, p), 'utf8')]));
    const edited = shopMarkdown().replace('Orders ship standard.', 'Orders ship by ground.');
    const calls = await callTools(s.command, s.args, target, {}, [
      ['draft_rules', { sourceText: edited, base: 'shop' }],
      ['save_draft', { sourceText: edited, base: 'shop' }],
      ['verify_draft', { name: 'shop' }],
      ['list_drafts', {}],
    ]);
    assert.ok(calls.every((c) => c.isError === false), json(calls.find((c) => c.isError)));
    assert.equal(calls[0].structuredContent.written, false, 'draft_rules writes nothing');
    assert.equal(calls[1].structuredContent.written, true);
    assert.deepEqual(readdirSync(join(target, '.runtime', 'drafts')), ['shop.draft.json']);
    for (const [p, text] of before) assert.equal(readFileSync(join(target, p), 'utf8'), text, `${p} is byte for byte what the owner published`);
    const draft = JSON.parse(readFileSync(join(target, '.runtime', 'drafts', 'shop.draft.json'), 'utf8'));
    assert.equal(draft.book.rules.find((r) => r.id === 'S1').status, 'draft', 'a changed rule has no authority');
    assert.equal(draft.book.rules.find((r) => r.id === 'S2').status, 'approved', 'an unchanged rule is carried over as it was');
    assert.deepEqual(draft.book.precedents, SHOP.precedents, 'the owner\'s promise and expected value are copied unchanged');
    assert.equal(calls[3].structuredContent.count, 1);
    // the legacy { name, json } form writes rulebooks/drafts/<name>.json only over an existing checked book of that name, and only when every rule is a draft
    const draftShop = { ...SHOP, rules: SHOP.rules.map((r) => ({ ...r, status: 'draft' })) };
    const legacy = await callTools(s.command, s.args, target, {}, [
      ['save_draft', { name: 'shop', json: json(draftShop) }],
      ['save_draft', { name: 'shop', json: json(SHOP) }],
    ]);
    assert.equal(legacy[0].isError, false, json(legacy[0]));
    assert.deepEqual(JSON.parse(readFileSync(join(target, 'rulebooks', 'drafts', 'shop.json'), 'utf8')), draftShop);
    assert.equal(legacy[1].isError, true, 'an approved rule is refused: approving is a person\'s decision');
    assert.deepEqual(JSON.parse(readFileSync(join(target, 'rulebooks', 'drafts', 'shop.json'), 'utf8')), draftShop, 'the refused approved copy does not replace the draft');
    for (const [p, text] of before) assert.equal(readFileSync(join(target, p), 'utf8'), text, `${p} is still untouched`);
  });
});

// ---- minimal stdio JSON-RPC client for a server started from an agent's command and args ----

function startServer(command, args, cwd, env) {
  const child = spawn(command, args, { cwd, env: cleanEnv(env), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let buffer = '';
  let stderr = '';
  const waiting = new Map();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    buffer += d;
    let nl;
    while ((nl = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      const msg = JSON.parse(line);
      waiting.get(msg.id)?.(msg);
      waiting.delete(msg.id);
    }
  });
  child.stderr.on('data', (d) => { stderr += d; });
  let id = 0;
  const request = (method, params) => new Promise((resolveReply, reject) => {
    const mine = ++id;
    const timer = setTimeout(() => reject(new Error(`${method} timed out; stderr: ${stderr}`)), 20_000);
    waiting.set(mine, (m) => { clearTimeout(timer); resolveReply(m); });
    child.stdin.write(`${json({ jsonrpc: '2.0', id: mine, method, params })}\n`);
  });
  return {
    request,
    async open() {
      await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'kiro-config-test', version: '0' } });
      child.stdin.write(`${json({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    },
    close: () => new Promise((r) => { child.on('close', r); child.stdin.end(); }),
    stderr: () => stderr,
  };
}

async function listTools(command, args, cwd, env) {
  const s = startServer(command, args, cwd, env);
  try {
    await s.open();
    return (await s.request('tools/list', {})).result.tools;
  } finally {
    await s.close();
  }
}

async function callTools(command, args, cwd, env, calls) {
  const s = startServer(command, args, cwd, env);
  try {
    await s.open();
    const out = [];
    for (const [name, a] of calls) out.push((await s.request('tools/call', { name, arguments: a })).result);
    return out;
  } finally {
    await s.close();
  }
}
