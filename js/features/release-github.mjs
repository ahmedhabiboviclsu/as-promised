// Read-only, pinned GitHub observations. Browser and Node safe. The caller injects `fetch`.
//
// Only unauthenticated GET requests to https://api.github.com are made. No token is ever sent,
// because the question "is this public" must be answered the way a judge sees it.
// Order: repository -> commit (revision resolved to a full SHA) -> tree of THAT commit -> .gitignore
// blob by SHA. After the SHA is known every request is addressed by SHA, so a branch that moves
// during collection cannot mix two revisions.
import {
  ReleaseInputError, observation, observeTree, makeEvidence,
} from './release-core.mjs';

export const API = 'https://api.github.com';
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const FULL_SHA_REQUEST = /^[0-9a-fA-F]{40}$/;
const MAX_IGNORE_BYTES = 1024 * 1024;
/** Detail of a license GitHub did not identify. */
const NO_RECOGNIZED_LICENSE = 'GitHub returned no recognized SPDX license on its default branch.';
/** Largest reply body read for one request. A recursive tree of a large repository is the biggest reply. */
export const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

export function parseRepoSlug(slug) {
  const m = /^([^/\s]+)\/([^/\s]+)$/.exec(String(slug ?? '').trim());
  if (!m || !OWNER_RE.test(m[1]) || !REPO_RE.test(m[2]) || m[2] === '.' || m[2] === '..') {
    throw new ReleaseInputError(`"${String(slug ?? '').slice(0, 80)}" is not an owner/repo name.`, 'bad-repo');
  }
  return { owner: m[1], repo: m[2].replace(/\.git$/i, '') };
}

export function checkRevision(rev) {
  if (rev == null || rev === '') return null;
  const r = String(rev);
  // eslint-disable-next-line no-control-regex
  if (r.length > 200 || /[\u0000-\u0020\u007f~^:?*[\\]/.test(r) || r.startsWith('-') || r.includes('..')) {
    throw new ReleaseInputError('Revision must be a branch, tag or commit name without spaces or special characters.', 'bad-revision');
  }
  return r;
}

/** Read at most `max` bytes of a body as text. Returns { text } or { tooLarge: true }. */
async function readBounded(res, max) {
  const declared = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > max) return { tooLarge: true };
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) { try { await reader.cancel(); } catch { /* already closed */ } return { tooLarge: true }; }
      chunks.push(value);
    }
    const all = new Uint8Array(total);
    let o = 0;
    for (const c of chunks) { all.set(c, o); o += c.byteLength; }
    return { text: new TextDecoder().decode(all) };
  }
  const text = typeof res.text === 'function' ? await res.text() : JSON.stringify(await res.json());
  return text.length > max ? { tooLarge: true } : { text };
}

async function getJson(fetchImpl, path) {
  const url = `${API}${path}`;
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'GET', redirect: 'follow', credentials: 'omit', cache: 'no-store',
      headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
      ...(typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? { signal: AbortSignal.timeout(20000) } : {}),
    });
  } catch (e) {
    return { ok: false, status: 0, unavailable: true, why: `network error: ${e?.message ?? e}` };
  }
  if (res.url && !String(res.url).startsWith(`${API}/`)) return { ok: false, status: res.status ?? 0, why: 'the response came from a host other than api.github.com' };
  let json = null;
  let tooLarge = false;
  try {
    const body = await readBounded(res, MAX_RESPONSE_BYTES);
    if (body.tooLarge) tooLarge = true; else json = JSON.parse(body.text);
  } catch { /* body is not JSON */ }
  if (tooLarge) return { ok: false, status: res.status ?? 0, why: `the reply is larger than ${MAX_RESPONSE_BYTES} bytes and was not read` };
  const remaining = res.headers?.get?.('x-ratelimit-remaining');
  const limited = (res.status === 403 || res.status === 429) && (remaining === '0' || res.status === 429 || /rate limit/i.test(json?.message ?? ''));
  const reset = Number(res.headers?.get?.('x-ratelimit-reset'));
  const resetAt = limited && Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000).toISOString() : null;
  // Retry-After as GitHub sent it: a count of seconds or an HTTP date. Only kept for a limited reply.
  const retryRaw = limited ? res.headers?.get?.('retry-after') : null;
  const retryAfter = retryRaw ? String(retryRaw).replace(/[^\x20-\x7e]/g, '').trim().slice(0, 60) || null : null;
  return {
    ok: !!res.ok, status: res.status, json, limited, resetAt, retryAfter, unavailable: res.status >= 500,
    why: res.ok ? null : `HTTP ${res.status}${json?.message ? ` (${String(json.message).slice(0, 120)})` : ''}`,
  };
}
/** The Retry-After part of a rate-limit message, or nothing when GitHub sent no header. */
function retryText(r) {
  if (!r.retryAfter) return '';
  return ` Retry after ${/^\d+$/.test(r.retryAfter) ? `${r.retryAfter} seconds` : r.retryAfter}.`;
}
function decodeBase64(b64) {
  const bin = atob(String(b64).replace(/\s/g, ''));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/**
 * Collect evidence for owner/repo at `revision` (branch, tag, SHA; default branch when omitted).
 * Never throws for network or API trouble: those become `unknown` observations plus source issues.
 * Throws ReleaseInputError only for a malformed owner/repo/revision.
 */
export async function collectGithub({ slug, owner, repo, revision = null, fetch: fetchImpl, now = () => new Date().toISOString() }) {
  if (typeof fetchImpl !== 'function') throw new ReleaseInputError('collectGithub needs a fetch function.', 'no-fetch');
  if (slug) ({ owner, repo } = parseRepoSlug(slug)); else parseRepoSlug(`${owner}/${repo}`);
  const requested = checkRevision(revision);
  const issues = [];
  const issue = (severity, code, message) => issues.push({ severity, code, message });
  const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const collectedAt = now();
  let repository = `${owner}/${repo}`;
  const obs = {};
  const set = (id, status, detail) => { obs[id] = observation(id, status, detail); };
  const allUnknown = (why) => {
    for (const id of ['licenseFile', 'kiroTree', 'readme', 'ignoreReview']) set(id, 'unknown', why);
  };
  const finish = (revision = null) => makeEvidence({
    type: 'github', repository, remote: `https://github.com/${repository}`, requestedRevision: requested, revision, collectedAt, issues, observations: Object.values(obs),
  });

  // 1. repository (visibility, license as GitHub reports it)
  const r = await getJson(fetchImpl, base);
  if (!r.ok || !r.json || typeof r.json !== 'object') {
    const why = r.limited ? `GitHub rate-limited this unauthenticated request. Try again later${r.resetAt ? ` (the limit resets at ${r.resetAt})` : ''}.${retryText(r)}`
      : r.status === 404 ? 'GitHub answered 404 without sign-in. The repository is private, was renamed or deleted, or the name is wrong; these cannot be told apart.'
        : r.unavailable ? `GitHub was unavailable (${r.why}). Nothing was determined; try again later.`
          : `The repository could not be read (${r.why}).`;
    issue(r.limited || r.unavailable ? 'warning' : 'blocker', r.limited ? 'rate-limited' : r.unavailable ? 'github-unavailable' : 'repository-unreadable', why);
    set('publicRepo', 'unknown', why);
    set('githubLicense', 'unknown', 'The repository could not be read.');
    allUnknown('The repository could not be read, so its files were not inspected.');
    return finish();
  }
  const rj = r.json;
  if (typeof rj.full_name === 'string' && rj.full_name.toLowerCase() === repository.toLowerCase()) repository = rj.full_name;
  if (typeof rj.private !== 'boolean') set('publicRepo', 'unknown', 'GitHub reply had no "private" field.');
  else if (rj.private) set('publicRepo', 'missing', `GitHub reports the repository is ${rj.visibility ?? 'private'}.`);
  else set('publicRepo', 'found', `Readable without sign-in; GitHub reports visibility ${rj.visibility ?? 'public'}${rj.archived ? ' and the repository is archived' : ''}.`);
  const note = ' GitHub reports this for the default branch, not for the revision above.';
  if (!('license' in rj)) set('githubLicense', 'unknown', 'GitHub reply had no "license" field.');
  // A license GitHub did not identify (null, no SPDX id, NOASSERTION, NONE) is an unknown observation, not a missing one.
  else if (rj.license === null) set('githubLicense', 'unknown', NO_RECOGNIZED_LICENSE);
  else if (typeof rj.license?.spdx_id !== 'string' || !rj.license.spdx_id.trim() || ['NOASSERTION', 'NONE'].includes(rj.license.spdx_id)) set('githubLicense', 'unknown', NO_RECOGNIZED_LICENSE);
  else set('githubLicense', 'found', `${rj.license.spdx_id} (${rj.license.name ?? 'name not given'}).${note}`);

  // 2. resolve revision to a commit SHA
  const ref = requested ?? rj.default_branch;
  if (!ref || typeof ref !== 'string') {
    issue('warning', 'no-revision', 'No revision was given and GitHub reported no default branch (the repository may be empty).');
    allUnknown('There is no commit to inspect.');
    return finish();
  }
  const c = await getJson(fetchImpl, `${base}/commits/${encodeURIComponent(ref)}`);
  const sha = c.json?.sha;
  const treeSha = c.json?.commit?.tree?.sha;
  if (!c.ok || !SHA_RE.test(sha ?? '') || !SHA_RE.test(treeSha ?? '')) {
    const why = c.limited ? `GitHub rate-limited this request${c.resetAt ? ` (the limit resets at ${c.resetAt})` : ''}.${retryText(c)}` : c.unavailable ? `GitHub was unavailable (${c.why}).` : c.status === 404 || c.status === 422 ? `Revision "${ref}" was not found.` : c.status === 409 ? 'The repository is empty.' : `The commit could not be read (${c.why ?? 'unexpected reply'}).`;
    issue(c.limited || c.unavailable ? 'warning' : 'blocker', c.limited ? 'rate-limited' : c.unavailable ? 'github-unavailable' : 'revision-unreadable', why);
    allUnknown(why);
    return finish();
  }

  // A full commit SHA was asked for: GitHub must answer with that very commit, or nothing below is read.
  if (FULL_SHA_REQUEST.test(ref) && sha !== ref.toLowerCase()) {
    const why = `GitHub answered with commit ${sha} for the requested ${ref}. Nothing was read from it.`;
    issue('blocker', 'revision-mismatch', why);
    allUnknown(why);
    return finish();
  }

  // 3. tree of that exact commit
  const t = await getJson(fetchImpl, `${base}/git/trees/${treeSha}?recursive=1`);
  if (t.ok && typeof t.json?.sha === 'string' && t.json.sha !== treeSha) {
    const why = `GitHub answered with tree ${t.json.sha} instead of the tree ${treeSha} of commit ${sha}. Nothing was read from it.`;
    issue('blocker', 'tree-mismatch', why);
    allUnknown(why);
    return finish(sha);
  }
  if (!t.ok || !Array.isArray(t.json?.tree)) {
    const why = t.limited ? `GitHub rate-limited this request${t.resetAt ? ` (the limit resets at ${t.resetAt})` : ''}.${retryText(t)}` : t.unavailable ? `GitHub was unavailable (${t.why}).` : `The file listing could not be read (${t.why ?? 'unexpected reply'}).`;
    issue(t.limited || t.unavailable ? 'warning' : 'blocker', t.limited ? 'rate-limited' : t.unavailable ? 'github-unavailable' : 'tree-unreadable', why);
    allUnknown(why);
    return finish(sha);
  }
  const entries = t.json.tree
    .filter((e) => e && typeof e.path === 'string' && ['blob', 'tree', 'commit'].includes(e.type))
    .map((e) => ({ path: e.path, type: e.type, size: Number.isFinite(e.size) ? e.size : null, sha: e.sha }));
  const truncated = t.json.truncated === true;
  if (truncated) issue('warning', 'tree-truncated', 'GitHub truncated the file listing because the repository is large. Absence of a file is reported as unknown.');

  // 4. root .gitignore by blob SHA
  let gitignore = { state: 'absent' };
  const gi = entries.find((e) => e.path === '.gitignore' && e.type === 'blob');
  if (gi) {
    if ((gi.size ?? 0) > MAX_IGNORE_BYTES) gitignore = { state: 'unreadable', why: 'file is larger than 1 MB' };
    else {
      const b = await getJson(fetchImpl, `${base}/git/blobs/${gi.sha}`);
      if (b.ok && b.json?.encoding === 'base64' && typeof b.json.content === 'string') {
        try { gitignore = { state: 'text', text: decodeBase64(b.json.content) }; } catch { gitignore = { state: 'unreadable', why: 'content is not valid base64' }; }
      } else gitignore = { state: 'unreadable', why: b.limited ? 'rate-limited' : (b.why ?? 'unexpected reply') };
    }
  } else if (truncated) gitignore = { state: 'unreadable', why: 'file listing truncated' };
  for (const o of observeTree({ entries, truncated, gitignore })) obs[o.id] = o;
  return finish(sha);
}
