// Decisions for interchange, computed by the project's canonical promise checker.
// The import below is the only line that differs in generated starters, where it
// points at a bundled copy (./audit.mjs). See scaffold.js.
import { preparePolicy, AuditInputError } from '../../src/audit.mjs';
import { validateDocument, enumerateFacts, domainSize, DEFAULT_MAX_COMBINATIONS } from './kernel.js';

export { AuditInputError };

function toResult(row) {
  return {
    outcome: row.status === 'upheld' || row.status === 'reversed' ? 'decision' : row.status,
    decision: row.actual,
    citations: row.deciding.map((c) => ({ id: c.id, source: c.source })),
    missing: row.missing,
    ...(row.explanation ? { explanation: row.explanation } : {}),
  };
}

/**
 * Prepare a document with the canonical audit (src/audit.mjs). Throws AuditInputError when the
 * audit rejects the book (bad effects, cycles, unknown facts, derived-domain violations...).
 *
 * outcome is "decision", "conflict", "undecided" or "missing-input". `citations` are the exact
 * winning clauses ({id, source}) reported by the audit; for a conflict they are the disagreeing clauses.
 */
export function prepare(doc) {
  const policy = preparePolicy(doc);
  const run = (cases) => policy.audit({ candidate: { book: { precedents: cases } } }).cases;
  return {
    /** Evaluate many fact sets in one audit pass. */
    evaluateMany(factsList) {
      return run(factsList.map((facts, i) => ({ id: `#${i}`, facts, expected: null }))).map(toResult);
    },
    evaluate(facts) { return this.evaluateMany([facts])[0]; },
    /** Check saved promises. `pass` is true only for an upheld decision. */
    checkPromises(precedents) {
      return run(precedents.map((p) => ({ id: p.id, facts: p.facts, expected: p.expected }))).map((row) => ({
        id: row.id, expected: row.expected, status: row.status, actual: row.actual,
        citations: row.deciding.map((c) => ({ id: c.id, source: c.source })), missing: row.missing,
        pass: row.status === 'upheld',
      }));
    },
  };
}

/** Structural checks plus the canonical audit's own validation. Returns diagnostics. */
export function validate(doc) {
  const d = validateDocument(doc);
  if (d.length) return d;
  try { preparePolicy(doc); } catch (e) {
    if (!(e instanceof AuditInputError)) throw e;
    d.push({ level: 'error', code: 'audit_rejected', message: e.message });
  }
  return d;
}

/**
 * Decide every input combination, unless the space is above `max`: then nothing is built
 * and the result says so. Never silently treats a gap as covered.
 * @returns {{combinations:number, expanded:boolean, limit:number, decided?:number, undecided?:object[], conflict?:object[]}}
 */
export function coverage(doc, max = DEFAULT_MAX_COMBINATIONS) {
  const size = domainSize(doc.book.inputs, max);
  if (size.exceeds) return { combinations: size.combinations, expanded: false, limit: max };
  const facts = enumerateFacts(doc.book, max);
  const results = prepare(doc).evaluateMany(facts);
  const out = { combinations: facts.length, expanded: true, limit: max, decided: 0, undecided: [], conflict: [] };
  results.forEach((r, i) => {
    if (r.outcome === 'decision') out.decided++;
    else if (r.outcome === 'conflict') out.conflict.push({ facts: facts[i], citations: r.citations });
    else out.undecided.push({ facts: facts[i] });
  });
  return out;
}
