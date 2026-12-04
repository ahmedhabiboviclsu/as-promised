import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  interview, consult, startConsult, answerConsult, editConsult, setConsultGoal, rebaseConsult, consultLink, openConsultLink,
  replayConsultLink, traceOf, createBlankTable, edit, approveRow, enumerate, compile, policyId, clearConsultCache, consultStats,
} from '../index.mjs';
import { shipping, refund, rng, OWNER } from './helpers.mjs';

const CLI = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const cli = (...args) => JSON.parse(execFileSync(process.execPath, [CLI, ...args], { encoding: 'utf8' }));
const cliRaw = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

/** Two rows reach "yes" by different rules, so the outcome is certain before the winning rule is. */
function cover() {
  let t = createBlankTable('cover');
  t = edit(t, { type: 'addField', name: 'side', values: ['left', 'right'] });
  t = edit(t, { type: 'addField', name: 'size', values: ['big', 'small'] });
  for (const o of ['yes', 'no']) t = edit(t, { type: 'addOutcome', outcome: o });
  t = edit(t, { type: 'addRow', row: { id: 'D', when: {}, effect: { decide: 'no' }, source: 'default no' } });
  t = edit(t, { type: 'addRow', row: { id: 'L', when: { side: 'left' }, effect: { decide: 'yes' }, source: 'left is yes', overrides: ['D'] } });
  t = edit(t, { type: 'addRow', row: { id: 'R', when: { side: 'right' }, effect: { decide: 'yes' }, source: 'right is yes', overrides: ['D'] } });
  for (const id of ['D', 'L', 'R']) t = approveRow(t, id, { approvedBy: OWNER });
  return t;
}

/** A derived fact: heavy parcels are "large", large late parcels get a credit over the default. */
function derived() {
  let t = createBlankTable('derived');
  t = edit(t, { type: 'addField', name: 'weight', values: ['heavy', 'light'] });
  t = edit(t, { type: 'addField', name: 'arrival', values: ['late', 'on_time'] });
  t = edit(t, { type: 'addDerived', name: 'band', values: ['large', 'small'] });
  for (const o of ['credit', 'none']) t = edit(t, { type: 'addOutcome', outcome: o });
  t = edit(t, { type: 'addRow', row: { id: 'B1', when: { weight: 'heavy' }, effect: { set: 'band', value: 'large' }, source: 'Heavy parcels are large.' } });
  t = edit(t, { type: 'addRow', row: { id: 'N0', when: {}, effect: { decide: 'none' }, source: 'No credit by default.' } });
  t = edit(t, { type: 'addRow', row: { id: 'C1', when: { band: 'large', arrival: 'late' }, effect: { decide: 'credit' }, source: 'Large late parcels earn a credit.', overrides: ['N0'] } });
  for (const id of ['B1', 'N0', 'C1']) t = approveRow(t, id, { approvedBy: OWNER });
  return t;
}

test('defaults are unchanged: interview without a goal and with goal outcome are identical', () => {
  const t = shipping().table;
  for (const known of [{}, { arrival: 'late' }, { arrival: 'on_time' }, { arrival: 'late', service: 'priority' }]) {
    assert.deepEqual(interview(t, known, { goal: 'outcome' }), interview(t, known));
  }
  assert.throws(() => interview(t, {}, { goal: 'everything' }), (e) => e.code === 'bad-goal');
});

test('goal selects the certainty: outcome alone, winning rules, or the complete trace', () => {
  const t = cover();
  const byOutcome = interview(t, { size: 'big' });
  assert.equal(byOutcome.status, 'decided');
  assert.equal(byOutcome.basis, 'all-completions');
  // The outcome is certain, the winning row is not: rules and trace goals keep asking.
  for (const goal of ['rules', 'trace']) {
    const r = interview(t, { size: 'big' }, { goal });
    assert.equal(r.status, 'needs-fact', goal);
    assert.equal(r.question.field, 'side');
    assert.deepEqual(r.possibleOutcomes, ['yes']);
    assert.ok(r.question.afterAnswer.every((a) => a.states === 1));
  }
  const settled = interview(t, { size: 'big', side: 'left' }, { goal: 'rules' });
  assert.equal(settled.status, 'decided');
  assert.deepEqual(settled.deciding.map((d) => d.id), ['L']);
  // Fields that cannot affect the goal are still never asked.
  assert.deepEqual(interview(t, { side: 'left' }, { goal: 'trace' }).status, 'decided');
});

test('outcome goal reports certainty, history, completions, evidence, counterfactual and a link', () => {
  const t = shipping().table;
  let s = startConsult(t, { goal: 'outcome' });
  assert.equal(s.format, 'finite-consult/1');
  assert.equal(s.status, 'needs-fact');
  assert.equal(s.remaining.total, 8);
  assert.equal(s.question.field, 'arrival');
  s = answerConsult(t, s, { field: 'arrival', value: 'late' });
  s = answerConsult(t, s, { field: 'service', value: 'standard' });
  assert.deepEqual([s.status, s.outcome, s.basis], ['decided', 'no_credit', 'known-facts']);
  assert.equal(s.remaining.total, 2);
  assert.deepEqual(s.remaining.unanswered, ['zone']);
  assert.deepEqual(s.remaining.listed.map((x) => x.open), [{ zone: 'local' }, { zone: 'remote' }]);
  assert.deepEqual(s.evidence.winning.common.map((r) => r.id), ['S1']);
  assert.deepEqual(s.evidence.winning.possible, []);
  assert.deepEqual(s.evidence.open, [{ field: 'zone', values: ['local', 'remote'], matters: false }]);
  assert.deepEqual(s.counterfactual.minimum, { outcome: 'service_credit', size: 1, changes: [{ field: 'service', from: 'standard', to: 'priority' }] });
  assert.equal(s.counterfactual.exhaustive, true);
  assert.deepEqual(s.history.map((h) => [h.field, h.remaining, h.settled, h.redundant]), [['arrival', 4, false, false], ['service', 2, true, false]]);
  assert.equal(s.winning, undefined, 'outcome goal does not claim the winning rules');
  assert.equal(s.trace, undefined);
});

test('open state: common versus possible winning rules, and the smallest change to reach each outcome', () => {
  const t = shipping().table;
  const s = consult(t, { arrival: 'late' });
  assert.equal(s.status, 'needs-fact');
  assert.deepEqual(s.evidence.winning.common, []);
  assert.deepEqual(s.evidence.winning.possible.map((r) => [r.id, r.completions]), [['S1', 2], ['S2', 2]]);
  assert.deepEqual(s.evidence.firing.possible.map((r) => r.id), ['S1', 'S2']);
  assert.equal(s.counterfactual.baseline, null);
  assert.equal(s.counterfactual.byOutcome.service_credit.size, 1);
  assert.deepEqual(s.counterfactual.byOutcome.service_credit.alternatives, [{ changes: [{ field: 'service', from: null, to: 'priority' }] }]);
  assert.deepEqual(s.counterfactual.byOutcome.no_credit.alternatives.map((a) => a.changes[0].field).sort(), ['arrival', 'service']);
  // A cap on listed completions is reported, never silent.
  const capped = consult(t, {}, { show: { completions: 3 } });
  assert.equal(capped.remaining.listed.length, 3);
  assert.equal(capped.remaining.total, 8);
  assert.equal(capped.remaining.truncated, true);
});

test('earlier answers can be changed or withdrawn, and the history shows what became unnecessary', () => {
  const t = shipping().table;
  let s = startConsult(t, { answers: [{ field: 'service', value: 'priority' }, { field: 'arrival', value: 'late' }] });
  assert.deepEqual([s.status, s.outcome], ['decided', 'service_credit']);
  s = editConsult(t, s, [{ field: 'arrival', value: 'on_time' }]);
  assert.deepEqual(s.answers.map((a) => a.field), ['service', 'arrival'], 'an edit keeps its place');
  assert.deepEqual([s.status, s.outcome], ['decided', 'no_credit']);
  assert.deepEqual(s.history.map((h) => h.redundant), [false, false]);
  s = answerConsult(t, s, { field: 'zone', value: 'local' });
  assert.equal(s.history[2].redundant, true, 'zone was answered after the outcome was already settled');
  s = answerConsult(t, s, { field: 'service', value: null });
  assert.deepEqual(s.answers.map((a) => a.field), ['arrival', 'zone']);
  assert.equal(s.status, 'decided');
  s = answerConsult(t, s, { field: 'arrival', value: null });
  assert.equal(s.status, 'needs-fact');
  assert.throws(() => answerConsult(t, s, { field: 'arrival', value: 'sideways' }), (e) => e.code === 'value-out-of-domain');
  assert.throws(() => answerConsult(t, s, { field: 'nope', value: 'x' }), (e) => e.code === 'unknown-field');
  assert.equal(setConsultGoal(t, s, 'rules').goal, 'rules');
});

test('trace goal keeps derivations, overriding evidence and sources', () => {
  const t = derived();
  const r = consult(t, { weight: 'heavy', arrival: 'late' }, { goal: 'trace' });
  assert.equal(r.status, 'decided');
  assert.equal(r.outcome, 'credit');
  assert.equal(r.trace.complete, true);
  assert.deepEqual(r.trace.derived, { band: 'large' });
  assert.deepEqual(r.trace.derivations, [{
    field: 'band', value: 'large',
    by: [{ id: 'B1', source: 'Heavy parcels are large.', because: [{ field: 'weight', value: 'heavy', from: 'given' }] }],
  }]);
  const [win] = r.trace.deciding;
  assert.equal(win.id, 'C1');
  assert.equal(win.source, 'Large late parcels earn a credit.');
  assert.deepEqual(win.because, [{ field: 'arrival', value: 'late', from: 'given' }, { field: 'band', value: 'large', from: 'derived', by: ['B1'] }]);
  const n0 = r.trace.rules.find((x) => x.id === 'N0');
  assert.equal(n0.role, 'overridden');
  assert.deepEqual(n0.overriddenBy, [{ id: 'C1', source: 'Large late parcels earn a credit.', itselfOverridden: false }]);
  assert.deepEqual(r.trace.rules.find((x) => x.id === 'C1').overrides, [{ id: 'N0', source: 'No credit by default.' }]);
  assert.deepEqual(r.trace.rules.find((x) => x.id === 'B1').role, 'derives');
  assert.deepEqual(r.winning.map((w) => w.id), ['C1']);

  // traceOf is the same account, usable on its own and on partial facts.
  assert.deepEqual(traceOf(t, { weight: 'heavy', arrival: 'late' }).deciding, r.trace.deciding);
  assert.equal(traceOf(t, { weight: 'heavy' }).kind, 'decided');

  // Not settled yet: the trace is partial and says so, and sample traces come from the completions.
  const open = consult(t, { weight: 'heavy' }, { goal: 'trace', show: { traces: 5 } });
  assert.equal(open.status, 'needs-fact');
  assert.equal(open.trace.complete, false);
  assert.deepEqual(open.traces.map((x) => x.open), [{ arrival: 'late' }, { arrival: 'on_time' }]);
  assert.deepEqual(open.traces.map((x) => x.trace.outcome), ['credit', 'none']);
});

test('every minimum counterfactual is checked against brute force', () => {
  const rand = rng(20240607);
  const tables = [shipping().table, refund().table, cover(), derived()];
  for (const table of tables) {
    const c = compile(table);
    const all = enumerate(c, {});
    const names = c.inputNames;
    // Brute force: smallest number of answer changes after which every completion agrees on a decision.
    const settled = (facts) => {
      const hits = all.filter((e) => Object.entries(facts).every(([k, v]) => e.facts[k] === v));
      const keys = new Set(hits.map((e) => e.key));
      return keys.size === 1 && [...keys][0].startsWith('D:') ? [...keys][0].slice(2) : null;
    };
    for (let trial = 0; trial < 12; trial++) {
      const known = {};
      for (const n of names) if (rand() < 0.5) { const vs = c.domains.get(n); known[n] = vs[Math.floor(rand() * vs.length)]; }
      const report = consult(table, known);
      const baseline = settled(known);
      assert.equal(report.counterfactual.baseline, baseline);
      const best = new Map();
      const walk = (i, facts, changes) => {
        if (i === names.length) {
          if (!changes) return;
          const o = settled(facts);
          if (o && o !== baseline) best.set(o, Math.min(best.get(o) ?? Infinity, changes));
          return;
        }
        const n = names[i];
        walk(i + 1, known[n] === undefined ? facts : { ...facts }, changes);
        for (const v of c.domains.get(n)) if (v !== known[n]) walk(i + 1, { ...facts, [n]: v }, changes + 1);
        // leaving a known answer withdrawn is not a change this search offers
      };
      walk(0, { ...known }, 0);
      for (const o of table.outcomes.filter((x) => x !== baseline)) {
        const got = report.counterfactual.byOutcome[o];
        // The engine only offers changes (a withdrawn answer is never a change), so compare on those.
        if (best.has(o)) assert.equal(got?.size, best.get(o), `${table.name} ${JSON.stringify(known)} ${o}`);
        else assert.equal(got, null);
      }
    }
  }
});

test('a replay link round trips the goal and answers and names exactly one policy version', () => {
  const t = shipping().table;
  const s = startConsult(t, { goal: 'rules', answers: { arrival: 'late', service: 'standard' } });
  assert.match(s.link, /^finite-consult:sha256:[0-9a-f]{64}:rules:[0-9.]*$/);
  assert.equal(s.link, consultLink(t, { goal: 'rules', answers: { service: 'standard', arrival: 'late' } }), 'answer order does not matter');
  assert.deepEqual(openConsultLink(s.link, t), { goal: 'rules', answers: [{ field: 'arrival', value: 'late' }, { field: 'service', value: 'standard' }] });
  assert.ok(s.link.length < 120, 'compact');
  const again = replayConsultLink(t, s.link);
  assert.deepEqual([again.status, again.outcome, again.goal, again.link], [s.status, s.outcome, 'rules', s.link]);
  // Different goal, different link. Different answers, different link.
  assert.notEqual(setConsultGoal(t, s, 'trace').link, s.link);
  assert.notEqual(answerConsult(t, s, { field: 'zone', value: 'remote' }).link, s.link);

  const edited = structuredClone(t);
  edited.rows[0].source = 'A reworded statement.';
  assert.throws(() => openConsultLink(s.link, edited), (e) => e.code === 'link-mismatch');
  for (const bad of ['nope', `${s.link}x`, s.link.replace(':rules:', ':everything:'), s.link.replace(/:[0-9.]*$/, ':1.1'), s.link.replace(/:[0-9.]*$/, ':9..')]) {
    assert.throws(() => openConsultLink(bad, t), (e) => ['bad-link'].includes(e.code), bad);
  }
});

test('source-only edits show new wording at once; sessions survive them only by an explicit rebase', () => {
  const t = shipping().table;
  const s = startConsult(t, { goal: 'trace', answers: { arrival: 'late', service: 'priority', zone: 'local' } });
  assert.equal(s.trace.deciding[0].source, 'A late priority shipment earns a service credit in either zone.');
  const reworded = structuredClone(t);
  reworded.rows.find((r) => r.id === 'S2').source = 'Late priority parcels are credited.';
  assert.notEqual(policyId(reworded), policyId(t));
  // A fresh consultation reads the new source, not a cached one.
  const fresh = startConsult(reworded, { goal: 'trace', answers: { arrival: 'late', service: 'priority', zone: 'local' } });
  assert.equal(fresh.trace.deciding[0].source, 'Late priority parcels are credited.');
  assert.deepEqual(fresh.evidence.winning.common, [{ id: 'S2', source: 'Late priority parcels are credited.' }]);
  assert.equal(fresh.outcome, s.outcome);
  // The old session is stale, and the error says the change is wording only.
  assert.throws(() => answerConsult(reworded, s, { field: 'zone', value: 'remote' }), (e) => e.code === 'stale-policy' && e.details.sourceOnly === true);
  const moved = rebaseConsult(reworded, s);
  assert.equal(moved.baseId, policyId(reworded));
  assert.equal(moved.trace.deciding[0].source, 'Late priority parcels are credited.');
  assert.notEqual(moved.link, s.link);
  // A change to what the table decides is never rebased.
  const logic = structuredClone(reworded);
  logic.rows.find((r) => r.id === 'S2').when = { service: 'priority' };
  assert.throws(() => rebaseConsult(logic, s), (e) => e.code === 'logic-changed');
  assert.throws(() => answerConsult(logic, s, { field: 'zone', value: 'remote' }), (e) => e.code === 'stale-policy' && e.details.sourceOnly === false);
});

test('mutable inputs: callers cannot corrupt cached tables, sessions or later reports', () => {
  clearConsultCache();
  const t = shipping().table;
  const answers = { arrival: 'late' };
  const s = startConsult(t, { answers, goal: 'trace' });
  const snapshot = JSON.stringify(s);
  answers.arrival = 'on_time'; // the caller's object changes after the call
  answers.service = 'priority';
  assert.equal(JSON.stringify(s), snapshot);
  // Scribbling over a returned report must not leak into the next one.
  s.remaining.listed[0].facts.zone = 'MUTATED';
  s.evidence.winning.possible.length = 0;
  s.trace.rules.length = 0;
  s.answers.push({ field: 'zone', value: 'local' });
  s.counterfactual.minimum = null;
  const next = startConsult(t, { answers: { arrival: 'late' }, goal: 'trace' });
  assert.equal(JSON.stringify(next), snapshot);
  // Mutating the table in place changes its id, so the cache cannot serve the old logic.
  const before = consult(t, { arrival: 'late', service: 'standard', zone: 'local' });
  assert.equal(before.outcome, 'no_credit');
  const live = structuredClone(t);
  const first = consult(live, { arrival: 'late', service: 'standard', zone: 'local' });
  live.rows.find((r) => r.id === 'S2').when = { arrival: 'late' };
  const second = consult(live, { arrival: 'late', service: 'standard', zone: 'local' });
  assert.equal(first.outcome, 'no_credit');
  assert.equal(second.outcome, 'service_credit');
  // A session edit does not modify the session it was made from.
  const base = startConsult(t, { answers: { arrival: 'late' } });
  const before2 = JSON.stringify(base);
  editConsult(t, base, [{ field: 'arrival', value: 'on_time' }]);
  assert.equal(JSON.stringify(base), before2);
});

test('the whole table is evaluated once per policy version, however many answers are edited', () => {
  clearConsultCache();
  const t = refund().table;
  const evaluated0 = consultStats.fullEvaluations;
  let s = startConsult(t, { goal: 'trace' });
  const once = consultStats.fullEvaluations - evaluated0;
  assert.ok(once > 0);
  const fields = Object.keys(t.fields);
  for (const f of fields) s = answerConsult(t, s, { field: f, value: t.fields[f].values[0] });
  for (const f of fields) s = answerConsult(t, s, { field: f, value: t.fields[f].values.at(-1) });
  for (const f of fields) s = answerConsult(t, s, { field: f, value: null });
  assert.equal(consultStats.fullEvaluations - evaluated0, once);
});

test('a table over the limit still consults, and says the counterfactual was not computed', () => {
  const t = shipping().table;
  const r = consult(t, { arrival: 'late', service: 'standard' }, { limit: 4 });
  assert.equal(r.status, 'decided');
  assert.equal(r.counterfactual.status, 'unavailable');
  assert.match(r.counterfactual.reason, /more combinations than the limit of 4/);
  assert.deepEqual(r.history.map((h) => h.remaining), [4, 2], 'the empty prefix is over the limit and is not listed');
  assert.throws(() => consult(t, {}, { limit: 4 }), (e) => e.code === 'bound-exceeded');
});

test('CLI: defaults are unchanged; --goal, --link, --unset and --set reach the same engine', () => {
  const plain = cli('consult', 'exhibit:shipping', '--set', 'arrival=late');
  assert.equal(plain.status, 'needs-fact');
  assert.equal(plain.remaining, undefined);
  assert.equal(plain.link, undefined);

  const detailed = cli('consult', 'exhibit:shipping', '--set', 'arrival=late', '--set', 'service=priority', '--goal', 'trace');
  assert.deepEqual([detailed.status, detailed.outcome, detailed.goal], ['decided', 'service_credit', 'trace']);
  assert.equal(detailed.trace.deciding[0].id, 'S2');
  assert.equal(detailed.trace.rules.find((r) => r.id === 'S1').overriddenBy[0].id, 'S2');

  const edited = cli('consult', 'exhibit:shipping', '--link', detailed.link, '--set', 'arrival=on_time', '--unset', 'service');
  assert.equal(edited.goal, 'trace', 'the goal comes from the link');
  assert.deepEqual(edited.known, { arrival: 'on_time' });
  assert.equal(edited.outcome, 'no_credit');
  assert.deepEqual(openConsultLink(edited.link, JSON.parse(JSON.stringify(shipping().table))).answers, [{ field: 'arrival', value: 'on_time' }]);

  const few = cli('consult', 'exhibit:shipping', '--detail', '--completions', '2');
  assert.equal(few.remaining.listed.length, 2);
  assert.equal(few.remaining.total, 8);

  const bad = cliRaw('consult', 'exhibit:shipping', '--goal', 'everything');
  assert.equal(bad.status, 2);
  assert.equal(JSON.parse(bad.stderr).error.code, 'bad-goal');
  assert.equal(cliRaw('consult', 'exhibit:shipping', '--link', 'finite-consult:sha256:00:rules:').status, 2);
  assert.equal(cliRaw('consult', 'exhibit:shipping', '--unset', 'nope').status, 2);
  assert.equal(cliRaw('consult', 'exhibit:shipping', '--completions', 'many').status, 2);
});
