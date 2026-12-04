// Compare two policy revisions against named fix/preserve cases.
// Reports the exact clauses/rates reached in each revision, changed source text, and dated-rate coverage,
// separating terms that actually decided or executed from text that was only referenced in skipped branches.
import { CalcError, fail, parseDate, formatDay } from './exact.js';
import { prepare } from './engine.js';
import { fingerprint, canonical } from './fingerprint.js';

const same = (a, b) => canonical(a ?? null) === canonical(b ?? null);

function runCase(p, c) {
  try {
    const r = p.run(c.facts);
    const reached = [...r.deciding.map((e) => ({ ...e, role: 'deciding' })), ...r.executed.map((e) => ({ ...e, role: 'executed' }))];
    return { outcome: r.display, matches: r.display === c.expected, reached, referenceOnly: r.references };
  } catch (e) {
    if (!(e instanceof CalcError)) throw e;
    return { outcome: `error:${e.code}`, matches: false, error: { code: e.code, message: e.message }, reached: [], referenceOnly: [] };
  }
}

function scheduleCoverage(entries) {
  const es = entries.map((e) => ({ from: parseDate(e.from), to: e.to == null ? null : parseDate(e.to), value: e.value, source: e.source }))
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  const gaps = [];
  for (let i = 1; i < es.length; i++) {
    const prevTo = es[i - 1].to;
    if (prevTo !== null && es[i].from > prevTo + 1n) gaps.push({ from: formatDay(prevTo + 1n), to: formatDay(es[i].from - 1n) });
  }
  const last = es[es.length - 1];
  return {
    entries: es.map((e) => ({ from: formatDay(e.from), to: e.to === null ? null : formatDay(e.to), value: e.value, source: e.source })),
    startsOn: formatDay(es[0].from), endsOn: last.to === null ? null : formatDay(last.to), gaps,
  };
}

function diffSchedules(oldP, newP, reachedBy) {
  const names = [...new Set([...Object.keys(oldP.schedules || {}), ...Object.keys(newP.schedules || {})])];
  return names.map((name) => {
    const o = oldP.schedules && oldP.schedules[name], n = newP.schedules && newP.schedules[name];
    const oc = o && scheduleCoverage(o.entries), nc = n && scheduleCoverage(n.entries);
    const changes = [];
    if (oc && nc) {
      const key = (e) => e.from;
      const om = new Map(oc.entries.map((e) => [key(e), e])), nm = new Map(nc.entries.map((e) => [key(e), e]));
      for (const [k, e] of nm) {
        const b = om.get(k);
        if (!b) changes.push({ change: 'added', from: k, after: e });
        else if (!same(b, e)) changes.push({ change: 'changed', from: k, before: b, after: e });
      }
      for (const [k, e] of om) if (!nm.has(k)) changes.push({ change: 'removed', from: k, before: e });
    }
    return {
      schedule: name,
      status: !o ? 'added' : !n ? 'removed' : changes.length ? 'changed' : 'same',
      old: oc || null, new: nc || null, changes,
      reachedBy: reachedBy.get(name) || [],
      coverageGapsNew: nc ? nc.gaps : [],
    };
  });
}

// cases: [{ id, kind: 'fix'|'preserve', facts, expected, newFacts? }]
// `facts` is given to both revisions. `newFacts` (optional) are further facts only the new revision is given: the ones it declares
// and the old revision does not know. Without them a case that lacks a fact the new revision needs reports MISSING_FACT on the new
// side; nothing is ever filled in.
export function compareRevisions(oldPolicy, newPolicy, cases) {
  let po, pn;
  try { po = prepare(oldPolicy); } catch (e) { if (e instanceof CalcError) throw new CalcError('INVALID_REVISION', `old revision is not a valid policy: ${e.message}`, { which: 'old', code: e.code }); throw e; }
  try { pn = prepare(newPolicy); } catch (e) { if (e instanceof CalcError) throw new CalcError('INVALID_REVISION', `new revision is not a valid policy: ${e.message}`, { which: 'new', code: e.code }); throw e; }
  if (!Array.isArray(cases) || !cases.length) fail('BAD_CASES', 'compare needs at least one named case');
  const ids = new Set();
  for (const c of cases) {
    if (!c || typeof c.id !== 'string' || !c.id) fail('BAD_CASES', 'every case needs an id');
    if (ids.has(c.id)) fail('BAD_CASES', `duplicate case id ${c.id}`);
    ids.add(c.id);
    if (!['fix', 'preserve'].includes(c.kind)) fail('BAD_CASES', `case ${c.id}: kind must be 'fix' or 'preserve'`);
    if (typeof c.expected !== 'string' || !c.expected) fail('BAD_CASES', `case ${c.id}: needs an expected outcome (never inferred)`);
    if (!c.facts || typeof c.facts !== 'object') fail('BAD_CASES', `case ${c.id}: needs facts`);
    if (c.newFacts !== undefined && (c.newFacts === null || typeof c.newFacts !== 'object' || Array.isArray(c.newFacts))) fail('BAD_CASES', `case ${c.id}: newFacts must be an object of facts`);
  }
  const reachedClause = new Map(), refClause = new Map(), reachedRate = new Map();
  const add = (m, k, v) => m.set(k, [...(m.get(k) || []), v]);
  const out = cases.map((c) => {
    const o = runCase(po, c), n = runCase(pn, c.newFacts ? { ...c, facts: { ...c.facts, ...c.newFacts } } : c);
    const status = c.kind === 'fix' ? (n.matches ? (o.matches ? 'already-correct' : 'fixed') : 'still-failing') : (n.matches ? 'preserved' : 'broken');
    const changedReachedSources = [];
    const oldBy = new Map(o.reached.map((e) => [`${e.kind}:${e.id}`, e]));
    for (const e of n.reached) {
      const b = oldBy.get(`${e.kind}:${e.id}`);
      if (b && b.source !== e.source) changedReachedSources.push({ kind: e.kind, id: e.id, before: b.source, after: e.source });
      if (e.kind === 'clause') add(reachedClause, e.id, c.id); else if (e.kind === 'rate') add(reachedRate, e.id.split('#')[0], c.id);
    }
    for (const e of o.reached) if (e.kind === 'clause') add(reachedClause, e.id, c.id); else if (e.kind === 'rate') add(reachedRate, e.id.split('#')[0], c.id);
    for (const e of [...o.referenceOnly, ...n.referenceOnly]) add(refClause, e.id, c.id);
    const pub = (x) => ({ outcome: x.outcome, matchesExpected: x.matches, ...(x.error ? { error: x.error } : {}), reached: x.reached.map(({ role, kind, id, source, text }) => ({ role, kind, id, source, ...(text ? { text } : {}) })), referenceOnly: x.referenceOnly.map(({ id, source }) => ({ id, source })) });
    return { id: c.id, kind: c.kind, expected: c.expected, ...(c.newFacts ? { newFacts: { ...c.newFacts } } : {}), old: pub(o), new: pub(n), status, changedReachedSources };
  });
  const oc = oldPolicy.clauses || {}, nc = newPolicy.clauses || {};
  const clauses = { added: [], removed: [], changed: [] };
  for (const id of Object.keys(nc)) {
    if (!oc[id]) clauses.added.push({ id, source: nc[id].source });
    else if (!same(oc[id], nc[id])) {
      const reachedBy = [...new Set(reachedClause.get(id) || [])];
      clauses.changed.push({
        id, sourceBefore: oc[id].source, sourceAfter: nc[id].source, textChanged: oc[id].text !== nc[id].text,
        sourceChanged: oc[id].source !== nc[id].source,
        reachedBy, referenceOnlyIn: [...new Set(refClause.get(id) || [])].filter((x) => !reachedBy.includes(x)),
        effect: reachedBy.length ? 'reached by a named case' : 'not reached by any named case (reference text only)',
      });
    }
  }
  for (const id of Object.keys(oc)) if (!nc[id]) clauses.removed.push({ id, source: oc[id].source, reachedBy: [...new Set(reachedClause.get(id) || [])] });
  const count = (s) => out.filter((c) => c.status === s).length;
  const summary = { fixed: count('fixed'), alreadyCorrect: count('already-correct'), stillFailing: count('still-failing'), preserved: count('preserved'), broken: count('broken') };
  summary.ok = summary.stillFailing === 0 && summary.broken === 0;
  return {
    revisions: { old: { name: po.name, fingerprint: fingerprint(oldPolicy) }, new: { name: pn.name, fingerprint: fingerprint(newPolicy) } },
    summary, cases: out, clauses,
    rates: diffSchedules(oldPolicy, newPolicy, new Map([...reachedRate].map(([k, v]) => [k, [...new Set(v)]]))),
    otherChanges: {
      tiers: !same(oldPolicy.tiers, newPolicy.tiers), calendars: !same(oldPolicy.calendars, newPolicy.calendars),
      defsOrResult: !same({ d: oldPolicy.defs, r: oldPolicy.result }, { d: newPolicy.defs, r: newPolicy.result }),
    },
    note: 'Only the named cases were evaluated. A passing comparison says nothing about inputs outside them.',
  };
}
