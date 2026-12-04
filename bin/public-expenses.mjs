// Public reimbursement commands: quote <receipt> [schedule] and compare-expenses [old new [receipt]].
// Engine: expenses/src/public-ledger.mjs. A schedule argument is a JSON file, or the name of a bundled schedule.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { done, EXIT, errorResult, loadSibling, PublicError, readJsonFile, rejectFlags, splitArgs, usage } from './public-common.mjs';

async function lib(ctx) {
  const L = await loadSibling(ctx.root, 'expenses/src/public-ledger.mjs', 'module expenses');
  const S = await loadSibling(ctx.root, 'expenses/data/schedules.mjs', 'module expenses');
  const E = await loadSibling(ctx.root, 'expenses/src/errors.mjs', 'module expenses');
  return { L, S, E };
}

function schedule(ctx, S, word, label) {
  if (!existsSync(path.resolve(ctx.cwd, word))) {
    const bundled = S.bundledSchedule?.(word);
    if (bundled) return bundled;
  }
  return readJsonFile(ctx.cwd, word, label);
}

async function guard(ctx, fn) {
  const { L, S, E } = await lib(ctx);
  try { return done(fn(L, S)); } catch (e) {
    if (!E.isExpenseError(e)) throw e;
    return errorResult(new PublicError(e.code, e.message, e.detail ?? {}, e.code === 'USAGE' ? EXIT.USAGE : EXIT.NO));
  }
}

export async function quote(ctx, args) {
  const { words, flags } = splitArgs(args);
  rejectFlags('quote', flags);
  if (words.length < 1 || words.length > 2) throw usage('Usage: quote <receipt.json> [schedule.json]');
  return guard(ctx, (L, S) => {
    const receipt = readJsonFile(ctx.cwd, words[0], 'Receipt');
    const sched = words[1] ? schedule(ctx, S, words[1], 'Schedule') : S.BASE_SCHEDULE;
    return L.quoteReimbursement(sched, receipt);
  });
}

export async function compareExpenses(ctx, args) {
  const { words, flags } = splitArgs(args);
  rejectFlags('compare-expenses', flags);
  if (![0, 2, 3].includes(words.length)) throw usage('Usage: compare-expenses [<old-schedule> <new-schedule> [<receipt.json>]]');
  return guard(ctx, (L, S) => {
    const before = words[0] ? schedule(ctx, S, words[0], 'Old schedule') : S.BASE_SCHEDULE;
    const after = words[1] ? schedule(ctx, S, words[1], 'New schedule') : S.REVISED_SCHEDULE;
    return words[2] ? L.compareReimbursements(before, after, readJsonFile(ctx.cwd, words[2], 'Receipt')) : L.compareReimbursementPortfolio(before, after);
  });
}

export const handlers = { quote, 'compare-expenses': compareExpenses };
