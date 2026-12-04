// Controlled, read-only Git reader for `impact --git`. Loaded only by that command.
//
// Only `rev-parse` and `cat-file blob` are ever run, never with a user-supplied option word: the revision is a commit
// id this module resolved itself, and the path is joined to it as `<commit>:<path>`. Nothing is created, staged,
// committed or fetched, and optional index locks are disabled. A caller (or a test) can pass its own reader with the
// same three methods to dispatchPublic({ git }), which is how the tests avoid needing a repository with a commit.
//
//   toplevel(dir)             -> absolute work tree root, or null when dir is not inside a work tree
//   head(top)                 -> full commit id of HEAD, or null when there is no commit yet (an unborn repository)
//   read(top, commit, relPath)-> file text at that commit, or null when the path is not in it
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { PublicError } from './public-common.mjs';

const MAX_BYTES = 8 * 1024 * 1024;

function git(cwd, args) {
  const r = spawnSync('git', args, {
    cwd, encoding: 'utf8', maxBuffer: MAX_BYTES, windowsHide: true, timeout: 20_000,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
  });
  if (r.error) throw new PublicError('git-unavailable', `Cannot run git: ${r.error.code ?? r.error.message}. Nothing was changed.`, {}, 2);
  return r;
}

export const defaultGit = Object.freeze({
  toplevel(dir) {
    const r = git(dir, ['rev-parse', '--show-toplevel']);
    return r.status === 0 && r.stdout.trim() ? path.resolve(r.stdout.trim()) : null;
  },
  head(top) {
    const r = git(top, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
    return r.status === 0 && /^[0-9a-f]{40,64}$/.test(r.stdout.trim()) ? r.stdout.trim() : null;
  },
  read(top, commit, rel) {
    if (!/^[0-9a-f]{40,64}$/.test(commit)) throw new PublicError('bad-revision', 'The revision must be a commit id.');
    const r = git(top, ['cat-file', 'blob', `${commit}:${rel}`]);
    return r.status === 0 ? r.stdout.replace(/^\uFEFF/, '') : null;
  },
});

const real = (p) => { try { return realpathSync.native(p); } catch { return path.resolve(p); } };

/** Find the work tree and immutable HEAD that hold `file`. Throws a coded error with a plain message when there is none. */
export function locate(reader, file) {
  const top = reader.toplevel(path.dirname(file));
  if (!top) throw new PublicError('git-not-a-repository', `${file} is not inside a Git work tree, so there is no HEAD to compare with. Nothing was changed.`, { file });
  const head = reader.head(top);
  if (!head) {
    throw new PublicError('git-no-revision', `No revision HEAD in ${top}: the repository has no commits yet, so there is no committed copy of ${path.basename(file)} to compare with. Nothing was created or changed.`, { top, revision: 'HEAD' });
  }
  const topReal = real(top);
  return { top, head, rel: (f) => path.relative(topReal, real(f)).split(path.sep).join('/') };
}
