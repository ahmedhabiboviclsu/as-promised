// No-code authoring for the public dialect: a plain form (or a CSV of effective-dated rates) becomes a
// `loom-typed-1` public policy that typed/public-runtime.mjs compiles. Pure and browser-safe.
//
// The form has the same fields as the typed-workflows form so one form file can feed both authoring paths:
//   { name, title?, currency: "USD", rounding: "half_up", baseFact?: "amount", asOfFact?: "asOf",
//     facts?: [{ name, type: "bool"|"enum"|"int"|"money"|"date", values?, min?, max?, label?, prompt?, reason?, source? }],
//     outputs: [{ id, label?, source,
//                 amount | percent (+ of) | rates: [{ from, to?, amount | percent, source }],   // exactly one
//                 floor?, floorSource?, cap?, capSource?,
//                 variants?: [{ when: { fact, equals | in | op + value }, amount | percent (+ of) | rates, source, label? }] }] }
//
// Result shape, per output id X (steps are named so a citation reads well):
//   X-base, X-v1.. one formula step each (fixed amount, percentage of a money fact, or a dated rate lookup)
//   X-pick         when the output has variants: choose by the variant conditions, falling back to X-base
//   X-floor, X-cap literal steps carrying their own sources; the final step X is a `choose` that selects the floor or the
//                  cap only when it binds, so `deciding` names the clause that really decided
//   X              the output step (it is the formula itself when there is no variant, floor or cap)
// Percentages are exact: amount x (percent x 10^4) / 10^6, rounded once with the chosen mode. A dated percentage keeps
// its rate rows in a table of integers (millionths). Rounding the formula before a floor or cap in whole minor units
// gives the same result as rounding after, because the floor and cap are whole minor units.
import { compilePublicTyped } from '../typed/public-runtime.mjs';
import { parseDate, formatDate } from '../typed/dates.mjs';
import { CalcError, fail, fingerprintOf, isObj, parseMinor } from './policy-info.mjs';

export const LIMITS = Object.freeze({ maxOutputs: 40, maxVariants: 20, maxRateRows: 20000, maxCsvBytes: 4_000_000, maxCsvCell: 2000, maxFacts: 60 });
const ROUNDING = { floor: 'floor', ceil: 'ceil', down: 'towardZero', half_up: 'halfUp', half_even: 'halfEven' };
export const ROUNDING_MODES = Object.freeze(Object.keys(ROUNDING));
// the runtime's name of each rounding mode the forms offer (halfUp, halfEven, ...)
export const ROUNDING_RUNTIME = Object.freeze({ ...ROUNDING });
const NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const OUT_ID = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const DEC = /^\d{1,12}(\.\d{1,6})?$/;
const PCT = /^\d{1,3}(\.\d{1,4})?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CMP = { eq: 'eq', ne: 'ne', gt: 'gt', ge: 'ge', lt: 'lt', le: 'le' };
export const PERCENT_DENOMINATOR = 1_000_000;

const str = (v) => String(v).trim();
const need = (o, k, where) => (o && o[k] !== undefined && o[k] !== null && str(o[k]) !== '' ? o[k] : fail('BAD_FORM', `${where} needs "${k}"`, { where, field: k }));
const addDays = (iso, k) => formatDate(parseDate(iso) + k);

function minorOf(text, cur, where) {
  const s = str(text);
  if (!DEC.test(s)) fail('BAD_FORM', `${where}: amount ${JSON.stringify(s)} must be a plain number such as 25 or 25.50`, { where });
  const n = parseMinor(s, cur);
  if (n === null) fail('BAD_FORM', `${where}: amount ${s} has more decimal places than ${cur} allows`, { where });
  return n;
}
function millionths(p, where) {
  const s = str(p);
  if (!PCT.test(s)) fail('BAD_FORM', `${where}: percent ${JSON.stringify(s)} must be a number such as 12.5 (up to 4 decimals, below 1000)`, { where });
  const [i, f = ''] = s.split('.');
  return Number(`${i}${f.padEnd(4, '0')}`);
}

// ---- CSV -----------------------------------------------------------------------------------------------------------

/** RFC 4180 style CSV -> [{ line, cells }]. Quoted cells may hold commas, quotes ("") and line breaks. */
export function parseCsv(text) {
  if (typeof text !== 'string') fail('CSV_INVALID', 'CSV must be text');
  if (text.length > LIMITS.maxCsvBytes) fail('TOO_LARGE', `the CSV is larger than ${LIMITS.maxCsvBytes} characters`);
  const rows = [];
  let row = [], cell = '', quoted = false, line = 1, start = 1;
  const t = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const endCell = () => {
    if (cell.length > LIMITS.maxCsvCell) fail('CSV_INVALID', `line ${line}: a cell is longer than ${LIMITS.maxCsvCell} characters`);
    row.push(cell); cell = '';
  };
  const endRow = () => {
    endCell();
    if (row.length > 1 || row[0].trim() !== '') rows.push({ line: start, cells: row });
    if (rows.length > LIMITS.maxRateRows + 1) fail('TOO_MANY_ROWS', `the CSV has more than ${LIMITS.maxRateRows} rows`);
    row = [];
  };
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (quoted) {
      if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else { if (c === '\n') line++; cell += c; }
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === ',') endCell();
    else if (c === '\r') { /* the \n that follows ends the row */ } else if (c === '\n') { endRow(); line++; start = line; } else cell += c;
  }
  if (quoted) fail('CSV_INVALID', 'a quoted cell is never closed');
  if (cell !== '' || row.length) endRow();
  return rows;
}

export const CSV_TEMPLATE = 'output,from,to,amount,percent,source\nlevy,2024-01-01,2024-12-31,,5,Levy Notice 2024\nlevy,2025-01-01,,,5.5,Levy Notice 2025\n';

/** CSV with columns output (optional), from, to (optional), amount or percent, source -> { [output]: rows[] }. */
export function parseRatesCsv(text) {
  const rows = parseCsv(text);
  if (!rows.length) fail('CSV_INVALID', 'the CSV is empty');
  const head = rows[0].cells.map((c) => c.trim().toLowerCase());
  const col = (n) => head.indexOf(n);
  for (const required of ['from', 'source']) if (col(required) < 0) fail('CSV_INVALID', `the CSV needs a "${required}" column; found ${head.join(', ') || 'none'}`);
  if (col('amount') < 0 && col('percent') < 0) fail('CSV_INVALID', 'the CSV needs an "amount" or a "percent" column');
  const out = {}, errors = [];
  for (const { line, cells } of rows.slice(1)) {
    if (cells.length > head.length) { errors.push({ line, message: `has ${cells.length} cells but the header has ${head.length}` }); continue; }
    const g = (n) => (col(n) >= 0 && cells[col(n)] !== undefined ? cells[col(n)].trim() : '');
    const r = { from: g('from'), source: g('source') };
    if (g('to')) r.to = g('to');
    if (g('amount')) r.amount = g('amount');
    if (g('percent')) r.percent = g('percent');
    (out[g('output')] ??= []).push(r);
  }
  if (errors.length) fail('CSV_INVALID', `the CSV has ${errors.length} bad row(s): ${errors.slice(0, 3).map((e) => `line ${e.line} ${e.message}`).join('; ')}`, { errors });
  if (!Object.keys(out).length) fail('CSV_INVALID', 'the CSV has a header but no rate rows');
  return out;
}

// ---- builder ---------------------------------------------------------------------------------------------------------

function declareFacts(form, cur) {
  const inputs = {};
  const list = form.facts ?? [];
  if (!Array.isArray(list)) fail('BAD_FORM', 'facts must be a list');
  if (list.length > LIMITS.maxFacts) fail('BAD_FORM', `at most ${LIMITS.maxFacts} facts`);
  for (const f of list) {
    const name = str(need(f, 'name', 'a fact'));
    const where = `fact ${name}`;
    if (!NAME.test(name)) fail('BAD_FORM', `fact name ${JSON.stringify(name)} must start with a letter and use letters, digits or _`, { where });
    if (inputs[name]) fail('BAD_FORM', `fact ${name} is declared twice`, { where });
    const type = need(f, 'type', where);
    let spec;
    if (type === 'bool') spec = { type: 'boolean' };
    else if (type === 'date') spec = { type: 'date', ...(f.min ? { min: str(f.min) } : {}), ...(f.max ? { max: str(f.max) } : {}) };
    else if (type === 'money') spec = { type: 'money', currency: f.currency ? str(f.currency).toUpperCase() : cur, min: 0 };
    else if (type === 'int') spec = { type: 'integer', min: f.min !== undefined ? Number(f.min) : 0, ...(f.max !== undefined ? { max: Number(f.max) } : {}) };
    else if (type === 'enum') {
      if (!Array.isArray(f.values) || f.values.length < 2 || f.values.some((v) => typeof v !== 'string' || !v)) fail('BAD_FORM', `${where}: an enum needs a list of at least two values`, { where });
      spec = { type: 'enum', values: f.values };
    } else fail('BAD_FORM', `${where}: type must be bool, enum, int, money or date`, { where });
    if (f.label) spec.label = String(f.label);
    if (f.prompt) spec.prompt = String(f.prompt);
    inputs[name] = spec;
  }
  return inputs;
}

function conditionOf(w, inputs, cur, where) {
  if (!isObj(w)) fail('BAD_FORM', `${where}: "when" is required`, { where });
  const name = need(w, 'fact', `${where} condition`);
  const d = inputs[name];
  if (!d) fail('FACT_NOT_DECLARED', `${where}: the condition uses fact ${JSON.stringify(name)}, which is not in the facts list. Add it under facts first.`, { where, fact: name });
  const lit = (v) => {
    if (d.type === 'enum') { if (!d.values.includes(v)) fail('BAD_FORM', `${where}: ${JSON.stringify(v)} is not one of ${d.values.join(', ')}`, { where }); return v; }
    if (d.type === 'boolean') { if (typeof v !== 'boolean') fail('BAD_FORM', `${where}: ${name} is yes/no; use true or false`, { where }); return v; }
    if (d.type === 'integer') { if (!Number.isSafeInteger(v)) fail('BAD_FORM', `${where}: ${name} is a whole number`, { where }); return v; }
    if (d.type === 'money') return { money: minorOf(v, d.currency ?? cur, where), currency: d.currency ?? cur };
    return fail('BAD_FORM', `${where}: conditions on ${d.type} facts are not supported in forms`, { where });
  };
  const ref = { ref: name };
  if (Array.isArray(w.in)) {
    if (!w.in.length || w.in.length > 20) fail('BAD_FORM', `${where}: "in" needs 1 to 20 values`, { where });
    const parts = w.in.map((v) => ({ op: 'eq', args: [ref, lit(v)] }));
    return parts.length === 1 ? parts[0] : { op: 'or', args: parts };
  }
  const op = w.op === undefined ? 'eq' : CMP[w.op] ?? fail('BAD_FORM', `${where}: op must be one of ${Object.keys(CMP).join(', ')}`, { where });
  const value = w.value !== undefined ? w.value : w.equals;
  if (value === undefined) fail('BAD_FORM', `${where}: the condition needs "equals", "in" or "value"`, { where });
  if (d.type === 'boolean' && op === 'eq' && value === true) return ref;
  if (d.type === 'boolean' && op === 'eq' && value === false) return { op: 'not', args: [ref] };
  return { op, args: [ref, lit(value)] };
}

// rows -> { entries: [{from, through?, source, value}], kind: 'amount'|'percent' }
function scheduleOf(rows, cur, where, notes) {
  if (!Array.isArray(rows) || !rows.length) fail('BAD_FORM', `${where}: rates need at least one row`, { where });
  if (rows.length > LIMITS.maxRateRows) fail('TOO_MANY_ROWS', `${where}: at most ${LIMITS.maxRateRows} rate rows`, { where });
  const kinds = new Set();
  const es = rows.map((r, i) => {
    const w = `${where} rate row ${i + 1}`;
    const from = str(need(r, 'from', w));
    if (!DATE.test(from) || parseDate(from) === null) fail('BAD_FORM', `${w}: "from" must be a real date like 2025-01-31`, { where: w });
    const to = r.to === undefined || r.to === null || str(r.to) === '' ? null : str(r.to);
    if (to !== null) {
      if (!DATE.test(to) || parseDate(to) === null) fail('BAD_FORM', `${w}: "to" must be a real date like 2025-12-31`, { where: w });
      if (parseDate(to) < parseDate(from)) fail('BAD_FORM', `${w}: ends before it starts`, { where: w });
    }
    const hasA = r.amount !== undefined && str(r.amount) !== '', hasP = r.percent !== undefined && str(r.percent) !== '';
    if (hasA === hasP) fail('BAD_FORM', `${w}: give exactly one of amount or percent`, { where: w });
    kinds.add(hasA ? 'amount' : 'percent');
    const source = str(need(r, 'source', w));
    return { from, to, value: hasA ? minorOf(r.amount, cur, w) : millionths(r.percent, w), source };
  });
  if (kinds.size !== 1) fail('BAD_FORM', `${where}: all rate rows must use amounts or all must use percents`, { where });
  es.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  for (let i = 0; i < es.length; i++) {
    if (i && es[i].from === es[i - 1].from) fail('BAD_FORM', `${where}: two rates start on ${es[i].from}`, { where });
    const next = es[i + 1];
    if (!next) continue;
    if (es[i].to === null) {
      es[i].to = addDays(next.from, -1);
      if (notes.length < 50) notes.push(`${where}: the rate from ${es[i].from} had no end date, so it ends the day before the next rate starts (${es[i].to}).`);
    } else if (next.from <= es[i].to) fail('BAD_FORM', `${where}: the rate from ${es[i].from} overlaps the rate from ${next.from}`, { where });
    else if (addDays(es[i].to, 1) !== next.from) fail('BAD_FORM', `${where}: no rate applies from ${addDays(es[i].to, 1)} to ${addDays(next.from, -1)}. Cover that period or end the earlier rate on ${addDays(next.from, -1)}.`, { where });
  }
  return { entries: es, kind: [...kinds][0] };
}

/** form (+ optional CSV of rates) -> { policy, fingerprint, notes }. Throws CalcError BAD_FORM / CSV_INVALID / FACT_NOT_DECLARED... */
export function authorPolicy(form, { csv } = {}) {
  if (!isObj(form)) fail('BAD_FORM', 'the form must be a JSON object');
  const name = str(need(form, 'name', 'the form'));
  if (!/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(name)) fail('BAD_FORM', 'name must start with a letter and use letters, digits, - _ or .');
  const cur = str(need(form, 'currency', 'the form')).toUpperCase();
  if (!/^[A-Z]{3}$/.test(cur)) fail('BAD_FORM', 'currency must be a 3-letter code such as USD');
  const modeName = need(form, 'rounding', 'the form');
  const mode = ROUNDING[modeName];
  if (!mode) fail('BAD_ROUNDING_MODE', `rounding must be one of ${ROUNDING_MODES.join(', ')} (up and half_down are not supported by the public calculator)`);
  if (!Array.isArray(form.outputs) || !form.outputs.length) fail('BAD_FORM', 'the form needs at least one output formula');
  if (form.outputs.length > LIMITS.maxOutputs) fail('BAD_FORM', `at most ${LIMITS.maxOutputs} formulas`);
  const baseFact = form.baseFact || 'amount', asOfFact = form.asOfFact || 'asOf';
  for (const [k, v] of [['baseFact', baseFact], ['asOfFact', asOfFact]]) if (!NAME.test(v)) fail('BAD_FORM', `${k} ${JSON.stringify(v)} is not a valid fact name`);

  const inputs = declareFacts(form, cur);
  const notes = [], steps = [], tables = {}, outputs = {};
  const csvRows = csv ? parseRatesCsv(csv) : {};
  const usedCsv = new Set();
  const needMoney = (n, where) => {
    if (inputs[n] && inputs[n].type !== 'money') fail('BAD_FORM', `${where}: percent of ${n} needs a money fact, but ${n} is ${inputs[n].type}`, { where });
    inputs[n] ??= { type: 'money', currency: cur, min: 0, label: n === 'amount' ? 'amount to apply the percentage to' : n };
  };
  const needDate = (where) => {
    if (inputs[asOfFact] && inputs[asOfFact].type !== 'date') fail('BAD_FORM', `${where}: ${asOfFact} must be a date fact`, { where });
    inputs[asOfFact] ??= { type: 'date', label: 'effective date' };
  };
  const roundOf = { rounding: mode };

  // One formula step: fixed amount, percentage of a money fact, or a dated schedule of either.
  const term = (spec, stepId, tableName, where, source) => {
    const given = ['amount', 'percent', 'rates'].filter((k) => spec[k] !== undefined && !(Array.isArray(spec[k]) && !spec[k].length));
    if (given.length !== 1) fail('BAD_FORM', `${where}: give exactly one of amount, percent or rates (found ${given.length ? given.join(' and ') : 'none'})`, { where });
    const of = spec.of || baseFact;
    const src = str(source);
    if (given[0] === 'amount') return { id: stepId, source: src, expr: { money: minorOf(spec.amount, cur, where), currency: cur } };
    if (given[0] === 'percent') {
      needMoney(of, where);
      return { id: stepId, source: src, expr: { op: 'scaleByRatio', amount: { ref: of }, numerator: millionths(spec.percent, where), denominator: PERCENT_DENOMINATOR, ...roundOf } };
    }
    const s = scheduleOf(spec.rates, cur, `${where} rates`, notes);
    needDate(where);
    tables[tableName] = {
      valueType: s.kind === 'amount' ? { type: 'money', currency: cur } : { type: 'integer' },
      rows: s.entries.map((e) => ({ id: `${tableName}@${e.from}`, from: e.from, ...(e.to ? { through: e.to } : {}), value: e.value, source: e.source })),
    };
    const look = { op: 'lookup', table: tableName, on: { ref: asOfFact } };
    if (s.kind === 'amount') return { id: stepId, source: src, expr: look };
    needMoney(of, where);
    return { id: stepId, source: src, expr: { op: 'scaleByRatio', amount: { ref: of }, numerator: look, denominator: PERCENT_DENOMINATOR, ...roundOf } };
  };
  const choose = (id, source, branches, fallback) => ({ id, source, expr: { op: 'choose', branches, fallback } });

  const seen = new Set();
  for (const f of form.outputs) {
    const id = str(need(f, 'id', 'a formula'));
    const where = `formula ${id}`;
    if (!OUT_ID.test(id)) fail('BAD_FORM', `formula id ${JSON.stringify(id)} must start with a letter and use letters, digits, - or _`, { where });
    if (seen.has(id)) fail('BAD_FORM', `formula id ${id} is used twice`, { where });
    seen.add(id);
    const spec = { ...f };
    if (spec.rates === undefined && csvRows[id]) { spec.rates = csvRows[id]; usedCsv.add(id); }
    if (spec.rates === undefined && csvRows[''] && form.outputs.length === 1) { spec.rates = csvRows['']; usedCsv.add(''); }
    const variants = f.variants ?? [];
    if (variants.length > LIMITS.maxVariants) fail('BAD_FORM', `${where}: at most ${LIMITS.maxVariants} variants`, { where });
    const hasFloor = f.floor !== undefined && str(f.floor) !== '';
    const hasCap = f.cap !== undefined && str(f.cap) !== '';
    const plain = !variants.length && !hasFloor && !hasCap;
    const baseId = plain ? id : `${id}-base`;
    steps.push(term(spec, baseId, `${id}-rates`, where, need(f, 'source', where)));
    let current = baseId;
    if (variants.length) {
      const branches = variants.map((v, i) => {
        const vw = `${where} variant ${i + 1}`;
        const vid = `${id}-v${i + 1}`;
        const when = conditionOf(v.when, inputs, cur, vw);
        const label = v.label ? ` (${String(v.label)})` : '';
        steps.push(term(v, vid, `${vid}-rates`, vw, `${str(need(v, 'source', vw))}${label}`));
        return { when, clause: vid };
      });
      const pickId = hasFloor || hasCap ? `${id}-pick` : id;
      steps.push(choose(pickId, `Pick the ${id} formula by case: ${variants.length} variant${variants.length === 1 ? '' : 's'}, otherwise the base formula.`, branches, baseId));
      current = pickId;
    }
    if (hasFloor) {
      const floorId = `${id}-floor`;
      steps.push({ id: floorId, source: f.floorSource ? str(f.floorSource) : `The ${id} is at least ${str(f.floor)} ${cur}.`, expr: { money: minorOf(f.floor, cur, `${where} floor`), currency: cur } });
      const outId = hasCap ? `${id}-floored` : id;
      steps.push(choose(outId, `Raise the ${id} to its minimum when it falls below it.`, [{ when: { op: 'lt', args: [{ ref: current }, { ref: floorId }] }, clause: floorId }], current));
      current = outId;
    }
    if (hasCap) {
      const capId = `${id}-cap`;
      steps.push({ id: capId, source: str(need(f, 'capSource', `${where} (it has a cap)`)), expr: { money: minorOf(f.cap, cur, `${where} cap`), currency: cur } });
      steps.push(choose(id, `Limit the ${id} to its cap when it exceeds it.`, [{ when: { op: 'gt', args: [{ ref: current }, { ref: capId }] }, clause: capId }], current));
    }
    outputs[id] = id;
  }
  for (const k of Object.keys(csvRows)) if (!usedCsv.has(k)) fail('CSV_UNMATCHED', k ? `the CSV has rates for "${k}", which is not a formula id (${[...seen].join(', ')})` : 'the CSV has no "output" column value and the form has more than one formula', { output: k });

  const policy = {
    format: 'loom-typed-1', name, primaryGoal: form.outputs[0].id,
    inputs, steps, outputs,
    ...(Object.keys(tables).length ? { tables } : {}),
    precedents: [],
  };
  try { compilePublicTyped(policy); } catch (e) {
    if (e?.code) fail('BAD_FORM', `the form makes a policy the public calculator refuses: ${e.message}`, { code: e.code });
    throw e;
  }
  return { policy, fingerprint: fingerprintOf(policy), notes };
}

// ---- amendment -------------------------------------------------------------------------------------------------------

/**
 * A new revision of a public policy. changes:
 *   { steps?: { <id>: { source?, expr? } }, rates?: [{ table, from, to?, value, source, key? }], note? }
 * A rate row with an existing `from` replaces that row; an earlier open or overlapping row ends the day before. Only
 * existing steps and tables are touched, so the schema (inputs, outputs, step ids) never changes.
 */
export function amendPolicy(policy, changes) {
  if (!isObj(policy) || !isObj(changes)) fail('BAD_ARGUMENT', 'amendPolicy needs a policy and a changes object');
  const next = JSON.parse(JSON.stringify(policy));
  const notes = [];
  for (const [id, c] of Object.entries(changes.steps ?? {})) {
    const step = next.steps.find((s) => s.id === id);
    if (!step) fail('UNKNOWN_STEP', `no step named ${id}; steps are ${next.steps.map((s) => s.id).join(', ')}`);
    if (c.source !== undefined) { if (!str(c.source)) fail('BAD_ARGUMENT', `step ${id} needs a source`); step.source = str(c.source); }
    if (c.expr !== undefined) step.expr = JSON.parse(JSON.stringify(c.expr));
  }
  for (const r of changes.rates ?? []) {
    const table = next.tables?.[r.table];
    if (!table) fail('UNKNOWN_TABLE', `no table named ${r.table}; tables are ${Object.keys(next.tables ?? {}).join(', ') || 'none'}`);
    if (!DATE.test(String(r.from ?? '')) || parseDate(r.from) === null) fail('BAD_ARGUMENT', 'a new rate needs a real "from" date like 2026-01-01');
    if (r.to !== undefined && r.to !== null && r.to !== '' && (!DATE.test(r.to) || parseDate(r.to) === null || parseDate(r.to) < parseDate(r.from))) fail('BAD_ARGUMENT', 'the "to" date must be a real date on or after "from"');
    if (!r.source || !str(r.source)) fail('BAD_ARGUMENT', `the new rate from ${r.from} needs a source`);
    if (!Number.isSafeInteger(r.value)) fail('BAD_ARGUMENT', 'a new rate needs a whole-number value (minor units for money, millionths for a percentage)');
    const same = (x) => (r.key === undefined ? x.key === undefined : x.key === r.key);
    const rows = table.rows.filter((x) => !(x.from === r.from && same(x)));
    if (rows.length !== table.rows.length) notes.push(`${r.table}: replaced the rate that started ${r.from}.`);
    for (const x of rows) {
      if (!same(x) || !(x.from < r.from)) continue;
      if (x.through === undefined || x.through >= r.from) { x.through = addDays(r.from, -1); notes.push(`${r.table}: the rate from ${x.from} now ends ${x.through}.`); }
    }
    rows.push({ id: `${r.table}@${r.from}${r.key === undefined ? '' : `:${r.key}`}`, ...(r.key !== undefined ? { key: r.key } : {}), from: r.from, ...(r.to ? { through: r.to } : {}), value: r.value, source: str(r.source) });
    rows.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
    // a new row without an end stops the day before the next row of the same key, as authorPolicy does for rows without "to"
    const added = rows.find((x) => x.from === r.from && same(x));
    const later = rows.find((x) => same(x) && x.from > r.from);
    if (!added.through && later) { added.through = addDays(later.from, -1); notes.push(`${r.table}: the new rate from ${r.from} ends ${added.through}, the day before the next rate starts.`); }
    table.rows = rows;
  }
  try { compilePublicTyped(next); } catch (e) {
    if (e instanceof CalcError || !e?.code) throw e;
    fail('BAD_AMENDMENT', `the amended policy does not compile: ${e.message}`, { code: e.code });
  }
  return { policy: next, fingerprint: fingerprintOf(next), notes };
}

/**
 * Replaces the rows of one dated rate table with the rows of a CSV (output, from, to, amount | percent, source).
 * The table's value type decides the column: a money table takes `amount`, an integer table takes `percent` (stored as
 * millionths of the amount, as authorPolicy does). `output` picks the CSV rows when the file has several outputs.
 * Rows that start on the same day, overlap or leave a gap are refused with the dates.
 */
export function importRates(policy, tableName, csv, { output } = {}) {
  const table = policy?.tables?.[tableName];
  if (!table) fail('UNKNOWN_TABLE', `no table named ${tableName}; tables are ${Object.keys(policy?.tables ?? {}).join(', ') || 'none'}`);
  const vt = table.valueType;
  const money = vt?.type === 'money', integer = vt?.type === 'integer';
  if (!money && !integer) fail('BAD_ARGUMENT', `table ${tableName} holds ${vt?.type}; only money tables (amount) and integer tables (percent) can be filled from a rates CSV`);
  const byOutput = parseRatesCsv(csv);
  const keys = Object.keys(byOutput);
  const rows = byOutput[output ?? ''] ?? (keys.length === 1 ? byOutput[keys[0]] : undefined);
  if (!rows) fail('CSV_UNMATCHED', `the CSV has rates for ${keys.map((k) => JSON.stringify(k)).join(', ')}; name the output to use`);
  const notes = [];
  const s = scheduleOf(rows, money ? vt.currency : 'USD', `table ${tableName}`, notes);
  if ((s.kind === 'amount') !== money) fail('BAD_FORM', `table ${tableName} takes ${money ? 'amount' : 'percent'} rows but the CSV gives ${s.kind} rows`);
  const next = JSON.parse(JSON.stringify(policy));
  next.tables[tableName].rows = s.entries.map((e) => ({ id: `${tableName}@${e.from}`, from: e.from, ...(e.to ? { through: e.to } : {}), value: e.value, source: e.source }));
  try { compilePublicTyped(next); } catch (e) {
    if (e instanceof CalcError || !e?.code) throw e;
    fail('BAD_AMENDMENT', `the policy no longer compiles with these rates: ${e.message}`, { code: e.code });
  }
  return { policy: next, fingerprint: fingerprintOf(next), notes, rows: s.entries.length };
}

export const FORM_TEMPLATES = Object.freeze({
  fixed: {
    name: 'flat-fee', title: 'Flat fee', currency: 'USD', rounding: 'half_up',
    outputs: [{ id: 'fee', label: 'Fee', amount: '25.00', source: 'Fee Schedule 1.1' }],
  },
  full: {
    name: 'full-amount', title: 'Full amount', currency: 'USD', rounding: 'half_up',
    outputs: [{ id: 'payable', label: 'Payable', percent: '100', of: 'amount', source: 'Terms 1.1 (the full amount is payable)' }],
  },
  percentage: {
    name: 'service-charge', title: 'Service charge', currency: 'USD', rounding: 'half_up',
    outputs: [{ id: 'charge', label: 'Service charge', percent: '12.5', of: 'amount', source: 'Terms 3.2' }],
  },
  capped: {
    name: 'capped-fee', title: 'Percentage fee with floor and cap', currency: 'USD', rounding: 'half_even',
    outputs: [{ id: 'fee', label: 'Fee', percent: '2.9', of: 'amount', floor: '1.00', cap: '50.00', capSource: 'Terms 3.4 (fee ceiling)', source: 'Terms 3.3' }],
  },
  variants: {
    name: 'member-pricing', title: 'Price with member variants', currency: 'USD', rounding: 'half_up',
    facts: [{ name: 'tier', type: 'enum', values: ['standard', 'gold', 'staff'], label: 'membership tier', prompt: 'Which membership tier?' }],
    outputs: [{
      id: 'fee', label: 'Booking fee', amount: '10.00', source: 'Membership Terms 2.1',
      variants: [
        { when: { fact: 'tier', equals: 'gold' }, percent: '50', of: 'amount', source: 'Membership Terms 2.2', label: 'Gold members pay half of the booking amount' },
        { when: { fact: 'tier', equals: 'staff' }, amount: '0.00', source: 'Membership Terms 2.3' },
      ],
      cap: '40.00', capSource: 'Membership Terms 2.9',
    }],
  },
  schedule: {
    name: 'dated-rate', title: 'Effective-dated rate', currency: 'USD', rounding: 'half_up',
    outputs: [{
      id: 'levy', label: 'Levy', of: 'amount', source: 'Levy Notice',
      rates: [
        { from: '2024-01-01', to: '2024-12-31', percent: '5', source: 'Levy Notice 2024' },
        { from: '2025-01-01', percent: '5.5', source: 'Levy Notice 2025' },
      ],
    }],
  },
});
