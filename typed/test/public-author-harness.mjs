// Test helpers for the public rate authoring. Node-only (tests only).
// launchBrowser() starts the automation Chromium named by LOOM_BROWSER on a freshly generated profile directory under the
// inherited TEMP and talks to it over DevTools. It never removes the profile: that stays with whoever supervises the run.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function browserSkipReason() {
  const exe = process.env.LOOM_BROWSER;
  if (!exe) return 'LOOM_BROWSER is not set';
  if (!existsSync(exe)) return 'LOOM_BROWSER does not point at an existing file';
  return false;
}

export async function launchBrowser() {
  const exe = process.env.LOOM_BROWSER;
  const profile = mkdtempSync(join(tmpdir(), 'p34-author-profile-'));
  const child = spawn(exe, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-sync',
    '--disable-background-networking', '--disable-component-update', '--disable-default-apps', '--password-store=basic',
    `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  const exited = new Promise((r) => child.once('exit', r));
  const wsUrl = await new Promise((ok, bad) => {
    let buf = '';
    const timer = setTimeout(() => bad(new Error('browser did not start within 20 s')), 20000);
    child.stderr.on('data', (d) => {
      buf = (buf + d).slice(-65536);
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
      if (m) { clearTimeout(timer); ok(m[1]); }
    });
    child.once('exit', (code) => { clearTimeout(timer); bad(new Error(`browser exited early (${code})`)); });
  });
  child.stderr.resume();
  const ws = new WebSocket(wsUrl);
  await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = () => bad(new Error('DevTools connection failed')); });
  let id = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      const { ok, bad } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) bad(new Error(msg.error.message)); else ok(msg.result);
    } else for (const l of listeners) l(msg);
  };
  const send = (method, params = {}, sessionId) => new Promise((ok, bad) => {
    const n = ++id;
    pending.set(n, { ok, bad });
    ws.send(JSON.stringify({ id: n, method, params, sessionId }));
  });
  return {
    profile,
    async page(url) {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const s = (m, p) => send(m, p, sessionId);
      await s('Page.enable'); await s('Runtime.enable'); await s('DOM.enable');
      const errors = [];
      listeners.add((msg) => {
        if (msg.sessionId !== sessionId) return;
        if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
        if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') errors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '));
        if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') errors.push(msg.params.entry.text);
      });
      const page = {
        errors,
        async goto(u) { await s('Page.navigate', { url: u }); },
        async eval(expr) {
          const r = await s('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
          return r.result.value;
        },
        async waitFor(expr, label = expr, ms = 10000) {
          const end = Date.now() + ms;
          let last;
          while (Date.now() < end) {
            try { if (await page.eval(expr)) return; } catch (e) { last = e; }
            await sleep(50);
          }
          throw new Error(`timed out waiting for ${label}${last ? ` (${last.message})` : ''}`);
        },
        async setFiles(selector, files) {
          const { root } = await s('DOM.getDocument');
          const { nodeId } = await s('DOM.querySelector', { nodeId: root.nodeId, selector });
          await s('DOM.setFileInputFiles', { nodeId, files });
        },
        text: (sel) => page.eval(`(document.querySelector(${JSON.stringify(sel)})||{}).textContent`),
      };
      if (url) await page.goto(url);
      return page;
    },
    async close() {
      try { await Promise.race([send('Browser.close'), sleep(3000)]); } catch { /* closing */ }
      try { ws.close(); } catch { /* closed */ }
      await Promise.race([exited, sleep(5000)]);
      if (child.exitCode === null) child.kill();
      await Promise.race([exited, sleep(3000)]);
    },
  };
}
