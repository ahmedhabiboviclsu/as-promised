// No-code authoring: a plain form (or CSV of dated rates) becomes a loom-typed-1 policy.
// The result is ordinary JSON; nothing here evaluates anything. Compiling it (prepareTypedLocal) validates it.
//
// Form shape (see FORM_TEMPLATES for complete examples):
//   { name, title?, currency: "USD", rounding: "half_up", baseFact?: "amount", asOfFact?: "asOf",
//     facts?: [{ name, type: "bool"|"enum"|"int"|"money"|"date", values?, label?, prompt?, reason?, source? }],
//     outputs: [{ id, label?, source,
//                 amount? | percent?+of? | rates?: [{ from, to?, amount? | percent?, source }],   // exactly one
//                 floor?, cap?, capSource?,
//                 variants?: [{ when: { fact, equals? | in? | op+value }, amount? | percent?+of? | rates?, source, label? }] }] }
import { ROUNDING_MODES, parseDate, formatDay } from '../../calculations/src/exact.js';
import { tfail, isObj, LIMITS, hashOf } from './util.js';
import { FORMAT, validateTyped } from './format.js';
import { prepareTypedLocal } from './compile.js';

const NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const OUT_ID = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const DEC = /^\d{1,12}(\.\d{1,6})?$/;
const PCT = /^\d{1,3}(\.\d{1,4})?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CMP = { eq: 'eq', ne: 'ne', gt: 'gt', ge: 'ge', lt: 'lt', le: 'le' };

const need = (o, k, where) => (o && o[k] !== undefined && o[k] !== null && String(o[k]).trim() !== '' ? o[k] : tfail('BAD_FORM', `${where} needs "${k}"`, { where, field: k }));
const str = (v) => String(v).trim();

function percentFraction(p, where) {
  const s = str(p);
  if (!PCT.test(s)) tfail('BAD_FORM', `${where}: percent ${JSON.stringify(s)} must be a number such as 12.5 (up to 4 decimals, below 1000)`, { where });
  const [i, f = ''] = s.split('.');
  return { n: Number(`${i}${f}`), d: Number(`1${'0'.repeat(f.length + 2)}`) };
}
function amountText(a, cur, where) {
  const s = str(a);
  if (!DEC.test(s)) tfail('BAD_FORM', `${where}: amount ${JSON.stringify(s)} must be a plain number such as 25 or 25.50`, { where });
  return `${s} ${cur}`;
}

function declareFacts(form, cur) {
  const facts = {}, questions = {};
  for (const f of form.facts || []) {
    const where = `fact ${f && f.name}`;
    const name = need(f, 'name', 'a fact');
    if (!NAME.test(name)) tfail('BAD_FORM', `fact name ${JSON.stringify(name)} must start with a letter and use letters, digits or _`, { where });
    if (facts[name]) tfail('BAD_FORM', `fact ${name} is declared twice`, { where });
    const type = need(f, 'type', where);
    let d;
    if (type === 'bool' || type === 'date') d = { type };
    else if (type === 'money') d = { type, cur: f.cur || cur, min: 0 };
    else if (type === 'int') d = { type, ...(f.min !== undefined ? { min: Number(f.min) } : { min: 0 }), ...(Array.isArray(f.domain) ? { domain: f.domain.map(Number) } : {}) };
    else if (type === 'enum') {
      if (!Array.isArray(f.values) || f.values.length < 2 || f.values.some((v) => typeof v !== 'string' || !v)) tfail('BAD_FORM', `${where}: an enum needs a list of at least two values`, { where });
      d = { type, values: f.values };
    } else tfail('BAD_FORM', `${where}: type must be bool, enum, int, money or date`, { where });
    if (f.label) d.label = String(f.label);
    facts[name] = d;
    if (f.prompt) questions[name] = { prompt: String(f.prompt), ...(f.reason ? { reason: String(f.reason) } : {}), ...(f.source ? { source: String(f.source) } : {}) };
  }
  return { facts, questions };
}

function whenExpr(w, facts, where) {
  if (!isObj(w)) tfail('BAD_FORM', `${where}: "when" is required`, { where });
  const name = need(w, 'fact', `${where} condition`);
  const d = facts[name];
  if (!d) tfail('FACT_NOT_DECLARED', `${where}: the condition uses fact ${JSON.stringify(name)}, which is not in the facts list. Add it under facts first.`, { where, fact: name });
  const lit = (v) => {
    if (d.type === 'enum') { if (!d.values.includes(v)) tfail('BAD_FORM', `${where}: ${JSON.stringify(v)} is not one of ${d.values.join(', ')}`, { where }); return v; }
    if (d.type === 'bool') { if (typeof v !== 'boolean') tfail('BAD_FORM', `${where}: ${name} is yes/no; use true or false`, { where }); return v; }
    if (d.type === 'int') { if (!Number.isSafeInteger(v)) tfail('BAD_FORM', `${where}: ${name} is a whole number`, { where }); return v; }
    if (d.type === 'money') return { money: amountText(v, d.cur, where) };
    return tfail('BAD_FORM', `${where}: conditions on ${d.type} facts are not supported in forms`, { where });
  };
  if (Array.isArray(w.in)) {
    if (!w.in.length || w.in.length > 20) tfail('BAD_FORM', `${where}: "in" needs 1 to 20 values`, { where });
    const parts = w.in.map((v) => ({ op: 'eq', args: [{ fact: name }, lit(v)] }));
    return parts.length === 1 ? parts[0] : { op: 'or', args: parts };
  }
  const op = w.op === undefined ? 'eq' : CMP[w.op] || tfail('BAD_FORM', `${where}: op must be one of ${Object.keys(CMP).join(', ')}`, { where });
  const value = w.value !== undefined ? w.value : w.equals;
  if (value === undefined) tfail('BAD_FORM', `${where}: the condition needs "equals", "in" or "value"`, { where });
  if (d.type === 'bool' && op === 'eq' && value === true) return { fact: name };
  return { op, args: [{ fact: name }, lit(value)] };
}

function addDays(iso, k) { return formatDay(parseDate(iso) + BigInt(k)); }

// rows -> { entries, kind: 'amount'|'percent', notes, warnings }
function buildSchedule(rows, cur, where, notes, warnings) {
  if (!Array.isArray(rows) || !rows.length) tfail('BAD_FORM', `${where}: rates need at least one row`, { where });
  if (rows.length > LIMITS.maxRates) tfail('TOO_MANY_ROWS', `${where}: at most ${LIMITS.maxRates} rate rows`, { where });
  const kinds = new Set();
  const es = rows.map((r, i) => {
    const w = `${where} rate row ${i + 1}`;
    const from = str(need(r, 'from', w));
    if (!DATE.test(from)) tfail('BAD_FORM', `${w}: "from" must be a date like 2025-01-31`, { where: w });
    parseDate(from);
    const to = r.to === undefined || r.to === null || str(r.to) === '' ? null : str(r.to);
    if (to !== null) { if (!DATE.test(to)) tfail('BAD_FORM', `${w}: "to" must be a date like 2025-12-31`, { where: w }); if (parseDate(to) < parseDate(from)) tfail('BAD_FORM', `${w}: ends before it starts`, { where: w }); }
    const hasA = r.amount !== undefined && str(r.amount) !== '', hasP = r.percent !== undefined && str(r.percent) !== '';
    if (hasA === hasP) tfail('BAD_FORM', `${w}: give exactly one of amount or percent`, { where: w });
    kinds.add(hasA ? 'amount' : 'percent');
    const source = str(need(r, 'source', w));
    const value = hasA ? amountText(r.amount, cur, w) : (() => { const f = percentFraction(r.percent, w); return `${f.n}/${f.d}`; })();
    return { from, to, value, source };
  });
  if (kinds.size !== 1) tfail('BAD_FORM', `${where}: all rate rows must use amounts or all must use percents`, { where });
  es.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  for (let i = 0; i < es.length; i++) {
    if (i && es[i].from === es[i - 1].from) tfail('BAD_FORM', `${where}: two rates start on ${es[i].from}`, { where });
    const next = es[i + 1];
    if (next && (es[i].to === null)) {
      es[i].to = addDays(next.from, -1);
      notes.push(`${where}: the rate from ${es[i].from} had no end date, so it ends the day before the next rate starts (${es[i].to}).`);
    } else if (next && next.from <= es[i].to) tfail('BAD_FORM', `${where}: the rate from ${es[i].from} overlaps the rate from ${next.from}`, { where });
    else if (next && addDays(es[i].to, 1) !== next.from) warnings.push(`${where}: no rate applies from ${addDays(es[i].to, 1)} to ${addDays(next.from, -1)}; a calculation dated then will report "no rate in effect".`);
  }
  return { entries: es.map((e) => ({ from: e.from, ...(e.to ? { to: e.to } : {}), value: e.value, source: e.source })), kind: [...kinds][0] };
}

export function authorPolicy(form, { csv } = {}) {
  if (!isObj(form)) tfail('BAD_FORM', 'the form must be a JSON object');
  const name = str(need(form, 'name', 'the form'));
  const cur = str(need(form, 'currency', 'the form')).toUpperCase();
  if (!/^[A-Z]{3}$/.test(cur)) tfail('BAD_FORM', 'currency must be a 3-letter code such as USD');
  const mode = need(form, 'rounding', 'the form');
  if (!ROUNDING_MODES.includes(mode)) tfail('BAD_ROUNDING_MODE', `rounding must be one of ${ROUNDING_MODES.join(', ')}`);
  if (!Array.isArray(form.outputs) || !form.outputs.length) tfail('BAD_FORM', 'the form needs at least one output formula');
  if (form.outputs.length > LIMITS.maxFormulas) tfail('TOO_MANY_OUTPUTS', `at most ${LIMITS.maxFormulas} formulas`);
  const baseFact = form.baseFact || 'amount', asOfFact = form.asOfFact || 'asOf';
  for (const [k, v] of [['baseFact', baseFact], ['asOfFact', asOfFact]]) if (!NAME.test(v)) tfail('BAD_FORM', `${k} ${JSON.stringify(v)} is not a valid fact name`);

  const { facts, questions } = declareFacts(form, cur);
  const notes = [], warnings = [], clauses = {}, schedules = {}, outputs = {};
  const csvRows = csv ? parseRatesCsv(csv) : {};
  const usedCsv = new Set();

  const needMoneyFact = (name, where) => {
    if (facts[name] && facts[name].type !== 'money') tfail('BAD_FORM', `${where}: percent of ${name} needs a money fact, but ${name} is ${facts[name].type}`, { where });
    if (!facts[name]) facts[name] = { type: 'money', cur, min: 0, label: name === 'amount' ? 'amount to apply the percentage to' : name };
  };
  const needDate = (where) => {
    if (facts[asOfFact] && facts[asOfFact].type !== 'date') tfail('BAD_FORM', `${where}: ${asOfFact} must be a date fact`, { where });
    if (!facts[asOfFact]) facts[asOfFact] = { type: 'date', label: 'effective date' };
  };

  // One base amount: fixed, percent of a fact, or a dated schedule of either.
  const term = (spec, clauseId, scheduleName, where, source) => {
    const given = ['amount', 'percent', 'rates'].filter((k) => spec[k] !== undefined && !(Array.isArray(spec[k]) && !spec[k].length));
    if (given.length !== 1) tfail('BAD_FORM', `${where}: give exactly one of amount, percent or rates (found ${given.length ? given.join(' and ') : 'none'})`, { where });
    clauses[clauseId] = { source: str(source) };
    const cite = clauseId;
    const of = spec.of || baseFact;
    if (given[0] === 'amount') return { cite, money: amountText(spec.amount, cur, where) };
    if (given[0] === 'percent') {
      const f = percentFraction(spec.percent, where);
      needMoneyFact(of, where);
      return { cite, op: 'mul', args: [{ fact: of }, { op: 'div', args: [f.n, f.d] }] };
    }
    const s = buildSchedule(spec.rates, cur, `${where} rates`, notes, warnings);
    schedules[scheduleName] = { entries: s.entries };
    needDate(where);
    const look = { op: 'lookup', schedule: scheduleName, at: { fact: asOfFact } };
    if (s.kind === 'amount') return { cite, ...look };
    needMoneyFact(of, where);
    return { cite, op: 'mul', args: [{ fact: of }, look] };
  };

  const seen = new Set();
  for (const f of form.outputs) {
    const id = str(need(f, 'id', 'a formula'));
    const where = `formula ${id}`;
    if (!OUT_ID.test(id)) tfail('BAD_FORM', `formula id ${JSON.stringify(id)} must start with a letter and use letters, digits, - or _`, { where });
    if (seen.has(id)) tfail('BAD_FORM', `formula id ${id} is used twice`, { where });
    seen.add(id);
    const spec = { ...f };
    if (spec.rates === undefined && csvRows[id]) { spec.rates = csvRows[id]; usedCsv.add(id); }
    if (spec.rates === undefined && csvRows[''] && form.outputs.length === 1) { spec.rates = csvRows['']; usedCsv.add(''); }
    const base = term(spec, id, `${id}-rates`, where, need(f, 'source', where));
    let raw = base;
    const variants = f.variants || [];
    if (variants.length > LIMITS.maxVariants) tfail('TOO_MANY_VARIANTS', `${where}: at most ${LIMITS.maxVariants} variants`, { where });
    if (variants.length) {
      const cases = variants.map((v, i) => {
        const vw = `${where} variant ${i + 1}`;
        const vid = `${id}-variant-${i + 1}`;
        const when = whenExpr(v.when, facts, vw);
        const then = term(v, vid, `${vid}-rates`, vw, need(v, 'source', vw));
        if (v.label) clauses[vid].text = String(v.label);
        return { when, then };
      });
      raw = { op: 'cases', cases, else: base };
    }
    if (f.floor !== undefined && str(f.floor) !== '') raw = { op: 'max', args: [raw, { money: amountText(f.floor, cur, `${where} floor`) }] };
    if (f.cap !== undefined && str(f.cap) !== '') {
      clauses[`${id}-cap`] = { source: str(need(f, 'capSource', `${where} (it has a cap)`)) };
      raw = { cite: `${id}-cap`, op: 'min', args: [raw, { money: amountText(f.cap, cur, `${where} cap`) }] };
    }
    outputs[id] = { label: f.label ? String(f.label) : id, expr: { op: 'round', mode, of: raw } };
  }
  for (const k of Object.keys(csvRows)) if (!usedCsv.has(k)) tfail('CSV_UNMATCHED', k ? `the CSV has rates for "${k}", which is not a formula id (${[...seen].join(', ')})` : 'the CSV has no "output" column value and the form has more than one formula', { output: k });

  const policy = {
    format: FORMAT, name, ...(form.title ? { title: String(form.title) } : {}),
    facts, clauses, ...(Object.keys(schedules).length ? { schedules } : {}),
    ...(Object.keys(questions).length ? { questions } : {}), outputs,
  };
  validateTyped(policy);
  prepareTypedLocal(policy); // refuse anything the engine would refuse
  return { policy, fingerprint: hashOf(policy), notes, warnings };
}

// ---- CSV of dated rates: output,from,to,amount,percent,source ----
export function parseCsv(text) {
  if (typeof text !== 'string') tfail('CSV_INVALID', 'CSV must be text');
  if (text.length > LIMITS.maxBytes) tfail('TOO_LARGE', 'CSV is too large');
  const rows = [];
  let row = [], cell = '', q = false, i = 0, line = 1;
  const t = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const endCell = () => { if (cell.length > LIMITS.maxCsvCell) tfail('CSV_INVALID', `line ${line}: a cell is longer than ${LIMITS.maxCsvCell} characters`); row.push(cell); cell = ''; };
  const endRow = () => { endCell(); if (row.length > 1 || row[0].trim() !== '') rows.push({ line, cells: row }); row = []; if (rows.length > LIMITS.maxCsvRows + 1) tfail('TOO_MANY_ROWS', `the CSV has more than ${LIMITS.maxCsvRows} rows`); };
  for (; i < t.length; i++) {
    const c = t[i];
    if (q) {
      if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else { if (c === '\n') line++; cell += c; }
    } else if (c === '"' && cell === '') q = true;
    else if (c === ',') endCell();
    else if (c === '\r') { /* handled with \n */ } else if (c === '\n') { endRow(); line++; } else cell += c;
  }
  if (q) tfail('CSV_INVALID', 'a quoted cell is never closed');
  if (cell !== '' || row.length) endRow();
  return rows;
}

export function parseRatesCsv(text) {
  const rows = parseCsv(text);
  if (!rows.length) tfail('CSV_INVALID', 'the CSV is empty');
  const head = rows[0].cells.map((c) => c.trim().toLowerCase());
  const col = (n) => head.indexOf(n);
  for (const required of ['from', 'source']) if (col(required) < 0) tfail('CSV_INVALID', `the CSV needs a "${required}" column; found ${head.join(', ') || 'none'}`);
  if (col('amount') < 0 && col('percent') < 0) tfail('CSV_INVALID', 'the CSV needs an "amount" or a "percent" column');
  const out = {}, errors = [];
  for (const { line, cells } of rows.slice(1)) {
    const g = (n) => (col(n) >= 0 && cells[col(n)] !== undefined ? cells[col(n)].trim() : '');
    if (cells.length > head.length) { errors.push({ line, message: `has ${cells.length} cells but the header has ${head.length}` }); continue; }
    const key = g('output');
    const r = { from: g('from'), source: g('source') };
    if (g('to')) r.to = g('to');
    if (g('amount')) r.amount = g('amount');
    if (g('percent')) r.percent = g('percent');
    (out[key] = out[key] || []).push(r);
  }
  if (errors.length) tfail('CSV_INVALID', `the CSV has ${errors.length} bad row(s): ${errors.slice(0, 3).map((e) => `line ${e.line} ${e.message}`).join('; ')}`, { errors });
  if (!Object.keys(out).length) tfail('CSV_INVALID', 'the CSV has a header but no rate rows');
  return out;
}

// Add or replace dated rates and clause wording on an existing policy; returns a new revision.
//   changes: { clauses?: { id: { source?, text? } }, rates?: [{ schedule, from, to?, value, source }], note? }
export function amendPolicy(policy, changes) {
  validateTyped(policy);
  if (!isObj(changes)) tfail('BAD_ARGUMENT', 'changes must be an object');
  const next = JSON.parse(JSON.stringify(policy));
  const notes = [];
  for (const [id, c] of Object.entries(changes.clauses || {})) {
    if (!next.clauses || !next.clauses[id]) tfail('UNKNOWN_CLAUSE', `no clause named ${id}; clauses are ${Object.keys(next.clauses || {}).join(', ') || 'none'}`);
    if (c.source !== undefined && !str(c.source)) tfail('BAD_ARGUMENT', `clause ${id} needs a source`);
    next.clauses[id] = { ...next.clauses[id], ...(c.source !== undefined ? { source: str(c.source) } : {}), ...(c.text !== undefined ? { text: String(c.text) } : {}) };
  }
  for (const r of changes.rates || []) {
    const sch = next.schedules && next.schedules[r.schedule];
    if (!sch) tfail('UNKNOWN_SCHEDULE', `no schedule named ${r.schedule}; schedules are ${Object.keys(next.schedules || {}).join(', ') || 'none'}`);
    if (!DATE.test(String(r.from || ''))) tfail('BAD_ARGUMENT', 'a new rate needs a "from" date like 2026-01-01');
    parseDate(r.from);
    if (!r.source || !str(r.source)) tfail('BAD_ARGUMENT', `the new rate from ${r.from} needs a source`);
    const entries = sch.entries.filter((e) => e.from !== r.from);
    if (entries.length !== sch.entries.length) notes.push(`${r.schedule}: replaced the rate that started ${r.from}.`);
    for (const e of entries) {
      if (e.from < r.from && (e.to === undefined || e.to === null || e.to >= r.from)) { e.to = addDays(r.from, -1); notes.push(`${r.schedule}: the rate from ${e.from} now ends ${e.to}.`); }
    }
    entries.push({ from: r.from, ...(r.to ? { to: r.to } : {}), value: String(r.value), source: str(r.source) });
    entries.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
    sch.entries = entries;
  }
  const prev = policy.revision && Number.isInteger(policy.revision.number) ? policy.revision.number : 1;
  next.revision = { number: prev + 1, parent: hashOf(policy), ...(changes.note ? { note: String(changes.note) } : {}) };
  validateTyped(next);
  prepareTypedLocal(next);
  return { policy: next, fingerprint: hashOf(next), notes };
}

export const FORM_TEMPLATES = Object.freeze({
  fixed: {
    name: 'flat-fee', title: 'Flat fee', currency: 'USD', rounding: 'half_up',
    outputs: [{ id: 'fee', label: 'Fee', amount: '25.00', source: 'Fee Schedule 1.1' }],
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
    facts: [{ name: 'tier', type: 'enum', values: ['standard', 'gold', 'staff'], label: 'membership tier', prompt: 'Which membership tier?', reason: 'Gold and staff members pay different fees.', source: 'Membership Terms 2' }],
    outputs: [{
      id: 'fee', label: 'Booking fee', amount: '10.00', source: 'Membership Terms 2.1',
      variants: [
        { when: { fact: 'tier', equals: 'gold' }, percent: '50', of: 'amount', source: 'Membership Terms 2.2', label: 'Gold members pay half of the booking amount up to the cap.' },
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

export const CSV_TEMPLATE = 'output,from,to,amount,percent,source\nlevy,2024-01-01,2024-12-31,,5,Levy Notice 2024\nlevy,2025-01-01,,,5.5,Levy Notice 2025\n';
