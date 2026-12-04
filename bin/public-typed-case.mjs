// Public typed-case commands (loom-typed-case-1), over typed/public-explore.mjs and typed/public-case.mjs:
//
//   typed-case-seal   <policy> <facts> [goal]        -> the sealed case: {format, book, facts, goal, answer, fingerprint}
//   typed-case-replay <receipt> [current-book]       -> { verified: true, fingerprint, answer } or an error (exit 1)
//   typed-case-export <receipt> <new.html>           -> { open: <absolute output path>, fingerprint }
//   typed-case <seal|replay|export> ...              the same three, as one word
//
// replay recomputes the answer from the captured book, facts and goal and refuses a changed answer even when the
// fingerprint was recomputed; both digest spellings (fingerprint, and the prior native `hash`) are the case verifier's.
// export first verifies the case the same way, writes nothing if it fails, and creates the HTML exclusively (an existing
// file is never replaced). The page is public-calculation's offline calculator (bundle.mjs): it carries the original receipt, verifies it on load,
// continues a partial case and recomputes with new inputs, with no network and no external script sources.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { done, EXIT, factsFrom, loadSibling, PublicError, readJsonFile, splitArgs, rejectFlags, usage } from './public-common.mjs';
import { guarded, optionsOf } from './public-typed.mjs';

const USAGES = {
  seal: 'typed-case-seal <policy.json> <facts.json|inline-json> [goal]',
  replay: 'typed-case-replay <receipt.json> [current-book.json]',
  export: 'typed-case-export <receipt.json> <new.html>',
};

const caseModule = (ctx) => loadSibling(ctx.root, 'typed/public-case.mjs', 'module typed public case');

/** Replay a case; a case that is not faithful is a refusal (exit 1) naming the checks that failed. */
function verified(C, receipt, options) {
  const result = C.replayTypedCase(receipt, options);
  if (!result.ok) {
    const failed = result.checks.filter((c) => !c.ok);
    throw new PublicError('case-refused', `The case is not verified: ${result.refused.join(', ')}. ${failed[0]?.detail ?? ''}`.trim(), { refused: result.refused, checks: result.checks, ...(result.current ? { current: result.current } : {}) }, EXIT.NO);
  }
  return result;
}

const fingerprintOf = (receipt) => receipt.fingerprint ?? receipt.hash;

export async function seal(ctx, args) {
  const { words, o } = optionsOf('typed-case-seal', args, ['goal'], []);
  if (words.length < 2 || words.length > 3) throw usage(`Usage: ${USAGES.seal}`);
  const policy = readJsonFile(ctx.cwd, words[0], 'Policy');
  const facts = factsFrom(ctx.cwd, words[1], 'facts');
  const goal = words[2] ?? o.goal;
  if (words[2] !== undefined && o.goal !== undefined && o.goal !== words[2]) throw usage(`typed-case-seal: goal given twice (${words[2]} and ${o.goal}).`);
  const M = await loadSibling(ctx.root, 'typed/public-explore.mjs', 'module typed public explore');
  return guarded(() => done(M.sealTypedCase(M.prepareExploreTyped(policy), facts, goal === undefined ? {} : { goal })));
}

export async function replay(ctx, args) {
  const { words, flags } = splitArgs(args);
  rejectFlags('typed-case-replay', flags);
  if (words.length < 1 || words.length > 2) throw usage(`Usage: ${USAGES.replay}`);
  const receipt = readJsonFile(ctx.cwd, words[0], 'Case receipt');
  const current = words[1] === undefined ? undefined : readJsonFile(ctx.cwd, words[1], 'Current book');
  const C = await caseModule(ctx);
  return guarded(() => {
    verified(C, receipt, current === undefined ? {} : { current });
    return done({ verified: true, fingerprint: fingerprintOf(receipt), answer: receipt.answer });
  });
}

export async function exportCase(ctx, args) {
  const { words, flags } = splitArgs(args);
  rejectFlags('typed-case-export', flags);
  if (words.length !== 2) throw usage(`Usage: ${USAGES.export}`);
  const receipt = readJsonFile(ctx.cwd, words[0], 'Case receipt');
  const out = path.resolve(ctx.cwd, words[1]);
  const C = await caseModule(ctx);
  return guarded(async () => {
    verified(C, receipt, {});
    const B = await loadSibling(ctx.root, 'public-calculation/bundle.mjs', 'module public-calculation');
    let html;
    try {
      // The same prebuilt runtime that the served calculator page reads (offline-runtime/build.mjs writes it).
      const runtime = await B.offlineRuntimeSource(async (rel) => readFileSync(path.join(ctx.root, ...rel.split('/')), 'utf8'));
      // The original receipt travels unchanged: the page verifies its fingerprint and answer again, offline.
      html = B.buildOfflineHtml({ title: `Typed case: ${receipt.book.name ?? 'policy'}`, policy: receipt.book, case: receipt }, runtime);
    } catch (e) {
      if (e?.name === 'CalcError') throw new PublicError(e.code ?? 'export-failed', `The case cannot be exported as a page: ${e.message}`, {});
      throw e;
    }
    try { writeFileSync(out, html, { encoding: 'utf8', flag: 'wx' }); } catch (e) {
      if (e.code === 'EEXIST') throw new PublicError('output-exists', `${words[1]} already exists; nothing was overwritten.`, { file: words[1] });
      throw new PublicError('cannot-write', `Cannot create ${words[1]}: ${e.code ?? e.message}`, { file: words[1] });
    }
    return done({ open: out, fingerprint: fingerprintOf(receipt) });
  });
}

const WORDS = { seal, replay, export: exportCase };

/** typed-case <seal|replay|export> ...: the same commands as one word. */
export async function typedCase(ctx, args) {
  const [sub, ...rest] = args;
  if (!Object.hasOwn(WORDS, sub ?? '')) throw usage(`Usage: typed-case <seal|replay|export> ...\n  ${Object.values(USAGES).join('\n  ')}`);
  return WORDS[sub](ctx, rest);
}

export const handlers = { 'typed-case': typedCase, 'typed-case-seal': seal, 'typed-case-replay': replay, 'typed-case-export': exportCase };
