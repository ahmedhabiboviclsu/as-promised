// Node engines for finite books. The authority is workspace/src (the new engine); the portable engine in
// web/public/js/features/replay-compat-engine.mjs runs beside it and every verification requires both to agree.
// src/audit.mjs, the public checker, is a third opinion on outcomes (see auditOutcome).
import { compileBook, decide, evalPrecedent, enumerateBook, combinationCount, factsAt, consult } from '../../workspace/src/engine.mjs';
import { validateBook, checkSource } from '../../workspace/src/book.mjs';
import { preparePolicy } from '../../src/audit.mjs';
import { portableEngine } from '../../web/public/js/features/replay-compat-engine.mjs';

export const workspaceEngine = Object.freeze({
  id: 'workspace/src',
  validate: validateBook,
  compile: compileBook,
  decide,
  evalPrecedent,
  unreachable: (c, limit) => enumerateBook(c, { limit }).unreachable,
  checkSource: (book, source) => checkSource(book, source),
  combinations: combinationCount,
  factsAt,
  consult,
});

/** Engines used by every Node verification, authority first. */
export const finiteEngines = () => [workspaceEngine, portableEngine];

/**
 * Outcome of one complete fact set according to the public checker src/audit.mjs.
 * @returns {{status:string, actual:string|null, deciding:string[]}}
 */
export function auditOutcome(book, facts) {
  const review = { candidate: { book: { precedents: [{ id: 'probe', facts, expected: '\u0000probe' }] } } };
  const row = preparePolicy({ book }).audit(review).cases[0];
  return { status: row.status, actual: row.actual, deciding: row.deciding.map((d) => d.id).sort() };
}
