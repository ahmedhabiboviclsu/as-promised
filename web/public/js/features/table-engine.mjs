// Loads the finite-table engine (finite/index.mjs) for the browser, and its bundled exhibits.
// This module makes no decisions. It only locates and imports the engine.
//
// The engine's finite/audit-bridge.mjs imports ../src/audit.mjs. Served from /core/finite/, that is
// /core/src/audit.mjs, so the host must serve src/audit.mjs at that URL as well as finite/ at /core/finite/.

import { appPath } from '../lib/app-path.mjs';
export const DEFAULT_BASES = [appPath('/core/finite/')];

const loaded = new Map();

/**
 * @param {string} [base] directory URL of finite/ (absolute path, http(s) URL or file URL), ending in "/".
 * @returns {Promise<{api: object, root: string}>}
 */
export async function loadEngine(base) {
  const bases = base ? [base] : DEFAULT_BASES;
  let last;
  for (const b of bases) {
    const root = new URL(b.endsWith('/') ? b : `${b}/`, import.meta.url).href;
    if (!loaded.has(root)) loaded.set(root, import(new URL('index.mjs', root).href).then((api) => ({ api, root })));
    try {
      return await loaded.get(root);
    } catch (e) {
      loaded.delete(root);
      last = e;
    }
  }
  throw new Error(`The table engine could not be loaded from ${bases.join(' or ')}: ${last?.message ?? last}`);
}

export const EXHIBITS = [
  { id: 'shipping', label: 'Shipping credit (late local shipment)' },
  { id: 'refund', label: 'Airline short-delay refund' },
];

/** Fetch one engine exhibit ({ format: 'finite-exhibit/1', title, table, scenario }). */
export async function loadExhibit(root, id) {
  if (!EXHIBITS.some((e) => e.id === id)) throw new Error(`Unknown example "${id}".`);
  const res = await fetch(new URL(`exhibits/${id}.json`, root));
  if (!res.ok) throw new Error(`The example "${id}" could not be loaded (HTTP ${res.status}). The host must serve finite/exhibits/.`);
  const ex = await res.json();
  if (ex?.format !== 'finite-exhibit/1' || !ex.table || !ex.scenario) throw new Error(`The example "${id}" is not a finite exhibit.`);
  return ex;
}
