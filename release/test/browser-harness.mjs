// Minimal DevTools driver for the release browser tests.
//
// Differences from web/test/cdp.mjs, on purpose:
//   * only the executable named by LOOM_BROWSER is ever started (no search for Edge or Chrome);
//   * the browser gets one freshly generated profile directory inside the inherited temp directory,
//     and this file never deletes it: the supervisor checks that exact directory after the browser
//     process has exited. close() waits for the process to exit (and kills it after a bound).
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function automationBrowser() {
  const exe = process.env.LOOM_BROWSER;
  return exe && existsSync(exe) ? exe : null;
}
export const SKIP = automationBrowser() ? false : 'LOOM_BROWSER is not set to an existing automation browser executable';

export async function launchBrowser(exe = automationBrowser()) {
  if (!exe) throw new Error(SKIP);
  const profile = mkdtempSync(join(tmpdir(), 'loom-release-profile-'));
  const child = spawn(exe, ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  let exited = false;
  child.once('exit', () => { exited = true; });
  const wsUrl = await new Promise((ok, bad) => {
    let buf = '';
    const t = setTimeout(() => { child.kill(); bad(new Error('browser did not start')); }, 20000);
    child.stderr.on('data', (d) => {
      buf += d;
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
      if (m) { clearTimeout(t); ok(m[1]); }
    });
    child.once('exit', () => { clearTimeout(t); bad(new Error('browser exited early')); });
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = () => bad(new Error('devtools socket failed')); });
  let id = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      const { ok, bad } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? bad(new Error(msg.error.message)) : ok(msg.result);
    } else for (const l of listeners) l(msg);
  };
  const send = (method, params = {}, sessionId) => new Promise((ok, bad) => {
    const n = ++id;
    const timer = setTimeout(() => { pending.delete(n); bad(new Error(`DevTools ${method} timed out`)); }, 30000);
    pending.set(n, { ok: (v) => { clearTimeout(timer); ok(v); }, bad: (e) => { clearTimeout(timer); bad(e); } });
    ws.send(JSON.stringify({ id: n, method, params, sessionId }));
  });

  return {
    profile,
    async close() {
      try { ws.close(); } catch { /* closed */ }
      child.kill();
      if (!exited) await new Promise((ok) => { child.once('exit', ok); setTimeout(ok, 5000); });
      if (!exited) child.kill('SIGKILL');
    },
    async page(viewport) {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const s = (m, p) => send(m, p, sessionId);
      await s('Page.enable'); await s('Runtime.enable'); await s('DOM.enable');
      if (viewport) await s('Emulation.setDeviceMetricsOverride', { deviceScaleFactor: 1, ...viewport });
      const errors = [];
      const l = (msg) => {
        if (msg.sessionId !== sessionId) return;
        if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
        if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') errors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '));
        if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') errors.push(`${msg.params.entry.text} ${msg.params.entry.url ?? ''}`);
      };
      listeners.add(l);
      await s('Log.enable');
      const mine = new Set();
      const page = {
        errors, s,
        /** Listen to one DevTools event of this page (for example 'Fetch.requestPaused'). The listener is removed by close(). */
        on(method, fn) {
          const wrapped = (msg) => { if (msg.sessionId === sessionId && msg.method === method) fn(msg.params); };
          listeners.add(wrapped); mine.add(wrapped);
        },
        goto: (u) => s('Page.navigate', { url: u }),
        async eval(expr) {
          const r = await s('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
          return r.result.value;
        },
        async waitFor(expr, label = expr, ms = 8000) {
          const end = Date.now() + ms;
          while (Date.now() < end) {
            try { if (await page.eval(expr)) return; } catch { /* page not ready */ }
            await new Promise((r) => setTimeout(r, 40));
          }
          throw new Error(`Timed out waiting for ${label}`);
        },
        async key(key, code = key, vk = 0, modifiers = 0) {
          const text = key.length === 1 ? key : key === 'Enter' ? '\r' : undefined;
          await s('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, text, modifiers });
          await s('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers });
        },
        async setFiles(selector, files) {
          const { root } = await s('DOM.getDocument');
          const { nodeId } = await s('DOM.querySelector', { nodeId: root.nodeId, selector });
          await s('DOM.setFileInputFiles', { nodeId, files });
        },
        async close() { listeners.delete(l); for (const w of mine) listeners.delete(w); await send('Target.closeTarget', { targetId }); },
      };
      return page;
    },
  };
}
