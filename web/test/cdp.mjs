// Minimal Chrome DevTools Protocol driver for functional page checks.
// Node built-ins only. Each launch() creates one new profile directory directly
// under the system temp directory and records it. close(), a failed launch and
// the process exit hook stop only the processes whose command line names that
// exact profile, then remove that directory after checking that it holds only
// the files this run created. Unexpected content is kept and reported.
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

const WIN = process.platform === 'win32';
const SYS_ROOT = process.env.SystemRoot ?? 'C:\\Windows';
const TASKKILL = join(SYS_ROOT, 'System32', 'taskkill.exe');
const POWERSHELL = join(SYS_ROOT, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const MARKER = '.loom-qa-owner';
const PROFILE_NAME = /^loom-qa-[A-Za-z0-9_]{6}$/;
const MAX_DEPTH = 32;
const STOP_WAIT_MS = 5000;

// Profiles created by this process and not yet removed. Each entry also holds
// its child process and DevTools socket, so cleanup can wait for them.
const live = new Set();

function resolveDeps(deps = {}) {
  return {
    env: deps.env ?? process.env,
    platform: deps.platform ?? process.platform,
    home: deps.home ?? homedir(),
    exists: deps.exists ?? existsSync,
    listDir: deps.listDir ?? listDirNames,
  };
}

function listDirNames(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

// The only browser the tests start is the automation Chromium named by LOOM_BROWSER (inherited from the environment). No desktop
// Edge or Chrome is searched for, and no other install is guessed at. When LOOM_BROWSER is unset or names a missing file, the
// result is null and the browser tests skip with a reason (or fail under --require-prereqs).
export function findBrowser(deps) {
  const d = resolveDeps(deps);
  const exe = d.env.LOOM_BROWSER;
  return exe && d.exists(exe) ? exe : null;
}

// Every browser the tests launch is automation-only. Kept as a function so callers and tests keep one entry point.
export function browserKind(exe, deps) {
  const { env } = resolveDeps(deps);
  if (env.LOOM_BROWSER && exe === env.LOOM_BROWSER) return 'automation';
  throw new Error('refusing to start a browser that is not the LOOM_BROWSER automation Chromium');
}


const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Resolves with the promise result, or after ms, whichever comes first.
function waitUpTo(promise, ms) {
  let timer;
  const limit = new Promise((r) => { timer = setTimeout(r, ms); });
  return Promise.race([Promise.resolve(promise).catch(() => {}), limit]).finally(() => clearTimeout(timer));
}

function createOwnedProfile() {
  const tempReal = realpathSync(tmpdir());
  const dir = mkdtempSync(join(tmpdir(), 'loom-qa-'));
  // The directory was just created by this call, so it is safe to remove on
  // a failed check only when its path has the expected shape.
  if (realpathSync(dirname(dir)) !== tempReal || !PROFILE_NAME.test(basename(dir))) {
    throw new Error('refusing to use a profile path that is not a direct child of temp');
  }
  const owned = { dir, tempReal, token: randomUUID(), child: null, ws: null, exited: null, stdioClosed: null, wsClosed: null, send: null, pending: null };
  try {
    writeFileSync(join(dir, MARKER), owned.token);
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
  live.add(owned);
  return owned;
}

function launchArgs(dir) {
  return [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-sync', '--disable-background-networking', '--disable-component-update',
    '--disable-default-apps', '--password-store=basic', '--use-mock-keychain',
    `--user-data-dir=${dir}`, '--remote-debugging-port=0',
    'about:blank',
  ];
}

function waitForDevTools(child, ms) {
  return new Promise((ok, bad) => {
    let buf = '';
    let timer;
    const finish = (fn, value) => {
      clearTimeout(timer);
      child.stderr.off('data', onData);
      child.off('exit', onExit);
      child.off('error', onError);
      if (fn === ok) child.stderr.resume(); // keep draining so the browser never blocks on a full pipe
      fn(value);
    };
    const onData = (d) => {
      buf = (buf + d).slice(-65536);
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
      if (m) finish(ok, m[1]);
    };
    const onExit = (code, signal) => finish(bad, new Error(`browser exited early (${code ?? signal})`));
    const onError = (err) => finish(bad, new Error(`browser could not be started (${err.code ?? 'error'})`));
    timer = setTimeout(() => finish(bad, new Error(`browser did not start within ${ms} ms`)), ms);
    child.stderr.on('data', onData);
    child.once('exit', onExit);
    child.once('error', onError);
  });
}

// Returns the process ids whose command line uses exactly this profile directory.
// Runs a PowerShell query on Windows and `ps` elsewhere. Throws when the query fails,
// so an unverified profile is kept instead of deleted.
export function ownedProcessIds(dir) {
  const flags = [`--user-data-dir=${dir}`, `--user-data-dir="${dir}"`];
  let out;
  if (WIN) {
    const script = [
      '$a = $env:LOOM_QA_FLAG_A',
      '$b = $env:LOOM_QA_FLAG_B',
      'Get-CimInstance -ClassName Win32_Process | Where-Object { $c = [string]$_.CommandLine; $c.Contains($a) -or $c.Contains($b) } | ForEach-Object { [string]$_.ProcessId }',
    ].join('; ');
    const res = spawnSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      env: { ...process.env, LOOM_QA_FLAG_A: flags[0], LOOM_QA_FLAG_B: flags[1] },
      encoding: 'utf8', windowsHide: true, timeout: 20000,
    });
    if (res.status !== 0) throw new Error('process query failed');
    out = res.stdout;
  } else {
    const res = spawnSync('ps', ['-axww', '-o', 'pid=,args='], { encoding: 'utf8', timeout: 20000 });
    if (res.status !== 0) throw new Error('process query failed');
    out = res.stdout.split('\n')
      .filter((line) => flags.some((f) => line.includes(f)))
      .map((line) => line.trim().split(/\s+/)[0])
      .join('\n');
  }
  return out.split(/\r?\n/).map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0);
}

function killTreeSync(pid) {
  if (WIN) {
    spawnSync(TASKKILL, ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    return;
  }
  try { process.kill(-pid, 'SIGKILL'); } catch {
    try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  }
}

const childRunning = (child) => child?.pid !== undefined && child.exitCode === null && child.signalCode === null;

async function reapProcesses(owned, graceful) {
  const { child } = owned;
  if (graceful && owned.ws && owned.exited) await waitUpTo(owned.exited, STOP_WAIT_MS);
  for (let attempt = 0; ; attempt++) {
    const running = childRunning(child);
    if (running) killTreeSync(child.pid);
    const pids = ownedProcessIds(owned.dir);
    pids.forEach(killTreeSync);
    if (!running && pids.length === 0) break;
    if (attempt >= 25) throw new Error(`browser processes did not exit (${pids.length} still matched)`);
    await sleep(200);
  }
  if (owned.wsClosed) await waitUpTo(owned.wsClosed, 1000);
  if (child?.pid !== undefined && owned.stdioClosed) await waitUpTo(owned.stdioClosed, 2000);
  child?.stderr?.destroy();
}

// Checks that the directory is this run's own profile before anything is removed.
// Returns 'missing' or a count of files and folders. Throws on unexpected content,
// reporting relative names only.
function inspectProfile(owned) {
  const { dir } = owned;
  if (!existsSync(dir)) return 'missing';
  if (realpathSync(dirname(dir)) !== owned.tempReal || !PROFILE_NAME.test(basename(dir))) {
    throw new Error('refusing to remove: path is not a direct child of temp');
  }
  if (!lstatSync(dir).isDirectory()) throw new Error('refusing to remove: profile path is not a directory');
  let marker = null;
  try { marker = readFileSync(join(dir, MARKER), 'utf8'); } catch { /* missing */ }
  if (marker !== owned.token) throw new Error('refusing to remove: ownership marker is missing or different');
  const counts = { files: 0, dirs: 0 };
  const unexpected = [];
  const walk = (sub, depth) => {
    if (depth > MAX_DEPTH) { unexpected.push(sub || '.'); return; }
    for (const e of readdirSync(join(dir, sub), { withFileTypes: true })) {
      const rel = sub ? `${sub}/${e.name}` : e.name;
      if (e.isSymbolicLink()) unexpected.push(rel);
      else if (e.isDirectory()) { counts.dirs++; walk(rel, depth + 1); }
      else if (e.isFile()) counts.files++;
      else unexpected.push(rel);
    }
  };
  walk('', 0);
  if (unexpected.length) {
    const err = new Error(`refusing to remove: ${unexpected.length} unexpected entries (names: ${unexpected.join(', ')})`);
    err.unexpected = unexpected;
    throw err;
  }
  return counts;
}

// A locked Chromium cache file can make recursive removal fail partway through on Windows.
function removeProfileAttempt(owned) {
  const { dir } = owned;
  if (!existsSync(dir)) return true;
  if (!owned.emptyRoot) {
    inspectProfile(owned);
    try {
      // Keep the marker until every other entry is gone, so each retry can verify ownership again.
      for (const name of readdirSync(dir)) {
        if (name !== MARKER) rmSync(join(dir, name), { recursive: true, force: true });
      }
      const identity = lstatSync(dir, { bigint: true });
      unlinkSync(join(dir, MARKER));
      owned.emptyRoot = identity;
    } catch (error) {
      if (isBusy(error)) return false;
      throw error;
    }
  }
  // Only a nonrecursive removal of this same empty directory is allowed after removing the marker.
  const now = lstatSync(dir, { bigint: true });
  if (!now.isDirectory() || now.dev !== owned.emptyRoot.dev || now.ino !== owned.emptyRoot.ino) {
    throw new Error('refusing to remove: profile directory was replaced');
  }
  try { rmdirSync(dir); return true; } catch (error) {
    if (isBusy(error)) return false;
    throw error;
  }
}

const isBusy = (error) => ['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY', 'EMFILE', 'ENFILE'].includes(error.code);

async function removeProfile(owned) {
  for (let attempt = 0; attempt < 30; attempt++) {
    if (removeProfileAttempt(owned)) return;
    await sleep(300);
  }
  throw new Error('profile is still locked after retries');
}

function removeProfileSync(owned) {
  for (let attempt = 0; attempt < 30; attempt++) {
    if (removeProfileAttempt(owned)) return;
    sleepSync(300);
  }
  throw new Error('profile is still locked after retries');
}

async function stop(owned, graceful) {
  if (graceful && owned.send && owned.ws?.readyState === 1) {
    // Browser.close lets Chromium flush and exit. It may never reply, so the wait is bounded.
    await waitUpTo(owned.send('Browser.close'), 3000);
  }
  try { owned.ws?.close(); } catch { /* already closed */ }
  await reapProcesses(owned, graceful);
  await removeProfile(owned);
  live.delete(owned);
}

function closeOwned(owned, graceful) {
  if (!owned.pending) owned.pending = stop(owned, graceful).finally(() => { owned.pending = null; });
  return owned.pending;
}

function makeBrowser(owned) {
  const { ws } = owned;
  let id = 0;
  const pending = new Map();
  const listeners = new Set();
  const send = (method, params = {}, sessionId) => new Promise((ok, bad) => {
    const n = ++id;
    pending.set(n, { ok, bad });
    ws.send(JSON.stringify({ id: n, method, params, sessionId }));
  });
  owned.send = send;
  ws.addEventListener('close', () => {
    for (const { bad } of pending.values()) bad(new Error('DevTools connection closed'));
    pending.clear();
  });
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      const { ok, bad } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? bad(new Error(`${msg.error.message}`)) : ok(msg.result);
    } else for (const l of listeners) l(msg);
  };

  const browser = {
    pid: owned.child.pid,
    profileDir: owned.dir,
    send,
    close: () => closeOwned(owned, true),
    async page(url) {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const s = (m, p) => send(m, p, sessionId);
      await s('Page.enable');
      await s('Runtime.enable');
      await s('DOM.enable');
      const errors = [];
      const l = (msg) => {
        if (msg.sessionId !== sessionId) return;
        if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
        if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') errors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '));
      };
      listeners.add(l);
      const page = {
        errors,
        s,
        async goto(u) { await s('Page.navigate', { url: u }); },
        async eval(expr) {
          const r = await s('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
          return r.result.value;
        },
        async waitFor(expr, label = expr, ms = 8000) {
          const end = Date.now() + ms;
          while (Date.now() < end) {
            try { if (await page.eval(expr)) return; } catch { /* page not ready */ }
            await sleep(50);
          }
          throw new Error(`Timed out waiting for ${label}`);
        },
        async key(key, code = key, vk = 0) {
          const text = key.length === 1 ? key : key === 'Enter' ? '\r' : undefined;
          await s('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, text });
          await s('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
        },
        async setFiles(selector, files) {
          const { root } = await s('DOM.getDocument');
          const { nodeId } = await s('DOM.querySelector', { nodeId: root.nodeId, selector });
          await s('DOM.setFileInputFiles', { nodeId, files });
        },
        async close() { listeners.delete(l); await send('Target.closeTarget', { targetId }); },
      };
      if (url) await page.goto(url);
      return page;
    },
  };
  return browser;
}

let exitHookInstalled = false;

// Synchronous last resort for a process that exits without close(), including
// after a failed test. Kills only the processes that name each live profile,
// then removes that profile if it still passes the checks.
function cleanupAllSync() {
  for (const owned of [...live]) {
    try {
      // In the exit event the loop no longer runs, so child.exitCode is not updated.
      // The check here is therefore the profile query alone: stop when nothing names the profile.
      if (childRunning(owned.child)) killTreeSync(owned.child.pid);
      for (let attempt = 0; ; attempt++) {
        const pids = ownedProcessIds(owned.dir);
        if (pids.length === 0) break;
        pids.forEach(killTreeSync);
        if (attempt >= 25) throw new Error(`browser processes did not exit (${pids.length} still matched)`);
        sleepSync(200);
      }
      removeProfileSync(owned);
      live.delete(owned);
    } catch (err) {
      process.stderr.write(`cdp: kept profile ${basename(owned.dir)} for review: ${err.message}\n`);
    }
  }
}

function installExitHook() {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.on('exit', cleanupAllSync);
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.once(sig, () => { cleanupAllSync(); process.exit(128 + (sig === 'SIGINT' ? 2 : 15)); });
  }
}

// Starts a browser on a new profile. spawnFn, startTimeoutMs and onProfile
// are for tests. onProfile receives the profile path as soon as it is created.
export async function launch(exe, opts = {}) {
  const spawnFn = opts.spawn ?? spawn;
  const startTimeoutMs = opts.startTimeoutMs ?? 20000;
  const owned = createOwnedProfile();
  opts.onProfile?.(owned.dir);
  installExitHook();
  try {
    const child = spawnFn(exe, launchArgs(owned.dir), {
      stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, detached: !WIN,
    });
    owned.child = child;
    owned.exited = new Promise((r) => child.once('exit', r));
    owned.stdioClosed = new Promise((r) => child.once('close', r));
    const wsUrl = await waitForDevTools(child, startTimeoutMs);
    const ws = new WebSocket(wsUrl);
    owned.ws = ws;
    owned.wsClosed = new Promise((r) => ws.addEventListener('close', r));
    await new Promise((ok, bad) => {
      ws.onopen = ok;
      ws.onerror = () => bad(new Error('DevTools connection failed'));
    });
    return makeBrowser(owned);
  } catch (err) {
    try {
      await closeOwned(owned, false);
    } catch (cleanupErr) {
      err.message += ` (cleanup also failed: ${cleanupErr.message})`;
    }
    throw err;
  }
}

// Profiles this process still owns. An empty list means every launch was closed
// and its directory removed.
export function ownedProfiles() {
  return [...live].map((o) => o.dir);
}

// Drops a kept profile from this process's registry. Only for callers that
// removed that exact directory themselves after reviewing it.
export function forgetProfile(dir) {
  for (const o of live) if (o.dir === dir) live.delete(o);
}
