// Read-only collection from a local git repository (Node). Git is reached through an injected
// runner so tests use fixture data; the default runner starts `git` with a fixed allowlist.
//
// Nothing here initialises, stages, commits, fetches or writes. `status` is run with
// GIT_OPTIONAL_LOCKS=0 so it does not even refresh the index.
import { spawnSync } from 'node:child_process';
import { basename, resolve } from 'node:path';
import { ReleaseInputError, observation, observeTree, makeEvidence } from '../../web/public/js/features/release-core.mjs';

const ALLOWED = [
  ['rev-parse'], ['ls-tree'], ['cat-file'], ['status'], ['config', '--get'],
];
export function assertReadOnly(args) {
  const ok = ALLOWED.some((p) => p.every((x, i) => args[i] === x));
  if (!ok) throw new ReleaseInputError(`Refusing git ${args[0] ?? ''}: only read-only commands are allowed.`, 'not-read-only');
  if (args[0] === 'cat-file' && args[1] !== 'blob') throw new ReleaseInputError('Refusing git cat-file other than blob.', 'not-read-only');
  if (args[0] === 'status' && !args.includes('--porcelain=v1')) throw new ReleaseInputError('Refusing git status without --porcelain=v1.', 'not-read-only');
}

/** Default runner. Returns { code, stdout: Buffer, stderr: string }. */
export function systemGit(args, { cwd }) {
  const r = spawnSync('git', ['-c', 'core.fsmonitor=false', '-c', 'core.quotepath=off', ...args], {
    cwd, maxBuffer: 256 * 1024 * 1024, timeout: 60000, windowsHide: true,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', LC_ALL: 'C' },
  });
  if (r.error) return { code: 127, stdout: Buffer.alloc(0), stderr: r.error.message };
  return { code: r.status ?? 1, stdout: r.stdout ?? Buffer.alloc(0), stderr: String(r.stderr ?? '') };
}

export function sanitizeRemote(url) {
  if (!url) return null;
  const u = String(url).trim();
  return u.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]*@/i, '$1').slice(0, 300) || null;
}

export function parseLsTree(buf) {
  const text = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf);
  const out = [];
  for (const rec of text.split('\0')) {
    if (!rec) continue;
    const tab = rec.indexOf('\t');
    if (tab < 0) continue;
    const m = /^(\d+) (\w+) ([0-9a-f]+)\s+(-|\d+)$/.exec(rec.slice(0, tab));
    if (!m) continue;
    out.push({ path: rec.slice(tab + 1), type: m[2], sha: m[3], size: m[4] === '-' ? null : Number(m[4]) });
  }
  return out;
}

/**
 * @param {{cwd?:string, revision?:string|null, runGit?:Function, now?:()=>string}} o
 * `revision` null/omitted means HEAD. Throws ReleaseInputError when cwd is not a git repository
 * or the revision text is unsafe. A repository with no commit is NOT an error.
 */
export async function collectLocal({ cwd = process.cwd(), revision = null, runGit = systemGit, now = () => new Date().toISOString() } = {}) {
  const requested = revision == null || revision === '' ? null : String(revision);
  if (requested && (requested.startsWith('-') || /[\u0000-\u001f\u007f\s]/.test(requested) || requested.length > 200)) {
    throw new ReleaseInputError('Revision must be a commit, branch or tag name (no spaces, no leading dash).', 'bad-revision');
  }
  const git = (args) => {
    assertReadOnly(args);
    const r = runGit(args, { cwd });
    return { code: r.code, stderr: String(r.stderr ?? ''), stdout: Buffer.isBuffer(r.stdout) ? r.stdout : Buffer.from(String(r.stdout ?? ''), 'utf8') };
  };
  const text = (r) => r.stdout.toString('utf8').trim();
  // runGit may be async in other hosts; this module is synchronous by contract (see README).
  const issues = [];
  const issue = (severity, code, message) => issues.push({ severity, code, message });
  const collectedAt = now();

  const gd = git(['rev-parse', '--git-dir']);
  if (gd.code !== 0) throw new ReleaseInputError(`${resolve(cwd)} is not a git repository.`, 'not-a-repo');
  const top = git(['rev-parse', '--show-toplevel']);
  const repository = basename(top.code === 0 && text(top) ? text(top) : resolve(cwd)) || 'repository';
  const remoteR = git(['config', '--get', 'remote.origin.url']);
  const remote = remoteR.code === 0 ? sanitizeRemote(text(remoteR)) : null;

  const obs = {};
  const set = (id, status, detail) => { obs[id] = observation(id, status, detail); };
  set('publicRepo', 'unknown', `A local checkout cannot show whether the hosted repository is public${remote ? ` (origin is ${remote})` : ' (no origin remote is set)'}.`);
  set('githubLicense', 'unknown', 'GitHub was not asked; a local checkout cannot show what GitHub detects.');
  const unknownTree = (why) => { for (const id of ['licenseFile', 'kiroTree', 'readme', 'ignoreReview']) set(id, 'unknown', why); };

  const rev = git(['rev-parse', '--verify', '--quiet', `${requested ?? 'HEAD'}^{commit}`]);
  const sha = rev.code === 0 ? text(rev) : null;

  // Uncommitted work is reported either way: it is not part of what is inspected.
  let pending = null;
  if (git(['rev-parse', '--is-bare-repository']).stdout.toString().trim() !== 'true') {
    const st = git(['status', '--porcelain=v1', '-z', '--untracked-files=normal']);
    if (st.code === 0) pending = st.stdout.toString('utf8').split('\0').filter(Boolean).length;
  }

  if (!sha) {
    const headExists = git(['rev-parse', '--verify', '--quiet', 'HEAD']).code === 0;
    if (requested && headExists) {
      issue('blocker', 'revision-not-found', `Revision "${requested}" is not a commit in this repository.`);
      unknownTree(`Revision "${requested}" was not found.`);
    } else {
      issue('warning', 'no-commit', 'This repository has no commit yet. Only committed files can be inspected, and a submission needs a commit.');
      unknownTree(`No commit exists yet, so there is nothing committed to inspect.${pending ? ` The working tree has ${pending} path(s) that are not committed.` : ''}`);
    }
    if (pending) issue('info', 'uncommitted-paths', `${pending} path(s) in the working tree are untracked or changed. They are not part of any commit.`);
    return makeEvidence({ type: 'local', repository, remote, requestedRevision: requested, revision: null, collectedAt, issues, observations: Object.values(obs) });
  }

  if (pending) issue('warning', 'uncommitted-paths', `${pending} path(s) in the working tree are untracked or changed. Observations describe commit ${sha.slice(0, 12)}, not those paths.`);
  const lt = git(['ls-tree', '-r', '-l', '-z', sha]);
  if (lt.code !== 0) {
    issue('blocker', 'tree-unreadable', `git could not list the files of ${sha.slice(0, 12)}: ${lt.stderr.trim().slice(0, 200)}`);
    unknownTree('The committed files could not be listed.');
    return makeEvidence({ type: 'local', repository, remote, requestedRevision: requested, revision: sha, collectedAt, issues, observations: Object.values(obs) });
  }
  const entries = parseLsTree(lt.stdout);
  let gitignore = { state: 'absent' };
  const gi = entries.find((e) => e.path === '.gitignore' && e.type === 'blob');
  if (gi) {
    if ((gi.size ?? 0) > 1024 * 1024) gitignore = { state: 'unreadable', why: 'file is larger than 1 MB' };
    else {
      const b = git(['cat-file', 'blob', gi.sha]);
      gitignore = b.code === 0 ? { state: 'text', text: b.stdout.toString('utf8') } : { state: 'unreadable', why: b.stderr.trim().slice(0, 100) };
    }
  }
  for (const o of observeTree({ entries, truncated: false, gitignore })) obs[o.id] = o;
  return makeEvidence({ type: 'local', repository, remote, requestedRevision: requested, revision: sha, collectedAt, issues, observations: Object.values(obs) });
}
