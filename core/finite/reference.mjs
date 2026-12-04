// A deliberately plain third evaluator, written without sharing code with engine.mjs or
// src/audit.mjs. Replay compares all three. It reads the raw table, not the compiled form.

export function referenceEvaluate(table, facts) {
  const rules = table.rows.filter((r) => r.status === 'approved');
  const inputs = Object.keys(table.fields);
  const derived = Object.keys(table.derived ?? {});
  const targetsOf = (r) => (r.overrides ?? []).map((o) => (typeof o === 'string' ? o : o.target));
  let state = {};
  for (const i of inputs) if (facts[i] !== undefined && facts[i] !== null) state[i] = facts[i];

  for (let step = 0; step < 200; step++) {
    const live = rules.filter((r) => Object.entries(r.when ?? {}).every(([k, v]) => k in state && state[k] === v));
    const dead = new Set(live.flatMap(targetsOf));
    const alive = live.filter((r) => !dead.has(r.id));
    const next = {};
    for (const i of inputs) if (i in state) next[i] = state[i];
    const clashing = new Set();
    for (const d of derived) {
      const produced = alive.filter((r) => r.effect.set === d);
      const vals = [...new Set(produced.map((r) => r.effect.value))];
      if (vals.length === 1) next[d] = vals[0];
      if (vals.length > 1) produced.forEach((r) => clashing.add(r.id));
    }
    const same = Object.keys(next).length === Object.keys(state).length && Object.keys(next).every((k) => state[k] === next[k]);
    if (!same) { state = next; continue; }
    const decisions = alive.filter((r) => 'decide' in r.effect);
    const outs = [...new Set(decisions.map((r) => r.effect.decide))];
    if (outs.length > 1) decisions.forEach((r) => clashing.add(r.id));
    if (clashing.size) return { kind: 'conflict', deciding: [...clashing].sort() };
    if (!decisions.length) return { kind: 'undecided', deciding: [] };
    return { kind: 'decided', outcome: outs[0], deciding: decisions.map((r) => r.id).sort() };
  }
  return { kind: 'undecided', deciding: [] };
}
