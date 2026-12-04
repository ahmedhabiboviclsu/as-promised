// Loader for the public calculator: talks to /api/public-calculation/* and imports the browser-safe runtime modules
// (typed/public-*.mjs and public-calculation/*.mjs) that the server hands out under /api/public-calculation/m/.
// Nothing runs at import time. A panel creates one runtime with createRuntime() when it mounts.
//
// Boot is lazy: the panel asks for /examples first; that reply lists, per section, the modules it needs
// (`closures`). The loader announces them with <link rel="modulepreload"> so the browser fetches the whole import
// graph in parallel instead of one level per round trip, then imports the entry.
import { appPath } from '../lib/app-path.mjs';
export const API_BASE = appPath('/api/public-calculation/');

export class ApiError extends Error {
  constructor(status, code, message) { super(message); this.name = 'ApiError'; this.status = status; this.code = code; }
}

export function createRuntime({ fetchImpl, base = API_BASE, doc = globalThis.document } = {}) {
  const fetcher = fetchImpl ?? ((...a) => globalThis.fetch(...a));
  const modBase = `${base}m/`;
  const once = new Map();
  const stats = { requests: 0, preloaded: 0, imported: 0 };
  const remember = (key, make) => { if (!once.has(key)) once.set(key, make().catch((e) => { once.delete(key); throw e; })); return once.get(key); };

  async function json(path, init) {
    stats.requests++;
    const res = await fetcher(`${base}${path}`, init);
    let body = null;
    try { body = await res.json(); } catch { /* not JSON */ }
    if (!res.ok) throw new ApiError(res.status, body?.error?.code ?? 'http_error', body?.error?.message ?? `The server answered ${res.status}`);
    return body;
  }

  const preloaded = new Set();
  const links = [];
  function preload(paths) {
    if (!doc) return;
    for (const p of paths) {
      if (preloaded.has(p)) continue;
      preloaded.add(p);
      stats.preloaded++;
      const link = Object.assign(doc.createElement('link'), { rel: 'modulepreload', href: `${modBase}${p}` });
      links.push(link);
      doc.head.append(link);
    }
  }

  const rt = {
    base, modBase, stats,
    examples: () => remember('examples', () => json('examples')),
    example: (name, edition = 'archived') => remember(`example/${edition}/${name}`, () => json(`example/${encodeURIComponent(name)}${edition === 'native' ? '?edition=native' : ''}`)),
    post: (path, body) => json(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    preload,
    /** Removes the modulepreload links this runtime added (the page left the calculator). */
    dispose() { for (const l of links.splice(0)) l.remove(); preloaded.clear(); },    /** Imports one served module and everything it needs, after announcing the whole closure of `group`. */
    async lib(path, group) {
      if (group) { const ex = await rt.examples(); preload(ex.closures?.[group] ?? []); }
      stats.imported++;
      return remember(`mod/${path}`, () => import(`${modBase}${path}`));
    },
    /** Source text of a served module (the offline export carries these). */
    async moduleText(path) {
      const res = await fetcher(`${modBase}${path}`);
      if (!res.ok) throw new ApiError(res.status, 'module', `Cannot read ${path} (${res.status})`);
      return new TextDecoder('utf-8', { ignoreBOM: true }).decode(await res.arrayBuffer());
    },
  };
  return rt;
}
