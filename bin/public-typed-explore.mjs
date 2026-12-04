// Public CLI adapter for the two explore words, kept apart from bin/public-typed.mjs:
//   typed-probe <before.json> <after.json> <seed.json|inline-json> [--pairs] [--limit n]
//       typed/public-explore-ordered.mjs probeOrderedTyped: both revisions on the same one-field (and with --pairs two-field)
//       variants of the complete seed; counts, witnesses with before and after outputs, errors.
//       --goal, --focus and --limits select the rich report instead (typed/public-explore.mjs probeChangesTyped).
//   typed-what-if <policy.json> <supplied.json|inline-json> [goal | --all] [limit]
//       typed/public-explore-ordered.mjs whatIfOrderedTyped: one supplied input at a time, unsupplied facts never filled in.
//       --limits selects the rich report instead (typed/public-explore.mjs whatIfInputsTyped).
//       The native multi-edit goal search (whatIfTyped) stays available: --target json and/or --editable a,b select it.
// limit is an integer from 1 to 256 (default 96). A final numeric word is the limit; a non-numeric word is the goal.
import { done, errorResult, factsFrom, loadSibling, parseJson, PublicError, readJsonFile, usage } from './public-common.mjs';

const MAX_LIMIT = 256;
const CODED = new Set(['TypedError', 'ReviewError']);
const names = (s) => s.split(',').map((x) => x.trim()).filter(Boolean);
const defined = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

async function guarded(fn) {
  try { return await fn(); } catch (e) {
    if (e && CODED.has(e.name)) return errorResult(new PublicError(e.code ?? 'TYPED_ERROR', e.message, e.detail ? { detail: e.detail } : {}));
    throw e;
  }
}

function parseOptions(cmd, args, valued, bools) {
  const words = [];
  const o = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') continue;
    if (!a.startsWith('--') || a === '-') { words.push(a); continue; }
    const k = a.slice(2);
    if (bools.includes(k)) o[k] = true;
    else if (valued.includes(k)) { if (i + 1 >= args.length) throw usage(`${cmd}: --${k} needs a value.`); o[k] = args[++i]; } else throw usage(`${cmd}: unknown option ${a.slice(0, 40)}.`);
  }
  return { words, o };
}

/** A budget word: a plain integer from 1 to 256. Anything else (0, negative, fraction, text, too large) is a usage error. */
export function parseLimit(cmd, text) {
  if (!/^[0-9]+$/.test(text) || Number(text) < 1 || Number(text) > MAX_LIMIT) throw usage(`${cmd}: the limit must be an integer from 1 to ${MAX_LIMIT}, not ${JSON.stringify(String(text).slice(0, 40))}.`);
  return Number(text);
}
const looksNumeric = (w) => /^[+-]?[0-9.]/.test(w);

export async function typedProbe(ctx, args) {
  const cmd = 'typed-probe';
  const { words, o } = parseOptions(cmd, args, ['goal', 'focus', 'limits', 'limit'], ['pairs']);
  if (words.length !== 3) throw usage('Usage: typed-probe <before.json> <after.json> <seed.json|inline-json> [--pairs] [--limit n] [--goal output --focus a,b --limits json (rich report)]');
  const before = readJsonFile(ctx.cwd, words[0], 'Before policy');
  const after = readJsonFile(ctx.cwd, words[1], 'After policy');
  const seed = factsFrom(ctx.cwd, words[2], 'seed facts');
  const limit = o.limit && parseLimit(cmd, o.limit);
  const M = await loadSibling(ctx.root, 'typed/public-explore.mjs', 'module typed public explore');
  if (o.goal !== undefined || o.focus !== undefined || o.limits !== undefined) {
    const opts = defined({ goal: o.goal, focus: o.focus && names(o.focus), pairs: o.pairs, limit, limits: o.limits && parseJson(o.limits, '--limits') });
    return guarded(() => done(M.probeChangesTyped(M.prepareExploreTyped(before), M.prepareExploreTyped(after), seed, opts)));
  }
  return guarded(() => done(M.probeOrderedTyped(M.prepareExploreTyped(before), M.prepareExploreTyped(after), seed, defined({ pairs: o.pairs, limit }))));
}

export async function typedWhatIf(ctx, args) {
  const cmd = 'typed-what-if';
  const text = 'Usage: typed-what-if <policy.json> <supplied.json|inline-json> [goal | --all] [limit]  (rich report: --limits json; native search: --target json, --editable a,b)';
  const { words, o } = parseOptions(cmd, args, ['goal', 'target', 'editable', 'limits', 'limit'], ['all']);
  if (words.length < 2 || words.length > 4) throw usage(text);
  const rest = words.slice(2);
  let goal = o.goal;
  let limitText = o.limit;
  const setGoal = (g) => { if (goal !== undefined && goal !== g) throw usage(`${cmd}: goal given twice (${g} and ${goal}).`); goal = g; };
  const setLimit = (l) => { if (limitText !== undefined && limitText !== l) throw usage(`${cmd}: limit given twice (${l} and ${limitText}).`); limitText = l; };
  if (rest.length === 2) { setGoal(rest[0]); setLimit(rest[1]); } else if (rest.length === 1) { if (looksNumeric(rest[0])) setLimit(rest[0]); else setGoal(rest[0]); }
  if (limitText !== undefined) parseLimit(cmd, limitText);
  if (o.all && goal !== undefined) throw usage(`${cmd}: give a goal or --all, not both.`);
  const policy = readJsonFile(ctx.cwd, words[0], 'Policy');
  const supplied = factsFrom(ctx.cwd, words[1], 'supplied facts');
  const limits = o.limits && parseJson(o.limits, '--limits');
  const M = await loadSibling(ctx.root, 'typed/public-explore.mjs', 'module typed public explore');
  if (o.target !== undefined || o.editable !== undefined) {
    if (o.all || limitText !== undefined) throw usage(`${cmd}: --all and a limit belong to the one-input what-if; --target and --editable select the native goal search.`);
    const opts = defined({ goal, target: o.target && parseJson(o.target, '--target'), editable: o.editable && names(o.editable), limits });
    return guarded(() => done(M.whatIfTyped(M.prepareExploreTyped(policy), supplied, opts)));
  }
  const limit = limitText && parseLimit(cmd, limitText);
  if (o.limits !== undefined) {
    const opts = defined({ goal, all: o.all, limit, limits });
    return guarded(() => done(M.whatIfInputsTyped(M.prepareExploreTyped(policy), supplied, opts)));
  }
  const opts = defined({ goal: o.all ? undefined : goal, limit });
  return guarded(() => done(M.whatIfOrderedTyped(M.prepareExploreTyped(policy), supplied, opts)));
}

