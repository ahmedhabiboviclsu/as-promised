// Build-time entry of the worksheet runtime (see build.mjs). It is never imported by Node or a browser directly: the
// build bundles it into one classic script that defines globalThis.LoomPublicTyped, the global the worksheet page reads.
import * as api from '../typed/public-author-browser.mjs';

globalThis.LoomPublicTyped = Object.freeze({
  format: 'loom-public-typed-bundle-1',
  entry: 'typed/public-author-browser.mjs',
  modules: LOOM_MODULE_COUNT,
  api,
  ready: Promise.resolve(api),
});
