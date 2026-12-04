// Public release commands: preflight [revision] [new-file.json], preflight-github <owner/repo> [full-revision],
// preflight-replay <receipt>. Contract: release/PUBLIC-RECEIPT.md.
//
// The public forms live in release/public-receipt.mjs (the compact signed receipt, format
// precedent-loom:kiroween-resurrection:2026:v1). This adapter only supplies the caller's cwd (never process.chdir)
// and the network function, and passes stdout, stderr and the exit code through as they are:
//   preflight [revision]              stdout is the signed envelope { format, snapshot, answers, sha256 }
//   preflight [revision] new.json     the envelope is written to new.json (exclusive create, never replaced);
//                                     stdout is exactly { file, revision, sha256 }
//   preflight-github <o/r> [full-sha] the same two forms (--save <path> names the file), read-only GET requests to api.github.com
//   preflight-replay <receipt>        { receipt, summary }, offline; looks at the repository again only with --recollect
// Exit 0 done, 1 a receipt was refused (invalid, bad digest, revision mismatch), 2 bad usage or input, 3 not a repository.
// The richer native forms (text report, --strict, --receipt, --answer) are unchanged: `release <verb> ...` and
// `native <verb> ...` (docs/PUBLIC-ENTRY.md).
import { loadSibling } from './public-common.mjs';

const run = (name) => async (ctx, args) => {
  const M = await loadSibling(ctx.root, 'release/public-receipt.mjs', 'module release');
  // ctx.git of the shared adapter has another shape and is not used: the release module runs git itself through
  // its read-only allow-list. ctx.fetch is injected by callers that test; otherwise the runtime's fetch is read now.
  return M.handlers[name]({ cwd: ctx.cwd, fetch: ctx.fetch ?? globalThis.fetch }, args);
};

export const handlers = {
  preflight: run('preflight'),
  'preflight-github': run('preflight-github'),
  'preflight-replay': run('preflight-replay'),
};
