// An oracle for archive links that shares no code with web/public/js/features/review-workbench/archive.mjs: the
// evidence comes from the workspace engine (replay-compat/src/engines.mjs), the facts are walked out of the book's
// inputs by hand and the hash is node:crypto over the receipt's compact JSON. Tests compare it with the factory.
import { createHash } from 'node:crypto';
import { workspaceEngine } from '../../replay-compat/src/engines.mjs';
import { rcComputeEvidence } from '../public/js/features/replay-compat-verify.mjs';

const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

/** Facts of the assignment at a zero-based public index: inputs in declaration order, the last varying fastest. */
export function factsAtIndex(book, index) {
  const names = Object.keys(book.inputs);
  const out = {};
  let rest = index;
  for (let j = names.length - 1; j >= 0; j--) { const d = book.inputs[names[j]]; out[names[j]] = d[rest % d.length]; rest = Math.floor(rest / d.length); }
  return Object.fromEntries(names.map((n) => [n, out[n]]));
}

/** The review-1 receipt of a fixture assignment, built from the raw archive payload (GET /api/review/archive/<id>). */
export function independentReceipt(ar, kind, index) {
  const pick = kind === 'verdict' ? { base: ar.verdict } : { base: ar.amendment.base, candidate: ar.amendment.candidate };
  const selected = factsAtIndex((pick.candidate ?? pick.base).book, index);
  const doc = (d) => ({ book: d.book, source: d.source });
  const id = (d) => sha(JSON.stringify([d.book, d.source.replace(/\r\n/g, '\n')]));
  const body = { verifier: 'precedent-loom/review-1', kind, base: doc(pick.base), baseId: id(pick.base) };
  if (pick.candidate) Object.assign(body, { candidate: doc(pick.candidate), candidateId: id(pick.candidate) });
  Object.assign(body, { selected, evidence: rcComputeEvidence(workspaceEngine, doc(pick.base), pick.candidate ? doc(pick.candidate) : null, selected) });
  return { ...body, fingerprint: sha(JSON.stringify(body)) };
}