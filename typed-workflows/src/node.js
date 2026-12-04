// Node-only helpers (file access). The browser-compatible modules never import this file.
import { readFileSync } from 'node:fs';
import { RUNTIME_ORDER, bundleTypedRuntime } from './artifact.js';

const CALC = new Set(['exact', 'fingerprint', 'engine']);

export function loadTypedRuntime() {
  const sources = {};
  for (const n of RUNTIME_ORDER) sources[n] = readFileSync(new URL(CALC.has(n) ? `../../calculations/src/${n}.js` : `./${n}.js`, import.meta.url), 'utf8');
  return bundleTypedRuntime(sources);
}
