// Open the revisions named on the command line. Read-only: nothing here writes, stages or commits.
import { lstatSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve as resolvePath } from 'node:path';
import { sha256, safePath } from './util.mjs';
import { gitRevisionSource, MAX_FILE_BYTES } from './sources.mjs';

const FULL_SHA = /^[0-9a-f]{40}$/;
const SKIP_DIRS = new Set(['.git', 'node_modules']);

function decode(buf) {
  try { return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(buf) }; } catch { return { ok: false }; }
}

/**
 * A tree on disk: a base and a head folder, or the working folder of a repository that has no commits yet.
 * Regular files only. Symbolic links and special files are skipped, `.git` and `node_modules` are not entered.
 * A file over `maxBytes` is listed but cannot be read. The folder is never written.
 */
export function directoryRevisionSource({ dir, label, maxBytes = MAX_FILE_BYTES, maxFiles = 50000 }) {
  const root = resolvePath(dir);
  const name = label ?? String(dir);
  let listing = null;
  const unavailable = (reason) => ({ status: 'unavailable', reason });
  const walk = (rel, out) => {
    for (const e of readdirSync(rel === '' ? root : join(root, ...rel.split('/')), { withFileTypes: true })) {
      const r = rel === '' ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(r, out); } else if (e.isFile() && safePath(r)) {
        if (out.length >= maxFiles) throw new Error(`more than ${maxFiles} files`);
        out.push(r);
      }
    }
  };
  const api = {
    async resolve() {
      try { if (!statSync(root).isDirectory()) return unavailable(`${name} is not a directory`); } catch (e) { return unavailable(`cannot open ${name}: ${e.code ?? e.message}`); }
      return { status: 'ok', commit: name };
    },
    async list() {
      if (listing) return { status: 'ok', entries: listing };
      try {
        const paths = [];
        walk('', paths);
        listing = paths.sort().map((path) => {
          const full = join(root, ...path.split('/'));
          const size = lstatSync(full).size;
          return { path, id: size > maxBytes ? `size:${size}` : `sha256:${sha256(readFileSync(full))}` };
        });
        return { status: 'ok', entries: listing };
      } catch (e) { return unavailable(`cannot list ${name}: ${e.code ?? e.message}`); }
    },
    async read(path) {
      if (!safePath(path)) return unavailable(`unsafe path ${JSON.stringify(path)}`);
      const l = await api.list();
      if (l.status !== 'ok') return l;
      if (!l.entries.some((e) => e.path === path)) return { status: 'missing' };
      try {
        const full = join(root, ...path.split('/'));
        const st = lstatSync(full);
        if (!st.isFile()) return unavailable(`${path} is not a regular file`);
        if (st.size > maxBytes) return unavailable(`${path} is ${st.size} bytes, over the ${maxBytes} byte limit`);
        const buf = readFileSync(full);
        const d = decode(buf);
        if (!d.ok) return unavailable(`${path} is not valid UTF-8`);
        return { status: 'ok', text: d.text, id: `sha256:${sha256(buf)}` };
      } catch (e) { return unavailable(`cannot read ${path}: ${e.code ?? e.message}`); }
    },
  };
  return api;
}

/**
 * Open a revision named on the command line: a full 40-character SHA (a commit, or a tree for a repository that
 * has no commits) read with read-only git plumbing from `repo`, or the path of a folder.
 */
export function openRevision(spec, { repo = '.', git = 'git' } = {}) {
  if (typeof spec === 'string' && FULL_SHA.test(spec)) return gitRevisionSource({ repo, commit: spec, git });
  if (typeof spec === 'string' && spec !== '') {
    let isDir = false;
    try { isDir = statSync(spec).isDirectory(); } catch { /* not a folder */ }
    if (isDir) return directoryRevisionSource({ dir: spec, label: spec });
  }
  const reason = `${JSON.stringify(spec)} is neither a full 40-character SHA nor an existing folder`;
  const no = async () => ({ status: 'unavailable', reason });
  return { resolve: no, list: no, read: no };
}
