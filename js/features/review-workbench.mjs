// Owner decision and amendment desk: the panel behind /review and /review/new.
//
// Mount contract (details and handler API: review-workbench/README.md):
//   import { render } from './features/review-workbench.mjs';
//   await render(main, { query });                 // shell contract. `main` is the empty <main id="main">.
//   await mountReview(el, opts) / mountBuilder(el, opts)   // direct mounts, each returns { session, destroy }
//
// `render` shows the builder for /review/new (query `view=review-new`, or a location that contains /review/new)
// and the review desk otherwise. A history link (#loom/fixture-or-edition/verdict-or-amendment/index/sha256, in the
// hash or as `?loom=`) is replayed on mount. `?fixture=<id>&teach=1` (in the query or in the hash route's query)
// opens that registered fixture and, with teach, its teach interaction on mount. The panel owns everything inside
// `main` and has one h1.
import { mountReview } from './review-workbench/review-view.mjs';
import { mountBuilder } from './review-workbench/builder-view.mjs';

export { mountReview, mountBuilder };
export { createReviewSession, outcomesOf, STORE_KEY } from './review-workbench/session.mjs';
export { createBuilderSession, BUILDER_KEY } from './review-workbench/builder-session.mjs';
export { parseLink, parseArchiveLink, parseAnyLink, buildLink, buildArchiveLink, replayLink, looksLikeLink } from './review-workbench/link.mjs';
export { FIXTURE_IDS, archiveLinkFor, archiveReceipt, resealReview, publicFactsAt, publicIndexOf, publicTotal, ownerTotals, replayArchive } from './review-workbench/archive.mjs';
export { readIntent } from './review-workbench/intent.mjs';
export { readBaseline, checkedBook, bookDigest } from './review-workbench/book.mjs';
export { assess } from './review-workbench/amend.mjs';
export { planRepair, summarize, choose, undo, newScopeState } from './review-workbench/scope.mjs';
export { buildReceipt, verifyReceipt } from './review-workbench/receipt.mjs';
export { buildOfflineHtml } from './review-workbench/offline.mjs';

/** Which desk a location asks for: 'builder' for /review/new, otherwise 'review'. */
export function viewFor({ query = '', hash = '', pathname = '' } = {}) {
  const q = new URLSearchParams(String(query).replace(/^\?/, ''));
  if (q.get('view') === 'review-new') return 'builder';
  if (q.get('view') === 'review') return 'review';
  return /\/review\/new(\/|$|\?|#)/.test(`${pathname}${hash}`) ? 'builder' : 'review';
}

export async function render(main, opts = {}) {
  const loc = typeof location !== 'undefined' ? location : { hash: '', pathname: '', search: '' };
  const hashQuery = String(loc.hash).split('?')[1] ?? '';
  const which = opts.view ?? viewFor({ query: opts.query ?? (hashQuery || loc.search), hash: loc.hash, pathname: loc.pathname });
  if (which === 'builder') return mountBuilder(main, opts);
  return mountReview(main, opts);
}
