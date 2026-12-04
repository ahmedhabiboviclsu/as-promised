// init-pack <slug> [destination]: the public starter for any valid lowercase slug. The default destination is a new
// folder named by the slug in the caller's cwd. The files come from project-adopt/src/pack.mjs, which owns the slug and
// path rules, the refusal of an existing destination, and the rollback of a failed write. Output: one JSON document with
// the paths of the new starter. The native pack catalog stays under `native init-pack` and `project-adopt init-pack`.
import path from 'node:path';
import { EXIT, PublicError, done, errorResult, loadSibling, rejectFlags, splitArgs, usage } from './public-common.mjs';

const HELP = `usage: init-pack <slug> [destination]
  Writes a standalone policy app named <slug> into <destination>. The default destination is ./<slug>.
  The destination must not exist. Nothing is overwritten, and a failed write leaves nothing behind.
  The folder holds rulebooks/<slug>.json (checked), policies/<slug>.md, app.mjs, tests/shipping.test.mjs,
  package.json, README.md and LICENSE-As-Promised.txt. It needs Node.js 22.12 or newer and no install step.
  Output: one JSON document with name, directory, book, source, tests, app and project.
  Next: cd <destination> && npm test && npm start
  Exit: 0 written, 1 refused (the destination exists, or it cannot be created), 2 usage or a bad slug.
  The native catalog (shipping-credit, with the parcel-credit alias) is "native init-pack --list" and "native init-pack <pack> <destination>".
`;

/** A starter error keeps its code. Exit 1 is a refusal with nothing written; exit 2 is a usage or slug problem. */
const EXIT_BY_CODE = Object.freeze({ refused: EXIT.NO, 'bad-slug': EXIT.USAGE, 'bad-target': EXIT.USAGE, 'bad-pack': EXIT.NO });

export async function initPackCommand(ctx, args) {
  if (args.includes('--help') || args.includes('-h')) return { exit: EXIT.OK, stdout: HELP, stderr: '' };
  const { words, flags } = splitArgs(args);
  rejectFlags('init-pack', flags);
  if (words.length === 0) throw usage('init-pack needs a starter name (a slug such as parcel-credit) and an optional destination folder.');
  if (words.length > 2) throw usage('init-pack takes a slug and at most one destination: init-pack <slug> [destination]');
  const [slug, destination = slug] = words;
  if (destination === '') throw usage('init-pack needs a destination folder; leave it out to use ./<slug>.');
  const M = await loadSibling(ctx.root, 'project-adopt/src/pack.mjs', 'module project-adopt');
  const directory = path.resolve(ctx.cwd, destination);
  try {
    return done(M.initStarter(slug, directory));
  } catch (e) {
    if (e instanceof M.PackError) {
      return errorResult(new PublicError(e.code, e.message, { slug, directory }, EXIT_BY_CODE[e.code] ?? EXIT.USAGE));
    }
    // A file system failure: initStarter has already removed what this call created.
    if (typeof e?.code === 'string') {
      return errorResult(new PublicError('write-failed', `the starter could not be written (${e.code}); nothing from this run was kept`, { slug, directory }, EXIT.NO));
    }
    throw e;
  }
}

export const handlers = {
  'init-pack': initPackCommand,
};
