// Public calculation policy review. Pure and browser-safe: the compiler is injected as options.compile
// (public-review.mjs binds compilePublicTyped from public-runtime.mjs).
//
//   compile(policy) -> { evaluate(facts) -> { outputs, deciding: {output: stepId}, trace: [{id, source, value, items?, resources?, arithmetic?}] } }
//
// Two stages:
//   preparePair(before, after, options)   once per policy pair: validates and copies both policies, rejects schema
//                                         changes, compiles both, reads the embedded promises, diffs sources and
//                                         resources.
//   prepared.review(profile, options)     once per profile: evaluates EVERY case on both policies, every time.
//
// Every review runs the same evaluator and the same witness logic. The modes differ only in what they compute on top:
//   ordinary   report only
//   evidence   + the evidence digest (needed to seal or replay a receipt)
//   coverage   + which cases exercise each edited step, table, calendar and row
//   fingerprints  + canonical hashes of both policies
// Nothing is derived from an expected value, and no evaluation result is cached between reviews.
import { canonicalJson, hashJson } from './public-review-hash.mjs';
import {
  LIMITS, checkPolicy, clone, createEvidenceDigest, deepEqual, detailOf, fail, namedResources, normalizeEvaluation,
  outputMap, plainText, schemaDifferences, schemaInfo, validateProfile,
} from './public-review-model.mjs';
import { editedSteps, resourceChanges, rowRuntimeIds, sourceChanges, touchesResource, touchesRow, touchesStep } from './public-review-diff.mjs';
import { readPromises, extraAssertions, weakeningReasons } from './public-review-promises.mjs';
import { enumerateDomains } from './public-review-domain.mjs';

export const REMOVED_OR_WEAKENED = 'Protected precedent was removed or weakened';

function evaluator(compiled, side, trusted) {
  if (typeof compiled?.evaluate !== 'function') fail('BAD_COMPILER', `compile(${side}) result needs an evaluate(facts) function`, { side });
  return (facts) => {
    let raw;
    try { raw = compiled.evaluate(trusted ? facts : clone(facts)); } catch (e) {
      if (typeof e?.code !== 'string') throw e; // a bug, not a policy outcome
      return { ok: false, code: e.code, message: String(e.message) };
    }
    return { ok: true, ev: normalizeEvaluation(raw, trusted) };
  };
}

const outcomeOf = (r) => (r.ok ? r.ev.outputs : { error: { code: r.code, message: r.message } });
const decidingOf = (r) => (r.ok ? r.ev.deciding : null);

const PROMISE_AFTER = { value: 'PROMISE_BROKEN', deciding: 'PROMISE_BROKEN' };
const PROMISE_BEFORE = { value: 'BASELINE_UNSATISFIED', deciding: 'BASELINE_UNSATISFIED' };
const PROFILE_AFTER = { value: 'EXPECTATION_FAILED', deciding: 'DECIDING_MISMATCH' };

// One assertion source against one evaluation. Pushes failures; returns the outputs whose expected value held.
function check(src, r, side, codes, c, failures, satisfied) {
  let ok = true;
  const add = (code, extra, message) => {
    failures.push({ code, id: c.id, source: src.origin, sourceId: src.id, side, ...extra, facts: clone(c.facts), message });
    ok = false;
  };
  if (src.expected) {
    for (const name of Object.keys(src.expected)) {
      const want = src.expected[name];
      if (!r.ok) add(codes.value, { output: name, expected: want, actual: { error: r.code } }, `${side} policy cannot evaluate this case (${r.code}); expected ${name} = ${canonicalJson(want)}`);
      else if (deepEqual(r.ev.outputs[name], want)) { if (satisfied) satisfied.add(name); }
      else add(codes.value, { output: name, expected: want, actual: r.ev.outputs[name] }, `${name}: expected ${canonicalJson(want)}, ${side} policy gives ${canonicalJson(r.ev.outputs[name])}`);
    }
  }
  if (src.deciding) {
    for (const name of Object.keys(src.deciding)) {
      const want = src.deciding[name];
      const actual = r.ok ? r.ev.deciding[name] ?? null : null;
      if (actual !== want) add(codes.deciding, { output: name, expected: want, actual: r.ok ? actual : { error: r.code } }, `${name}: expected deciding step ${want}, ${side} policy gives ${r.ok ? actual : `error ${r.code}`}`);
    }
  }
  return ok;
}

// Validated JSON texts of both policies (size-checked). The shared cache keys on these.
export function pairTexts(before, after) {
  if (!before || typeof before !== 'object' || Array.isArray(before)) fail('BAD_POLICY', 'before policy must be a JSON object', { side: 'before' });
  if (!after || typeof after !== 'object' || Array.isArray(after)) fail('BAD_POLICY', 'after policy must be a JSON object', { side: 'after' });
  return [plainText(before, 'before policy', LIMITS.maxPolicyBytes), plainText(after, 'after policy', LIMITS.maxPolicyBytes)];
}

// options: { compile (required), trusted?: true when compile returns fresh result objects on every evaluate }
export function preparePair(beforeIn, afterIn, options = {}) {
  const [textBefore, textAfter] = pairTexts(beforeIn, afterIn);
  return preparePairFromTexts(textBefore, textAfter, options);
}

export function preparePairFromTexts(textBefore, textAfter, options = {}) {
  const compile = options.compile;
  if (typeof compile !== 'function') fail('BAD_COMPILER', 'options.compile (compilePublicTyped) is required');
  const trusted = options.trusted === true;
  const before = checkPolicy(JSON.parse(textBefore), 'before'), after = checkPolicy(JSON.parse(textAfter), 'after');

  const schema = schemaDifferences(before, after);
  if (schema.length) {
    fail('SCHEMA_CHANGED', `unreviewed schema change: ${schema.map((d) => `${d.kind} ${d.id ?? ''} ${d.change}`.replace(/\s+/g, ' ').trim()).join('; ')}`, { changes: schema });
  }
  const info = schemaInfo(after, 'after');
  let cb, ca;
  try { cb = compile(JSON.parse(textBefore)); } catch (e) { fail('BAD_POLICY', `before policy does not compile: ${e.message}`, { side: 'before', code: e.code }); }
  try { ca = compile(JSON.parse(textAfter)); } catch (e) { fail('BAD_POLICY', `after policy does not compile: ${e.message}`, { side: 'after', code: e.code }); }
  const evalBefore = evaluator(cb, 'before', trusted), evalAfter = evaluator(ca, 'after', trusted);
  const outputNames = Object.keys(outputMap(after)).sort();

  const basePromises = readPromises(before, 'before', info), laterPromises = readPromises(after, 'after', info);
  const srcChanges = sourceChanges(before, after, options.sourceOrder);
  const resChanges = resourceChanges(before, after);
  const edited = editedSteps(before, after);
  const promiseKeys = new Map([...basePromises, ...laterPromises].map((p) => [p, canonicalJson(p.facts)]));
  let domainRows = null;
  let fingerprints = null;
  let reviews = 0;

  function review(profileIn, ropts = {}) {
    const wantEvidence = ropts.evidence === true, wantCoverage = ropts.coverage === true;
    const wantFingerprints = ropts.fingerprints === true;
    const profile = validateProfile(profileIn, info);
    reviews++;
    const failures = [];
    const bad = (f) => failures.push(f);

    // ---- cases: declared domains (exhaustive) or the profile, then promises -----------------------
    const cases = [];
    const byKey = new Map();
    const addCase = (facts, key) => {
      let c = byKey.get(key);
      if (c) return { c, created: false };
      if (cases.length >= LIMITS.maxCases) fail('TOO_LARGE', `a review evaluates at most ${LIMITS.maxCases} distinct cases`);
      c = { id: null, facts, key, sources: null };
      byKey.set(key, c);
      cases.push(c);
      return { c, created: true };
    };
    const addSource = (c, s) => { (c.sources ??= []).push(s); };
    if (profile.mode === 'exhaustive') {
      domainRows ??= enumerateDomains(before).map((facts) => ({ facts, key: canonicalJson(facts) }));
      for (const r of domainRows) addCase(r.facts, r.key);
    }
    for (const pc of profile.cases) {
      const { c } = addCase(pc.facts, pc.key);
      c.id = pc.id;
      if (pc.expected || pc.deciding) addSource(c, { origin: 'profile', id: pc.id, expected: pc.expected, deciding: pc.deciding, codes: PROFILE_AFTER });
    }

    let addedPrecedentCases = 0;
    const attach = (p, source) => {
      if (p.problems.some((m) => m.startsWith('facts'))) return;
      const { c, created } = addCase(p.facts, promiseKeys.get(p));
      if (created) addedPrecedentCases++;
      if (c.id === null) c.id = p.id;
      if (source) addSource(c, source);
    };
    const laterById = new Map(laterPromises.map((p) => [p.id, p]));
    const baseProtected = new Set(basePromises.filter((p) => p.protected).map((p) => p.id));
    const invalid = (p, side, problems) => bad({ code: 'PROMISE_INVALID', id: p.id, protected: true, side, facts: clone(p.facts), problems, message: `${side === 'before' ? 'baseline protected' : 'protected'} promise ${p.id} is invalid: ${problems.join('; ')}` });

    for (const p of basePromises) {
      if (!p.protected) continue;
      if (p.problems.length) invalid(p, 'before', p.problems);
      const later = laterById.get(p.id);
      let weakened = false;
      if (!later) bad({ code: 'PROMISE_REMOVED', id: p.id, protected: true, facts: clone(p.facts), reason: REMOVED_OR_WEAKENED, message: `${REMOVED_OR_WEAKENED}: ${p.id} is missing from the after policy; it is still checked` });
      else {
        const reasons = weakeningReasons(p, later);
        if (reasons.length) {
          weakened = true;
          bad({ code: 'PROMISE_WEAKENED', id: p.id, protected: true, facts: clone(p.facts), reason: REMOVED_OR_WEAKENED, reasons, message: `${REMOVED_OR_WEAKENED}: ${p.id}: ${reasons.join('; ')}; the baseline version is still checked` });
        }
        if (later.problems.length && !(p.problems.length && deepEqual(p.problems, later.problems))) invalid(later, 'after', later.problems);
      }
      // The baseline assertions hold on both revisions.
      attach(p, p.problems.length ? null : { origin: 'promise', id: p.id, expected: p.expected, deciding: p.deciding, codes: PROMISE_AFTER, baseline: true });
      // Stricter assertions added later hold on the after revision.
      if (later && !weakened && !later.problems.length) {
        const extra = extraAssertions(p, later);
        if (extra.expected || extra.deciding) attach(later, { origin: 'promise', id: p.id, ...extra, codes: PROMISE_AFTER, baseline: false });
      }
    }
    for (const p of laterPromises) {
      if (baseProtected.has(p.id)) continue;
      if (p.protected) {
        if (p.problems.length) invalid(p, 'after', p.problems);
        attach(p, p.problems.length ? null : { origin: 'promise', id: p.id, expected: p.expected, deciding: p.deciding, codes: PROMISE_AFTER, baseline: false });
      } else if (!p.problems.length) attach(p, null);
    }
    // Unprotected earlier precedents contribute their facts as cases only.
    for (const p of basePromises) if (!p.protected && !p.problems.length) attach(p, null);

    // A profile expectation may not contradict a protected promise on the same facts.
    for (const c of cases) {
      if (!c.sources) continue;
      for (const o of c.sources) {
        if (o.origin !== 'profile' || !o.expected) continue;
        for (const p of c.sources) {
          if (p.origin !== 'promise' || !p.expected) continue;
          for (const k of Object.keys(o.expected)) {
            if (k in p.expected && !deepEqual(p.expected[k], o.expected[k])) bad({ code: 'PROMISE_CONFLICT', id: c.id, output: k, promise: p.id, facts: clone(c.facts), message: `profile expects ${k} = ${canonicalJson(o.expected[k])}, protected promise ${p.id} expects ${canonicalJson(p.expected[k])}` });
          }
        }
      }
    }

    // ---- evaluate every case on both sides, every time ------------------------------------------
    const digest = wantEvidence ? createEvidenceDigest() : null;
    const pairs = wantCoverage ? [] : null;
    const changes = [];
    let changed = 0, explanationOnly = 0, unchanged = 0;
    for (const c of cases) {
      const rb = evalBefore(c.facts), ra = evalAfter(c.facts);
      if (pairs) pairs.push([rb.ok ? rb.ev : null, ra.ok ? ra.ev : null]);
      if (digest) digest.add(c.facts, detailOf(rb.ok ? rb.ev : null), detailOf(ra.ok ? ra.ev : null));

      let changedOutputs;
      if (rb.ok && ra.ok) {
        changedOutputs = [];
        for (const n of outputNames) if (!deepEqual(rb.ev.outputs[n], ra.ev.outputs[n])) changedOutputs.push(n);
      } else changedOutputs = rb.ok === ra.ok && rb.code === ra.code ? [] : [...outputNames];
      let explanationChanged;
      if (rb.ok && ra.ok) explanationChanged = !deepEqual(rb.ev.deciding, ra.ev.deciding) || !deepEqual(rb.ev.trace, ra.ev.trace);
      else if (rb.ok !== ra.ok) explanationChanged = true;
      else explanationChanged = rb.message !== ra.message;

      // Assertions: every source must hold on the after policy; a baseline promise must also hold on the before policy.
      const satisfied = c.sources ? new Set() : null;
      let assertionsHold = true;
      if (c.sources) {
        for (const src of c.sources) {
          if (!check(src, ra, 'after', src.codes, c, failures, satisfied)) assertionsHold = false;
          if (src.baseline && !check(src, rb, 'before', PROMISE_BEFORE, c, failures, null)) assertionsHold = false;
        }
      }
      if (c.id !== null && !ra.ok && assertionsHold) bad({ code: 'CASE_NOT_EVALUABLE', id: c.id, facts: clone(c.facts), error: { code: ra.code, message: ra.message }, message: `the after policy cannot evaluate named case ${c.id} (${ra.code}: ${ra.message})` });

      if (changedOutputs.length) {
        changed++;
        let open = changedOutputs;
        if (satisfied) open = changedOutputs.filter((n) => !satisfied.has(n));
        if (open.length) bad({ code: 'UNADJUDICATED_CHANGE', id: c.id, changedOutputs: open, facts: clone(c.facts), message: `${c.id === null ? 'a case' : `case ${c.id}`} changed ${open.join(', ')} and no expected value authorizes it` });
        changes.push({ id: c.id, facts: clone(c.facts), before: outcomeOf(rb), after: outcomeOf(ra), beforeDeciding: decidingOf(rb), afterDeciding: decidingOf(ra), changedOutputs, explanationChanged, adjudicated: assertionsHold && open.length === 0 });
      } else if (explanationChanged) {
        explanationOnly++;
        // Nothing changed that needs authorization, so the witness is adjudicated whenever its own assertions hold.
        changes.push({ id: c.id, facts: clone(c.facts), before: outcomeOf(rb), after: outcomeOf(ra), beforeDeciding: decidingOf(rb), afterDeciding: decidingOf(ra), changedOutputs: [], explanationChanged: true, adjudicated: assertionsHold });
      } else unchanged++;
    }

    const report = {
      passed: failures.length === 0,
      mode: profile.mode,
      total: cases.length,
      profileCases: profile.cases.length,
      addedPrecedentCases,
      changed, explanationOnly, unchanged,
      changes, failures,
      sourceChanges: srcChanges.map((e) => ({ ...e })),
    };
    if (resChanges.length) report.resourceChanges = resChanges.map((e) => ({ ...e, changedRows: [...e.changedRows] }));

    return {
      report,
      evidenceDigest: digest ? digest.finish() : null,
      coverage: pairs ? coverageOf(cases, pairs) : null,
      fingerprints: wantFingerprints ? { ...(fingerprints ??= { before: hashJson(before), after: hashJson(after) }) } : null,
    };
  }

  // Coverage is kept out of the report so the digest-bound report stays exact. Named cases only are listed by id.
  function coverageOf(cases, pairs) {
    const cover = (test) => {
      const coveredBy = [];
      let n = 0;
      for (let i = 0; i < cases.length; i++) if (test(pairs[i])) { n++; if (cases[i].id !== null) coveredBy.push(cases[i].id); }
      return { coveredBy, cases: n };
    };
    const uncovered = [];
    const note = (key, c) => { if (c.cases === 0) uncovered.push(key); };
    const step = (id) => { const c = cover((p) => touchesStep(id, p)); note(`step:${id}`, c); return { kind: 'step', id, ...c }; };
    const stepEdits = edited.map(step);
    const textual = srcChanges.map((e) => ({ kind: 'step', id: e.id, ...cover((p) => touchesStep(e.id, p)) }));
    const bt = namedResources(before, 'tables', 'table'), at = namedResources(after, 'tables', 'table');
    const resources = resChanges.map((e) => {
      const c = cover((p) => touchesResource(e, p));
      note(`${e.kind}:${e.id}`, c);
      const out = { kind: e.kind, id: e.id, ...c };
      if (e.kind === 'table') {
        out.rows = e.changedRows.map((name) => {
          const ids = rowRuntimeIds(e.id, name, bt.get(e.id), at.get(e.id));
          const rc = cover((p) => touchesRow(e.id, ids, p));
          note(`row:${e.id}/${name}`, rc);
          return { id: name, ...rc };
        });
      }
      return out;
    });
    return { sourceChanges: textual, stepEdits, resourceChanges: resources, uncovered };
  }

  return Object.freeze({
    review,
    policies: () => ({ before: JSON.parse(textBefore), after: JSON.parse(textAfter) }),
    texts: Object.freeze([textBefore, textAfter]),
    stats: () => ({ reviews, trusted }),
  });
}

// One-shot review with the full set of extras (the original contract): { report, evidenceDigest, coverage, fingerprints }.
// Pass evidence/coverage/fingerprints: false in options to skip any of them.
export function runReview(before, after, profile, options = {}) {
  const prepared = preparePair(before, after, options);
  return prepared.review(profile, { evidence: options.evidence !== false, coverage: options.coverage !== false, fingerprints: options.fingerprints !== false });
}
