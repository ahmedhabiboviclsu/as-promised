// Read-only API for the airline policy changes view (web/public/js/features/guided-timeline.mjs).
//
//   GET /api/policy-timeline/view  -> policy-timeline/1: the original, reviewed and early R2 amendment views, and both
//                                     temporary precedence options for the LA-204 dispute (guided/timeline.mjs).
//
// Everything is evaluated per request by the shared catalog checker from the released books. The handler writes nothing,
// takes no input that changes a result, and has no side effect, so returning to the original needs no cleanup.
// Failures reply { error: { code, message } }.
import { buildTimeline } from '../../guided/timeline.mjs';

export const API_PREFIXES = ['/api/policy-timeline/'];
export const TIMELINE_PREFIX = API_PREFIXES[0];

/** Pure handler. @returns {{status:number, body:object, allow?:string}} */
export function handleTimelineApi({ method = 'GET', path }) {
  const route = String(path).replace(/\/+$/, '');
  if (!String(path).startsWith(TIMELINE_PREFIX)) return { status: 404, body: { error: { code: 'not_found', message: 'Not a policy timeline endpoint.' } } };
  if (method !== 'GET' && method !== 'HEAD') return { status: 405, allow: 'GET, HEAD', body: { error: { code: 'method_not_allowed', message: 'This endpoint is read-only.' } } };
  if (route !== `${TIMELINE_PREFIX}view`) return { status: 404, body: { error: { code: 'not_found', message: 'There is no such policy timeline endpoint.' } } };
  try {
    return { status: 200, body: buildTimeline() };
  } catch (e) {
    return { status: 503, body: { error: { code: 'timeline_unavailable', message: `The policy timeline cannot be evaluated: ${String(e?.message ?? e)}` } } };
  }
}

/** Node http adapter. Returns false (and writes nothing) when the path is not under /api/policy-timeline/. */
export async function handleNodeRequest(req, res) {
  const { pathname } = new URL(req.url ?? '/', 'http://localhost');
  if (!pathname.startsWith(TIMELINE_PREFIX)) return false;
  const r = handleTimelineApi({ method: req.method, path: pathname });
  const text = JSON.stringify(r.body);
  res.writeHead(r.status, {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(text), ...(r.allow ? { Allow: r.allow } : {}),
  });
  res.end(req.method === 'HEAD' ? undefined : text);
  return true;
}
