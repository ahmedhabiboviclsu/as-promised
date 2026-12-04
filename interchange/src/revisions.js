import { execFileSync } from 'node:child_process';

/**
 * A revision source pins one revision and reads files from it. Two implementations:
 * local Git (read-only plumbing commands only) and public GitHub (HTTPS GET only).
 *
 * Interface (both implementations):
 *   resolve():  Promise<{status:'ok', commit, tree, parents?, subject?, repository, requested}
 *                      | {status:'unavailable', reason}>
 *   readFile(path): Promise<{status:'ok', text} | {status:'missing'} | {status:'unavailable', reason}>
 * Any object with that shape works as a test double.
 */

const SHA = /^[0-9a-f]{40}$/;

function safePath(p) {
  return typeof p === 'string' && p !== '' && !p.startsWith('/') && !p.split('/').some((s) => s === '..' || s === '') && !p.includes('\\') && !p.includes('\0');
}

/**
 * Read-only local Git. Only runs rev-parse, ls-tree, cat-file and show. It never touches the
 * index, refs, config or objects. GIT_OPTIONAL_LOCKS=0 stops Git taking optional locks.
 * @param {{repo?: string, rev: string, git?: string, exec?: (args:string[])=>string|Buffer}} o\n *   exec replaces the git process (test double); it receives the git arguments after -C repo and should throw on failure.
 */
export function localGitSource({ repo = process.cwd(), rev, git = 'git', exec }) {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' };
  const run = exec ? (args) => Buffer.from(exec(args)) : (args) => execFileSync(git, ['-C', repo, ...args], { env, encoding: 'buffer', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  const bad = typeof rev !== 'string' || rev === '' || rev.startsWith('-') || /[\0\n]/.test(rev);
  let pinned = null;
  return {
    async resolve() {
      if (bad) return { status: 'unavailable', reason: `invalid revision ${JSON.stringify(rev)}` };
      try {
        const commit = run(['rev-parse', '--verify', '--end-of-options', `${rev}^{commit}`]).toString('utf8').trim();
        const tree = run(['rev-parse', '--verify', '--end-of-options', `${commit}^{tree}`]).toString('utf8').trim();
        const [parents, subject] = run(['show', '-s', '--format=%P%x00%s', commit]).toString('utf8').replace(/\n$/, '').split('\0');
        pinned = commit;
        return { status: 'ok', repository: 'local', requested: rev, commit, tree, parents: parents ? parents.split(' ') : [], subject };
      } catch (e) {
        return { status: 'unavailable', reason: `git could not resolve ${JSON.stringify(rev)}: ${firstLine(e)}` };
      }
    },
    async readFile(path) {
      if (!safePath(path)) return { status: 'unavailable', reason: `unsafe path ${JSON.stringify(path)}` };
      if (!pinned) { const r = await this.resolve(); if (r.status !== 'ok') return r; }
      try {
        const entry = run(['ls-tree', pinned, '--', path]).toString('utf8').trim();
        if (!entry) return { status: 'missing' };
        const [meta] = entry.split('\t');
        if (meta.split(' ')[1] !== 'blob') return { status: 'unavailable', reason: `${path} is not a regular file` };
        return { status: 'ok', text: run(['cat-file', 'blob', `${pinned}:${path}`]).toString('utf8') };
      } catch (e) {
        return { status: 'unavailable', reason: `git could not read ${path}: ${firstLine(e)}` };
      }
    },
  };
}

function firstLine(e) {
  const msg = (e.stderr && e.stderr.toString()) || e.message || String(e);
  return msg.trim().split('\n')[0];
}

/**
 * Parse a public GitHub revision URL.
 * Accepted: https://github.com/OWNER/REPO/commit/SHA, https://github.com/OWNER/REPO/tree/REF.
 * REF is everything after /tree/ (it may contain slashes). Returns null for anything else.
 */
export function parseGitHubUrl(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'https:' || u.hostname !== 'github.com' || u.username || u.password || u.port) return null;
  const m = /^\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\/(commit|tree)\/(.+?)\/?$/.exec(u.pathname);
  if (!m) return null;
  const ref = decodeURIComponent(m[4]);
  if (ref.startsWith('-') || ref.includes('..') || /[\0\s]/.test(ref)) return null;
  if (m[3] === 'commit' && !/^[0-9a-fA-F]{7,40}$/.test(ref)) return null;
  return { owner: m[1], repo: m[2].replace(/\.git$/, ''), ref };
}

/**
 * Public GitHub revision. Uses GET only, no credentials. `fetchImpl` defaults to global fetch;
 * pass a double for offline tests. Files are read at the resolved commit SHA, not the ref.
 */
export function githubSource({ url, fetchImpl = globalThis.fetch }) {
  const parsed = parseGitHubUrl(url);
  let pinned = null;
  const get = async (u) => {
    if (typeof fetchImpl !== 'function') throw new Error('no fetch available');
    return fetchImpl(u, { headers: { 'user-agent': 'interchange-preflight', accept: 'application/vnd.github+json' }, redirect: 'error' });
  };
  return {
    async resolve() {
      if (!parsed) return { status: 'unavailable', reason: `not a supported GitHub revision URL: ${JSON.stringify(url)}` };
      const { owner, repo, ref } = parsed;
      try {
        const res = await get(`https://api.github.com/repos/${owner}/${repo}/commits/${encodeURIComponent(ref)}`);
        if (!res.ok) return { status: 'unavailable', reason: `GitHub API answered HTTP ${res.status} for ${owner}/${repo}@${ref}` };
        const j = await res.json();
        if (!SHA.test(j.sha || '') || !SHA.test((j.commit && j.commit.tree && j.commit.tree.sha) || '')) return { status: 'unavailable', reason: 'GitHub API reply lacked commit or tree SHA' };
        pinned = j.sha;
        return {
          status: 'ok', repository: `${owner}/${repo}`, requested: ref, commit: j.sha, tree: j.commit.tree.sha,
          parents: (j.parents || []).map((p) => p.sha), subject: String(j.commit.message || '').split('\n')[0],
        };
      } catch (e) {
        return { status: 'unavailable', reason: `GitHub request failed: ${e.message}` };
      }
    },
    async readFile(path) {
      if (!safePath(path)) return { status: 'unavailable', reason: `unsafe path ${JSON.stringify(path)}` };
      if (!parsed) return { status: 'unavailable', reason: 'unsupported GitHub URL' };
      if (!pinned) { const r = await this.resolve(); if (r.status !== 'ok') return r; }
      try {
        const res = await get(`https://raw.githubusercontent.com/${parsed.owner}/${parsed.repo}/${pinned}/${path.split('/').map(encodeURIComponent).join('/')}`);
        if (res.status === 404) return { status: 'missing' };
        if (!res.ok) return { status: 'unavailable', reason: `raw file fetch answered HTTP ${res.status}` };
        return { status: 'ok', text: await res.text() };
      } catch (e) {
        return { status: 'unavailable', reason: `GitHub request failed: ${e.message}` };
      }
    },
  };
}

/** Choose a source for a spec: a GitHub URL, or a local Git revision in `repo`. */
export function openRevision(spec, { repo, fetchImpl, git, exec } = {}) {
  if (/^https?:\/\//i.test(spec)) return githubSource({ url: spec, fetchImpl });
  return localGitSource({ repo, rev: spec, git, exec });
}
