// The approval gate for /review/new. A baseline is approved, saved, exported as approved and promoted only when:
//   * every finite assignment has exactly one deciding approved row (two rows that give the same outcome still
//     fail, because the trace must cite one row),
//   * no assignment is undecided or in conflict,
//   * every approved row decides at least one assignment (is reachable), and
//   * every saved protected case gets its expected outcome from that single deciding row.
// Pure: it uses only the finite engine API it is given (compile, enumerate, evaluate). It never samples; a table
// above the limit is refused.

export const GATE_LIMIT = 50000;

export const human = (v) => (v === true ? 'yes' : v === false ? 'no' : String(v).replace(/[_-]+/g, ' '));
export const factsText = (facts) => Object.entries(facts ?? {}).map(([k, v]) => `${k} is ${human(v)}`).join(', ') || 'no facts';

const listIds = (ids) => (ids.length <= 1 ? ids.join('') : `${ids.slice(0, -1).join(', ')} and ${ids[ids.length - 1]}`);
const cite = (byId, id) => `${id} ("${byId.get(id)?.source ?? ''}")`;
const citeAll = (byId, ids) => listIds(ids.map((id) => cite(byId, id)));
const block = (code, message, extra = {}) => ({ code, message, ...extra });
const plural = (n, one, many) => (n === 1 ? one : many);

/**
 * How one saved protected case stands under the current table.
 * status: 'held' (one deciding row, expected outcome), 'reversed' (one deciding row, other outcome),
 * 'ambiguous' (two or more rows decide, same outcome), 'conflict' (rows disagree), 'undecided' (no row decides).
 */
export function caseStatus(eng, compiled, promise) {
  const r = eng.evaluate(compiled, promise.facts);
  if (r.kind === 'conflict') return { status: 'conflict', rows: r.deciding, actual: null };
  if (r.kind === 'undecided') return { status: 'undecided', rows: [], actual: null };
  if (r.deciding.length > 1) return { status: 'ambiguous', rows: r.deciding, actual: r.outcome };
  return { status: r.outcome === promise.expected ? 'held' : 'reversed', rows: r.deciding, actual: r.outcome };
}

function protectedMessage(p, s, byId) {
  const head = `Protected case ${p.id} (${factsText(p.facts)}) expects ${human(p.expected)}`;
  switch (s.status) {
    case 'reversed': return `${head}, but ${citeAll(byId, s.rows)} gives ${human(s.actual)}. The saved expectation is not changed; fix the table.`;
    case 'ambiguous': return `${head}, but ${citeAll(byId, s.rows)} both decide it. The trace must cite one row. Record which rule takes priority.`;
    case 'conflict': return `${head}, but ${citeAll(byId, s.rows)} disagree and neither has priority. Record which rule takes priority.`;
    default: return `${head}, but no approved rule decides it. Add an approved rule that covers it.`;
  }
}

function groupMessage(g, byId) {
  const n = g.facts.length;
  const ex = factsText(g.facts[0]);
  const combos = `${n} ${plural(n, 'combination', 'combinations')}, for example ${ex}`;
  if (g.code === 'gap') return `No approved rule decides ${combos}. Add an approved rule that covers ${plural(n, 'it', 'them')}. A saved case does not decide anything.`;
  if (g.code === 'conflict') return `${citeAll(byId, g.rows)} disagree for ${combos}. They give different outcomes and neither has priority. Record which rule takes priority.`;
  return `${citeAll(byId, g.rows)} ${g.rows.length > 2 ? 'all' : 'both'} decide ${combos}. They both give ${human(g.outcome)}, but the trace must cite one row. Record which rule takes priority.`;
}

/**
 * @param eng finite engine API. @param table a finite table. @param opts.limit assignment limit.
 * @returns {{ok, total, resolved, ambiguous, conflict, undecided, unreachable, cases, blockers, error}}
 *   blockers: [{code, message, ...}] in reading order. ok only when there are no blockers.
 */
export function gateTable(eng, table, { limit = GATE_LIMIT } = {}) {
  const gate = { ok: false, total: 0, resolved: 0, ambiguous: 0, conflict: 0, undecided: 0, unreachable: [], cases: [], blockers: [], error: '' };
  let c; let all;
  try {
    c = eng.compile(table);
    if (!c.rows.length) { gate.blockers.push(block('nothing-approved', 'Approve at least one rule first. Nothing is live yet.')); return gate; }
    all = eng.enumerate(c, { limit });
  } catch (e) {
    gate.error = e.message;
    gate.blockers.push(block(e.code === 'bound-exceeded' ? 'bound-exceeded' : 'invalid-table', `Not approvable: ${e.message}`));
    return gate;
  }
  const byId = new Map(c.allRows.map((r) => [r.id, r]));
  const survived = new Set();
  const groups = new Map();
  for (const e of all) {
    gate.total++;
    for (const id of e.survivors) survived.add(id);
    if (e.kind === 'decided' && e.deciding.length === 1) { gate.resolved++; continue; }
    const code = e.kind === 'undecided' ? 'gap' : e.kind === 'conflict' ? 'conflict' : 'ambiguous';
    const rows = code === 'gap' ? [] : e.deciding;
    if (code === 'gap') gate.undecided++; else if (code === 'conflict') gate.conflict++; else gate.ambiguous++;
    const key = `${code}|${rows.join(',')}`;
    if (!groups.has(key)) groups.set(key, { code, rows, outcome: e.outcome, facts: [] });
    groups.get(key).facts.push(e.facts);
  }
  const order = { gap: 0, conflict: 1, ambiguous: 2 };
  const grouped = [...groups.values()].sort((a, b) => order[a.code] - order[b.code] || (a.rows.join() < b.rows.join() ? -1 : 1));
  for (const g of grouped) gate.blockers.push(block(g.code === 'gap' ? 'gap' : g.code, groupMessage(g, byId), { rows: g.rows, count: g.facts.length, examples: g.facts.slice(0, 3) }));

  for (const r of c.rows) {
    if (survived.has(r.id)) continue;
    gate.unreachable.push(r.id);
    gate.blockers.push(block('unreachable', `Rule ${r.id} ("${r.source}") never decides any combination, so it has no effect. Remove it or change its conditions.`, { rows: [r.id] }));
  }

  for (const p of table.precedents ?? []) {
    const s = caseStatus(eng, c, p);
    gate.cases.push({ id: p.id, facts: p.facts, expected: p.expected, status: s.status, actual: s.actual, rows: s.rows });
    if (s.status !== 'held') gate.blockers.push(block(`protected-${s.status}`, protectedMessage(p, s, byId), { id: p.id, facts: p.facts, expected: p.expected, rows: s.rows }));
  }
  gate.ok = gate.blockers.length === 0 && gate.total > 0;
  return gate;
}
