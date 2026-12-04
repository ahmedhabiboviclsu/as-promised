// Strict verification of historic finite receipts (verifier "precedent-loom/review-1"). Browser and Node safe.
// Nothing recorded in a receipt is trusted. The fingerprint and ids are integrity checks only; the evidence
// (counts, failures, traces) is recomputed from the embedded books by every engine passed in, and the engines
// must agree with each other and with the receipt.
//
// Embedding note: this file is not inlined into the standalone page.
import { sha256Hex } from '../lib/sha256.mjs';
import { ReplayError } from './replay-compat-engine.mjs';

export const RC_REVIEW_VERIFIER = 'precedent-loom/review-1';
export const RC_REVIEW_KINDS = Object.freeze(['verdict', 'amendment']);
export const RC_DEFAULT_LIMIT = 20000;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const compact = (v) => JSON.stringify(v);

function sortValue(v) {
  if (Array.isArray(v)) return v.map(sortValue);
  if (isObj(v)) { const o = {}; for (const k of Object.keys(v).sort()) if (v[k] !== undefined) o[k] = sortValue(v[k]); return o; }
  return v;
}
/** JSON with sorted keys. Used to compare two values, never to hash a historic receipt. */
export const rcCanonical = (v) => JSON.stringify(sortValue(v));
const same = (a, b) => rcCanonical(a) === rcCanonical(b);

/** SHA-256 of the compact JSON array [book, source with CRLF normalised to LF]. */
export const rcVersionId = (doc) => sha256Hex(compact([doc.book, doc.source.replace(/\r\n/g, '\n')]));

/** Fingerprint of a receipt: compact JSON in emitted property order, without `fingerprint`. */
export function rcReceiptFingerprint(receipt) {
  const rest = {};
  for (const k of Object.keys(receipt)) if (k !== 'fingerprint') rest[k] = receipt[k];
  return sha256Hex(compact(rest));
}

/** Seal an object the way historic receipts are sealed (used for tests and synthetic fixtures). */
export function rcSealReview(receiptWithoutFingerprint) {
  return { ...receiptWithoutFingerprint, fingerprint: rcReceiptFingerprint(receiptWithoutFingerprint) };
}

const AMENDMENT_KEYS = ['verifier', 'kind', 'base', 'baseId', 'candidate', 'candidateId', 'selected', 'evidence', 'fingerprint'];
const BASE_ONLY_KEYS = ['verifier', 'kind', 'base', 'baseId', 'selected', 'evidence', 'fingerprint'];
export const RC_AMENDMENT_EVIDENCE_KEYS = Object.freeze(['passed', 'total', 'changed', 'explanationOnly', 'failures', 'lost', 'sources', 'dead', 'structuralProblems', 'before', 'after']);
/** A verdict receipt's evidence is the public decision itself, nothing around it. */
export const RC_VERDICT_EVIDENCE_KEYS = Object.freeze(['kind', 'outcome', 'deciding', 'trace']);

const collator = new Intl.Collator('en');
/** English lexicographic order (no numeric collation: R10 sorts before R2), ties broken by code unit. */
export const rcCmp = (a, b) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);

/** The public decision: exactly {kind, outcome, deciding, trace}. Rule ids are walked in English lexicographic order. */
function viewOf(d) {
  return {
    kind: d.kind,
    outcome: d.outcome,
    deciding: [...d.deciding].sort(rcCmp),
    trace: [...d.trace].sort((a, b) => rcCmp(a.id, b.id)).map((t) => ({ id: t.id, source: t.source, matched: t.matchedFacts, effect: t.effect, overriddenBy: [...t.overriddenBy].sort(rcCmp) })),
  };
}
/** A precedent that is not upheld: exactly {id, expected, actual}. The native engine's status is not part of v1 evidence. */
const rowOf = (r) => ({ id: r.id, expected: r.expected, actual: r.actual ?? null });

/** Why a previous edition has no decision for facts the candidate added to a domain (the words a page shows). */
export const RC_OUTSIDE_PREVIOUS_DOMAIN = 'outside previous domain';
/**
 * The canonical `before` evidence of a selection the base edition cannot represent: a value its domain never listed, or an input
 * it never had. The base decided nothing there, so the evidence records literal null. Every engine derives the null from domain
 * membership alone; a selection the base can evaluate never gets null.
 */
export const RC_UNAVAILABLE_BEFORE = null;
/**
 * The earlier export form of the same fact. Receipts exported before the canonical null carry exactly this object. It is read only
 * by `rcAcceptsLegacyBefore`, which also demands that the recomputation is the unavailable case.
 */
export const RC_LEGACY_UNAVAILABLE_BEFORE = Object.freeze({ kind: 'unavailable', reason: RC_OUTSIDE_PREVIOUS_DOMAIN });
/** True when a recorded `before` is the legacy object for an unavailable base and the recomputation says the base cannot decide it. */
export function rcAcceptsLegacyBefore(recorded, recomputed) {
  return recomputed === RC_UNAVAILABLE_BEFORE && rcCanonical(recorded) === rcCanonical(RC_LEGACY_UNAVAILABLE_BEFORE);
}

/**
 * The facts of the base edition's own inputs taken from a candidate assignment, or null when the base cannot represent them:
 * a base input the facts do not carry, or a value outside the base domain of that input. Inputs only the candidate has are dropped.
 */
function baseProjection(cb, facts) {
  const out = {};
  for (const n of cb.inputNames) {
    if (!has(facts, n) || !cb.domains.get(n).includes(facts[n])) return null;
    out[n] = facts[n];
  }
  return out;
}

function domainsOk(engineCompiled, facts, what) {
  for (const n of engineCompiled.inputNames) {
    const v = facts[n];
    if (v === undefined || v === null || !engineCompiled.domains.get(n).includes(v)) {
      throw new ReplayError('selected-invalid', `${what}: the selected facts need a value for "${n}" within ${JSON.stringify(engineCompiled.domains.get(n))}.`, { field: n });
    }
  }
  for (const k of Object.keys(facts)) if (!engineCompiled.domains.has(k)) throw new ReplayError('selected-invalid', `${what}: the selected facts name an unknown input "${k}".`, { field: k });
}

/** The candidate as it would run once adopted: every draft rule activated. Property order is untouched. */
export function rcActivate(doc) {
  return { book: { ...doc.book, rules: doc.book.rules.map((r) => (r && typeof r === 'object' ? { ...r, status: 'approved' } : r)) }, source: doc.source };
}

function checked(engine, doc, what) {
  const errors = engine.validate(doc.book).filter((d) => d.severity === 'error');
  if (errors.length) throw new ReplayError('structure', `${what} has structural errors, so its evidence cannot be recomputed. First: ${errors[0].message}`, { count: errors.length });
  return engine.compile(doc.book);
}

/** The public decision of one policy for the selected facts: {kind, outcome, deciding, trace}. This is a verdict receipt's whole evidence. */
export function rcComputeDecision(engine, doc, selected) {
  const c = checked(engine, doc, 'The policy');
  domainsOk(c, selected, 'policy');
  return viewOf(engine.decide(c, selected));
}

/**
 * Recompute the evidence of a receipt with one engine.
 * Without a candidate the evidence is the public decision of `base` (a verdict). With a candidate it is the
 * eleven amendment fields, computed with every candidate draft activated.
 */
export function rcComputeEvidence(engine, base, candidate, selected, { limit = RC_DEFAULT_LIMIT } = {}) {
  if (!candidate) return rcComputeDecision(engine, base, selected);
  return computeAmendment(engine, base, candidate, selected, limit).evidence;
}

/**
 * Owner totals of an amendment over every candidate combination: `explanationOnly` counts every combination with the
 * same outcome label and a different ordered public trace (winners, matched facts, effects, overrides or derived
 * clauses); `winnerChanged` is the subset whose deciding rules differ. Only `explanationOnly` is receipt evidence.
 */
export function rcOwnerTotals(engine, base, candidate, selected, { limit = RC_DEFAULT_LIMIT } = {}) {
  const { evidence, winnerChanged } = computeAmendment(engine, base, candidate, selected, limit);
  return { total: evidence.total, changed: evidence.changed, explanationOnly: evidence.explanationOnly, winnerChanged, failures: evidence.failures.length, lost: evidence.lost.length };
}

function computeAmendment(engine, base, candidate, selected, limit) {
  const subject = rcActivate(candidate);
  const cb = checked(engine, base, 'The base');
  const cs = checked(engine, subject, 'The candidate');
  const total = engine.combinations(cs);
  if (total > limit) throw new ReplayError('bound-exceeded', `${total} combinations exceed the limit of ${limit}. Raise --limit to recompute.`, { count: total, limit });
  domainsOk(cs, selected, 'candidate');
  // The selection is validated against the candidate (above). The base edition answers only when it can represent those facts.
  const baseFacts = baseProjection(cb, selected);

  const failures = (subject.book.precedents ?? []).map((p) => engine.evalPrecedent(cs, p)).filter((r) => r.status !== 'upheld').map(rowOf);
  const findings = engine.checkSource(subject.book, subject.source);
  const affectedBy = new Map(); // rule id -> assignments of the candidate in which the rule matches (is part of the public trace)
  const dead = engine.unreachable(cs, limit).map((d) => ({ rule: d.rule, reason: d.reason }));
  const before = baseFacts ? viewOf(engine.decide(cb, baseFacts)) : RC_UNAVAILABLE_BEFORE;
  let changed = 0;
  let explanationOnly = 0;
  let winnerChanged = 0;
  // A changed assignment is decided by the owner, not by the rules alone: whether the base could not represent it (new ground) or
  // decided it differently, it counts as adjudicated only when the candidate carries a case naming exactly those facts and every such
  // case expects the result the candidate gives. This is the changes[].expected contract of the public preview report.
  const named = new Map();
  for (const p of subject.book.precedents ?? []) { const k = rcCanonical(p.facts); named.set(k, [...(named.get(k) ?? []), p.expected]); }
  const unadjudicated = [];
  for (let i = 0; i < total; i++) {
    const facts = engine.factsAt(cs, i);
    const vc = viewOf(engine.decide(cs, facts));
    const bf = baseProjection(cb, facts);
    const vb = bf ? viewOf(engine.decide(cb, bf)) : null;
    const lb = vb === null ? 'unevaluable' : vb.kind === 'decision' ? `decision:${vb.outcome}` : vb.kind;
    const lc = vc.kind === 'decision' ? `decision:${vc.outcome}` : vc.kind;
    for (const t of vc.trace) affectedBy.set(t.id, (affectedBy.get(t.id) ?? 0) + 1);
    if (lb !== lc) {
      changed++;
      const expects = named.get(rcCanonical(facts));
      if (!(vc.kind === 'decision' && expects !== undefined && expects.every((e) => e === vc.outcome))) {
        unadjudicated.push({ facts, outcome: vc.kind === 'decision' ? vc.outcome : null, kind: vc.kind, before: vb === null ? null : vb.kind === 'decision' ? vb.outcome : vb.kind });
      }
    }
    if (lb === lc && compact(vb) !== compact(vc)) { // the whole ordered trace, not only the winners
      explanationOnly++;
      if (compact(vb.deciding) !== compact(vc.deciding)) winnerChanged++;
    }
  }
  // A base promise is lost when the candidate does not carry it unchanged (removed, other facts or other expectation)
  // or when the candidate's rules do not uphold it. Lost items are ids, nothing else.
  const carried = new Map((subject.book.precedents ?? []).map((p) => [p.id, p]));
  const lost = (base.book.precedents ?? []).filter((p) => {
    const q = carried.get(p.id);
    if (!q || !same(p.facts, q.facts) || q.expected !== p.expected) return true;
    return engine.evalPrecedent(cs, p).status !== 'upheld';
  }).map((p) => p.id);
  // One entry per rule with a source problem: a rule without its labeled paragraph is "missing"; a paragraph that
  // differs from the declared sentence or is repeated is "changed or duplicated". Orphan labels are warnings, not evidence.
  const sources = [];
  for (const f of findings) {
    if (f.severity !== 'error') continue;
    const why = f.code === 'source-missing' ? 'missing' : 'changed or duplicated';
    if (!sources.some((s) => s.id === f.rule)) sources.push({ id: f.rule, why, affected: affectedBy.get(f.rule) ?? 0 });
  }
  const sourceFindings = findings.map((f) => ({ code: f.code, severity: f.severity, id: f.rule, affected: affectedBy.get(f.rule) ?? 0 }));
  const after = viewOf(engine.decide(cs, selected));
  const passed = failures.length === 0 && lost.length === 0 && sources.length === 0 && unadjudicated.length === 0;
  return { evidence: { passed, total, changed, explanationOnly, failures, lost, sources, dead, structuralProblems: 0, before, after }, winnerChanged, sourceFindings, unadjudicated };
}
/** Blockers for assignments the base could not represent and no candidate case adjudicates (the first few by name). */
export function unadjudicatedBlockers(list, show = 5) {
  const facts = (f) => Object.entries(f).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ');
  const rows = (list ?? []).slice(0, show).map((u) => (u.before === null || u.before === undefined
    ? `new assignment ${facts(u.facts)} (outside the previous domain) is unadjudicated: no candidate case names these facts`
    : `changed assignment ${facts(u.facts)} (${u.before} before, ${u.outcome ?? u.kind} now) is unadjudicated: no candidate case names these facts with the result ${u.outcome ?? u.kind}`));
  if ((list ?? []).length > show) rows.push(`and ${list.length - show} more changed or new assignment(s) are unadjudicated`);
  return rows;
}
// ---- immutable comparisons -------------------------------------------------------------------

function labeled(source) {
  const map = new Map();
  for (const p of String(source).replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/).map((x) => x.trim()).filter(Boolean)) {
    if (p.startsWith('#') && !p.includes('\n')) continue;
    const m = /^(\S+?)\.[ \t]+([\s\S]*)$/.exec(p);
    if (m) map.set(m[1], [...(map.get(m[1]) ?? []), m[2].trim()]);
  }
  return map;
}

/** Coverage: every base input survives with at least its values. */
export function rcCompareCoverage(base, other) {
  const problems = [];
  for (const [name, values] of Object.entries(base.book.inputs ?? {})) {
    const o = (other.book.inputs ?? {})[name];
    if (!Array.isArray(o)) problems.push(`input "${name}" is gone`);
    else {
      const gone = values.filter((v) => !o.includes(v));
      if (gone.length) problems.push(`input "${name}" lost value(s) ${gone.map((v) => JSON.stringify(v)).join(', ')}`);
    }
  }
  return problems;
}
/** Precedents: every base precedent is present, unchanged (same id, facts and expected outcome). */
export function rcComparePrecedents(base, other) {
  const out = new Map((other.book.precedents ?? []).map((p) => [p.id, p]));
  const problems = [];
  for (const p of base.book.precedents ?? []) {
    const q = out.get(p.id);
    if (!q) problems.push(`precedent "${p.id}" is missing`);
    else if (!same(p.facts, q.facts) || q.expected !== p.expected) problems.push(`precedent "${p.id}" was changed`);
  }
  return problems;
}
/** Source: the wording of every clause that keeps its id must stay byte-identical. */
export function rcCompareSource(base, other) {
  const a = labeled(base.source);
  const b = labeled(other.source);
  const problems = [];
  for (const [id, texts] of a) {
    if (!b.has(id)) continue;
    if (!same(texts, b.get(id))) problems.push(`clause "${id}" was reworded`);
  }
  return problems;
}

function checkDoc(value, what) {
  if (!isObj(value) || !isObj(value.book) || typeof value.source !== 'string' || Object.keys(value).length !== 2 || Object.keys(value)[0] !== 'book') {
    throw new ReplayError('shape', `${what} must be exactly {book, source}.`);
  }
  return value;
}

/**
 * @param {object} receipt parsed JSON of a review-1 receipt
 * @param {{engines: object[], current?: object, limit?: number}} opts engines[0] is primary; all must agree.
 *   current is an optional {book, source} the receipt must match exactly (candidate if present, else base).
 *   currentAgainst: 'baseline' (default) or 'candidate' says which side of the receipt current must equal.
 *   strictSource refuses an amendment that rewords a clause it keeps (default: reported, not refused).
 */
export function rcVerifyReview(receipt, { engines, current, limit = RC_DEFAULT_LIMIT, strictSource = false, currentAgainst = 'baseline' } = {}) {
  const checks = [];
  const result = { ok: false, approved: false, format: RC_REVIEW_VERIFIER, kind: null, refused: [], checks, recomputed: null, subject: null, engines: (engines ?? []).map((e) => e.id) };
  const add = (name, ok, detail) => { checks.push({ name, ok, detail }); if (!ok) result.refused.push(name); return ok; };
  const done = () => { result.ok = checks.length > 0 && checks.every((c) => c.ok); return result; };
  if (!Array.isArray(engines) || engines.length === 0) throw new TypeError('rcVerifyReview needs at least one engine');

  // Shape
  try {
    if (!isObj(receipt)) throw new ReplayError('shape', 'A receipt must be a JSON object.');
    if (receipt.verifier !== RC_REVIEW_VERIFIER) throw new ReplayError('shape', `verifier must be ${RC_REVIEW_VERIFIER}.`);
    if (!RC_REVIEW_KINDS.includes(receipt.kind)) throw new ReplayError('shape', 'kind must be "verdict" or "amendment".');
    result.kind = receipt.kind;
    const withCandidate = has(receipt, 'candidate') || has(receipt, 'candidateId');
    if (receipt.kind === 'amendment' && !withCandidate) throw new ReplayError('shape', 'An amendment needs candidate and candidateId.');
    const want = withCandidate ? AMENDMENT_KEYS : BASE_ONLY_KEYS;
    const got = Object.keys(receipt);
    if (got.length !== want.length || !want.every((k, i) => got[i] === k)) throw new ReplayError('shape', `Expected properties in this order: ${want.join(', ')}.`);
    checkDoc(receipt.base, 'base');
    if (withCandidate) checkDoc(receipt.candidate, 'candidate');
    if (!isObj(receipt.selected) || !isObj(receipt.evidence)) throw new ReplayError('shape', 'selected and evidence must be objects.');
    if (typeof receipt.fingerprint !== 'string' || typeof receipt.baseId !== 'string' || (withCandidate && typeof receipt.candidateId !== 'string')) throw new ReplayError('shape', 'ids and fingerprint must be strings.');
    add('shape', true, `${receipt.kind} receipt with ${withCandidate ? 'base and candidate' : 'base only'}.`);
  } catch (e) {
    if (!(e instanceof ReplayError)) throw e;
    add('shape', false, e.message);
    return done();
  }
  const withCandidate = has(receipt, 'candidate');

  // Integrity (not authentication)
  add('fingerprint', rcReceiptFingerprint(receipt) === receipt.fingerprint, 'The fingerprint matches the content. This catches accidental change only; it proves nothing about who wrote the receipt.');
  const baseId = rcVersionId(receipt.base);
  add('base-id', baseId === receipt.baseId, baseId === receipt.baseId ? 'baseId matches SHA-256 of [book, source].' : `baseId is ${receipt.baseId}; the base content hashes to ${baseId}.`);
  const candidateId = withCandidate ? rcVersionId(receipt.candidate) : null;
  if (withCandidate) add('candidate-id', candidateId === receipt.candidateId, candidateId === receipt.candidateId ? 'candidateId matches SHA-256 of [book, source].' : `candidateId is ${receipt.candidateId}; the candidate content hashes to ${candidateId}.`);
  result.subject = { baseId, candidateId };

  // Recompute with every engine
  const verdict = receipt.kind === 'verdict';
  const computed = [];
  let fatal = null;
  for (const engine of engines) {
    try {
      if (verdict) computed.push({ engine: engine.id, evidence: rcComputeDecision(engine, withCandidate ? receipt.candidate : receipt.base, receipt.selected) });
      else {
        const a = computeAmendment(engine, receipt.base, receipt.candidate, receipt.selected, limit);
        computed.push({ engine: engine.id, evidence: a.evidence, sourceFindings: a.sourceFindings, unadjudicated: a.unadjudicated });
      }
    } catch (e) {
      if (!(e instanceof ReplayError)) throw e;
      fatal = e;
      break;
    }
  }
  if (fatal) {
    add(fatal.code === 'bound-exceeded' ? 'bound' : fatal.code === 'selected-invalid' ? 'selected' : 'structure', false, fatal.message);
    return done();
  }
  add('structure', true, 'Both books are structurally valid.');
  add('selected', true, 'The selected facts are complete and inside every domain.');
  const primary = computed[0].evidence;
  const disagree = computed.filter((c) => !same(c.evidence, primary));
  add('engines-agree', disagree.length === 0, disagree.length ? `${disagree.map((d) => d.engine).join(', ')} computed different evidence than ${computed[0].engine}. Nothing can be verified.` : `${computed.map((c) => c.engine).join(' and ')} computed identical evidence.`);
  result.recomputed = verdict ? { evidence: primary } : { passed: primary.passed, evidence: primary };

  // Evidence against the receipt
  const allowed = verdict ? RC_VERDICT_EVIDENCE_KEYS : RC_AMENDMENT_EVIDENCE_KEYS;
  const keys = Object.keys(receipt.evidence);
  const unknown = keys.filter((k) => !allowed.includes(k));
  const required = allowed; // both shapes are exact: no missing and no extra field
  const absent = required.filter((k) => !keys.includes(k));
  // Checked compatibility: an export from before the canonical null carries the unavailable object. It is accepted only where the
  // recomputation itself gives null (the base cannot decide the selection). Any other recorded `before` is compared as usual.
  const legacyBefore = !verdict && rcAcceptsLegacyBefore(receipt.evidence.before, primary.before);
  const agrees = (k) => (k === 'before' && legacyBefore) || same(receipt.evidence[k], primary[k]);
  const differs = keys.filter((k) => allowed.includes(k) && !agrees(k));
  if (unknown.length || absent.length || differs.length) {
    add('evidence', false, [
      unknown.length ? `unknown evidence field(s): ${unknown.join(', ')}` : '',
      absent.length ? `missing evidence field(s): ${absent.join(', ')}` : '',
      differs.length ? `recorded value differs from the recomputation for: ${differs.join(', ')}` : '',
    ].filter(Boolean).join('; '));
  } else {
    add('evidence', true, `All ${keys.length} recorded evidence fields equal the recomputation.`);
    if (legacyBefore) add('legacy-before', true, 'The recorded before is the earlier export of an unavailable base (the unavailable object). The recomputation is null, so it is accepted. New exports record null.');
  }

  // Immutable comparisons
  if (withCandidate) {
    const cov = rcCompareCoverage(receipt.base, receipt.candidate);
    add('coverage', cov.length === 0, cov.length ? cov.join('; ') : 'The candidate covers every base input and value.');
    // A removed or changed base precedent is a finding of the review, not damage to the receipt: the recomputed
    // `lost` list (compared with the recorded one above) carries it and blocks adoption. It does not refuse an authentic receipt.
    const pre = rcComparePrecedents(receipt.base, receipt.candidate);
    add('precedents', true, pre.length ? `Finding, recorded in evidence.lost and blocking adoption: ${pre.join('; ')}.` : 'Every base precedent is present and unchanged.');
    // Rewording a retained clause is what an amendment may do (the historical airline R2 and Kiro K1 do), so it is reported,
    // not refused, unless the caller asks for the strict rule.
    const src = rcCompareSource(receipt.base, receipt.candidate);
    add('source', !(strictSource && src.length), src.length ? `Reworded retained clause(s): ${src.join('; ')}.${strictSource ? '' : ' Reported only; an amendment may reword a clause it keeps.'}` : 'No retained clause was reworded.');
    // Candidate Markdown against the candidate's declared sentences: the specific diagnostics behind evidence.sources.
    const sf = computed[0].sourceFindings ?? [];
    result.sourceFindings = sf;
    result.unadjudicated = computed[0].unadjudicated ?? [];
    const sfText = sf.map((f) => `${f.code} ${f.id} (${f.affected} assignment${f.affected === 1 ? '' : 's'})`);
    add('source-labels', true, sfText.length ? `Findings, recorded in evidence.sources when they are errors: ${sfText.join('; ')}.` : 'Every candidate clause has exactly one labeled paragraph with its declared sentence.');
  }

  // Current policy. By default it is compared with the receipt's baseline (the policy as it stood before the proposal),
  // for an amendment and for a base-only receipt alike. currentAgainst: 'candidate' asks for the proposal instead.
  if (current !== undefined) {
    try {
      const cur = checkDoc(current, 'current');
      const toCandidate = currentAgainst === 'candidate';
      if (toCandidate && !withCandidate) throw new ReplayError('current-target', 'This receipt has no candidate to compare the current policy with.');
      // a verdict receipt that carries a candidate describes that candidate; only an amendment is about its baseline
      const useCandidate = withCandidate && (toCandidate || receipt.kind === 'verdict');
      const want = useCandidate ? candidateId : baseId;
      const have = rcVersionId(cur);
      if (have === want) add('current', true, `The current policy is exactly the ${useCandidate ? 'candidate' : 'baseline'} this receipt describes.`);
      else {
        const subject = useCandidate ? receipt.candidate : receipt.base;
        const why = [
          ...rcCompareCoverage(subject, cur).map((p) => `coverage: ${p}`),
          ...rcComparePrecedents(subject, cur).map((p) => `precedents: ${p}`),
          ...rcCompareSource(subject, cur).map((p) => `source: ${p}`),
        ];
        const hint = !useCandidate && withCandidate && have === candidateId ? ' This is the proposal, not the baseline; the current policy is compared with the baseline unless the candidate is asked for.' : '';
        add('current', false, `The current policy is ${have}; the receipt's ${useCandidate ? 'candidate' : 'baseline'} is ${want}.${why.length ? ` ${why.join('; ')}.` : ''}${hint}`);
      }
    } catch (e) {
      if (!(e instanceof ReplayError)) throw e;
      add('current', false, e.message);
    }
  }
  const ok = done().ok;
  // Verification records no approval and never lifts a finding: adoption needs a verified receipt AND a passing review.
  result.approved = false;
  if (receipt.kind === 'amendment') {
    const ev = result.recomputed.evidence;
    const blockers = [
      ...ev.failures.map((f) => `candidate case ${f.id} fails (expected ${f.expected}, actual ${f.actual})`),
      ...ev.lost.map((id) => `base promise ${id} is not honored`),
      ...ev.sources.map((s) => `clause ${s.id} source ${s.why} (${s.affected} assignment${s.affected === 1 ? '' : 's'})`),
      ...unadjudicatedBlockers(result.unadjudicated),
    ];
    if (!ok) blockers.push(`receipt refused: ${result.refused.join(', ')}`);
    result.adoption = { eligible: ok && ev.passed && blockers.length === 0, blockers };
    result.denial = ok && !ev.passed;
  }
  return result;
}