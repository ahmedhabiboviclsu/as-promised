// Public typed-workflows commands: typed-template [kind], typed-author --form <file> ..., typed-init [dir].
// Engine and argument handling: typed-workflows/src/router.js runCommand(['template'|'author'|'init', ...args], io),
// unchanged. This adapter supplies the file access it asks for (paths relative to the caller's cwd, nothing is
// overwritten without --force: the router checks) and prints like typed-workflows/bin/typed-workflows.mjs: the result as
// JSON on stdout, or {ok:false,error} on stderr, with the router's exit code (0 done, 2 bad input, 3 verification failed).
// The namespaced native forms (`typed-workflows template ...`, `native typed-template ...`) are unchanged.
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadSibling } from './public-common.mjs';

const ROUTER = { 'typed-template': 'template', 'typed-author': 'author', 'typed-init': 'init' };

async function run(name, ctx, args) {
  const R = await loadSibling(ctx.root, 'typed-workflows/src/router.js', 'module typed-workflows');
  const N = await loadSibling(ctx.root, 'typed-workflows/src/node.js', 'module typed-workflows');
  const abs = (p) => path.resolve(ctx.cwd, p);
  const io = {
    readText: (p) => readFile(abs(p), 'utf8'),
    writeText: async (p, text) => { await mkdir(path.dirname(abs(p)), { recursive: true }); await writeFile(abs(p), text, { encoding: 'utf8', flag: 'w' }); },
    exists: (p) => access(abs(p)).then(() => true, () => false),
    runtimeSource: async () => N.loadTypedRuntime(),
    now: () => new Date().toISOString(),
  };
  const out = await R.runCommand([ROUTER[name], ...args.filter((a) => a !== '--json')], io);
  const body = out.ok || out.result !== undefined ? out : { ok: false, error: out.error };
  if (out.ok) return { exit: out.exitCode, stdout: `${JSON.stringify(out.result, null, 2)}\n`, stderr: '' };
  return { exit: out.exitCode, stdout: '', stderr: `${JSON.stringify(body, null, 2)}\n` };
}

export const handlers = Object.fromEntries(Object.keys(ROUTER).map((name) => [name, (ctx, args) => run(name, ctx, args)]));
