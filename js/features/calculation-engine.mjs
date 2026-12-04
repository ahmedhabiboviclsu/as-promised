// Loads the real calculations engine (calculations/src/*) and its example
// policies from the mount the router/server provides. Nothing is computed here.
//
// Required mount (read-only, same origin):
//   GET <base>src/index.js, exact.js, engine.js, authoring.js   text/javascript
//   GET <base>examples/<id>.json                                application/json
// with <base> defaulting to /core/calculations/ and mapped to the calculations/ folder.

import { appPath } from '../lib/app-path.mjs';
export const CORE_BASE = appPath('/core/calculations/');

export const EXAMPLES = [
  { id: 'booking', title: 'Booking refund', about: 'Community bookings refund in full; private bookings refund unused hours pro rata.' },
  { id: 'library', title: 'Library overdue fines', about: 'Dated per-day rates, grace days for grant-funded books, equipment never reduced. Line items.' },
  { id: 'ceiling-voucher', title: 'Usage ceiling then voucher', about: 'Graduated usage pricing, a ceiling, then a voucher that never goes below zero.' },
  { id: 'deadline', title: 'Filing deadline', about: 'Ten calendar days from notice, rolled forward past closed days.' },
  { id: 'half-cent', title: 'Half-cent rounding', about: 'Halves round away from zero; shows an exact tie.' },
];

const withSlash = (base) => (base.endsWith('/') ? base : `${base}/`);
const cache = new Map();

// Returns the engine module: prepare, CalcError, rateSheetToPolicy, prorationPolicy,
// lateFeePolicy, capThenCreditPolicy, ROUNDING_MODES, ...
export function loadEngine(base = CORE_BASE) {
  const root = withSlash(base);
  if (!cache.has(root)) {
    const p = import(/* webpackIgnore: true */ `${root}src/index.js`).catch((e) => {
      cache.delete(root);
      throw new Error(`The calculations engine could not be loaded from ${root}src/index.js (${e?.message ?? e}). The server must serve the calculations folder at ${root}.`);
    });
    cache.set(root, p);
  }
  return cache.get(root);
}

export async function loadExample(id, { base = CORE_BASE, fetchJson } = {}) {
  if (!EXAMPLES.some((e) => e.id === id)) throw new Error(`Unknown example policy ${JSON.stringify(id)}`);
  const url = `${withSlash(base)}examples/${id}.json`;
  if (fetchJson) return fetchJson(url);
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`The example policy ${id} could not be loaded from ${url} (HTTP ${res.status}). The server must serve the calculations folder at ${withSlash(base)}.`);
  return res.json();
}

export const isCalcError = (e) => Boolean(e) && e.name === 'CalcError' && typeof e.code === 'string';
