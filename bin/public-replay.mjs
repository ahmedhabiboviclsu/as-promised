// Public replay-compat commands, with the original positional signatures (the native readable CLI stays namespaced as
// `replay-compat <case-reference|open-reference|case-package|replay>` or `native <command>`):
//
//   case-reference <fileWithPolicy> <facts> [goal]        -> { reference }
//   open-reference <fileWithPolicy> <reference>           -> { facts, goal, answer }   answer = the public consultation of the embedded edition
//   case-package   <policyFile> <facts> [goal]            -> the compact loom-case-package-1 JSON document (one line)
//   replay <receiptPath> [currentBookPath [currentSourcePath]]
//        -> { verified: true, kind, fingerprint, ... } by format (see verifyAny), or an error (exit 1, JSON on stderr)
//
// Every function is replay-compat's own (classifyPolicy, rcEncodeCase, rcDecodeCase, rcMakePackage, evaluateCase,
// replayDocument); nothing is recomputed here. <facts> is a JSON file or inline JSON. Paths are relative to the caller.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { done, EXIT, factsFrom, isPlainObject, loadSibling, PublicError, readJsonFile, readTextFile, splitArgs, rejectFlags, usage } from './public-common.mjs';

const USAGES = {
  'case-reference': 'case-reference <policy-file> <facts.json|inline-json> [goal]',
  'open-reference': 'open-reference <policy-file> <reference>',
  'case-package': 'case-package <policy-file> <facts.json|inline-json> [goal]',
  replay: 'replay <receipt.json|link> [current-book.json [current-source.md]]',
};

async function modules(ctx) {
  const [index, io] = await Promise.all([
    loadSibling(ctx.root, 'replay-compat/src/index.mjs', 'module replay-compat'),
    loadSibling(ctx.root, 'replay-compat/src/io.mjs', 'module replay-compat'),
  ]);
  return { RC: index, IO: io };
}

/** A replay-compat failure becomes a coded error: bad input is usage (2); a refusal (tamper, mismatch) is a valid "no" (1) where one is possible. */
async function guard(M, fn, refusal = EXIT.NO) {
  try { return await fn(); } catch (e) {
    if (e instanceof M.IO.UsageError) throw new PublicError('usage', e.message);
    if (e instanceof M.RC.ReplayError) throw new PublicError(e.code ?? 'refused', e.message, e.details ?? {}, e.code === 'unknown-format' || e.code === 'bad-policy' ? EXIT.USAGE : refusal);
    throw e;
  }
}

const withHelp = (name, run) => async (ctx, args) => {
  if (args.includes('--help') || args.includes('-h')) return { exit: 0, stdout: `usage: ${USAGES[name]}\n`, stderr: '' };
  const { words, flags } = splitArgs(args);
  rejectFlags(name, flags);
  return run(ctx, words);
};

function policyOf(ctx, M, file) {
  return M.IO.classifyPolicy(readJsonFile(ctx.cwd, file, 'Policy file'));
}

export const caseReference = withHelp('case-reference', async (ctx, words) => {
  if (words.length < 2 || words.length > 3) throw usage(`Usage: ${USAGES['case-reference']}`);
  const M = await modules(ctx);
  return guard(M, () => {
    const { kind, doc } = policyOf(ctx, M, words[0]);
    const facts = factsFrom(ctx.cwd, words[1], 'facts');
    return done({ reference: M.RC.rcEncodeCase(kind, doc, { facts, goal: words[2] ?? null }) });
  }, EXIT.USAGE);
});

/**
 * The public consultation of a decoded case, as the embedded edition answers it. The replay-compat evaluators run first
 * (finite books on two engines and src/audit.mjs, which must agree), so a disagreement is never hidden.
 *   finite-v1  workspace/src/public-consult  consult(facts, 'trace'): book, compatible, total, next, outcomes, citations, ...
 *   typed-v1   typed/public-explore          outputs, deciding, needed, evidence, missing, nextQuestion, complete, ...
 */
export async function consultation(ctx, M, kind, doc, facts, goal) {
  const checked = M.RC.evaluateCase(kind, doc, { facts, goal });
  if (kind === 'finite-v1') {
    const { preparePublicConsult } = await loadSibling(ctx.root, 'workspace/src/public-consult.mjs', 'workspace public consult');
    try { return JSON.parse(JSON.stringify(preparePublicConsult(doc.book).consult(facts, 'trace'))); } catch (e) {
      if (e?.name === 'WorkspaceError') throw new PublicError(e.code ?? 'consult-refused', e.message, e.details ?? {});
      throw e;
    }
  }
  if (checked.status === 'refused') throw new PublicError(checked.code ?? 'refused', checked.message, {}, EXIT.NO);
  return checked.result;
}

export const openReference = withHelp('open-reference', async (ctx, words) => {
  if (words.length !== 2) throw usage(`Usage: ${USAGES['open-reference']}`);
  const M = await modules(ctx);
  return guard(M, async () => {
    const { kind, doc } = policyOf(ctx, M, words[0]);
    const opened = M.RC.rcDecodeCase(kind, doc, words[1]);
    return done({ facts: opened.facts, goal: opened.goal, answer: await consultation(ctx, M, kind, doc, opened.facts, opened.goal) });
  });
});
export const casePackage = withHelp('case-package', async (ctx, words) => {
  if (words.length < 2 || words.length > 3) throw usage(`Usage: ${USAGES['case-package']}`);
  const M = await modules(ctx);
  return guard(M, () => {
    const { kind, doc } = policyOf(ctx, M, words[0]);
    const pkg = M.RC.rcMakePackage(kind, doc, { facts: factsFrom(ctx.cwd, words[1], 'facts'), goal: words[2] ?? null });
    return { exit: EXIT.OK, stdout: `${JSON.stringify(pkg)}\n`, stderr: '' };
  }, EXIT.USAGE);
});

const LINK = /^\S*loom-case\/v1\//;

/** The digest that names the verified thing: the receipt's own, else what the verifier derived from it. */
const fingerprintOf = (doc, result) => doc?.fingerprint ?? doc?.hash ?? result.subject?.fingerprint ?? result.subject?.evidenceDigest ?? result.subject?.policyHash ?? result.subject?.digest ?? null;

export async function parseReceipt(ctx, M, source, text) {
  try { return M.RC.parseReplayInput(LINK.test(source) ? source : text ?? readTextFile(ctx.cwd, source, 'Receipt')); } catch (e) {
    if (e instanceof PublicError || e instanceof M.RC.ReplayError) throw e;
    throw new PublicError('bad-json', `The receipt is not valid JSON or a loom-case link: ${e.message}`);
  }
}

/** Pre-filter only: the real routing test below uses the verifier's own exports. */
const TYPED_RECEIPT_WORD = 'loom-typed-receipt-1';
class NeverThrown extends Error {}

/**
 * The modules a receipt needs, chosen before anything heavy is imported. A public typed review (a JSON receipt with the
 * typed-receipt format and the public review verifier) is verified by replay-compat/src/typed.mjs alone: RC.detectFormat
 * and RC.replayDocument of the light set answer for exactly that format, so the finite engines, the web codecs, the
 * expense ledger and the workspace library are not imported for it. Any other file or link, and every receipt whose
 * format or verifier is not exactly that of a public review (a tampered verifier included), takes the complete
 * replay-compat index and its general detection, as before.
 * Returns { M, doc?, text? }: doc is the parsed receipt on the light route; text is the file content already read.
 */
export async function receiptSource(ctx, source) {
  const full = async (text) => ({ M: await modules(ctx), text });
  if (LINK.test(source) || !existsSync(path.join(ctx.root, 'replay-compat', 'src', 'index.mjs'))) return full();
  const text = readTextFile(ctx.cwd, source, 'Receipt');
  const t = text.trim();
  if (!t.startsWith('{') || !t.includes(TYPED_RECEIPT_WORD)) return full(text);
  let doc;
  try { doc = JSON.parse(t); } catch { return full(text); }
  if (!isPlainObject(doc) || doc.format !== TYPED_RECEIPT_WORD) return full(text);
  const T = await loadSibling(ctx.root, 'replay-compat/src/typed-public.mjs', 'module replay-compat');
  if (!T.isPublicTypedReceipt(doc) || doc.verifier !== T.PUBLIC_TYPED_VERIFIER) return full(text);
  return {
    doc,
    M: {
      RC: { ReplayError: T.ReplayError, detectFormat: () => 'typed-public-receipt', replayDocument: async (d) => T.verifyPublicTypedReceipt(d) },
      IO: { UsageError: NeverThrown },
    },
  };
}
/** A finite current policy is {book, source}; a checked or bare book is wrapped, a typed policy is passed as it is. */
export function currentPolicyOf(ctx, bookFile, sourceFile) {
  if (bookFile === undefined) return undefined;
  const book = readJsonFile(ctx.cwd, bookFile, 'Current book');
  const source = sourceFile === undefined ? undefined : readTextFile(ctx.cwd, sourceFile, 'Current source');
  const finite = book && typeof book === 'object' && (book.book || (book.inputs && Array.isArray(book.rules)));
  if (source !== undefined && !finite) throw usage('replay: a current source goes with a rule book (a {book} or checked book file).');
  return source === undefined || !finite ? book : { book: book.book ?? book, source };
}

/** Formats whose receipt carries its own policies: a current policy path would have nothing to bind to. */
// CLI presentation of a stored denial: the nested records of each case's facts list their keys in canonical (sorted) order, as the
// reference replay prints them. The top-level case facts keep their declared order, and the stored report is never changed.
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const orderNested = (v) => (Array.isArray(v) ? v.map(orderNested) : isRecord(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, orderNested(v[k])])) : v);
const orderFacts = (facts) => (isRecord(facts) ? Object.fromEntries(Object.entries(facts).map(([k, v]) => [k, orderNested(v)])) : facts);
const presentedReport = (report) => ({ ...report, ...(Array.isArray(report.changes) ? { changes: report.changes.map((c) => (isRecord(c) && 'facts' in c ? { ...c, facts: orderFacts(c.facts) } : c)) } : {}), ...(Array.isArray(report.failures) ? { failures: report.failures.map((f) => (isRecord(f) && 'facts' in f ? { ...f, facts: orderFacts(f.facts) } : f)) } : {}) });
const SELF_CONTAINED = new Set(['case-package', 'typed-public-receipt']);
export function rejectCurrent(format, given) {
  if (given && SELF_CONTAINED.has(format)) throw usage(`${format === 'case-package' ? 'A case package' : 'A public typed review'} carries its own policy; it takes no current policy.`);
}

/**
 * Verify any replayable document with replay-compat's shared verifier and shape the public answer. A refusal (tamper,
 * mismatch, a changed answer) is an error with exit 1; nothing is suppressed.
 *   review-1, loom-typed-receipt-1 (workspace)   { verified, kind, fingerprint, baseline[, candidate], selected, evidence, ... }
 *   loom-case-package-1                          { verified, kind: 'case-package', fingerprint, code, facts, goal, evidence, ... }
 *   loom-typed-case-1                            { verified, kind: 'consultation', fingerprint, evidence, ... }
 *   public typed review (two policies)           { verified, kind: 'calculation', fingerprint, evidence: report, ... }, exit 1 when the review failed
 * `standalone` (typed-replay) answers a public typed review as { verified, fingerprint, report }; with `diagnostics` it adds native.
 */
export async function verifyAny(ctx, M, doc, { current, standalone = false, diagnostics = false } = {}) {
  const format = M.RC.detectFormat(doc);
  rejectCurrent(format, current !== undefined);
  const result = await M.RC.replayDocument(doc, current === undefined ? {} : { currentPolicy: current });
  const fingerprint = fingerprintOf(doc, result);
  const checks = result.checks.map(({ name, ok, detail }) => ({ name, ok, detail }));
  if (!result.ok) {
    throw new PublicError('replay-refused', `Replay refused: ${result.refused.join(', ')}. ${checks.find((c) => !c.ok)?.detail ?? ''}`.trim(), { format: result.format, kind: result.kind, fingerprint, refused: result.refused, engines: result.engines, checks }, EXIT.NO);
  }
  const tail = { format: result.format, engines: result.engines, current: current !== undefined, checks, ...(result.owner ? { owner: result.owner } : {}) };
  switch (format) {
    case 'review-1':
    case 'typed-receipt': {
      const candidate = result.subject?.candidateId;
      // A verified amendment whose recomputed review failed is an authentic denial: still exit 0 (a finding, not a refusal),
      // but the answer says so, records no approval and lists what blocks adoption. Verification never lifts a finding.
      const review = result.adoption ? { denial: result.denial === true, approved: false, adoption: result.adoption } : {};
      return {
        value: { verified: true, kind: result.kind, fingerprint, baseline: result.subject?.baseId ?? doc.baseId, ...(candidate ? { candidate } : {}), selected: doc.selected, evidence: result.recomputed?.evidence ?? doc.evidence, ...review, ...tail },
        exit: EXIT.OK,
      };
    }
    case 'case-package': {
      const opened = M.RC.rcOpenPackage(doc);
      const evidence = await consultation(ctx, M, opened.kind, opened.kind === 'finite-v1' ? M.RC.rcFiniteDoc(opened.doc) : opened.doc, opened.facts, opened.goal);
      return { value: { verified: true, kind: 'case-package', fingerprint, code: opened.code, facts: opened.facts, goal: opened.goal, evidence, ...tail }, exit: EXIT.OK };
    }
    case 'typed-case':
      return { value: { verified: true, kind: 'consultation', fingerprint, evidence: doc.answer ?? result.recomputed, ...tail }, exit: EXIT.OK };
    case 'typed-public-receipt': {
      const report = result.recomputed.report;
      const exit = report.passed ? EXIT.OK : EXIT.NO;
      // The standalone answer (typed-replay) is the verified envelope: exactly { verified, fingerprint, report } by default, for an
      // authentic approval and an authentic denial alike. The review engine's own diagnostics (--diagnostics) come from the same
      // replay that produced the report (verifyPublicTypedReceipt keeps it), not a second one.
      if (!standalone) return { value: { verified: true, kind: 'calculation', fingerprint, evidence: report, ...tail }, exit };
      const value = { verified: true, fingerprint, report: presentedReport(doc.report ?? report) };
      if (diagnostics) {
        const low = result.replayed;
        value.native = { ok: low.ok, fingerprintValid: low.fingerprintValid, mismatches: low.mismatches, passed: low.passed, evidenceDigest: low.evidenceDigest, engines: result.engines, checks };
      }
      return { value, exit };
    }
    default:
      return { value: { verified: true, kind: result.kind, fingerprint, ...tail }, exit: EXIT.OK };
  }
}

export const replay = withHelp('replay', async (ctx, words) => {
  if (words.length < 1 || words.length > 3) throw usage(`Usage: ${USAGES.replay}`);
  const { M, doc: light, text } = await receiptSource(ctx, words[0]);
  return guard(M, async () => {
    const doc = light ?? await parseReceipt(ctx, M, words[0], text);
    rejectCurrent(M.RC.detectFormat(doc), words[1] !== undefined); // before any current file is read
    const r = await verifyAny(ctx, M, doc, { current: currentPolicyOf(ctx, words[1], words[2]) });
    return done(r.value, r.exit);
  });
});

export const handlers = { 'case-reference': caseReference, 'open-reference': openReference, 'case-package': casePackage, replay };


