// Test fixtures: injected git and GitHub data. Nothing here touches a real repository or network.

export const SHA_A = 'a'.repeat(40);
export const SHA_B = 'b'.repeat(40);
export const TREE_A = 'c'.repeat(40);
export const TREE_B = 'd'.repeat(40);

export const GOOD_FILES = [
  { path: 'LICENSE', size: 1070 },
  { path: 'README.md', size: 300 },
  { path: '.gitignore', size: 20, text: 'node_modules/\n*.log\n' },
  { path: '.kiro/specs/x/requirements.md', size: 10 },
  { path: '.kiro/steering/s.md', size: 10 },
  { path: '.kiro/hooks/h.json', size: 10 },
  { path: 'src/app.js', size: 99 },
];

/** Fake `runGit`. scenario: { name, remote, commits: { HEAD: sha, [rev]: sha }, files, pending } */
export function fakeGit(scenario) {
  const calls = [];
  const blobs = new Map();
  const files = (scenario.files ?? []).map((f, i) => {
    const sha = (i + 1).toString(16).padStart(40, '0');
    if (f.text !== undefined) blobs.set(sha, f.text);
    return { ...f, sha };
  });
  const out = (s, code = 0) => ({ code, stdout: Buffer.from(s, 'utf8'), stderr: code ? 'fatal: fixture' : '' });
  const runGit = (args) => {
    calls.push(args);
    const a = args.join(' ');
    if (scenario.notRepo) return out('', 128);
    if (a === 'rev-parse --git-dir') return out('.git\n');
    if (a === 'rev-parse --show-toplevel') return out(`/work/${scenario.name ?? 'proj'}\n`);
    if (a === 'rev-parse --is-bare-repository') return out('false\n');
    if (a === 'config --get remote.origin.url') return scenario.remote ? out(`${scenario.remote}\n`) : out('', 1);
    if (args[0] === 'rev-parse' && args[1] === '--verify') {
      const rev = args.at(-1).replace(/\^\{commit\}$/, '');
      const sha = scenario.commits?.[rev];
      return sha ? out(`${sha}\n`) : out('', 1);
    }
    if (args[0] === 'status') return out((scenario.pending ?? []).map((p) => `?? ${p}\0`).join(''));
    if (args[0] === 'ls-tree') {
      return out(files.map((f) => `100644 blob ${f.sha} ${String(f.size).padStart(7)}\t${f.path}\0`).join(''));
    }
    if (args[0] === 'cat-file') return blobs.has(args[2]) ? out(blobs.get(args[2])) : out('', 128);
    return out('', 129);
  };
  return { runGit, calls };
}

/**
 * Fake GitHub `fetch`. routes: { '/repos/o/r': {status, json, headers} | fn } keyed by path+query.
 * Records every request; unrouted paths answer 404 so a stray call is visible in `log`.
 */
export function fakeFetch(routes) {
  const log = [];
  const fetch = async (url, init = {}) => {
    log.push({ url, init });
    const u = new URL(url);
    const r = routes[u.pathname + u.search] ?? routes[u.pathname];
    const spec = typeof r === 'function' ? r(u) : r;
    if (!spec) return respond(404, { message: 'Not Found' });
    if (spec.throw) throw new Error(spec.throw);
    return respond(spec.status ?? 200, spec.json, spec.headers);
  };
  return { fetch, log };
}

function respond(status, json, headers = {}) {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return {
    ok: status >= 200 && status < 300, status, url: undefined,
    headers: { get: (k) => h[k.toLowerCase()] ?? null },
    text: async () => JSON.stringify(json ?? {}),
  };
}

export const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

/** Routes for a healthy public repo. Override pieces with the options. */
export function githubRoutes({ owner = 'ahmed', repo = 'proj', files = GOOD_FILES, repoJson = {}, sha = SHA_A, tree = TREE_A, ref = 'main', truncated = false, ignoreText } = {}) {
  const base = `/repos/${owner}/${repo}`;
  const entries = files.map((f, i) => ({ path: f.path, type: 'blob', mode: '100644', size: f.size, sha: (i + 1).toString(16).padStart(40, '0') }));
  const gi = files.findIndex((f) => f.path === '.gitignore');
  const routes = {
    [base]: { json: { full_name: `${owner}/${repo}`, private: false, visibility: 'public', default_branch: 'main', license: { spdx_id: 'MIT', name: 'MIT License' }, ...repoJson } },
    [`${base}/commits/${encodeURIComponent(ref)}`]: { json: { sha, commit: { tree: { sha: tree } } } },
    [`${base}/git/trees/${tree}?recursive=1`]: { json: { sha: tree, tree: entries, truncated } },
  };
  if (gi >= 0) routes[`${base}/git/blobs/${entries[gi].sha}`] = { json: { encoding: 'base64', content: b64(ignoreText ?? files[gi].text ?? '') } };
  return routes;
}

export const GOOD_ENTRANT = {
  appUrl: 'https://app.example.org/demo',
  youtubeUrl: 'https://youtu.be/dQw4w9WgXcQ',
  seconds: 170,
  durationSource: 'entrant',
  kiroEvidence: 'Specs in .kiro/specs; hooks shown at 1:10 in the video.',
  notes: '',
  answers: Object.fromEntries(['appTest', 'videoPublic', 'videoContent', 'kiroUse', 'material', 'ignored', 'original', 'devpost'].map((k) => [k, 'yes'])),
};

export function memIo(extra = {}) {
  const out = []; const err = []; const files = new Map(Object.entries(extra.files ?? {}));
  return {
    out, err, files,
    io: {
      stdout: { write: (s) => out.push(s) }, stderr: { write: (s) => err.push(s) },
      cwd: extra.cwd ?? '/work/proj',
      readFile: (p) => { if (!files.has(p)) throw new Error(`ENOENT ${p}`); return files.get(p); },
      writeFile: (p, text, force) => { if (files.has(p) && !force) { const e = new Error('exists'); e.code = 'EEXIST'; throw e; } files.set(p, text); },
      now: () => '2025-01-02T03:04:05.000Z',
      ...extra.io,
    },
    text: () => out.join(''),
    errText: () => err.join(''),
  };
}
