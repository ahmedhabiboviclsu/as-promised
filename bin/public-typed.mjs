// Public typed commands, each wired to a real function of the sibling module:
//   typed-example [name [section]] [--native]  typed/examples-public/archived.mjs (loadArchivedPublicExample) for the archived edition;
//                                       public-typed-archive-display.mjs for its title and description; index.mjs (listPublicExamples,
//                                       loadPublicExample) for the list and for --native
//   typed-eval <policy> <inputs|->      typed/public-runtime.mjs          (compilePublicTyped(policy).evaluate)
//   typed-consult <policy> <facts> [goal] [--evidence [level]]   typed/public-explore.mjs (prepareExploreTyped, consultPreparedTyped)
//   typed-probe <before> <after> <seed> [--pairs] [--limit n]    typed/public-explore.mjs (probeChangesTyped), see public-typed-explore.mjs
//   typed-what-if <policy> <supplied> [goal|--all] [limit]       typed/public-explore.mjs (whatIfInputsTyped; whatIfTyped with --target/--editable)
//   typed-review <before> <after> <profile>   typed/public-review.mjs reviewPublicTyped (plain report); other forms
//                                             go to typed/public-review-commands.mjs runReviewCli
//   typed-seal                          typed/public-review-commands.mjs  (runReviewCli seal)
//   typed-replay <receipt> [current] [--diagnostics]   replay-compat's shared verifier (public-replay.mjs verifyAny). A public review
//                                       answers exactly { verified, fingerprint, report } (an authentic denial exits 1); --diagnostics
//                                       adds native, the review engine's own diagnostics. Any other receipt answers like `replay`
// The typed-case commands are in public-typed-case.mjs.
import { typedProbe, typedWhatIf } from './public-typed-explore.mjs';
import { archivedDisplay, archivedDocumentOrder } from './public-typed-archive-display.mjs';
import { done, EXIT, errorResult, factsFrom, loadSibling, PublicError, parseJson, readJsonFile, splitArgs, rejectFlags, usage } from './public-common.mjs';

const CODED = new Set(['TypedError', 'ReviewError']);
const typedError = (e) => (e && CODED.has(e.name) ? new PublicError(e.code ?? 'TYPED_ERROR', e.message, e.detail ? { detail: e.detail } : {}) : null);

export async function guarded(fn) {
  try { return await fn(); } catch (e) {
    const t = typedError(e);
    if (t) return errorResult(t);
    throw e;
  }
}

// `typed-example` with no name lists the examples. `typed-example <name>` is the owners' archived edition of that example, in
// historical key order: title, description, before, after, broad (only where the example has one), facts, profile. Energy and
// freight have no broad and list facts ahead of before and after. Each section has the same key: title and description are the
// archived display text; before, after, broad, facts and profile come from typed/examples-public/archived.mjs, the documents the
// public calculator and the case codes use. `--native` is the current authored exhibit from typed/examples-public/index.mjs,
// as a whole document or one section.
export async function typedExample(ctx, args) {
  const native = args.includes('--native');
  const words = args.filter((a) => a !== '--json' && a !== '--native');
  if (words.some((w) => w.startsWith('--')) || words.length > 2) throw usage('Usage: typed-example [name [title|description|facts|profile|before|after|broad]] [--native]');
  const M = await loadSibling(ctx.root, 'typed/examples-public/index.mjs', 'module typed examples');
  if (words.length === 0) return guarded(() => done(M.listPublicExamples()));
  if (native) return guarded(() => done(M.loadPublicExample(words[0], words[1])));
  const A = await loadSibling(ctx.root, 'typed/examples-public/archived.mjs', 'module archived typed examples');
  return guarded(() => {
    const [name, section] = words;
    if (section !== undefined) return done(section === 'title' || section === 'description' ? archivedDisplay(name)[section] : A.loadArchivedPublicExample(name, section));
    const display = archivedDisplay(name);
    // The archived edition has a broad document exactly where the registry does (the one example with a broad variant).
    const hasBroad = M.listPublicExamples().find((e) => e.name === name)?.sections.includes('broad') === true;
    const doc = {};
    for (const key of archivedDocumentOrder(name)) {
      if (key === 'broad' && !hasBroad) continue;
      doc[key] = key === 'title' || key === 'description' ? display[key] : A.loadArchivedPublicExample(name, key);
    }
    return done(doc);
  });
}

/** Valued options (`--name value`) and switches; `--json` changes nothing. Returns the plain words and the options. */
export function optionsOf(cmd, args, valued, bools) {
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

async function readStdin(ctx) {
  const chunks = [];
  for await (const c of ctx.stdin ?? process.stdin) chunks.push(typeof c === 'string' ? Buffer.from(c) : c);
  return Buffer.concat(chunks).toString('utf8');
}

async function policyAndFacts(ctx, cmd, words) {
  if (words.length !== 2) throw usage(`Usage: ${cmd} <policy.json> <inputs.json|inline-json|->`);
  const policy = readJsonFile(ctx.cwd, words[0], 'Policy');
  const facts = words[1] === '-' ? parseJson(await readStdin(ctx), 'inputs') : factsFrom(ctx.cwd, words[1], 'inputs');
  return { policy, facts };
}

const EVIDENCE = ['result', 'deciding', 'full'];

/**
 * typed-eval: evidence defaults to full, like the native typed-eval. result is {outputs}, deciding adds {deciding},
 * full adds the trace (every step evaluated, once, in evaluation order). --trace adds the trace to any level.
 */
export async function typedEval(ctx, args) {
  const { words, o } = optionsOf('typed-eval', args, ['evidence', 'outputs'], ['trace', 'compact']);
  if (o.evidence !== undefined && !EVIDENCE.includes(o.evidence)) throw usage('typed-eval: --evidence must be result, deciding or full.');
  const level = o.evidence ?? 'full';
  const { policy, facts } = await policyAndFacts(ctx, 'typed-eval', words);
  const M = await loadSibling(ctx.root, 'typed/public-runtime.mjs', 'module typed public runtime');
  return guarded(() => {
    const wantTrace = level === 'full' || o.trace === true;
    const full = M.compilePublicTyped(policy).evaluate(facts, { trace: wantTrace });
    const r = { outputs: full.outputs };
    if (level !== 'result') r.deciding = full.deciding;
    if (wantTrace) r.trace = full.trace;
    if (o.outputs) {
      const keep = new Set(o.outputs.split(',').map((s) => s.trim()).filter(Boolean));
      for (const part of ['outputs', 'deciding']) if (r[part]) r[part] = Object.fromEntries(Object.entries(r[part]).filter(([k]) => keep.has(k)));
    }
    const res = done(r);
    return o.compact ? { ...res, stdout: `${JSON.stringify(r)}\n` } : res;
  });
}

const EVIDENCE_WORDS = ['result', 'deciding', 'trace', 'full', 'true', 'false'];
const evidenceValue = (w) => (w === 'true' ? true : w === 'false' ? false : w);

/**
 * typed-consult <policy> <facts> [goal] [--goal g] [--evidence [level]]. The legacy form ends with a bare `--evidence`
 * (a Boolean flag, meaning trace evidence); a level word after it (result, deciding, trace, full) is its value.
 */
export function consultArgs(args) {
  const words = [];
  const o = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') continue;
    if (a === '--goal') { if (i + 1 >= args.length) throw usage('typed-consult: --goal needs a value.'); o.goal = args[++i]; } else if (a === '--evidence') {
      const next = args[i + 1];
      if (next !== undefined && EVIDENCE_WORDS.includes(next)) { o.evidence = evidenceValue(next); i++; } else o.evidence = true;
    } else if (a.startsWith('--') && a !== '-') throw usage(`typed-consult: unknown option ${a.slice(0, 40)}.`);
    else words.push(a);
  }
  if (words.length < 2 || words.length > 3) throw usage('Usage: typed-consult <policy.json> <facts.json|inline-json|-> [goal] [--evidence]');
  if (words.length === 3) {
    if (o.goal !== undefined && o.goal !== words[2]) throw usage(`typed-consult: goal given twice (${words[2]} and ${o.goal}).`);
    o.goal = words[2];
  }
  return { words: words.slice(0, 2), o };
}

export async function typedConsult(ctx, args) {
  const { words, o } = consultArgs(args);
  const { policy, facts } = await policyAndFacts(ctx, 'typed-consult', words);
  const M = await loadSibling(ctx.root, 'typed/public-explore.mjs', 'module typed public explore');
  return guarded(() => done(M.consultPreparedTyped(M.prepareExploreTyped(policy), facts, { ...(o.goal ? { goal: o.goal } : {}), ...(o.evidence !== undefined ? { evidence: o.evidence } : {}) })));
}

async function runReview(ctx, verb, args) {
  const M = await loadSibling(ctx.root, 'typed/public-review-commands.mjs', 'module typed public review');
  let out = '';
  let err = '';
  const exit = await M.runReviewCli([verb, ...args], { cwd: ctx.cwd, stdout: (s) => { out += s; }, stderr: (s) => { err += s; } });
  return { exit, stdout: out, stderr: err };
}

/** typed-review: three plain files are one plain report from reviewPublicTyped; everything else is runReviewCli's. */
async function typedReview(ctx, args) {
  if (args[0] === 'workflows') {
    const M = await loadSibling(ctx.root, 'typed/public-review-commands.mjs', 'module typed public review');
    let out = '';
    const exit = await M.runReviewCli(['workflows'], { cwd: ctx.cwd, stdout: (s) => { out += s; }, stderr: () => {} });
    return { exit, stdout: out, stderr: '' };
  }
  if (args.length === 3 && args.every((a) => !a.startsWith('--'))) {
    const [before, after, profile] = args.map((f, i) => readJsonFile(ctx.cwd, f, ['Before policy', 'After policy', 'Profile'][i]));
    const P = await loadSibling(ctx.root, 'typed/public-review.mjs', 'module typed public review');
    return guarded(() => { const report = P.portableReport(P.reviewPublicTyped(before, after, profile)); return done(report, report.passed ? EXIT.OK : EXIT.NO); });
  }
  return runReview(ctx, 'review', args);
}

/**
 * typed-replay <receipt> [current-policy] [--diagnostics]: recomputed by replay-compat's shared verifier, never read back. A public
 * typed review answers { verified, fingerprint, report }; with --diagnostics it also answers native (the review engine's own
 * diagnostics, from the same replay). It exits 1 when the authentic review failed; any other receipt answers like `replay`. A refusal is the same coded error as `replay`.
 */
async function typedReplay(ctx, args) {
  const { words, flags } = splitArgs(args);
  // --diagnostics adds the review engine's own diagnostics (native) to a public typed review's answer; it is the only flag.
  rejectFlags('typed-replay', flags.filter((f) => f !== '--diagnostics'));
  const diagnostics = flags.includes('--diagnostics');
  if (words.length < 1 || words.length > 2) throw usage('Usage: typed-replay <receipt.json> [current-policy.json] [--diagnostics]');
  const R = await loadSibling(ctx.root, 'bin/public-replay.mjs', 'module public replay');
  // A public typed review is verified once by the typed verifier alone (see receiptSource); any other receipt gets the full replay-compat set.
  const { M, doc: light, text } = await R.receiptSource(ctx, words[0]);
  const RC = M.RC;
  try {
    const doc = light ?? await R.parseReceipt(ctx, M, words[0], text);
    R.rejectCurrent(RC.detectFormat(doc), words.length === 2);
    const current = words.length === 2 ? readJsonFile(ctx.cwd, words[1], 'Current policy') : undefined;
    const r = await R.verifyAny(ctx, M, doc, { current, standalone: true, diagnostics });
    return done(r.value, r.exit);
  } catch (e) {
    if (e instanceof RC.ReplayError) throw new PublicError(e.code ?? 'refused', e.message, e.details ?? {}, e.code === 'unknown-format' || e.code === 'bad-policy' ? EXIT.USAGE : EXIT.NO);
    throw e;
  }
}
export const handlers = {
  'typed-example': typedExample,
  'typed-eval': typedEval,
  'typed-consult': typedConsult,
  'typed-probe': typedProbe,
  'typed-what-if': typedWhatIf,
  'typed-review': typedReview,
  'typed-seal': (ctx, args) => runReview(ctx, 'seal', args),
  'typed-replay': typedReplay,
};

