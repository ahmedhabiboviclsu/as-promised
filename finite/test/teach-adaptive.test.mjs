import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  startTeaching, answerTeaching, rejectCandidate, acceptCandidate, compile, evaluate, enumerate, applyChangeSet,
  teachingStats, resetTeachingStats, clearTeachingCache, policyId,
} from '../index.mjs';
import {
  streamTeachingBenchmark, freshPolicy, disputedCase, protectedCase, targetFields, assignments, fieldNames, BENCH_APPROVER, MAX_FIELDS,
} from '../bench/teaching-benchmark.mjs';
import { shipping, refund, OWNER } from './helpers.mjs';

const BENCH = fileURLToPath(new URL('../bench/teaching-benchmark.mjs', import.meta.url));
const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Reference candidate search written the slow, obvious way: for every subset of the repair case's
 * facts, add the row to a copy of the table, compile it, and evaluate every assignment.
 */
function reference(table, { repair, protect }) {
  const c0 = compile(table);
  const names = c0.inputNames;
  const base = enumerate(c0, {});
  const holds = (c, p) => { const r = evaluate(c, p.facts); return r.kind === 'decided' && r.outcome === p.expected; };
  const promises = [...table.precedents, { id: 'repair', ...repair }, { id: 'protect', ...protect }];
  const res0 = evaluate(c0, repair.facts);
  const overrides = res0.survivors.filter((id) => c0.rowById.get(id).isDecision && c0.rowById.get(id).decide !== repair.expected).sort(byStr);
  const out = { groups: new Map(), excluded: {} };
  for (let mask = 1; mask < 1 << names.length; mask++) {
    const when = {};
    names.forEach((n, i) => { if (mask & (1 << i)) when[n] = repair.facts[n]; });
    const t = structuredClone(table);
    t.rows.push({ id: 'A1', when, effect: { decide: repair.expected }, overrides: overrides.map((target) => ({ target, approvedBy: null })), source: 'ref', status: 'approved', approvedBy: null });
    const c = compile(t);
    if (promises.some((p) => !holds(c, p))) { out.excluded.reverses = (out.excluded.reverses ?? 0) + 1; continue; }
    const entries = enumerate(c, {});
    if (entries.some((e, i) => e.kind === 'conflict' && base[i].kind !== 'conflict')) { out.excluded.conflict = (out.excluded.conflict ?? 0) + 1; continue; }
    const sig = entries.map((e) => e.key).join('|');
    const g = out.groups.get(sig) ?? { members: [], changed: entries.filter((e, i) => e.key !== base[i].key).length };
    g.members.push(Object.keys(when).join(','));
    out.groups.set(sig, g);
  }
  return out;
}

const sameAsReference = (table, scenario) => {
  const ref = reference(table, scenario);
  const s = startTeaching(table, scenario);
  assert.equal(s.candidates.length, ref.groups.size);
  const refGroups = [...ref.groups.values()];
  for (const cand of s.candidates) {
    const members = [Object.keys(cand.conditions), ...cand.equivalent.map((e) => Object.keys(e))].map((k) => k.join(','));
    const g = refGroups.find((x) => x.members.length === members.length && members.every((m) => x.members.includes(m)));
    assert.ok(g, `candidate ${JSON.stringify(cand.conditions)} matches a reference behaviour group`);
    assert.equal(cand.changed.count, g.changed);
  }
  assert.equal(s.excluded.byCode['reverses-promise'] ?? 0, ref.excluded.reverses ?? 0);
  assert.equal(s.excluded.byCode['creates-conflict'] ?? 0, ref.excluded.conflict ?? 0);
  return s;
};

test('candidates match a slow reference search on both exhibits and on six Boolean fields', () => {
  sameAsReference(shipping().table, shipping().scenario);
  sameAsReference(refund().table, refund().scenario);
  const n = 6;
  const s = sameAsReference(freshPolicy(n), { repair: disputedCase(n), protect: protectedCase(n) });
  assert.equal(s.candidates.length, 63, 'one distinct behaviour for each non-empty conjunction');
  assert.equal(s.status, 'ambiguous');
});

test('63 conjunctions of six Booleans: every question is the most even split, and teaching stops when all survivors agree', () => {
  const n = 6;
  const names = fieldNames(n);
  const known = new Set([names.map(() => 'true').join(), names.map(() => 'false').join()]);
  const asKey = (f) => names.map((x) => String(f[x])).join();
  const questions = [];
  let correct = 0;
  let total = 0;
  for (let mask = 1; mask < 1 << n; mask++) {
    const target = targetFields(mask, n);
    const intended = (facts) => (target.every((f) => facts[f] === true) ? 'yes' : 'no');
    const table = freshPolicy(n); // a fresh policy for every target
    clearTeachingCache();
    let s = startTeaching(table, { repair: disputedCase(n), protect: protectedCase(n) });
    let asked = 0;
    while (s.status === 'ambiguous') {
      // Independent prediction of every surviving rule: "yes" exactly when all its fields are true.
      const survivors = s.candidates.map((c) => Object.keys(c.conditions));
      const predict = (fields, x) => (fields.every((f) => x[f]) ? 'yes' : 'no');
      const score = (x) => {
        const groups = { yes: 0, no: 0 };
        for (const fields of survivors) groups[predict(fields, x)]++;
        return [Math.max(groups.yes, groups.no), groups.yes ** 2 + groups.no ** 2, Number(groups.yes > 0 && groups.no > 0)];
      };
      const candidates = [...assignments(n)].filter((x) => !known.has(asKey(x)));
      const better = (a, b) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
      let best = null;
      for (const x of candidates) { const sc = score(x); if (sc[2] && (!best || better(sc, best))) best = sc; }
      const chosen = score(s.question.facts);
      assert.deepEqual(chosen.slice(0, 2), best.slice(0, 2), `target ${target}: question ${asked + 1} is not the most even split`);
      // Every pair of survivors must still disagree somewhere, or teaching should already have stopped.
      assert.equal(new Set(survivors.map((f) => candidates.map((x) => predict(f, x)).join(''))).size, survivors.length);
      s = answerTeaching(table, s, { facts: s.question.facts, expected: intended(s.question.facts), approvedBy: BENCH_APPROVER });
      asked++;
    }
    assert.equal(s.status, 'resolved', `target ${target}`);
    assert.deepEqual(Object.keys(s.candidates[0].conditions), target);
    const done = acceptCandidate(table, s, { approvedBy: BENCH_APPROVER, source: 'The hidden conjunction.', approveOverrides: true });
    const c = compile(done.table);
    for (const facts of assignments(n)) {
      total++;
      const r = evaluate(c, facts);
      if (r.kind === 'decided' && r.outcome === intended(facts)) correct++;
    }
    questions.push(asked);
  }
  assert.equal(total, 4032);
  assert.equal(correct, 4032, 'every final decision over the whole domain is the intended one');
  const sorted = [...questions].sort((a, b) => a - b);
  const median = sorted[31];
  const p95 = sorted[Math.ceil(0.95 * sorted.length) - 1];
  assert.equal(questions.length, 63);
  assert.ok(median <= 6 && p95 <= 6, `median ${median}, p95 ${p95}`);
  assert.equal(Math.max(...questions), 6);
});

test('the streaming benchmark runs the real flow, counts questions apart from clicks, and is reproducible', async () => {
  const lines = [];
  for await (const line of streamTeachingBenchmark({ fields: 6, seed: 7 })) lines.push(line);
  const summary = lines.at(-1);
  const targets = lines.filter((l) => l.type === 'target');
  assert.equal(summary.type, 'summary');
  assert.equal(targets.length, 63);
  assert.deepEqual(summary.total, 4032);
  assert.equal(summary.correct, 4032);
  assert.equal(summary.failures, 0);
  assert.ok(summary.questions.median <= 6 && summary.questions.p95 <= 6);
  assert.equal(new Set(targets.map((t) => t.mask)).size, 63);
  for (const t of targets) {
    assert.equal(t.clicks, t.questions + 2, 'clicks are counted apart from the owner questions');
    assert.ok(t.evaluations < 2000, `${t.evaluations} evaluations for one target: the table is reused across questions`);
  }
  assert.equal(Object.values(summary.questions.histogram).reduce((a, b) => a + b, 0), 63);
  assert.equal(summary.truncated, null);
  assert.match(summary.digest, /^[0-9a-f]{64}$/);

  // Same arguments, same digest. A different seed visits the targets in a different order.
  const digest = async (opts) => { let d; for await (const l of streamTeachingBenchmark(opts)) d = l; return d; };
  const a = await digest({ fields: 4, seed: 3 });
  const b = await digest({ fields: 4, seed: 3 });
  const c = await digest({ fields: 4, seed: 4 });
  assert.equal(a.digest, b.digest);
  assert.notEqual(a.digest, c.digest);
  assert.equal(a.total, 15 * 16);
  assert.equal(a.correct, a.total);
});

test('the benchmark is capped and streams: a cap, a time budget and an early stop all bound the work', async () => {
  const seen = [];
  for await (const line of streamTeachingBenchmark({ fields: 5, seed: 1, cap: 5 })) seen.push(line);
  assert.equal(seen.filter((l) => l.type === 'target').length, 5);
  assert.deepEqual([seen.at(-1).planned, seen.at(-1).targets, seen.at(-1).cap], [5, 5, 5]);
  // The first target is delivered before the rest are computed.
  const it = streamTeachingBenchmark({ fields: 6 });
  const first = await it.next();
  assert.equal(first.value.type, 'target');
  await it.return();
  // A time budget stops the run and says so.
  const out = [];
  for await (const l of streamTeachingBenchmark({ fields: 3, maxMs: -1 })) out.push(l);
  assert.equal(out.length, 1);
  assert.equal(out[0].truncated, 'max-ms');
  assert.equal(out[0].targets, 0);
  // A question cap makes a target fail loudly instead of looping.
  const strict = [];
  for await (const l of streamTeachingBenchmark({ fields: 4, cap: 2, maxQuestions: 1 })) strict.push(l);
  assert.equal(strict.at(-1).failures, 2);
  assert.match(strict[0].error, /more than 1 questions/);
  await assert.rejects(async () => { for await (const l of streamTeachingBenchmark({ fields: MAX_FIELDS + 1 })) void l; }, RangeError);
  await assert.rejects(async () => { for await (const l of streamTeachingBenchmark({ via: 'carrier-pigeon' })) void l; }, RangeError);
});

test('the benchmark file runs as a command and exits 0 only when every decision is right', () => {
  const r = spawnSync(process.execPath, [BENCH, '--fields', '3', '--cap', '4', '--seed', '2'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 5);
  assert.equal(lines.at(-1).correct, 4 * 8);
  const bad = spawnSync(process.execPath, [BENCH, '--fields', '99'], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
  assert.equal(bad.stdout, '');
  assert.match(JSON.parse(bad.stderr).error.message, /fields must be/);
});

test('through the real finite CLI the same teaching reaches the intended decisions', async () => {
  const lines = [];
  for await (const l of streamTeachingBenchmark({ fields: 3, cap: 2, seed: 5, via: 'cli' })) lines.push(l);
  const summary = lines.at(-1);
  assert.equal(summary.via, 'cli');
  assert.equal(summary.failures, 0);
  assert.equal(summary.correct, 16);
  assert.ok(lines[0].questions >= 1 && lines[0].questions <= 4);
  // The in-process flow asks the same number of questions for the same targets.
  const api = [];
  for await (const l of streamTeachingBenchmark({ fields: 3, cap: 2, seed: 5, via: 'api' })) api.push(l);
  assert.deepEqual(api.filter((l) => l.type === 'target').map((l) => [l.mask, l.questions]), lines.filter((l) => l.type === 'target').map((l) => [l.mask, l.questions]));
});

test('analysis is computed once per policy and reused for every question', () => {
  const n = 6;
  const table = freshPolicy(n);
  clearTeachingCache();
  resetTeachingStats();
  let s = startTeaching(table, { repair: disputedCase(n), protect: protectedCase(n) });
  const afterStart = teachingStats.evaluations;
  assert.equal(teachingStats.analyses, 1);
  assert.ok(afterStart < 63 * 64, `starting evaluated ${afterStart} assignments; 63 candidates times 64 would be ${63 * 64}`);
  let asked = 0;
  while (s.status === 'ambiguous') {
    const before = teachingStats.evaluations;
    s = answerTeaching(table, s, { facts: s.question.facts, expected: 'no', approvedBy: BENCH_APPROVER });
    asked++;
    assert.ok(teachingStats.evaluations - before < afterStart, 'an answer never repeats the analysis');
  }
  assert.equal(teachingStats.analyses, 1, `${asked} answers, one analysis`);
  assert.ok(teachingStats.cacheHits >= asked);
});

test('mutable inputs: tables, sessions and returned candidates cannot be corrupted through the cache', () => {
  clearTeachingCache();
  const { table, scenario } = shipping();
  const s0 = startTeaching(table, scenario);
  const snapshot = JSON.stringify(s0);
  // Scribble over everything that was returned.
  s0.candidates[0].row.when.zone = 'MUTATED';
  s0.candidates[0].changeSet.addRows[0].source = 'MUTATED';
  s0.candidates[0].changed.examples.length = 0;
  s0.candidates[0].evidence.length = 0;
  s0.question.options[0].changeSet.addPrecedents.length = 0;
  s0.question.facts.zone = 'MUTATED';
  s0.excluded.byCode['reverses-promise'] = 99;
  s0.cases[0].expected = 'MUTATED';
  const s1 = startTeaching(table, scenario);
  assert.equal(JSON.stringify(s1), snapshot);

  // Mutating the scenario the caller passed in, after the call, changes nothing already made.
  const scen = structuredClone(scenario);
  const s2 = startTeaching(table, scen);
  scen.repair.facts.zone = 'remote';
  scen.repair.expected = 'no_credit';
  assert.equal(JSON.stringify(s2), snapshot);
  const s3 = answerTeaching(table, s2, { facts: s2.question.facts, expected: 'no_credit', approvedBy: OWNER });
  assert.equal(s3.status, 'resolved');
  assert.equal(JSON.stringify(s2), snapshot, 'answering does not modify the session it was given');

  // Editing the table in place changes its identity: the old session is stale and the cache is not reused.
  const live = structuredClone(table);
  const a = startTeaching(live, scenario);
  live.rows.find((r) => r.id === 'S2').when = { service: 'priority' };
  assert.throws(() => answerTeaching(live, a, { facts: a.question.facts, expected: 'no_credit', approvedBy: OWNER }), (e) => e.code === 'stale-policy');
  assert.notEqual(startTeaching(live, scenario).status, undefined);
  // A saved session that is tampered with cannot smuggle in other facts.
  const tampered = structuredClone(s2);
  tampered.cases[0].facts.zone = 'nowhere';
  assert.throws(() => answerTeaching(table, tampered, { facts: s2.question.facts, expected: 'no_credit', approvedBy: OWNER }), (e) => e.code === 'value-out-of-domain');
  const forged = structuredClone(s2);
  forged.answers.push({ facts: { service: 'standard', arrival: 'late', zone: 'nowhere' }, expected: 'no_credit', approvedBy: OWNER });
  assert.throws(() => rejectCandidate(table, forged, forged.candidates[0].id, { by: OWNER }), (e) => e.code === 'value-out-of-domain');
});

test('source-only edits: new wording is used at once, sessions go stale and say it was only wording', () => {
  clearTeachingCache();
  const { table, scenario } = shipping();
  const s = startTeaching(table, scenario);
  assert.equal(s.candidates[0].staleIfAccepted[0].source, 'A shipment earns no service credit unless a listed exception applies.');
  const reworded = structuredClone(table);
  reworded.rows.find((r) => r.id === 'S1').source = 'Shipments are not credited unless an exception applies.';
  assert.notEqual(policyId(reworded), policyId(table));
  const s2 = startTeaching(reworded, scenario);
  assert.equal(s2.candidates[0].staleIfAccepted[0].source, 'Shipments are not credited unless an exception applies.');
  assert.equal(s2.candidates[0].evidence.find((e) => e.id === 'repair').deciding.find((d) => d.id === 'S1') ?? 'none', 'none');
  assert.deepEqual(s2.candidates.map((c) => c.conditions), s.candidates.map((c) => c.conditions), 'the candidates are the same, only the wording differs');
  assert.throws(() => answerTeaching(reworded, s, { facts: s.question.facts, expected: 'no_credit', approvedBy: OWNER }), (e) => e.code === 'stale-policy' && e.details.sourceOnly === true);
  const logic = structuredClone(reworded);
  logic.rows.find((r) => r.id === 'S2').when = { service: 'priority' };
  assert.throws(() => answerTeaching(logic, s, { facts: s.question.facts, expected: 'no_credit', approvedBy: OWNER }), (e) => e.details.sourceOnly === false);
});

test('public session shape, owner-approved change set, regression cases and per-case evidence are kept', () => {
  const { table, scenario } = shipping();
  const s0 = startTeaching(table, scenario);
  assert.deepEqual(Object.keys(s0).filter((k) => !['logicId'].includes(k)).sort(),
    ['answers', 'baseId', 'candidates', 'cases', 'eliminated', 'excluded', 'format', 'limit', 'message', 'question', 'rejections', 'ruleId', 'status']);
  assert.ok(Object.keys(s0.candidates[0]).includes('staleIfAccepted'));
  // Evidence: every remaining candidate keeps every saved case and both teaching cases.
  for (const cand of s0.candidates) {
    assert.deepEqual(cand.evidence.map((e) => [e.id, e.role]), [['late-priority-remote', 'precedent'], ['on-time-standard-local', 'precedent'], ['repair', 'repair'], ['protect', 'protect']]);
    assert.ok(cand.evidence.every((e) => e.holds && e.outcome === e.expected));
    assert.ok(cand.evidence.find((e) => e.id === 'repair').deciding.every((d) => d.id === cand.row.id), 'the new row is the one that decides the repaired case');
  }
  const s1 = answerTeaching(table, s0, { facts: s0.question.facts, expected: 'no_credit', approvedBy: OWNER });
  assert.deepEqual(s1.candidates[0].evidence.at(-1), {
    id: 'answer-1', role: 'answer', facts: s0.question.facts, expected: 'no_credit', outcome: 'no_credit', holds: true,
    deciding: [{ id: 'S1', source: 'A shipment earns no service credit unless a listed exception applies.' }],
  });
  assert.deepEqual(s1.eliminated.map((e) => [e.by.kind, e.by.predicted]), [['answer', 'service_credit']]);
  // Nothing is accepted without the owner's own words, approval and stale-statement decision.
  assert.throws(() => acceptCandidate(table, s1, { approvedBy: OWNER, source: 'x' }), (e) => e.code === 'needs-priority-approval');
  const done = acceptCandidate(table, s1, { approvedBy: OWNER, source: 'Late local shipments earn a service credit.', approveOverrides: true, staleResolutions: { S1: { keep: true } } });
  const row = done.table.rows.find((r) => r.id === 'A1');
  assert.deepEqual([row.status, row.approvedBy, row.overrides[0].approvedBy], ['approved', OWNER, OWNER]);
  assert.ok(done.table.precedents.some((p) => p.id === 'answer-1' && p.approvedBy === OWNER));
  // The changeSet offered with an option is exactly what applying it does.
  const option = s0.question.options.find((o) => o.expected === 'no_credit');
  const applied = applyChangeSet(table, option.changeSet);
  assert.equal(applied.rows.find((r) => r.id === 'A1').status, 'draft');
  // Rejection still works and is attributed.
  const r = rejectCandidate(table, s0, s0.candidates[0].id, { by: OWNER, reason: 'too broad' });
  assert.equal(r.eliminated[0].by.kind, 'owner');
});
