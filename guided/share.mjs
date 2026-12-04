// Signed verdict links for the guided desk. The link is the same one the review desk makes:
//
//   /review#loom/airline-active/verdict/<zero-based public index>/<receipt fingerprint>
//
// The fingerprint is sealed by the review machinery (web/public/js/features/review-workbench/archive.mjs) from the
// archived active book, its Markdown and the selected facts. A recipient replays the link from the archive, so
// sharing is refused whenever the desk's live policy is not the archived one: such a link would not replay.
import { handleReviewApi } from '../web/features/review-api.mjs';
import { archiveLinkFor } from '../web/public/js/features/review-workbench/archive.mjs';
import { bookDigest } from '../web/public/js/features/review-workbench/book.mjs';

export const SHARE_FIXTURE = 'airline-active';

const refused = (reason) => ({ status: 'refused', reason });

/** The archived review of the active airline book (the payload the review desk replays from), or a reason it is missing. */
function archivedActive() {
  let out;
  try {
    out = handleReviewApi({ method: 'GET', path: `/api/review/archive/${SHARE_FIXTURE}` });
  } catch (e) {
    return { reason: `The archived review could not be read (${e.message}).` };
  }
  if (out.status !== 200 || !out.body?.verdict?.book) return { reason: 'The archived review for the active airline policy is not available.' };
  return { archive: out.body };
}

/**
 * Signed link for the selected facts under the live (repaired) policy.
 * @returns {{status:'available', fixture, kind, index, facts, fingerprint, link} | {status:'refused', reason}}
 */
export function shareVerdict(model, facts) {
  if (model.data.synthetic) return refused('Synthetic data has no archived review, so there is no link to share.');
  const got = archivedActive();
  if (!got.archive) return refused(got.reason);
  const { archive } = got;
  if (bookDigest(archive.verdict.book) !== bookDigest(model.liveBook.book) || archive.verdict.source !== model.sourceText) {
    return refused('The active policy no longer matches the archived review, so a link would not replay. Sharing is off until the two agree.');
  }
  try {
    const sealed = archiveLinkFor(archive, { kind: 'verdict', facts });
    return { status: 'available', fixture: SHARE_FIXTURE, kind: 'verdict', index: sealed.index, facts: sealed.facts, fingerprint: sealed.fingerprint, link: sealed.link };
  } catch (e) {
    return refused(`These facts cannot be shared (${e.message}).`);
  }
}
