import { readFileSync } from 'node:fs';

export const fixture = (name) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');

/** In-memory revision source implementing the revisions.js interface. */
export function memorySource({ commit, tree = 't'.repeat(40), files = {}, subject = 'test', unavailable = null }) {
  return {
    async resolve() {
      if (unavailable) return { status: 'unavailable', reason: unavailable };
      return { status: 'ok', repository: 'memory', requested: 'x', commit, tree, parents: [], subject };
    },
    async readFile(path) {
      if (unavailable) return { status: 'unavailable', reason: unavailable };
      return path in files ? { status: 'ok', text: files[path] } : { status: 'missing' };
    },
  };
}

/** Fake read-only git. `commits` maps rev names to {commit, tree, files}. Records every call. */
export function fakeGit(commits) {
  const calls = [];
  const exec = (args) => {
    calls.push(args);
    const [cmd, ...rest] = args;
    const byName = (s) => Object.entries(commits).find(([k, v]) => `${k}^{commit}` === s || v.commit === s);
    const byCommit = (c) => Object.values(commits).find((v) => v.commit === c);
    if (cmd === 'rev-parse') {
      const target = rest[rest.length - 1];
      if (target.endsWith('^{tree}')) return byCommit(target.slice(0, -7)).tree + '\n';
      const hit = byName(target);
      if (!hit) throw Object.assign(new Error('x'), { stderr: Buffer.from('fatal: bad revision\n') });
      return hit[1].commit + '\n';
    }
    if (cmd === 'show') return `${'p'.repeat(40)}\0subject line\n`;
    if (cmd === 'ls-tree') {
      const c = byCommit(rest[0]); const p = rest[rest.length - 1];
      return p in c.files ? `100644 blob ${'b'.repeat(40)}\t${p}\n` : '';
    }
    if (cmd === 'cat-file') {
      const [, spec] = [rest[0], rest[1]]; const i = spec.indexOf(':');
      return byCommit(spec.slice(0, i)).files[spec.slice(i + 1)];
    }
    throw new Error('unexpected git command ' + cmd);
  };
  return { exec, calls };
}
