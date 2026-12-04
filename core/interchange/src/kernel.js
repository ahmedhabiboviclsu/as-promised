// Self-contained, dependency-free helpers for the finite book + source format.
// Copied verbatim into generated starters, so it must not import anything.
// Decisions are NOT computed here: use engine.js, which runs the canonical audit.
//
// Document shape: { book: { name, inputs, derived, rules, precedents }, source }
//   rules:      { id, source, when, then: {decide} | {set} | {derive}, overrides, status }
//   precedents: { id, facts, expected }
//   source:     "# name\n\nID. text\n\nID. text\n"

/** Default ceiling for expanding the Cartesian product of all inputs. */
export const DEFAULT_MAX_COMBINATIONS = 20000;

const isScalar = (v) => ['string', 'number', 'boolean'].includes(typeof v);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Parse the markdown source into { title, entries: [{id, text}], stray }. */
export function parseSource(markdown) {
  const out = { title: null, entries: [], stray: [] };
  for (const line of String(markdown).split('\n')) {
    if (line === '') continue;
    const h = /^# (.+)$/.exec(line);
    if (h && out.title === null) { out.title = h[1]; continue; }
    const m = /^([^\s.]+)\. (.*)$/.exec(line);
    if (m) out.entries.push({ id: m[1], text: m[2] });
    else out.stray.push(line);
  }
  return out;
}

/** Render the markdown source for a list of rules (inverse of parseSource). */
export function renderSource(name, rules) {
  return `# ${name}\n\n` + rules.map((r) => `${r.id}. ${r.source}\n`).join('\n');
}

/**
 * Size of the input space, computed from the declared lists without building it.
 * @returns {{combinations:number, exceeds:boolean}} exceeds is true when combinations > max.
 */
export function domainSize(inputs, max = DEFAULT_MAX_COMBINATIONS) {
  let n = 1n;
  for (const v of Object.values(inputs || {})) n *= BigInt(Array.isArray(v) ? v.length : 0);
  return { combinations: Number(n), exceeds: n > BigInt(max) };
}

/**
 * All fact combinations of the finite input space, in declaration order.
 * Throws RangeError before allocating anything when the space is larger than `max`.
 */
export function enumerateFacts(book, max = DEFAULT_MAX_COMBINATIONS) {
  const size = domainSize(book.inputs, max);
  if (size.exceeds) throw new RangeError(`input space has ${size.combinations} combinations, above the limit of ${max}`);
  let acc = [{}];
  for (const [name, values] of Object.entries(book.inputs || {})) {
    acc = acc.flatMap((f) => values.map((v) => ({ ...f, [name]: v })));
  }
  return acc;
}

/** Structural and source-text checks. Returns [{level, code, message}]. Rule semantics are checked by the audit (see engine.validate). */
export function validateDocument(doc) {
  const d = [];
  const err = (code, message) => d.push({ level: 'error', code, message });
  const book = doc && doc.book;
  if (!book || typeof book !== 'object') { err('no_book', 'document.book is missing'); return d; }
  if (typeof book.name !== 'string' || !book.name) err('no_name', 'book.name must be a non-empty string');
  const inputs = book.inputs;
  if (!isObject(inputs)) { err('bad_inputs', 'book.inputs must be an object of value lists'); return d; }
  for (const [k, v] of Object.entries(inputs)) {
    if (!Array.isArray(v) || v.length === 0 || !v.every(isScalar)) err('bad_inputs', `input ${k} must be a non-empty list of strings, numbers or booleans`);
  }
  if (!Array.isArray(book.rules)) { err('bad_rules', 'book.rules must be a list'); return d; }
  const derived = new Set(Array.isArray(book.derived) ? book.derived.map(String) : isObject(book.derived) ? Object.keys(book.derived) : []);
  for (const r of book.rules) {
    const eff = r && isObject(r.then) ? r.then.set ?? r.then.derive : undefined;
    if (isObject(eff)) for (const k of Object.keys(eff)) derived.add(k);
  }
  const ids = new Set();
  for (const r of book.rules) {
    if (!r || typeof r.id !== 'string' || !/^[^\s.]+$/.test(r.id)) { err('bad_rule_id', `rule id must be non-empty without spaces or dots: ${JSON.stringify(r && r.id)}`); continue; }
    if (ids.has(r.id)) err('duplicate_rule', `duplicate rule id ${r.id}`);
    ids.add(r.id);
    if (typeof r.source !== 'string' || !r.source || /[\r\n]/.test(r.source)) err('bad_source', `rule ${r.id} needs single-line source text`);
    if (!isObject(r.then) || !['decide', 'set', 'derive'].some((k) => k in r.then)) err('bad_effect', `rule ${r.id} needs then.decide, then.set or then.derive`);
    for (const [k, v] of Object.entries(r.when || {})) {
      if (k in inputs) { if (!inputs[k].includes(v)) err('unknown_value', `rule ${r.id} tests ${k}=${v}, not a declared value`); }
      else if (!derived.has(k)) err('unknown_input', `rule ${r.id} tests unknown input ${k}`);
    }
  }
  for (const r of book.rules) {
    for (const o of (r && r.overrides) || []) if (!ids.has(o)) err('unknown_override', `rule ${r.id} overrides unknown rule ${o}`);
  }
  const pids = new Set();
  for (const p of book.precedents || []) {
    if (pids.has(p.id)) err('duplicate_precedent', `duplicate precedent id ${p.id}`);
    pids.add(p.id);
    for (const [k, vals] of Object.entries(inputs)) {
      if (!vals.includes(p.facts && p.facts[k])) err('bad_precedent_facts', `precedent ${p.id} needs a declared value for ${k}`);
    }
  }
  if (typeof doc.source !== 'string') err('no_source', 'document.source must be a string');
  else {
    const parsed = parseSource(doc.source);
    if (parsed.title !== book.name) err('title_mismatch', `source title ${JSON.stringify(parsed.title)} differs from book.name ${JSON.stringify(book.name)}`);
    const byId = new Map(parsed.entries.map((e) => [e.id, e.text]));
    for (const r of book.rules) {
      if (!byId.has(r.id)) err('source_missing', `source has no line for rule ${r.id}`);
      else if (byId.get(r.id) !== r.source) err('source_mismatch', `rule ${r.id} source text differs from the source document`);
    }
    for (const e of parsed.entries) if (!ids.has(e.id)) err('source_extra', `source line ${e.id} has no rule`);
  }
  return d;
}
