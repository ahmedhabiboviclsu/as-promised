// Read adapters. A revision source gives the report immutable data and nothing else:
//
//   resolve(): Promise<{status:'ok', commit} | {status:'unavailable', reason}>
//   list():    Promise<{status:'ok', entries:[{path, id}]} | {status:'unavailable', reason}>
//   read(path):Promise<{status:'ok', text, id} | {status:'missing'} | {status:'unavailable', reason}>
//
// `id` names the exact content (a Git blob id, or a SHA-256 for fixtures), so two revisions can be compared
// without reading both files. Any object with this shape is a valid test double. Nothing here can write.
import { execFileSync } from 'node:child_process';
import { sha256, safePath } from './util.mjs';

export const MAX_FILE_BYTES = 1024 * 1024;
const FULL_SHA = /^[0-9a-f]{40}$/;
/** The only Git subcommands the local adapter will run. All read from the object database. */
export const GIT_READ_COMMANDS = Object.freeze(['rev-parse', 'ls-tree', 'cat-file']);

function decode(buf) {
  try { return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(buf) }; } catch { return { ok: false }; }
}

/**
 * Read-only local Git at one full commit SHA. Files are read by blob id from the commit's tree, so the
 * working tree, the index, hooks and refs are never involved. `exec(args)` replaces the git process in tests;
 * it receives the arguments after `-C repo` and returns a Buffer or string, or throws.
 */
export function gitRevisionSource({ repo = '.', commit, exec, git = 'git', maxBytes = MAX_FILE_BYTES }) {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1' };
  const run = (args) => {
    if (!GIT_READ_COMMANDS.includes(args[0])) throw new Error(`refusing to run git ${args[0]}`);
    if (exec) return Buffer.from(exec(args));
    return execFileSync(git, ['-C', repo, ...args], { env, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  };
  const bad = typeof commit !== 'string' || !FULL_SHA.test(commit);
  let tree = null;
  const unavailable = (reason) => ({ status: 'unavailable', reason });
  const firstLine = (e) => String((e.stderr && e.stderr.toString()) || e.message || e).trim().split('\n')[0];

  const api = {
    async resolve() {
      if (bad) return unavailable('a revision must be a full 40-character lowercase commit or tree SHA');
      try {
        // A commit, or a bare tree id: a repository with no commits can still be read from a tree.
        let got;
        try { got = run(['rev-parse', '--verify', '--end-of-options', `${commit}^{commit}`]).toString('utf8').trim(); } catch {
          got = run(['rev-parse', '--verify', '--end-of-options', `${commit}^{tree}`]).toString('utf8').trim();
        }
        if (got !== commit) return unavailable(`revision resolved to ${got}, not ${commit}`);
        return { status: 'ok', commit };
      } catch (e) { return unavailable(`git could not resolve ${commit}: ${firstLine(e)}`); }
    },
    async list() {
      if (bad) return unavailable('a revision must be a full 40-character lowercase commit or tree SHA');
      if (tree) return { status: 'ok', entries: tree.entries };
      try {
        const raw = run(['ls-tree', '-r', '-z', '--full-tree', commit]).toString('utf8');
        const entries = [];
        for (const rec of raw.split('\0')) {
          if (!rec) continue;
          const tab = rec.indexOf('\t');
          const [mode, type, id] = rec.slice(0, tab).split(' ');
          const path = rec.slice(tab + 1);
          // Regular files only: skip symlinks (120000) and submodules (commit entries).
          if (type !== 'blob' || (mode !== '100644' && mode !== '100755') || !FULL_SHA.test(id) || !safePath(path)) continue;
          entries.push({ path, id });
        }
        entries.sort((a, b) => (a.path < b.path ? -1 : 1));
        tree = { entries, ids: new Map(entries.map((e) => [e.path, e.id])) };
        return { status: 'ok', entries };
      } catch (e) { return unavailable(`git could not list ${commit}: ${firstLine(e)}`); }
    },
    async read(path) {
      if (!safePath(path)) return unavailable(`unsafe path ${JSON.stringify(path)}`);
      const l = await api.list();
      if (l.status !== 'ok') return l;
      const id = tree.ids.get(path);
      if (!id) return { status: 'missing' };
      try {
        const size = Number(run(['cat-file', '-s', id]).toString('utf8').trim());
        if (!Number.isFinite(size) || size > maxBytes) return unavailable(`${path} is ${size} bytes, over the ${maxBytes} byte limit`);
        const d = decode(run(['cat-file', 'blob', id]));
        if (!d.ok) return unavailable(`${path} is not valid UTF-8`);
        return { status: 'ok', text: d.text, id };
      } catch (e) { return unavailable(`git could not read ${path}: ${firstLine(e)}`); }
    },
  };
  return api;
}

function deepFreeze(o) { for (const v of Object.values(o)) if (v && typeof v === 'object') deepFreeze(v); return Object.freeze(o); }

/**
 * Immutable in-memory revision: `files` maps path to text. The copy is frozen, so a reader cannot alter it.
 * `unreadable` ({path: reason}) makes chosen paths report unavailable, for tests and for the web mount.
 */
export function fixtureRevisionSource({ commit, files = {}, unreadable = {}, maxBytes = MAX_FILE_BYTES } = {}) {
  const data = deepFreeze({ files: { ...files }, unreadable: { ...unreadable } });
  const entries = [...new Set([...Object.keys(data.files), ...Object.keys(data.unreadable)])].filter(safePath)
    .map((path) => ({ path, id: Object.hasOwn(data.files, path) ? `sha256:${sha256(String(data.files[path]))}` : 'unreadable' })).sort((a, b) => (a.path < b.path ? -1 : 1));
  return {
    async resolve() { return typeof commit === 'string' && commit !== '' ? { status: 'ok', commit } : { status: 'unavailable', reason: 'fixture has no commit label' }; },
    async list() { return { status: 'ok', entries: entries.map((e) => ({ ...e })) }; },
    async read(path) {
      if (!safePath(path)) return { status: 'unavailable', reason: `unsafe path ${JSON.stringify(path)}` };
      if (Object.hasOwn(data.unreadable, path)) return { status: 'unavailable', reason: data.unreadable[path] };
      if (!Object.hasOwn(data.files, path)) return { status: 'missing' };
      const text = String(data.files[path]);
      if (Buffer.byteLength(text) > maxBytes) return { status: 'unavailable', reason: `${path} is over the ${maxBytes} byte limit` };
      return { status: 'ok', text, id: `sha256:${sha256(text)}` };
    },
  };
}
