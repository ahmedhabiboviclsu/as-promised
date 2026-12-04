// Chooses the data behind the desk for one request.
//   real catalog      when the project has it (catalog-model.mjs). Re-read on every call; nothing is cached by size or time.
//   synthetic fallback only when a required real file does not exist at all (synthetic-model.mjs).
// A real catalog that is present but broken throws RulebookError. It is never swapped for the fallback.
import { fileURLToPath } from 'node:url';
import { loadCatalogModel } from './catalog-model.mjs';
import { loadSyntheticModel } from './synthetic-model.mjs';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));

/**
 * @param {{root?: string, helper?: {decide:Function,name?:string}, allowFallback?: boolean}} options
 *   root            project root (default: the checkout this file is in)
 *   helper          decision engine for the synthetic fallback only (tests)
 *   allowFallback   false makes "real files missing" an error instead of a fallback
 */
export function createSource({ root = ROOT, helper, allowFallback = true } = {}) {
  return {
    root,
    async get() {
      const real = await loadCatalogModel({ root });
      if (real) return real;
      if (!allowFallback) {
        const { RulebookError } = await import('./errors.mjs');
        throw new RulebookError('The real catalog is not available in this project and the synthetic fallback is disabled.', 'data_unavailable');
      }
      return loadSyntheticModel({ root, helper });
    },
  };
}
