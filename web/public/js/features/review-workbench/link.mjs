// Public history links come in two forms, both under /review#loom/<name>/<verdict|amendment>/<index>/<sha256>:
//
//   Archive links (the registered historical fixtures, see archive.mjs; the form this module builds)
//     /review#loom/<fixture>/<verdict|amendment>/<index>/<fingerprint>
//     fixture      shipping, airline-broad, airline-narrow, kiro-narrow or airline-active
//     index        ZERO-based public Cartesian position (declaration order, the last input varies fastest)
//     fingerprint  the sealed replay-compat receipt's fingerprint, recomputed on replay (not a book digest)
//
//   Edition links (earlier form, still replayed)
//     /review#loom/<edition>/<verdict|amendment>/<assignment-index>/<sha256>
//     edition           a published policy edition (a catalog slug such as airline-refunds, or its rulebook SHA-256)
//     verdict           replay one assignment of the edition's rulebook;   sha256 = the rulebook's digest
//     amendment         replay a published amendment;                      sha256 = the digest of the candidate book
//     assignment-index  1-based row-major position of the assignment (the last input varies fastest)
//
// Replaying never trusts what a link or a file says about outcomes. It fetches the books, recomputes their
// fingerprints, then decides the assignment again with the portable engine (and the public checker when
// given). A link whose fingerprint does not match the books it names is refused, not repaired. A link whose first
// part names a fixture and whose fingerprint fits the receipt is an archive link; otherwise, when its index is at
// least 1, it is read as an edition link.
import { WorkbenchError, bookDigest, isObj, renderSource, checkSource } from './book.mjs';
import { prepare, explain, domainTotal, factsAt } from './engine.mjs';
import { assess, explainBoth } from './amend.mjs';
import { FIXTURE_IDS, isFixtureId, buildArchiveLink, replayArchive } from './archive.mjs';

export const LINK_KINDS = ['verdict', 'amendment'];
export { FIXTURE_IDS };
const SHA = /^[0-9a-f]{64}$/;
const EDITION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Split the text of a link into its four raw parts. Checks the shape only, never the meaning of the parts. */
function splitLink(text) {
  let s = String(text ?? '').trim();
  try { s = decodeURIComponent(s); } catch { /* keep as typed */ }
  const q = /[?&]loom=([^&#]+)/.exec(s);
  if (q) s = `loom/${q[1].replace(/^loom\//, '')}`;
  const at = s.indexOf('loom/');
  if (at < 0 || (at > 0 && !/[#/]$/.test(s.slice(0, at)))) throw new WorkbenchError('bad-link', 'Not a history link. It looks like /review#loom/<edition or fixture>/<verdict|amendment>/<index>/<sha256>.');
  const parts = s.slice(at + 5).split(/[?#]/)[0].split('/').filter((x) => x !== '');
  if (parts.length !== 4) throw new WorkbenchError('bad-link', `A history link has four parts after "loom/" (edition, verdict or amendment, assignment index, sha256); this one has ${parts.length}.`);
  const [edition, kind, idx, sha] = parts;
  if (!EDITION.test(edition)) throw new WorkbenchError('bad-link', 'The edition is not a valid name.');
  if (!LINK_KINDS.includes(kind)) throw new WorkbenchError('bad-link', `The second part must be "verdict" or "amendment", not "${kind}".`);
  if (!SHA.test(sha.toLowerCase())) throw new WorkbenchError('bad-link', 'The last part must be a 64-character SHA-256 in hexadecimal.');
  return { edition, kind, idx, sha: sha.toLowerCase() };
}

/** An edition link: 1-based index, sha256 = book digest. */
export function parseLink(text) {
  const { edition, kind, idx, sha } = splitLink(text);
  if (!/^[1-9][0-9]{0,8}$/.test(idx)) throw new WorkbenchError('bad-link', 'The assignment index must be a whole number from 1.');
  return { edition, kind, index: Number(idx), sha256: sha };
}

/** An archive link: a registered fixture, ZERO-based index, sha256 = receipt fingerprint. */
export function parseArchiveLink(text) {
  const { edition, kind, idx, sha } = splitLink(text);
  if (!isFixtureId(edition)) throw new WorkbenchError('bad-link', `"${edition}" is not a registered fixture (${FIXTURE_IDS.join(', ')}).`);
  if (!/^(0|[1-9][0-9]{0,8})$/.test(idx)) throw new WorkbenchError('bad-link', 'The assignment index must be a whole number from 0 (the public numbering is zero-based).');
  return { fixture: edition, kind, index: Number(idx), sha256: sha };
}

/** Read a link both ways. Returns {archive?, legacy?}; throws bad-link when neither reading is possible. */
export function parseAnyLink(text) {
  const { edition } = splitLink(text); // shape errors are the same for both readings
  const out = {};
  let archiveError = null;
  let legacyError = null;
  try { out.archive = parseArchiveLink(text); } catch (e) { archiveError = e; }
  try { out.legacy = parseLink(text); } catch (e) { legacyError = e; }
  if (!out.archive && !out.legacy) throw isFixtureId(edition) ? archiveError : legacyError;
  return out;
}

export const buildLink = ({ edition, kind, index, sha256, origin = '' }) => {
  if (!LINK_KINDS.includes(kind)) throw new WorkbenchError('bad-link', 'A link is for a verdict or an amendment.');
  return `${origin}/review#loom/${edition}/${kind}/${index}/${sha256}`;
};
export { buildArchiveLink };

/** Is this location hash (or text) a history link? */
export const looksLikeLink = (hash) => /(^|[#/?&])loom(=|\/)/.test(String(hash ?? ''));

function publicDecide(checker, book, facts) {
  if (!checker) return null;
  try {
    const rows = checker.preparePolicy({ book, source: '' }).audit({ candidate: { book: { precedents: [{ id: 'probe', facts, expected: '\u0000probe' }] } } }).cases;
    const r = rows[0];
    if (r.status === 'reversed' || r.status === 'upheld') return { kind: 'decided', outcome: r.actual, deciding: r.deciding.map((d) => d.id).sort() };
    return { kind: r.status, deciding: r.deciding.map((d) => d.id).sort() };
  } catch (e) { return { kind: 'error', message: String(e?.message ?? e) }; }
}

const refuse = (checks, code, message) => ({ ok: false, refusal: { code, message }, checks });

/**
 * @param link text of a history link
 * @param o.fetchEdition async (edition) => payload from GET /api/review/edition/<edition>
 * @param o.fetchArchive async (fixture) => payload from GET /api/review/archive/<fixture>
 * @param o.checker optional public checker module (/core/audit.mjs)
 */
export async function replayLink(link, { fetchEdition, fetchArchive, checker = null } = {}) {
  let any;
  try { any = parseAnyLink(link); } catch (e) { return refuse([{ name: 'link', ok: false, detail: e.message }], e.code ?? 'bad-link', e.message); }
  let archiveRefusal = null;
  if (any.archive) {
    const r = await replayArchive(any.archive, { fetchArchive, checker });
    if (r.ok || !any.legacy || typeof fetchEdition !== 'function') return r;
    archiveRefusal = r;
  }
  const legacy = await replayEdition(any.legacy, { fetchEdition, checker });
  if (!archiveRefusal || legacy.ok) return legacy;
  const note = { name: 'edition-link', ok: false, detail: `Read as an earlier edition link (one-based index, book fingerprint) it is refused too: ${legacy.refusal.code}.` };
  return { ...archiveRefusal, checks: [...archiveRefusal.checks, note] };
}

async function replayEdition(parsed, { fetchEdition, checker }) {
  const checks = [];
  const add = (name, ok, detail) => { checks.push({ name, ok, detail }); return ok; };
  add('link', true, `${parsed.kind} ${parsed.index} of ${parsed.edition}, fingerprint ${parsed.sha256.slice(0, 12)}…`);
  let ed;
  try { ed = await fetchEdition(parsed.edition); } catch (e) {
    add('edition', false, e.message);
    return refuse(checks, e.code ?? 'unknown-edition', e.message);
  }
  if (!isObj(ed) || !isObj(ed.rulebook?.book)) {
    add('edition', false, 'The server returned nothing usable.');
    return refuse(checks, 'unknown-edition', `The server returned nothing usable for edition ${parsed.edition}.`);
  }
  add('edition', true, `Edition ${ed.edition ?? parsed.edition}: ${ed.title ?? ''}`.trim());

  if (parsed.kind === 'verdict') return replayVerdict(parsed, ed, checks, add, checker);
  return replayAmendment(parsed, ed, checks, add, checker);
}

function replayVerdict(parsed, ed, checks, add, checker) {
  const book = ed.rulebook.book;
  const digest = bookDigest(book);
  if (!add('fingerprint', digest === parsed.sha256, digest === parsed.sha256 ? 'The link fingerprint matches the edition rulebook, recomputed here.' : `The link says ${parsed.sha256.slice(0, 12)}…, but the edition's rulebook hashes to ${digest.slice(0, 12)}…. The link was changed or names a different edition.`)) {
    return refuse(checks, 'link-changed', 'The link does not match the evidence it names. It was changed, or the edition was republished. It was not replayed.');
  }
  if (ed.rulebook.sha256 && !add('server-digest', ed.rulebook.sha256 === digest, ed.rulebook.sha256 === digest ? 'The server\'s recorded fingerprint agrees.' : 'The server recorded a different fingerprint than the book hashes to.')) {
    return refuse(checks, 'evidence-altered', 'The edition\'s book does not match the fingerprint recorded with it.');
  }
  const p = prepare(book);
  if (!add('book', p.ok, p.ok ? 'The rulebook is valid.' : `The rulebook has errors: ${p.errors[0].message}`)) return refuse(checks, 'invalid-book', 'The edition\'s rulebook is not valid.');
  if (typeof ed.policy === 'string') {
    const drift = checkSource(book, ed.policy).filter((f) => f.severity === 'error');
    add('source', drift.length === 0, drift.length ? `The policy Markdown differs from the book's wording for ${drift.map((d) => d.rule).join(', ')}.` : 'The policy Markdown matches the book\'s wording, rule by rule.');
  }
  const total = domainTotal(p);
  if (!add('index', parsed.index >= 1 && parsed.index <= total, `The edition has ${total} assignments; the link asks for ${parsed.index}.`)) return refuse(checks, 'bad-index', `Assignment ${parsed.index} does not exist (the edition has ${total}).`);
  const facts = factsAt(p.c, parsed.index - 1);
  const ex = explain(p, facts);
  const pub = publicDecide(checker, book, facts);
  if (pub) {
    const same = pub.kind === ex.kind && pub.outcome === ex.outcome && pub.deciding.join() === [...ex.winning.map((w) => w.id)].sort().join();
    if (!add('public-checker', same, same ? 'The public checker (src/audit.mjs) gives the same result.' : `The public checker disagrees: ${JSON.stringify(pub)}.`)) return refuse(checks, 'engines-disagree', 'Two independent evaluators disagree about this assignment. It was not accepted.');
  } else add('public-checker', true, 'The public checker was not available; only the portable engine was used.');
  const rec = (ed.assignments ?? []).find((a) => a.n === parsed.index) ?? null;
  let agreement = null;
  if (rec) {
    const sameOutcome = rec.kind === ex.kind && (rec.outcome ?? null) === (ex.outcome ?? null);
    const sameDeciding = [...rec.deciding].sort().join() === ex.winning.map((w) => w.id).sort().join();
    agreement = { outcome: sameOutcome, deciding: sameDeciding };
    if (!add('historical-evidence', sameOutcome && sameDeciding, sameOutcome && sameDeciding ? 'Recalculating gives the outcome and deciding rules the history recorded.' : `The history recorded ${rec.kind} ${rec.outcome ?? ''} (${rec.deciding.join(', ')}); recalculating gives ${ex.label} (${ex.winning.map((w) => w.id).join(', ')}).`)) {
      return refuse(checks, 'evidence-differs', 'The recorded evidence cannot be reproduced from its own book. It was not accepted.');
    }
  } else add('historical-evidence', true, 'This edition records no outcome for this assignment; the result below is recalculated only.');
  return { ok: true, kind: 'verdict', edition: ed.edition ?? parsed.edition, title: ed.title, index: parsed.index, sha256: parsed.sha256, facts, explanation: ex, recorded: rec, agreement, checks, book, notice: ed.notice };
}

function replayAmendment(parsed, ed, checks, add, checker) {
  const am = ed.amendment;
  if (!add('amendment', isObj(am), isObj(am) ? 'The edition publishes an amendment.' : 'This edition publishes no amendment.')) return refuse(checks, 'no-amendment', `Edition ${parsed.edition} publishes no amendment.`);
  const candidates = ['broad', 'scoped'].filter((k) => isObj(am[k]?.book));
  const pick = candidates.find((k) => bookDigest(am[k].book) === parsed.sha256);
  if (!add('fingerprint', Boolean(pick), pick ? `The link fingerprint matches the ${pick} candidate, recomputed here.` : `The link fingerprint ${parsed.sha256.slice(0, 12)}… matches none of this edition's candidate books. The link was changed or names another edition.`)) {
    return refuse(checks, 'link-changed', 'The link does not match any amendment candidate of this edition. It was changed. It was not replayed.');
  }
  const sealed = [['prior', am.prior], [pick, am[pick]]];
  for (const [name, part] of sealed) {
    if (part?.sha256 && !add(`${name}-seal`, bookDigest(part.book) === part.sha256, bookDigest(part.book) === part.sha256 ? `The ${name} book matches its recorded fingerprint.` : `The ${name} book does not match its recorded fingerprint.`)) {
      return refuse(checks, 'evidence-altered', `The ${name} book was changed after it was recorded.`);
    }
  }
  const prior = prepare(am.prior.book);
  const cand = prepare(am[pick].book);
  if (!add('books', prior.ok && cand.ok, prior.ok && cand.ok ? 'Both books are valid.' : 'A book in the amendment has errors.')) return refuse(checks, 'invalid-book', 'A book in this amendment is not valid.');
  const total = domainTotal(prior);
  if (!add('index', parsed.index >= 1 && parsed.index <= total, `The amendment covers ${total} assignments; the link asks for ${parsed.index}.`)) return refuse(checks, 'bad-index', `Assignment ${parsed.index} does not exist (there are ${total}).`);
  const facts = factsAt(prior.c, parsed.index - 1);
  const sc = am.scenario ?? {};
  const a = assess({
    baseline: { book: am.prior.book, source: renderSource(am.prior.book) },
    proposal: { book: am[pick].book, source: renderSource(am[pick].book) },
    cases: { repair: sc.repair ?? null, protect: sc.protect ? [sc.protect] : [] }, checker,
  });
  if (checker) add('public-checker', a.promises.every((p) => p.agree), a.promises.every((p) => p.agree) ? 'The public checker agrees on every expectation.' : 'The public checker disagrees on an expectation.');
  const both = explainBoth(a, facts);
  return {
    ok: true, kind: 'amendment', edition: ed.edition ?? parsed.edition, title: am.title ?? ed.title, index: parsed.index, sha256: parsed.sha256,
    candidate: pick, candidateLabel: am[pick].label, facts, before: both.before, after: both.after, assessment: a, scenario: sc,
    approvals: am.approvals ?? null, checks, books: { prior: am.prior.book, candidate: am[pick].book },
    reversed: a.promises.filter((p) => p.reversed).map((p) => p.id),
  };
}
