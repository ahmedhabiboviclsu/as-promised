// A cold, independent reader of a rates workspace (the JSON written by typed-author or typed-init). It imports nothing from
// typed/: it has its own date parser, its own table lookup and its own checks of the portable public shape, so it can be run
// in a fresh process as a second opinion on what the runtime and the review say.
//
//   node typed/test/cold-reader.mjs <workspace.json>      -> JSON on stdout; exit 0 when the workspace reads cleanly
//
// Rules it checks (each a reason a conforming reader refuses a document):
//   - workspace: exactly title, before, after, profile, facts; title is non-empty text
//   - policy envelope: format loom-typed-1, name, primaryGoal naming an output, inputs, steps, outputs, tables, precedents, and
//     optional fieldLabels; nothing else
//   - inputs: an enum (non-empty array of strings) or a date
//   - steps: exactly id, source (non-empty text) and expr; the rate step is a lookup {op, table, key: {ref}, on: {ref}}
//   - tables: every table has a string version (the rates tables carry "current" or "proposed"), valueType {type: money,
//     currency}, and rows; each row has a non-empty string id unique in the table, a string key, optional real from and
//     through dates, an integer value and a non-empty source; the dated windows of one key do not overlap
//   - precedents: exactly id, facts, expected and deciding (the last optional); no protected, note or other property; facts
//     name every input; expected names outputs; deciding maps an output to a step
//   - profile: mode examples and named cases (id, facts, expected, deciding)
//   - facts: every input, nothing else
// Then it evaluates each policy on the facts and the cases by its own lookup, and reports the verdict of the review's rules:
// a baseline promise must hold before and after; a proposed case must hold after.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sameKeys = (o, want) => Object.keys(o).sort().join('\u0000') === [...want].sort().join('\u0000');
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
// YYYY-MM-DD -> day number (1970-01-01 = 0), or null for anything that is not a real calendar date
export function dayOf(s) {
  const m = typeof s === 'string' ? DATE.exec(s) : null;
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const d = new Date(t);
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? t / 86400000 : null;
}

export function readWorkspace(ws) {
  const issues = [];
  const bad = (at, msg) => issues.push(`${at}: ${msg}`);
  if (!isObj(ws) || !sameKeys(ws, ['title', 'before', 'after', 'profile', 'facts'])) { bad('workspace', 'must be exactly title, before, after, profile and facts'); return { issues, cases: [], verdict: null }; }
  if (typeof ws.title !== 'string' || ws.title.trim() === '') bad('title', 'must be non-empty text');

  const policy = (side, p) => {
    const at = side;
    if (!isObj(p)) { bad(at, 'must be an object'); return null; }
    const envelope = ['format', 'name', 'primaryGoal', 'inputs', 'steps', 'outputs', 'tables', 'precedents', 'fieldLabels'];
    for (const k of Object.keys(p)) if (!envelope.includes(k)) bad(`${at}.${k}`, 'is not a portable policy member');
    if (p.format !== 'loom-typed-1') bad(`${at}.format`, 'must be "loom-typed-1"');
    if (typeof p.name !== 'string' || p.name === '') bad(`${at}.name`, 'must be non-empty text');
    if (!isObj(p.inputs) || Object.keys(p.inputs).length === 0) { bad(`${at}.inputs`, 'must be a non-empty object'); return null; }
    for (const [k, s] of Object.entries(p.inputs)) {
      if (s.type === 'enum') { if (!Array.isArray(s.values) || s.values.length === 0 || s.values.some((v) => typeof v !== 'string')) bad(`${at}.inputs.${k}`, 'an enum needs a non-empty list of text values'); }
      else if (s.type !== 'date') bad(`${at}.inputs.${k}`, `type ${JSON.stringify(s.type)} is not used by these rates`);
      else if (!sameKeys(s, ['type'])) bad(`${at}.inputs.${k}`, 'a date input has only its type here');
    }
    if (!Array.isArray(p.steps) || p.steps.length !== 1) { bad(`${at}.steps`, 'must hold exactly one step'); return null; }
    const [step] = p.steps;
    if (!isObj(step) || !sameKeys(step, ['id', 'source', 'expr'])) bad(`${at}.steps[0]`, 'a step has exactly id, source and expr');
    if (typeof step.source !== 'string' || step.source === '') bad(`${at}.steps[0].source`, 'must be non-empty text');
    const e = step.expr;
    const want = Object.keys(p.inputs);
    const keyName = e?.key?.ref, dateName = e?.on?.ref;
    if (!isObj(e) || e.op !== 'lookup' || !sameKeys(e, ['op', 'table', 'key', 'on'])) bad(`${at}.steps[0].expr`, 'must be a lookup with exactly op, table, key and on');
    if (!want.includes(keyName) || !want.includes(dateName)) bad(`${at}.steps[0].expr`, 'key and on must name inputs');
    if (!isObj(p.outputs) || !Object.values(p.outputs).every((x) => x === step.id)) bad(`${at}.outputs`, `every output must name the step ${step.id}`);
    if (typeof p.primaryGoal !== 'string' || !Object.hasOwn(p.outputs ?? {}, p.primaryGoal)) bad(`${at}.primaryGoal`, 'must name an output');
    const tableName = e?.table;
    const table = p.tables?.[tableName];
    if (!isObj(p.tables) || !isObj(table)) { bad(`${at}.tables`, `the table ${JSON.stringify(tableName)} is missing`); return null; }
    if (typeof table.version !== 'string' || table.version === '') bad(`${at}.tables.${tableName}.version`, 'a table needs a version (text)');
    if (!isObj(table.valueType) || table.valueType.type !== 'money' || typeof table.valueType.currency !== 'string') bad(`${at}.tables.${tableName}.valueType`, 'must be money with a currency');
    if (!Array.isArray(table.rows) || table.rows.length === 0) bad(`${at}.tables.${tableName}.rows`, 'must be a non-empty array');
    const ids = new Set();
    const windows = new Map();
    for (const [i, r] of (table.rows ?? []).entries()) {
      const rat = `${at}.tables.${tableName}.rows[${i}]`;
      if (typeof r?.id !== 'string' || r.id === '') bad(`${rat}.id`, 'needs a non-empty text id');
      else if (ids.has(r.id)) bad(`${rat}.id`, `id ${JSON.stringify(r.id)} is repeated`);
      else ids.add(r.id);
      if (typeof r?.key !== 'string') bad(`${rat}.key`, 'needs text');
      if (typeof r?.source !== 'string' || r.source === '') bad(`${rat}.source`, 'needs non-empty text');
      if (!Number.isSafeInteger(r?.value)) bad(`${rat}.value`, 'needs an integer in minor units');
      const from = r.from === undefined ? -Infinity : dayOf(r.from);
      const through = r.through === undefined ? Infinity : dayOf(r.through);
      if (from === null) bad(`${rat}.from`, 'must be a real YYYY-MM-DD date');
      if (through === null) bad(`${rat}.through`, 'must be a real YYYY-MM-DD date');
      if (from !== null && through !== null && through < from) bad(rat, 'through is before from');
      if (from !== null && through !== null) {
        const list = windows.get(r.key) ?? [];
        for (const w of list) if (from <= w.through && w.from <= through) bad(rat, `window overlaps row ${w.id}`);
        list.push({ id: r.id, from, through });
        windows.set(r.key, list);
      }
    }
    // precedents
    const precedents = p.precedents ?? [];
    if (!Array.isArray(precedents)) bad(`${at}.precedents`, 'must be an array');
    const seen = new Set();
    for (const [i, c] of (Array.isArray(precedents) ? precedents : []).entries()) {
      const pa = `${at}.precedents[${i}]`;
      if (!isObj(c)) { bad(pa, 'must be an object'); continue; }
      for (const k of Object.keys(c)) if (!['id', 'facts', 'expected', 'deciding'].includes(k)) bad(`${pa}.${k}`, 'is not a precedent member (id, facts, expected, deciding)');
      if (typeof c.id !== 'string' || c.id === '') bad(`${pa}.id`, 'needs non-empty text');
      else if (seen.has(c.id)) bad(`${pa}.id`, `id ${JSON.stringify(c.id)} is repeated`);
      else seen.add(c.id);
      checkFacts(c.facts, want, `${pa}.facts`, bad);
      if (!isObj(c.expected) || Object.keys(c.expected).length === 0 || !Object.keys(c.expected).every((k) => Object.hasOwn(p.outputs ?? {}, k))) bad(`${pa}.expected`, 'names the outputs it expects');
      if (c.deciding !== undefined && (!isObj(c.deciding) || !Object.entries(c.deciding).every(([k, v]) => Object.hasOwn(p.outputs ?? {}, k) && v === step.id))) bad(`${pa}.deciding`, `maps an output to the step ${step.id}`);
    }
    const lookup = (facts) => {
      const key = facts[keyName], day = dayOf(facts[dateName]);
      const row = (table.rows ?? []).find((r) => r.key === key && (r.from === undefined || dayOf(r.from) <= day) && (r.through === undefined || day <= dayOf(r.through)));
      return row ? { value: row.value, row: row.id, source: row.source } : null;
    };
    return { lookup, version: table.version, currency: table.valueType?.currency, precedents, rows: table.rows ?? [] };
  };

  const before = policy('before', ws.before), after = policy('after', ws.after);
  const facts = ws.facts;
  if (!isObj(facts)) bad('facts', 'must be an object');
  if (before) checkFacts(facts, Object.keys(ws.before.inputs ?? {}), 'facts', bad);
  if (!isObj(ws.profile) || !sameKeys(ws.profile, ['mode', 'cases'])) bad('profile', 'must be exactly mode and cases');
  else {
    if (ws.profile.mode !== 'examples') bad('profile.mode', 'must be "examples"');
    for (const [i, c] of ws.profile.cases.entries()) {
      for (const k of Object.keys(c)) if (!['id', 'facts', 'expected', 'deciding'].includes(k)) bad(`profile.cases[${i}].${k}`, 'is not a profile case member');
      if (typeof c.id !== 'string' || c.id === '') bad(`profile.cases[${i}].id`, 'needs non-empty text');
      if (!isObj(c.expected)) bad(`profile.cases[${i}].expected`, 'needs the expected outputs');
      checkFacts(c.facts, Object.keys(ws.before?.inputs ?? {}), `profile.cases[${i}].facts`, bad);
    }
  }
  if (issues.length || !before || !after) return { issues, cases: [], verdict: null };

  // evaluate the named cases by this reader's own lookup
  const outcome = (pol, f) => {
    const r = pol.lookup(f);
    return r ? { value: r.value, row: r.row, source: r.source } : { value: null, row: null, source: null };
  };
  const cases = ws.profile.cases.map((c) => {
    const b = outcome(before, c.facts), a = outcome(after, c.facts);
    const expected = c.expected?.rate ?? null;
    const isProtected = before.precedents.some((p) => p.id === c.id);
    const holds = a.value === expected;
    return { id: c.id, kind: isProtected ? 'protected' : 'expected', facts: c.facts, expected, before: b, after: a, holds, changed: b.value !== a.value };
  });
  const failures = [];
  for (const p of before.precedents) {
    const want = p.expected?.rate;
    if (outcome(before, p.facts).value !== want) failures.push({ code: 'BASELINE_UNSATISFIED', id: p.id });
    if (outcome(after, p.facts).value !== want) failures.push({ code: 'PROMISE_BROKEN', id: p.id });
  }
  for (const p of after.precedents) {
    if (before.precedents.some((x) => x.id === p.id)) continue;
    if (outcome(after, p.facts).value !== p.expected?.rate) failures.push({ code: 'PROMISE_BROKEN', id: p.id });
  }
  for (const c of cases) if (!c.holds) failures.push({ code: 'EXPECTATION_FAILED', id: c.id });
  return { issues, cases, verdict: { passed: failures.length === 0, failures }, lookup: { before: before.lookup, after: after.lookup } };
}

function checkFacts(facts, names, at, bad) {
  if (!isObj(facts)) { bad(at, 'must be an object'); return; }
  for (const k of Object.keys(facts)) if (!names.includes(k)) bad(`${at}.${k}`, 'is not an input');
  for (const k of names) if (!Object.hasOwn(facts, k)) bad(`${at}.${k}`, 'is missing');
}

// command line: node cold-reader.mjs <workspace.json>
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let result;
  try {
    const ws = JSON.parse(readFileSync(process.argv[2], 'utf8'));
    result = readWorkspace(ws);
  } catch (e) {
    result = { issues: [`cannot read the workspace: ${e.message}`], cases: [], verdict: null };
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exitCode = result.issues.length ? 1 : 0;
}
