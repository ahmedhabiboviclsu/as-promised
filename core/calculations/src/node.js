// Node-only helpers (file access). The browser-compatible core never imports this file.
import { readFileSync } from 'node:fs';
import { bundleModules, RUNTIME_MODULES } from './artifact.js';

export function loadRuntimeSource() {
  const sources = {};
  for (const n of RUNTIME_MODULES) sources[n] = readFileSync(new URL(`./${n}.js`, import.meta.url), 'utf8');
  return bundleModules(sources);
}
