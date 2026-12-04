// Owner products whose amendment extends an existing finite field's domain, built from literal JSON and checked by an
// independent reference evaluator that shares no code with the product (no engine, no verifier, no sealer).
//
// A product is written the way an owner would write it: a base edition, a candidate edition that adds one value to one input
// and a rule for it, labeled Markdown ("Id. Sentence", one paragraph per rule), and the candidate's cases. Nothing here calls
// replay-compat, workspace/src or src/audit.mjs, so a receipt sealed from `referenceEvidence` is evidence the verifier did not write.
import { createHash } from 'node:crypto';

export const clone = (v) => JSON.parse(JSON.stringify(v));
const rule = (id, source, when, decide, overrides = []) => ({ id, source, when, then: { decide }, overrides, status: 'approved' });
const markdown = (name, rules) => `# ${name}\n\n${rules.map((r) => `${r.id}. ${r.source}`).join('\n\n')}\n`;
const doc = (name, inputs, rules, precedents) => ({ book: { name, inputs, derived: {}, rules, precedents }, source: markdown(name, rules) });

/**
 * @returns {{name, base, candidate, adjudicators: string[], added: {input, value}, selections: object[]}}
 * `adjudicators` are the ids of the candidate cases that name the new assignments. Omitting any one of them leaves a new change
 * with no case that decides it.
 */
export function warehouseIntake() {
  const normal = rule('Normal', 'Every intake request is handled manually.', {}, 'manual');
  const online = rule('Online', 'An online intake request is handled by express.', { channel: 'online' }, 'express', ['Normal']);
  const base = doc('warehouse-intake', { channel: ['walk-in', 'phone'] }, [normal], [{ id: 'retain-walk-in', facts: { channel: 'walk-in' }, expected: 'manual' }]);
  const candidate = doc('warehouse-intake', { channel: ['walk-in', 'phone', 'online'] }, [normal, online], [
    { id: 'retain-walk-in', facts: { channel: 'walk-in' }, expected: 'manual' },
    { id: 'online-express', facts: { channel: 'online' }, expected: 'express' },
  ]);
  return { name: 'warehouse-intake', base, candidate, adjudicators: ['online-express'], added: { input: 'channel', value: 'online' } };
}

/** A different owner, input name, rule names and added value, so nothing can depend on "channel" or "online". */
export function loadingBay() {
  const standard = rule('Standard', 'A delivery is held for inspection.', {}, 'inspect');
  const transfer = rule('Transfer', 'A transfer delivery goes straight to the fast lane.', { source: 'transfer' }, 'fast-lane', ['Standard']);
  const base = doc('loading-bay', { source: ['supplier', 'return'] }, [standard], [
    { id: 'supplier-held', facts: { source: 'supplier' }, expected: 'inspect' },
    { id: 'return-held', facts: { source: 'return' }, expected: 'inspect' },
  ]);
  const candidate = doc('loading-bay', { source: ['supplier', 'return', 'transfer'] }, [standard, transfer], [
    { id: 'supplier-held', facts: { source: 'supplier' }, expected: 'inspect' },
    { id: 'return-held', facts: { source: 'return' }, expected: 'inspect' },
    { id: 'transfer-fast', facts: { source: 'transfer' }, expected: 'fast-lane' },
  ]);
  return { name: 'loading-bay', base, candidate, adjudicators: ['transfer-fast'], added: { input: 'source', value: 'transfer' } };
}

/** Two inputs: one new value creates two new assignments, and each needs its own case. A new value with a conflicting rule is included. */
export function dockGrid() {
  const standard = rule('Standard', 'Every dock delivery is inspected.', {}, 'inspect');
  const parcel = rule('Parcel', 'A parcel delivery is scanned.', { cargo: 'parcel' }, 'scan', ['Standard']);
  const east = rule('East', 'A delivery at the east dock bypasses inspection.', { dock: 'east' }, 'bypass', ['Standard', 'Parcel']);
  const base = doc('dock-grid', { dock: ['north', 'south'], cargo: ['pallet', 'parcel'] }, [standard, parcel], [
    { id: 'north-pallet', facts: { dock: 'north', cargo: 'pallet' }, expected: 'inspect' },
    { id: 'south-parcel', facts: { dock: 'south', cargo: 'parcel' }, expected: 'scan' },
  ]);
  const candidate = doc('dock-grid', { dock: ['north', 'south', 'east'], cargo: ['pallet', 'parcel'] }, [standard, parcel, east], [
    { id: 'north-pallet', facts: { dock: 'north', cargo: 'pallet' }, expected: 'inspect' },
    { id: 'south-parcel', facts: { dock: 'south', cargo: 'parcel' }, expected: 'scan' },
    { id: 'east-pallet', facts: { dock: 'east', cargo: 'pallet' }, expected: 'bypass' },
    { id: 'east-parcel', facts: { dock: 'east', cargo: 'parcel' }, expected: 'bypass' },
  ]);
  return { name: 'dock-grid', base, candidate, adjudicators: ['east-pallet', 'east-parcel'], added: { input: 'dock', value: 'east' } };
}

export const PRODUCTS = Object.freeze({ 'warehouse-intake': warehouseIntake, 'loading-bay': loadingBay, 'dock-grid': dockGrid });

/** The candidate without one of its adjudicating cases (the owner's "new named expectation" left out). Markdown is unchanged. */
export function withoutCase(product, id) {
  const candidate = clone(product.candidate);
  candidate.book.precedents = candidate.book.precedents.filter((p) => p.id !== id);
  return { ...product, candidate };
}

// ---- the independent reference ---------------------------------------------------------------------------------------------

const cmp = (a, b) => new Intl.Collator('en').compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
const matches = (r, facts) => Object.entries(r.when).every(([k, v]) => facts[k] === v);

/** Every assignment of a domain map, inputs in declaration order, the last varying fastest. */
export function assignments(inputs) {
  let all = [{}];
  for (const [name, values] of Object.entries(inputs)) all = all.flatMap((a) => values.map((v) => ({ ...a, [name]: v })));
  return all;
}

/** The public decision of a book for complete facts: {kind, outcome, deciding, trace}. Direct decisions and priorities only. */
export function referenceDecision(book, facts) {
  const hit = book.rules.filter((r) => r.status === 'approved' && matches(r, facts));
  const beaten = (r) => hit.filter((o) => o.overrides.includes(r.id)).map((o) => o.id).sort(cmp);
  const winners = hit.filter((r) => beaten(r).length === 0);
  const outcomes = [...new Set(winners.map((r) => r.then.decide))];
  return {
    kind: outcomes.length === 1 ? 'decision' : outcomes.length === 0 ? 'gap' : 'conflict',
    ...(outcomes.length === 1 ? { outcome: outcomes[0] } : {}),
    deciding: winners.map((r) => r.id).sort(cmp),
    trace: [...hit].sort((a, b) => cmp(a.id, b.id)).map((r) => ({ id: r.id, source: r.source, matched: r.when, effect: r.then, overriddenBy: beaten(r) })),
  };
}

const inDomain = (inputs, facts) => Object.entries(inputs).every(([k, vs]) => Object.hasOwn(facts, k) && vs.includes(facts[k]));
const label = (v) => (v === null ? 'unevaluable' : v.kind === 'decision' ? `decision:${v.outcome}` : v.kind);
const factsKey = (f) => JSON.stringify(Object.fromEntries(Object.keys(f).sort().map((k) => [k, f[k]])));

/**
 * The amendment evidence an owner expects, derived only from the two documents and the selected facts. The base answers only for
 * facts its own domains list; anything else has no base decision (`before` is null) and counts as a change that a candidate case
 * must adjudicate.
 */
export function referenceEvidence(base, candidate, selected) {
  const all = assignments(candidate.book.inputs);
  const baseView = (facts) => (inDomain(base.book.inputs, facts) ? referenceDecision(base.book, Object.fromEntries(Object.keys(base.book.inputs).map((k) => [k, facts[k]]))) : null);
  // Any changed assignment, new ground or decided differently by the base, is the owner's to adjudicate: a candidate case that names exactly
  // those facts, and every such case expects the result the candidate gives.
  const named = new Map();
  for (const p of candidate.book.precedents) named.set(factsKey(p.facts), [...(named.get(factsKey(p.facts)) ?? []), p.expected]);
  let changed = 0;
  let explanationOnly = 0;
  let unadjudicated = 0;
  for (const facts of all) {
    const b = baseView(facts);
    const c = referenceDecision(candidate.book, facts);
    if (label(b) !== label(c)) {
      changed++;
      const expects = named.get(factsKey(facts));
      if (!(c.kind === 'decision' && expects !== undefined && expects.every((e) => e === c.outcome))) unadjudicated++;
    } else if (JSON.stringify(b) !== JSON.stringify(c)) explanationOnly++;
  }
  const failures = candidate.book.precedents.map((p) => ({ id: p.id, expected: p.expected, view: referenceDecision(candidate.book, p.facts) }))
    .filter((r) => !(r.view.kind === 'decision' && r.view.outcome === r.expected)).map((r) => ({ id: r.id, expected: r.expected, actual: r.view.kind === 'decision' ? r.view.outcome : null }));
  const carried = new Map(candidate.book.precedents.map((p) => [p.id, p]));
  const lost = base.book.precedents.filter((p) => {
    const q = carried.get(p.id);
    if (!q || factsKey(q.facts) !== factsKey(p.facts) || q.expected !== p.expected) return true;
    const v = referenceDecision(candidate.book, p.facts);
    return !(v.kind === 'decision' && v.outcome === p.expected);
  }).map((p) => p.id);
  // a rule is dead when it decides or matches nowhere in the candidate's assignments
  const dead = candidate.book.rules.filter((r) => !all.some((f) => referenceDecision(candidate.book, f).trace.some((t) => t.id === r.id))).map((r) => ({ rule: r.id, reason: 'never matches' }));
  const sb = baseView(selected);
  const view = (v) => ({ kind: v.kind, outcome: v.outcome, deciding: v.deciding, trace: v.trace });
  return {
    passed: failures.length === 0 && lost.length === 0 && unadjudicated === 0,
    total: all.length, changed, explanationOnly, failures, lost, sources: [], dead, structuralProblems: 0,
    before: sb ? view(sb) : null,
    after: view(referenceDecision(candidate.book, selected)),
    unadjudicated,
  };
}

/** The evidence field list the receipt records: the reference evidence without the owner-only `unadjudicated` count. */
export function receiptEvidence(base, candidate, selected) {
  const { unadjudicated: _count, ...evidence } = referenceEvidence(base, candidate, selected);
  return evidence;
}

// ---- sealing, written independently of replay-compat ----------------------------------------------------------------------

const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
/** SHA-256 of the compact JSON array [book, source with CRLF read as LF]. */
export const versionId = (d) => sha(JSON.stringify([d.book, d.source.replace(/\r\n/g, '\n')]));
export const sealReceipt = (body) => ({ ...body, fingerprint: sha(JSON.stringify(body)) });
const only = (d) => ({ book: d.book, source: d.source });

/** A genuine precedent-loom/review-1 amendment receipt for `selected`, sealed with the evidence the reference computed. */
export function amendmentReceipt(base, candidate, selected, evidence = receiptEvidence(base, candidate, selected)) {
  return sealReceipt({
    verifier: 'precedent-loom/review-1', kind: 'amendment', base: only(base), baseId: versionId(base), candidate: only(candidate), candidateId: versionId(candidate), selected: clone(selected), evidence: clone(evidence),
  });
}

/**
 * The earlier export of an amendment whose selection the base cannot represent: the same evidence, with `before` written as the
 * unavailable object that exports carried before the canonical null. Sealed like any other receipt.
 */
export function legacyAmendmentReceipt(base, candidate, selected) {
  const evidence = receiptEvidence(base, candidate, selected);
  if (evidence.before !== null) throw new Error('the legacy form exists only for a selection the base cannot represent');
  return amendmentReceipt(base, candidate, selected, { ...evidence, before: { kind: 'unavailable', reason: 'outside previous domain' } });
}

/** Rewrite parts of a sealed receipt and seal it again (a forgery that is internally consistent: ids and fingerprint match its content). */
export function resealed(receipt, edit) {
  const r = clone(receipt);
  edit(r);
  delete r.fingerprint;
  r.baseId = versionId(r.base);
  r.candidateId = versionId(r.candidate);
  return sealReceipt(r);
}
