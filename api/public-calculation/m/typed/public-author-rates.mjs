// The rates CSV: reading it into a model, reporting what is wrong with it, writing it back, and building the editable
// before/after policies, review profile and sample facts from it. Browser-safe, pure.
//
// Header (one fixed column set; the columns may come in any order and a column a row type does not use may be absent):
//   type,name,category,from,through,current,proposed,date,expected,currency,categoryField,dateField,source
//
//   policy     one row. name = title, currency (default USD), categoryField (default "category") and dateField (default "date")
//              are the names of the two inputs, source = optional citation of the schedule as a whole.
//   rate       name = the row's stable id, verbatim (blank: rate-N, N the row's position among the rate rows). category,
//              from..through (the dated window, both optional and inclusive), current and proposed amounts (signed; at least
//              one; a blank proposed means "unchanged", a blank current means "new") and a cited source.
//   protected  name, category, date, expected: an earlier promise. The rate must stay `expected` before and after.
//   expected   name, category, date, expected: a case whose rate is meant to change. `expected` is the proposed amount.
//
// Source text is kept byte for byte (only a blank one is refused); names are kept as written; categories are NFC text.
import { formatDate, parseDate } from './dates.mjs';
import { LIMITS, csvLine, fail, formatAmount, parseAmount, parseCsv, utf8Length } from './public-author-core.mjs';

export const HEADER = Object.freeze(['type', 'name', 'category', 'from', 'through', 'current', 'proposed', 'date', 'expected', 'currency', 'categoryField', 'dateField', 'source']);
export const OUTPUT = 'rate';            // the output: the monetary amount the rate gives
export const STEP = 'AppliedRate';       // the cited step that decides the output: the dated lookup
export const TABLE = 'rates';
export const VERSIONS = Object.freeze({ before: 'current', after: 'proposed' });
const COLUMN = new Map(HEADER.map((h) => [h.toLowerCase(), h]));
const TYPES = new Set(['policy', 'rate', 'protected', 'expected']);
const USES = {
  policy: ['name', 'currency', 'categoryField', 'dateField', 'source'],
  rate: ['name', 'category', 'from', 'through', 'current', 'proposed', 'source'],
  protected: ['name', 'category', 'date', 'expected', 'source'],
  expected: ['name', 'category', 'date', 'expected', 'source'],
};
const FIELD = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const CURRENCY = /^[A-Z]{3}$/;
const DAY = Number.POSITIVE_INFINITY;

// The stable id of a rate row in the built tables: its name verbatim, or rate-N (N = its position, from 1, among the rate rows).
export const rateId = (r, index) => (r.name ? r.name : `rate-${index + 1}`);

// ---- reading -------------------------------------------------------------------------------------------------

// text -> { model | null, issues, bounds, lines }. Never throws for what is wrong with the content; every problem is an issue
// { severity: 'error' | 'warning', code, line?, column?, message, ... }. The model has no line numbers, so reading what
// formatRatesCsv wrote gives back an equal model. `lines` gives the physical line of each model rate and case, in order.
export function readRates(text) {
  const issues = [];
  const add = (severity, code, message, extra = {}) => { issues.push({ severity, code, ...extra, message }); };
  const err = (code, message, extra) => { add('error', code, message, extra); return true; };
  const csvBytes = utf8Length(text);
  const bounds = { csvBytes, maxCsvBytes: LIMITS.maxCsvBytes, rows: 0, maxRows: LIMITS.maxRows, rateRows: 0, cases: 0, maxCases: LIMITS.maxCases, categories: 0, maxCategories: LIMITS.maxCategories };
  const stop = () => ({ model: null, issues, bounds });
  if (csvBytes > LIMITS.maxCsvBytes) { err('TOO_LARGE', `the CSV is ${csvBytes} bytes; the limit is ${LIMITS.maxCsvBytes}`, { bytes: csvBytes, limit: LIMITS.maxCsvBytes }); return stop(); }
  let rows;
  try { rows = parseCsv(text); } catch (e) {
    if (e?.code !== 'CSV_MALFORMED') throw e;
    err('CSV_MALFORMED', e.message, { line: e.detail?.line });
    return stop();
  }
  if (!rows.length) { err('EMPTY', 'the CSV is empty; it needs a header row and a policy row'); return stop(); }

  // header
  const col = new Map();
  rows[0].cells.forEach((raw, i) => {
    const name = raw.trim();
    const canon = COLUMN.get(name.toLowerCase());
    if (!canon) { if (name !== '') add('warning', 'UNKNOWN_COLUMN', `column ${i + 1} "${name}" is not a rates column and is ignored`, { line: rows[0].line, column: i + 1 }); return; }
    if (col.has(canon)) err('DUPLICATE_COLUMN', `column "${canon}" appears twice`, { line: rows[0].line, column: i + 1 });
    else col.set(canon, i);
  });
  if (!col.has('type')) { err('BAD_HEADER', `the header needs a "type" column; it is ${HEADER.join(',')}`, { line: rows[0].line }); return stop(); }

  const data = rows.slice(1);
  bounds.rows = data.length;
  if (data.length > LIMITS.maxRows) { err('TOO_MANY_ROWS', `the CSV has ${data.length} rows; the limit is ${LIMITS.maxRows}`, { rows: data.length, limit: LIMITS.maxRows }); return stop(); }

  // classify rows
  const typed = [];
  for (const r of data) {
    const long = r.cells.findIndex((c) => c.length > LIMITS.maxCellChars);
    if (long >= 0) { err('CELL_TOO_LONG', `line ${r.line}: a cell is longer than ${LIMITS.maxCellChars} characters`, { line: r.line, column: long + 1 }); continue; }
    const width = rows[0].cells.length;
    if (r.cells.length > width && r.cells.slice(width).some((c) => c.trim() !== '')) {
      err('EXTRA_CELLS', `line ${r.line}: ${r.cells.length} cells but the header has ${width}`, { line: r.line });
      continue;
    }
    // get: the trimmed value; raw: the cell as written (source text and names keep every character)
    const raw = (name) => (col.has(name) && r.cells[col.get(name)] !== undefined ? r.cells[col.get(name)] : '');
    const get = (name) => raw(name).trim();
    const type = get('type').toLowerCase();
    if (type === '' || type.startsWith('#')) continue;
    if (!TYPES.has(type)) { err('UNKNOWN_TYPE', `line ${r.line}: type "${get('type')}" is not policy, rate, protected or expected`, { line: r.line }); continue; }
    for (const c of HEADER) {
      if (c !== 'type' && !USES[type].includes(c) && get(c) !== '') add('warning', 'IGNORED_VALUE', `line ${r.line}: a ${type} row does not use "${c}"; the value is ignored`, { line: r.line, column: col.get(c) + 1 });
    }
    typed.push({ line: r.line, type, get, raw });
  }
  const need = (type, names) => {
    if (!typed.some((t) => t.type === type)) return;
    for (const n of names) if (!col.has(n)) err('BAD_HEADER', `the header has no "${n}" column, which ${type} rows need`, { line: rows[0].line });
  };
  need('policy', ['name']);
  need('rate', ['category', 'source']);
  need('protected', ['name', 'category', 'date', 'expected']);
  need('expected', ['name', 'category', 'date', 'expected']);
  if (typed.some((t) => t.type === 'rate') && !col.has('current') && !col.has('proposed')) err('BAD_HEADER', 'the header needs a "current" or a "proposed" column for rate rows', { line: rows[0].line });
  if (issues.some((i) => i.severity === 'error' && i.code === 'BAD_HEADER')) return stop();

  // policy row
  const policies = typed.filter((t) => t.type === 'policy');
  if (!policies.length) err('MISSING_POLICY', 'the CSV has no policy row (type "policy") with the title');
  for (const p of policies.slice(1)) err('DUPLICATE_POLICY', `line ${p.line}: a second policy row; the first is on line ${policies[0].line}`, { line: p.line });
  const meta = { title: '', currency: 'USD', categoryField: 'category', dateField: 'date', source: '' };
  if (policies.length) {
    const p = policies[0];
    meta.title = p.get('name');
    if (!meta.title) err('MISSING_TITLE', `line ${p.line}: the policy row needs a name (the title)`, { line: p.line, column: col.get('name') + 1 });
    else if (meta.title.length > LIMITS.maxTitleChars) err('TITLE_TOO_LONG', `line ${p.line}: the title is longer than ${LIMITS.maxTitleChars} characters`, { line: p.line });
    const cur = p.get('currency').toUpperCase();
    if (cur) { if (CURRENCY.test(cur)) meta.currency = cur; else err('BAD_CURRENCY', `line ${p.line}: currency ${JSON.stringify(p.get('currency'))} is not a 3-letter code such as USD`, { line: p.line, column: col.get('currency') + 1 }); }
    for (const k of ['categoryField', 'dateField']) {
      const v = p.get(k);
      if (v === '') continue;
      if (!FIELD.test(v) || v === OUTPUT) err('BAD_FIELD_NAME', `line ${p.line}: ${k} ${JSON.stringify(v)} must start with a letter or _ and use letters, digits, _ or -${v === OUTPUT ? ` ("${OUTPUT}" is the output)` : ''}`, { line: p.line, column: col.get(k) + 1 });
      else meta[k] = v;
    }
    if (meta.categoryField === meta.dateField) err('BAD_FIELD_NAME', `line ${p.line}: categoryField and dateField are both "${meta.categoryField}"`, { line: p.line });
    meta.source = p.raw('source');
  }

  const dateOf = (t, name, optional = false) => {
    const v = t.get(name);
    if (v === '') return optional ? { value: null } : { error: err('BAD_DATE', `line ${t.line}: "${name}" is empty; it needs a date such as 2026-09-16`, { line: t.line, column: col.get(name) + 1 }) };
    if (parseDate(v) === null) return { error: err('BAD_DATE', `line ${t.line}: "${name}" ${JSON.stringify(v)} is not a real date YYYY-MM-DD`, { line: t.line, column: col.get(name) + 1 }) };
    return { value: v };
  };
  const moneyOf = (t, name, required) => {
    const v = t.get(name);
    if (v === '') return required ? { error: err('BAD_AMOUNT', `line ${t.line}: "${name}" is empty; it needs an amount such as 6.00`, { line: t.line, column: col.get(name) + 1 }) } : { value: null };
    const r = parseAmount(v, meta.currency);
    if (r.error) return { error: err('BAD_AMOUNT', `line ${t.line}: "${name}" ${r.error}`, { line: t.line, column: col.get(name) + 1 }) };
    return { value: r.minor };
  };
  const categoryOf = (t) => {
    const v = t.get('category').normalize('NFC');
    if (v === '') return { error: err('MISSING_CATEGORY', `line ${t.line}: the category is empty`, { line: t.line, column: col.get('category') + 1 }) };
    if (v.length > LIMITS.maxNameChars || /[\r\n]/.test(v)) return { error: err('BAD_CATEGORY', `line ${t.line}: a category is at most ${LIMITS.maxNameChars} characters on one line`, { line: t.line, column: col.get('category') + 1 }) };
    return { value: v };
  };

  // rate rows
  const rates = [];
  for (const t of typed) {
    if (t.type !== 'rate') continue;
    const category = categoryOf(t), from = dateOf(t, 'from', true), through = dateOf(t, 'through', true);
    const current = moneyOf(t, 'current', false), proposed = moneyOf(t, 'proposed', false);
    let bad = [category, from, through, current, proposed].some((x) => x.error !== undefined);
    if (!bad && from.value !== null && through.value !== null && from.value > through.value) { err('BAD_WINDOW', `line ${t.line}: the window ends (${through.value}) before it starts (${from.value})`, { line: t.line }); bad = true; }
    if (!bad && current.value === null && proposed.value === null) { err('NO_RATE', `line ${t.line}: a rate row needs a current or a proposed amount`, { line: t.line }); bad = true; }
    const name = t.raw('name').trim() === '' ? '' : t.raw('name');
    if (name.length > LIMITS.maxNameChars) { err('NAME_TOO_LONG', `line ${t.line}: a rate name is at most ${LIMITS.maxNameChars} characters`, { line: t.line, column: col.get('name') + 1 }); bad = true; }
    const source = t.raw('source');
    if (source.trim() === '') { err('MISSING_SOURCE', `line ${t.line}: a rate must cite its source`, { line: t.line, column: col.get('source') + 1 }); bad = true; }
    if (bad) continue;
    if (current.value === null) add('warning', 'NEW_RATE', `line ${t.line}: ${category.value} has no current amount here, so the current policy has no rate for this window`, { line: t.line });
    rates.push({ line: t.line, name, category: category.value, from: from.value, through: through.value, current: current.value, proposed: proposed.value, source });
  }
  // every row id must be unique: names as written, and the rate-N of the unnamed rows
  const ids = new Map();
  rates.forEach((r, i) => {
    const id = rateId(r, i);
    if (ids.has(id)) err('DUPLICATE_RATE_NAME', `line ${r.line}: the rate name ${JSON.stringify(id)} is already used on line ${ids.get(id)}; each rate row needs its own name`, { line: r.line, name: id });
    else ids.set(id, r.line);
  });
  bounds.rateRows = rates.length;
  const categories = [...new Set(rates.map((r) => r.category))];
  bounds.categories = categories.length;
  if (categories.length > LIMITS.maxCategories) err('TOO_MANY_CATEGORIES', `${categories.length} categories; the limit is ${LIMITS.maxCategories}`, { categories: categories.length, limit: LIMITS.maxCategories });
  if (!rates.length && !issues.some((i) => i.severity === 'error' && ['BAD_AMOUNT', 'BAD_DATE', 'MISSING_CATEGORY', 'BAD_CATEGORY', 'BAD_WINDOW', 'NO_RATE', 'MISSING_SOURCE'].includes(i.code))) err('NO_RATES', 'the CSV has no rate rows');

  // windows: overlaps and gaps, per category and per side
  windowIssues(rates, categories, err);

  // cases
  const known = new Set(categories);
  const names = new Map(), facts = new Map();
  const cases = [];
  for (const t of typed) {
    if (t.type !== 'protected' && t.type !== 'expected') continue;
    const name = t.get('name');
    let bad = false;
    if (!name) { err('MISSING_NAME', `line ${t.line}: a ${t.type} case needs a name`, { line: t.line, column: col.get('name') + 1 }); bad = true; }
    else if (name.length > LIMITS.maxNameChars) { err('NAME_TOO_LONG', `line ${t.line}: a case name is at most ${LIMITS.maxNameChars} characters`, { line: t.line }); bad = true; }
    else if (names.has(name)) { err('DUPLICATE_CASE_NAME', `line ${t.line}: the case name ${JSON.stringify(name)} is already used on line ${names.get(name)}`, { line: t.line, name }); bad = true; } else names.set(name, t.line);
    const category = categoryOf(t), date = dateOf(t, 'date'), expected = moneyOf(t, 'expected', true);
    if ([category, date, expected].some((x) => x.error !== undefined)) bad = true;
    else if (!known.has(category.value)) { err('UNKNOWN_CATEGORY', `line ${t.line}: case ${JSON.stringify(name)} uses category ${JSON.stringify(category.value)}, which has no rate row`, { line: t.line, category: category.value }); bad = true; }
    if (bad) continue;
    const key = `${category.value}\u0000${date.value}`;
    if (facts.has(key)) { err('DUPLICATE_CASE_FACTS', `line ${t.line}: case ${JSON.stringify(name)} has the same category and date as the case on line ${facts.get(key)}`, { line: t.line, name }); continue; }
    facts.set(key, t.line);
    cases.push({ line: t.line, kind: t.type, name, category: category.value, date: date.value, expected: expected.value, source: t.raw('source') });
  }
  bounds.cases = cases.length;
  if (!cases.length && !typed.some((t) => t.type === 'protected' || t.type === 'expected')) err('NO_CASES', 'the CSV has no protected or expected case rows; the review needs at least one named case');
  if (cases.length > LIMITS.maxCases) err('TOO_MANY_CASES', `${cases.length} cases; the limit is ${LIMITS.maxCases}`, { cases: cases.length, limit: LIMITS.maxCases });

  const lines = { rates: rates.map((r) => r.line), cases: cases.map((c) => c.line) };
  const model = {
    title: meta.title, currency: meta.currency, categoryField: meta.categoryField, dateField: meta.dateField, source: meta.source,
    rates: rates.map(({ line, ...r }) => r),
    cases: cases.map(({ line, ...c }) => c),
  };
  return { model, issues, bounds, lines };
}

function windowIssues(rates, categories, err) {
  const day = (s, open) => (s === null ? open : parseDate(s));
  for (const category of categories) {
    const mine = rates.filter((r) => r.category === category);
    const reported = new Map();
    for (const side of ['current', 'proposed']) {
      const list = mine.filter((r) => (side === 'current' ? r.current : r.proposed ?? r.current) !== null)
        .map((r) => ({ r, from: day(r.from, -DAY), through: day(r.through, DAY) }))
        .sort((a, b) => a.from - b.from || a.through - b.through);
      for (let i = 1; i < list.length; i++) {
        const a = list[i - 1], b = list[i];
        let code = null, text = null;
        if (b.from <= a.through) {
          code = 'OVERLAP';
          text = `${category}: the window ${windowText(a.r)} (line ${a.r.line}) overlaps ${windowText(b.r)} (line ${b.r.line})`;
        } else if (b.from > a.through + 1) {
          const gapFrom = formatDate(a.through + 1), gapTo = formatDate(b.from - 1);
          code = 'GAP';
          text = `${category}: no rate from ${gapFrom} to ${gapTo}, between line ${a.r.line} and line ${b.r.line}`;
        }
        if (!code) continue;
        const key = `${code}|${a.r.line}|${b.r.line}`;
        if (reported.has(key)) { reported.get(key).push(side); continue; }
        const sides = [side];
        reported.set(key, sides);
        err(code, text, { line: b.r.line, otherLine: a.r.line, category, sides });
      }
    }
  }
}
const windowText = (r) => `${r.from ?? 'start'}..${r.through ?? 'open'}`;

// ---- writing -------------------------------------------------------------------------------------------------

// model -> CSV text (header, policy row, rate rows, then cases). Quotes, commas, line breaks and Unicode survive:
// readRates(formatRatesCsv(m)).model equals m for any model readRates produced.
export function formatRatesCsv(model, { eol = '\n' } = {}) {
  const cur = model.currency;
  // csvLine ends each row with a line feed. `eol` replaces that final character only, so a line break inside a quoted cell is kept.
  const endOf = (row) => row.slice(0, -1) + eol;
  const line = (type, v) => endOf(csvLine(HEADER.map((h) => (h === 'type' ? type : v[h] ?? ''))));
  let out = endOf(csvLine(HEADER));
  out += line('policy', { name: model.title, currency: cur, categoryField: model.categoryField, dateField: model.dateField, source: model.source });
  for (const r of model.rates) {
    out += line('rate', {
      name: r.name ?? '', category: r.category, from: r.from ?? '', through: r.through ?? '',
      current: r.current === null ? '' : formatAmount(r.current, cur), proposed: r.proposed === null ? '' : formatAmount(r.proposed, cur), source: r.source,
    });
  }
  for (const c of model.cases) out += line(c.kind, { name: c.name, category: c.category, date: c.date, expected: formatAmount(c.expected, cur), source: c.source });
  return out;
}

// ---- building ------------------------------------------------------------------------------------------------

// The table rows of one side, in file order. before = the current amounts, after = the proposed amounts (a blank proposed
// keeps the current one). A row with no amount on that side is left out. Row shape: { id, key, from?, through?, value, source }.
const rowsOf = (model, side) => {
  const out = [];
  model.rates.forEach((r, i) => {
    const value = side === 'before' ? r.current : r.proposed ?? r.current;
    if (value === null) return;
    out.push({
      id: rateId(r, i), key: r.category,
      ...(r.from !== null ? { from: r.from } : {}), ...(r.through !== null ? { through: r.through } : {}),
      value, source: r.source,
    });
  });
  return out;
};

const factsFor = (model, c) => ({ [model.categoryField]: c.category, [model.dateField]: c.date });

// A named case as a review precedent or profile case: id, facts, expected and the deciding step. No other members: the
// portable reader refuses any extra property of a precedent.
const caseOf = (model, c) => ({ id: c.name, facts: factsFor(model, c), expected: { [OUTPUT]: c.expected }, deciding: { [OUTPUT]: STEP } });

function policyOf(model, side) {
  const categories = [...new Set(model.rates.map((r) => r.category))];
  const rows = rowsOf(model, side);
  if (!rows.length) fail('NO_CURRENT_RATES', `the ${side === 'before' ? 'current' : 'proposed'} policy has no rate rows`);
  // The baseline keeps the protected cases; the proposal keeps them and adds the newly adjudicated expected cases.
  const precedents = model.cases.filter((c) => side === 'after' || c.kind === 'protected').map((c) => caseOf(model, c));
  return {
    format: 'loom-typed-1',
    name: model.title,
    primaryGoal: OUTPUT,
    inputs: {
      [model.categoryField]: { type: 'enum', values: categories },
      [model.dateField]: { type: 'date' },
    },
    steps: [{
      id: STEP,
      source: model.source || `${model.title}: the ${OUTPUT} for a ${model.categoryField} on a ${model.dateField} is the row of the dated rate table that covers that date.`,
      expr: { op: 'lookup', table: TABLE, key: { ref: model.categoryField }, on: { ref: model.dateField } },
    }],
    outputs: { [OUTPUT]: STEP },
    tables: { [TABLE]: { version: VERSIONS[side], valueType: { type: 'money', currency: model.currency }, rows } },
    fieldLabels: { [model.categoryField]: model.categoryField, [model.dateField]: model.dateField, [OUTPUT]: 'Rate' },
    precedents,
  };
}

function profileOf(model) {
  return {
    mode: 'examples',
    cases: model.cases.map((c) => caseOf(model, c)),
  };
}

function factsOf(model) {
  const pick = model.cases.find((c) => c.kind === 'expected') ?? model.cases[0];
  if (pick) return factsFor(model, pick);
  const r = model.rates[0];
  return { [model.categoryField]: r.category, [model.dateField]: r.from ?? r.through ?? '2026-01-01' };
}

// A valid model -> { title, before, after, profile, facts } on fresh objects. before = the current rates, after = the
// proposed rates (a blank proposed keeps the current one).
export function buildWorkspace(model) {
  return { title: model.title, before: policyOf(model, 'before'), after: policyOf(model, 'after'), profile: profileOf(model), facts: factsOf(model) };
}
