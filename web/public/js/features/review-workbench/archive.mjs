// Archive links and the historical replay helper. Pure; browser and Node; no Node built-ins, no network of its own.
//
//   /review#loom/<fixture>/<verdict|amendment>/<index>/<fingerprint>
//
//   fixture       one of FIXTURE_IDS: a registered historical review (see GET /api/review/archive/<fixture>)
//   index         zero-based position in the public Cartesian numbering of the assignments: inputs in declaration
//                 order, the last input varying fastest (catalog/assignments.json `n` minus one)
//   fingerprint   the `fingerprint` of the replay-compat `precedent-loom/review-1` receipt for that fixture and that
//                 assignment, recalculated here. It is not a book digest and not a one-based index.
//
// Nothing here knows an answer for a fingerprint. A link names a fixture, a kind and an assignment; the books come
// from the archive, the receipt is sealed again from them (evidence recomputed by the portable engine), and the link
// is accepted only when its fingerprint equals the one just computed.
//
// Which books a receipt describes (an interpretation, see README "Archive links"):
//   verdict    base only: the fixture's reference book (the baseline; for `airline-active` the active released book)
//   amendment  base and candidate: the fixture's baseline and its proposal (for `airline-active` the historical
//              airline baseline and the active released book)
import { rcSealReview, rcComputeEvidence, rcVersionId, RC_REVIEW_VERIFIER } from '../replay-compat-verify.mjs';
import { portableEngine, ReplayError } from '../replay-compat-engine.mjs';
import { WorkbenchError, bookDigest, checkSource, isObj } from './book.mjs';
import { prepare, explain, domainTotal } from './engine.mjs';
import { assess, explainBoth } from './amend.mjs';

export const ARCHIVE_FORMAT = 'review-archive/1';
/** The registered historical fixtures, in the order the archive lists them. */
export const FIXTURE_IDS = Object.freeze(['shipping', 'airline-broad', 'airline-narrow', 'kiro-narrow', 'airline-active']);
export const ARCHIVE_KINDS = Object.freeze(['verdict', 'amendment']);
const SHA = /^[0-9a-f]{64}$/;

export const isFixtureId = (id) => FIXTURE_IDS.includes(id);

// ---- the public assignment index ------------------------------------------------------------------------------------

/** Number of assignments of a book. */
export function publicTotal(book) {
  const c = portableEngine.compile(book);
  return portableEngine.combinations(c);
}

/** Facts of the assignment at a zero-based public index, in declaration order. Throws WorkbenchError('bad-index'). */
export function publicFactsAt(book, index) {
  const c = portableEngine.compile(book);
  const total = portableEngine.combinations(c);
  if (!Number.isSafeInteger(index) || index < 0 || index >= total) throw new WorkbenchError('bad-index', `Assignment ${index} does not exist. The public index is zero-based and this policy has ${total} assignments (0 to ${total - 1}).`, { total });
  return portableEngine.factsAt(c, index);
}

/** The zero-based public index of complete facts. Throws WorkbenchError('bad-facts') when a fact is missing or outside its domain. */
export function publicIndexOf(book, facts) {
  const names = Object.keys(book.inputs);
  let at = 0;
  for (const n of names) {
    const dom = book.inputs[n];
    const i = isObj(facts) ? dom.indexOf(facts[n]) : -1;
    if (i < 0) throw new WorkbenchError('bad-facts', `The facts need a value for "${n}" from ${JSON.stringify(dom)}.`, { field: n });
    at = at * dom.length + i;
  }
  return at;
}

// ---- receipts and fingerprints --------------------------------------------------------------------------------------

const doc = (d) => ({ book: d.book, source: d.source }); // exactly {book, source}, in that order

/**
 * Seal the `precedent-loom/review-1` receipt for a selected assignment. The evidence is recomputed here by the
 * portable engine; nothing is copied from a stored receipt.
 * @param o.kind 'verdict' | 'amendment'   o.base {book, source}   o.candidate {book, source} (amendment only)
 * @param o.selected complete facts
 * @throws ReplayError (structure, selected-invalid, bound-exceeded) or WorkbenchError (bad-kind)
 */
export function resealReview({ kind, base, candidate = null, selected }) {
  if (!ARCHIVE_KINDS.includes(kind)) throw new WorkbenchError('bad-link', 'A link is for a verdict or an amendment.');
  if (kind === 'amendment' && !candidate) throw new WorkbenchError('no-amendment', 'An amendment receipt needs a candidate.');
  const b = doc(base);
  const c = kind === 'amendment' ? doc(candidate) : null;
  const evidence = rcComputeEvidence(portableEngine, b, c, selected);
  const body = { verifier: RC_REVIEW_VERIFIER, kind, base: b, baseId: rcVersionId(b) };
  if (c) Object.assign(body, { candidate: c, candidateId: rcVersionId(c) });
  Object.assign(body, { selected: { ...selected }, evidence });
  return rcSealReview(body);
}

/** The books an archive fixture contributes to a receipt of `kind`. null when the fixture has no such receipt. */
export function archiveSubject(archive, kind) {
  if (!isObj(archive)) return null;
  if (kind === 'verdict') return isObj(archive.verdict?.book) ? { base: archive.verdict } : null;
  const am = archive.amendment;
  return isObj(am?.base?.book) && isObj(am?.candidate?.book) ? { base: am.base, candidate: am.candidate } : null;
}

/** Receipt of one assignment of an archive fixture. `index` is the zero-based public index. */
export function archiveReceipt(archive, { kind, index }) {
  const subject = archiveSubject(archive, kind);
  if (!subject) throw new WorkbenchError(kind === 'amendment' ? 'no-amendment' : 'unknown-edition', `Fixture ${archive?.id} has no ${kind}.`);
  const selected = publicFactsAt((subject.candidate ?? subject.base).book, index);
  return resealReview({ kind, base: subject.base, candidate: subject.candidate ?? null, selected });
}

// ---- the link ------------------------------------------------------------------------------------------------------

export function buildArchiveLink({ fixture, kind, index, fingerprint, origin = '' }) {
  if (!isFixtureId(fixture)) throw new WorkbenchError('bad-link', `"${fixture}" is not a registered fixture (${FIXTURE_IDS.join(', ')}).`);
  if (!ARCHIVE_KINDS.includes(kind)) throw new WorkbenchError('bad-link', 'A link is for a verdict or an amendment.');
  if (!Number.isSafeInteger(index) || index < 0) throw new WorkbenchError('bad-link', 'The assignment index is a whole number from 0.');
  if (!SHA.test(String(fingerprint))) throw new WorkbenchError('bad-link', 'The fingerprint is a 64-character lower-case SHA-256.');
  return `${origin}/review#loom/${fixture}/${kind}/${index}/${fingerprint}`;
}

/**
 * The link factory. Give it an archive fixture (the payload of GET /api/review/archive/<id>), a kind, and the
 * selected assignment as an index or as facts; it returns the link and the receipt it was sealed from.
 * @returns {{link, fingerprint, index, facts, receipt}}
 */
export function archiveLinkFor(archive, { kind, index, facts, origin = '' }) {
  const subject = archiveSubject(archive, kind);
  if (!subject) throw new WorkbenchError(kind === 'amendment' ? 'no-amendment' : 'unknown-edition', `Fixture ${archive?.id} has no ${kind}.`);
  const book = (subject.candidate ?? subject.base).book;
  const at = index ?? publicIndexOf(book, facts);
  const receipt = archiveReceipt(archive, { kind, index: at });
  return { link: buildArchiveLink({ fixture: archive.id, kind, index: at, fingerprint: receipt.fingerprint, origin }), fingerprint: receipt.fingerprint, index: at, facts: receipt.selected, receipt };
}

// ---- replay --------------------------------------------------------------------------------------------------------

/**
 * Owner totals of an amendment assessment, recomputed over every assignment.
 * `explanationOnly` is every assignment with the same result and a different explanation (winning, matched, overridden or
 * derived clauses); `winnerChanged` is the subset whose winning rules differ.
 */
export function ownerTotals(assessment) {
  const i = assessment.impacts;
  if (!i?.comparable) return null;
  return {
    total: i.total, outcomeChanges: i.changed.length, explanationOnly: i.explanationOnly.length,
    winnerChanged: i.explanationOnly.filter((e) => e.winnerChanged).length, reversedProtected: assessment.promises.filter((p) => p.reversed).length,
  };
}

function publicDecide(checker, book, facts) {
  if (!checker) return null;
  try {
    const r = checker.preparePolicy({ book, source: '' }).audit({ candidate: { book: { precedents: [{ id: 'probe', facts, expected: '\u0000probe' }] } } }).cases[0];
    if (r.status === 'reversed' || r.status === 'upheld') return { kind: 'decided', outcome: r.actual, deciding: r.deciding.map((d) => d.id).sort() };
    return { kind: r.status, deciding: r.deciding.map((d) => d.id).sort() };
  } catch (e) { return { kind: 'error', message: String(e?.message ?? e) }; }
}
const sameDecision = (pub, ex) => pub.kind === ex.kind && pub.outcome === ex.outcome && pub.deciding.join() === ex.winning.map((w) => w.id).sort().join();

const refuse = (checks, code, message) => ({ ok: false, refusal: { code, message }, checks });

/**
 * Replay an archive link: parsed = {fixture, kind, index, sha256} (see parseArchiveLink in link.mjs).
 * @param o.fetchArchive async (fixture) => payload of GET /api/review/archive/<fixture>
 * @param o.checker optional public checker module ({preparePolicy})
 */
export async function replayArchive(parsed, { fetchArchive, checker = null } = {}) {
  const checks = [];
  const add = (name, ok, detail) => { checks.push({ name, ok, detail }); return ok; };
  add('link', true, `${parsed.kind} of fixture ${parsed.fixture}, assignment ${parsed.index} (zero-based), receipt fingerprint ${parsed.sha256.slice(0, 12)}…`);
  if (typeof fetchArchive !== 'function') { add('archive', false, 'No archive is available to replay from.'); return refuse(checks, 'unknown-edition', 'No archive is available to replay from.'); }
  let ar;
  try { ar = await fetchArchive(parsed.fixture); } catch (e) {
    add('archive', false, e.message);
    return refuse(checks, e.code ?? 'unknown-edition', e.message);
  }
  if (!isObj(ar) || ar.format !== ARCHIVE_FORMAT || ar.id !== parsed.fixture) {
    add('archive', false, 'The server returned nothing usable.');
    return refuse(checks, 'unknown-edition', `The server returned nothing usable for fixture ${parsed.fixture}.`);
  }
  add('archive', true, `Fixture ${ar.id}: ${ar.title ?? ''}`.trim());
  const subject = archiveSubject(ar, parsed.kind);
  if (!add('subject', Boolean(subject), subject ? `The fixture publishes a ${parsed.kind}.` : `Fixture ${ar.id} publishes no ${parsed.kind}.`)) {
    return refuse(checks, parsed.kind === 'amendment' ? 'no-amendment' : 'unknown-edition', `Fixture ${ar.id} publishes no ${parsed.kind}.`);
  }
  const parts = [['baseline', subject.base], ...(subject.candidate ? [['candidate', subject.candidate]] : [])];
  for (const [name, d] of parts) {
    if (typeof d.source !== 'string') { add(`${name}-source`, false, `The ${name} has no Markdown source.`); return refuse(checks, 'source-drift', `The ${name} has no Markdown source to check.`); }
    if (d.sha256 && !add(`${name}-seal`, bookDigest(d.book) === d.sha256, bookDigest(d.book) === d.sha256 ? `The ${name} book matches the fingerprint recorded with it.` : `The ${name} book does not match the fingerprint recorded with it.`)) {
      return refuse(checks, 'evidence-altered', `The ${name} book was changed after it was recorded.`);
    }
    const p = prepare(d.book);
    if (!add(`${name}-book`, p.ok, p.ok ? `The ${name} book is valid.` : `The ${name} book has errors: ${p.errors[0].message}`)) return refuse(checks, 'invalid-book', `The ${name} book is not valid.`);
    const drift = checkSource(d.book, d.source).filter((f) => f.severity === 'error');
    if (!add(`${name}-source`, drift.length === 0, drift.length ? `The ${name} Markdown differs from the book's wording for ${drift.map((f) => f.rule).join(', ')}.` : `The ${name} Markdown matches the book's wording, rule by rule.`)) {
      return refuse(checks, 'source-drift', `The ${name} Markdown does not match its book.`);
    }
  }
  const selectedBook = (subject.candidate ?? subject.base).book;
  const prepared = prepare(selectedBook);
  const total = domainTotal(prepared);
  if (!add('index', Number.isSafeInteger(parsed.index) && parsed.index >= 0 && parsed.index < total, `The fixture has ${total} assignments (public index 0 to ${total - 1}); the link asks for ${parsed.index}.`)) {
    return refuse(checks, 'bad-index', `Assignment ${parsed.index} does not exist (the public index runs from 0 to ${total - 1}).`);
  }
  const selected = publicFactsAt(selectedBook, parsed.index);
  let receipt;
  try { receipt = resealReview({ kind: parsed.kind, base: subject.base, candidate: subject.candidate ?? null, selected }); } catch (e) {
    if (!(e instanceof ReplayError)) throw e;
    add('receipt', false, e.message);
    return refuse(checks, e.code === 'bound-exceeded' ? 'bound-exceeded' : 'invalid-book', e.message);
  }
  add('receipt', true, `Sealed the ${parsed.kind} receipt again from the books and the selected assignment; evidence recomputed by ${portableEngine.id}.`);
  if (!add('fingerprint', receipt.fingerprint === parsed.sha256, receipt.fingerprint === parsed.sha256
    ? 'The link fingerprint equals the receipt fingerprint, recomputed here.'
    : `The link says ${parsed.sha256.slice(0, 12)}…, but this assignment's receipt hashes to ${receipt.fingerprint.slice(0, 12)}…. The link was changed or names other books or another assignment.`)) {
    return refuse(checks, 'link-changed', 'The link does not match the receipt it names. It was changed. It was not replayed.');
  }

  const base = { book: subject.base.book, source: subject.base.source };
  if (parsed.kind === 'verdict') {
    const ex = explain(prepare(base.book), selected);
    const pub = publicDecide(checker, base.book, selected);
    if (pub) {
      if (!add('public-checker', sameDecision(pub, ex), sameDecision(pub, ex) ? 'The public checker (src/audit.mjs) gives the same result.' : `The public checker disagrees: ${JSON.stringify(pub)}.`)) return refuse(checks, 'engines-disagree', 'Two independent evaluators disagree about this assignment. It was not accepted.');
    } else add('public-checker', true, 'The public checker was not available; only the portable engine was used.');
    return {
      ok: true, format: 'archive', kind: 'verdict', fixture: ar.id, edition: ar.id, title: ar.title, index: parsed.index, sha256: parsed.sha256, facts: selected,
      explanation: ex, recorded: null, agreement: null, checks, book: base.book, notice: ar.notice, receipt,
    };
  }

  const cand = { book: subject.candidate.book, source: subject.candidate.source };
  const sc = ar.scenario ?? {};
  const a = assess({ baseline: base, proposal: cand, cases: { repair: sc.repair ?? null, protect: sc.protect ? [sc.protect] : [] }, checker });
  if (checker) add('public-checker', a.promises.every((p) => p.agree), a.promises.every((p) => p.agree) ? 'The public checker agrees on every expectation.' : 'The public checker disagrees on an expectation.');
  const totals = ownerTotals(a);
  const recorded = ar.comparison?.counts;
  if (recorded && totals) {
    const same = recorded.total === totals.total && recorded.outcomeChanges === totals.outcomeChanges && recorded.explanationOnly === totals.explanationOnly && recorded.reversedProtected === totals.reversedProtected;
    if (!add('owner-totals', same, same
      ? `Recalculating every assignment gives the totals the archive records: ${totals.outcomeChanges} of ${totals.total} outcomes change, ${totals.explanationOnly} keep the result with a different explanation, ${totals.reversedProtected} protected case(s) reversed.`
      : `The archive records ${JSON.stringify(recorded)}, but recalculating gives ${JSON.stringify(totals)}.`)) return refuse(checks, 'evidence-differs', 'The recorded totals cannot be reproduced from the archive\'s own books. They were not accepted.');
  }
  const both = explainBoth(a, selected);
  return {
    ok: true, format: 'archive', kind: 'amendment', fixture: ar.id, edition: ar.id, title: ar.title, index: parsed.index, sha256: parsed.sha256,
    candidate: 'proposal', candidateLabel: subject.candidate.label ?? ar.amendment?.label ?? ar.title, facts: selected, before: both.before, after: both.after, assessment: a,
    scenario: sc, approvals: ar.approvals ?? null, checks, books: { prior: base.book, candidate: cand.book }, totals,
    reversed: a.promises.filter((p) => p.reversed).map((p) => p.id), receipt,
  };
}
