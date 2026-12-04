// What a location asks the /review desk to do before anyone clicks: open a registered fixture and, with `teach`, open
// the teach interaction on it. Pure. Reads the query in both places it can arrive:
//
//   /review?fixture=shipping&teach=1          (the server answers with the shell; the shell turns it into the next form)
//   /#/review?fixture=shipping&teach=1        (hash route; the query is part of the hash)
//
// `fixture` is one of the registered fixture ids (archive.mjs FIXTURE_IDS). `teach` is on for any value except
// 0, false, no and off; a bare `?teach` is on and an absent `teach` is off. Everything else in the query is ignored,
// so existing URLs (/review, /review/new, ?view=, ?loom=, #loom/...) behave exactly as before.
import { isFixtureId } from './archive.mjs';

const OFF = new Set(['0', 'false', 'no', 'off']);

/** The query parameters of a location: the hash route's query first, then the real query string. */
function paramsOf({ search = '', hash = '', query = '' } = {}) {
  const fromHash = (() => {
    const h = String(hash ?? '');
    const q = h.indexOf('?');
    return q < 0 ? '' : h.slice(q + 1).split('#')[0];
  })();
  const out = new URLSearchParams();
  for (const src of [query, fromHash, search]) {
    for (const [k, v] of new URLSearchParams(String(src ?? '').replace(/^\?/, ''))) if (!out.has(k)) out.set(k, v);
  }
  return out;
}

/**
 * @returns {{fixture: string|null, requested: string|null, teach: boolean}}
 *   `requested` is the raw `fixture` value (so an unknown name can be reported); `fixture` is it only when registered.
 */
export function readIntent(loc = {}) {
  const p = paramsOf(loc);
  const requested = p.has('fixture') ? p.get('fixture').trim() : null;
  const teach = p.has('teach') && !OFF.has(p.get('teach').trim().toLowerCase());
  return { fixture: requested && isFixtureId(requested) ? requested : null, requested: requested || null, teach };
}
