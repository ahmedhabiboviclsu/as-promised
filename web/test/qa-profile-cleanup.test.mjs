// Lifecycle of the browser profiles that cdp.mjs creates. Mock launch failures
// run without a browser. The Chromium tests start the browser from findBrowser()
// and skip when none is found. Each test checks that its own profile and processes
// are gone. Nothing here enumerates the shared temp directory.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { browserKind, findBrowser, forgetProfile, launch, ownedProcessIds, ownedProfiles } from './cdp.mjs';

const CDP_URL = pathToFileURL(fileURLToPath(new URL('./cdp.mjs', import.meta.url))).href;
const WIN = process.platform === 'win32';
const TASKLIST = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tasklist.exe');
const exe = findBrowser();
const skipReal = exe ? false : 'no Chromium-family browser found';

// True while the pid is running. On Windows, tasklist filters by exact PID.
function pidAlive(pid) {
  if (WIN) {
    const res = spawnSync(TASKLIST, ['/FI', `PID eq ${pid}`, '/NH'], { encoding: 'utf8', windowsHide: true });
    return res.stdout.includes(` ${pid} `);
  }
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

const NODE = process.execPath;

// Runs a child Node script that prints one JSON line on stdout and then exits.
function runScript(code, env = {}) {
  return new Promise((ok, bad) => {
    const child = spawn(NODE, ['--input-type=module', '-e', code], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', bad);
    child.on('close', (code) => {
      const line = out.trim().split(/\r?\n/).filter(Boolean).pop();
      try { ok({ code, result: JSON.parse(line), err }); } catch { bad(new Error(`script output not JSON (exit ${code}): ${err.slice(0, 300)}`)); }
    });
  });
}

// Subprocess that launches a browser, runs a page check, and prints a result.
const LAUNCH_SCRIPT = `
import { launch, findBrowser } from ${JSON.stringify(CDP_URL)};
const b = await launch(findBrowser());
const p = await b.page('about:blank');
const value = await p.eval('1+1');
await b.close();
process.stdout.write(JSON.stringify({ value, profile: b.profileDir, pid: b.pid }) + '\\n', () => process.exit(0));
`;

// Subprocess that launches a browser and exits without close(), like a failed test.
const LEAK_SCRIPT = `
import { launch, findBrowser } from ${JSON.stringify(CDP_URL)};
const b = await launch(findBrowser());
await b.page('about:blank');
process.stdout.write(JSON.stringify({ profile: b.profileDir, pid: b.pid }) + '\\n', () => process.exit(0));
`;

// Mock child scripts for launch failures. They never start Chromium.
const MOCK_EARLY_EXIT = 'process.stderr.write("starting\\n"); process.exit(3);';
const MOCK_NEVER_READY = 'setInterval(() => {}, 1000);';
const MOCK_BAD_SOCKET = 'process.stderr.write("DevTools listening on ws://127.0.0.1:1/devtools/browser/mock\\n"); setInterval(() => {}, 1000);';

// Spawn replacement that runs a Node script in place of the browser. The browser
// arguments are ignored, so the mock never touches a real profile except the one
// cdp.mjs created.
const mockSpawn = (script) => (_exe, args, opts) => spawn(NODE, ['-e', script], opts);

test('findBrowser: LOOM_BROWSER is the only choice when set, and never falls back', () => {
  const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const found = findBrowser({
    env: { LOOM_BROWSER: 'C:\\missing\\browser.exe' },
    platform: 'win32', home: 'C:\\Users\\x', exists: (p) => p === chrome,
    listDir: () => [],
  });
  assert.equal(found, null);
});

test('findBrowser: a Playwright build or desktop Edge is never chosen when LOOM_BROWSER is unset', () => {
  const root = join('C:\\Users\\x\\AppData\\Local', 'ms-playwright');
  const headless = join(root, 'chromium_headless_shell-1200', 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
  const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const found = findBrowser({
    env: { LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' },
    platform: 'win32', home: 'C:\\Users\\x',
    exists: (p) => p === headless || p === edge,
    listDir: (dir) => (dir === root ? ['chromium_headless_shell-1200', 'chromium-1200'] : []),
  });
  assert.equal(found, null);
});

test('findBrowser: an existing LOOM_BROWSER file is returned as given', () => {
  const exe = 'C:\\tools\\automation\\chrome-headless-shell.exe';
  assert.equal(findBrowser({ env: { LOOM_BROWSER: exe }, exists: (p) => p === exe }), exe);
});

test('findBrowser: returns null when nothing is installed (tests skip)', () => {
  assert.equal(findBrowser({ env: {}, platform: 'linux', home: '/home/x', exists: () => false, listDir: () => [] }), null);
});

test('browserKind: LOOM_BROWSER is automation; any other executable is refused', () => {
  assert.equal(browserKind('C:\\custom\\chrome.exe', { env: { LOOM_BROWSER: 'C:\\custom\\chrome.exe' } }), 'automation');
  assert.throws(() => browserKind('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', { env: {} }), /automation Chromium/);
});


test('launch failure: missing executable leaves no profile and no registry entry', async () => {
  const before = ownedProfiles().length;
  let profile;
  await assert.rejects(launch(join(process.cwd(), 'no-such-browser-binary.exe'), {
    onProfile: (dir) => { profile = dir; },
  }), /could not be started/);
  assert.ok(profile, 'profile was created before the failure');
  assert.equal(existsSync(profile), false);
  assert.equal(ownedProfiles().length, before);
});

test('launch failure: child exits before DevTools is ready, profile removed', async () => {
  let profile;
  await assert.rejects(launch('mock-browser', {
    spawn: mockSpawn(MOCK_EARLY_EXIT), onProfile: (d) => { profile = d; },
  }), /exited early/);
  assert.equal(existsSync(profile), false);
  assert.equal(ownedProfiles().includes(profile), false);
});

test('launch failure: child never reports DevTools, timeout kills it and removes the profile', async () => {
  let profile;
  let pid;
  const spawnFn = (exe2, args, opts) => { const c = mockSpawn(MOCK_NEVER_READY)(exe2, args, opts); pid = c.pid; return c; };
  await assert.rejects(launch('mock-browser', {
    spawn: spawnFn, startTimeoutMs: 400, onProfile: (d) => { profile = d; },
  }), /did not start within 400 ms/);
  assert.equal(existsSync(profile), false);
  assert.equal(pidAlive(pid), false, 'mock browser process is gone');
});

test('launch failure: DevTools socket cannot connect, mock process tree and profile are removed', async () => {
  let profile;
  let pid;
  const spawnFn = (exe2, args, opts) => { const c = mockSpawn(MOCK_BAD_SOCKET)(exe2, args, opts); pid = c.pid; return c; };
  await assert.rejects(launch('mock-browser', {
    spawn: spawnFn, onProfile: (d) => { profile = d; },
  }), /DevTools connection failed/);
  assert.equal(existsSync(profile), false);
  assert.equal(pidAlive(pid), false);
});

test('cleanup refuses a profile whose ownership marker differs, keeps it, and reports it', async () => {
  let profile;
  const spawnFn = (exe2, args, opts) => {
    const dir = args.find((a) => a.startsWith('--user-data-dir=')).slice('--user-data-dir='.length);
    writeFileSync(join(dir, '.loom-qa-owner'), 'not-this-run');
    return mockSpawn(MOCK_EARLY_EXIT)(exe2, args, opts);
  };
  await assert.rejects(launch('mock-browser', {
    spawn: spawnFn, onProfile: (d) => { profile = d; },
  }), (err) => /cleanup also failed: refusing to remove/.test(err.message));
  assert.equal(existsSync(profile), true, 'unexpected profile is kept for review');
  assert.equal(ownedProfiles().includes(profile), true, 'kept profile stays registered');
  // This test created the directory. Remove it here and drop the registry entry.
  rmSync(profile, { recursive: true, force: true });
  forgetProfile(profile);
  assert.equal(ownedProfiles().includes(profile), false);
});

test('chromium: launch, page check, close removes profile, process and registry entry', { skip: skipReal }, async () => {
  const b = await launch(exe);
  const p = await b.page('about:blank');
  assert.equal(await p.eval('1 + 1'), 2);
  assert.equal(existsSync(b.profileDir), true);
  assert.equal(pidAlive(b.pid), true);
  await b.close();
  assert.equal(existsSync(b.profileDir), false, 'profile directory removed');
  assert.equal(pidAlive(b.pid), false, 'browser process exited');
  assert.equal(ownedProcessIds(b.profileDir).length, 0, 'no process uses the profile');
  assert.equal(ownedProfiles().includes(b.profileDir), false);
});

test('chromium: close is idempotent', { skip: skipReal }, async () => {
  const b = await launch(exe);
  await b.close();
  await b.close();
  assert.equal(existsSync(b.profileDir), false);
});

test('chromium: two launches in one process stay separate, and closing one leaves the other intact', { skip: skipReal }, async () => {
  const a = await launch(exe);
  const c = await launch(exe);
  assert.notEqual(a.profileDir, c.profileDir);
  const pa = await a.page('about:blank');
  const pc = await c.page('about:blank');
  assert.equal(await pa.eval('2 * 3'), 6);
  assert.equal(await pc.eval('4 + 4'), 8);
  await a.close();
  assert.equal(existsSync(a.profileDir), false);
  assert.equal(existsSync(c.profileDir), true, 'other run keeps its profile');
  assert.equal(await pc.eval('5'), 5);
  await c.close();
  assert.equal(existsSync(c.profileDir), false);
  assert.equal(ownedProfiles().length, 0);
});

test('chromium: a process that exits without close() still removes its browser and profile', { skip: skipReal }, async () => {
  const { result, code } = await runScript(LEAK_SCRIPT, { LOOM_BROWSER: exe });
  assert.equal(code, 0);
  assert.equal(existsSync(result.profile), false, 'profile removed by the exit hook');
  assert.equal(pidAlive(result.pid), false, 'browser exited with its owner');
  assert.equal(ownedProcessIds(result.profile).length, 0);
});

test('chromium: two concurrent runner processes each clean up only their own profile', { skip: skipReal }, async () => {
  const [r1, r2] = await Promise.all([
    runScript(LAUNCH_SCRIPT, { LOOM_BROWSER: exe }),
    runScript(LAUNCH_SCRIPT, { LOOM_BROWSER: exe }),
  ]);
  for (const r of [r1, r2]) {
    assert.equal(r.code, 0, r.err.slice(0, 300));
    assert.equal(r.result.value, 2);
    assert.equal(existsSync(r.result.profile), false);
    assert.equal(pidAlive(r.result.pid), false);
  }
  assert.notEqual(r1.result.profile, r2.result.profile);
});

test('chromium: the profile holds only synthetic state from this run (counts only)', { skip: skipReal }, async (t) => {
  const b = await launch(exe);
  await b.page('about:blank');
  const top = readdirSync(b.profileDir);
  assert.ok(top.includes('.loom-qa-owner'), 'ownership marker is present');
  t.diagnostic(`profile top-level entries: ${top.length}`);
  await b.close();
  assert.equal(existsSync(b.profileDir), false);
});
