// Policy books for the review workbench: reading what an owner imports, converting the finite-table
// shape to the book shape, digests and labeled Markdown. Pure. No DOM, no network, no Node built-ins.
//
// A "book" is the shape src/audit.mjs and replay-compat read:
//   { name, inputs:{field:[values]}, derived:{}, rules:[{id, source, when, then:{decide}|{derive}, overrides:[ids], status}], precedents:[{id, facts, expected}] }
// A "checked" file is { sha256, book } where sha256 = SHA-256 of JSON.stringify(book) (compact, stored key order).
import { sha256Hex } from '../../lib/sha256.mjs';
import { rcParseSource, rcRenderSource, rcCheckSource } from '../replay-compat-engine.mjs';

export class WorkbenchError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'WorkbenchError';
    this.code = code;
    this.details = details;
  }
}

export const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
export const stripBom = (t) => (String(t).charCodeAt(0) === 0xfeff ? String(t).slice(1) : String(t));
export const clone = (v) => structuredClone(v);

export function parseJsonText(text, label = 'The file') {
  try {
    return JSON.parse(stripBom(text));
  } catch (e) {
    throw new WorkbenchError('bad-json', `${label} is not valid JSON (${e.message}).`);
  }
}

/** SHA-256 of the compact JSON of a book, in the book's own key order. */
export const bookDigest = (book) => sha256Hex(JSON.stringify(book));
export const textDigest = (text) => sha256Hex(String(text));

/** JSON with sorted keys, used for seals. Equal data always gives equal text. */
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (isObj(v)) return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v === undefined ? null : v);
}

// ---- finite-table <-> book -------------------------------------------------------------------

/** finite-table/1 -> book. Rows keep their ids, priorities, sources and approval state. */
export function tableToBook(table) {
  const derived = {};
  for (const [k, d] of Object.entries(table.derived ?? {})) derived[k] = [...d.values];
  return {
    name: table.name,
    inputs: Object.fromEntries(Object.entries(table.fields).map(([k, f]) => [k, [...f.values]])),
    derived,
    rules: table.rows.map((r) => ({
      id: r.id,
      source: r.source ?? '',
      when: clone(r.when ?? {}),
      then: has(r.effect, 'decide') ? { decide: r.effect.decide } : { derive: { [r.effect.set]: r.effect.value } },
      overrides: (r.overrides ?? []).map((o) => (typeof o === 'string' ? o : o.target)),
      status: r.status,
    })),
    precedents: (table.precedents ?? []).map((p) => ({ id: p.id, facts: clone(p.facts), expected: p.expected })),
  };
}

const fromDocBook = (b) => {
  if (!isObj(b) || !isObj(b.inputs) || !Array.isArray(b.rules)) throw new WorkbenchError('not-a-book', 'This is not a policy book: it needs `inputs` and `rules`.');
  return b;
};

/**
 * Read a baseline file. Accepts a checked book {sha256, book}, a raw book, a policy document {book, source?},
 * a finite table, a finite exhibit or a finite policy file. A checked file whose digest does not match is refused.
 * @returns {{kind, book, digest, checked, source?, scenario?, title?, notes:string[]}}
 */
export function readBaseline(input) {
  const doc = typeof input === 'string' ? parseJsonText(input, 'The baseline') : input;
  if (!isObj(doc)) throw new WorkbenchError('not-a-book', 'The baseline must be a JSON object.');
  const notes = [];
  if (doc.format === 'finite-exhibit/1' && isObj(doc.table)) {
    const book = tableToBook(doc.table);
    return { kind: 'finite-exhibit', book, digest: bookDigest(book), checked: false, scenario: doc.scenario ?? null, title: doc.title, notes: ['Converted from a finite exhibit. Its approvals are not carried over.'] };
  }
  if (doc.format === 'finite-table/1') {
    const book = tableToBook(doc);
    return { kind: 'finite-table', book, digest: bookDigest(book), checked: false, notes: ['Converted from a finite table.'] };
  }
  if (doc.format === 'finite-policy/1' && isObj(doc.table)) {
    const book = tableToBook(doc.table);
    return { kind: 'finite-policy', book, digest: bookDigest(book), checked: false, notes: ['Converted from a finite policy file.'] };
  }
  if (typeof doc.format === 'string' && /^catalog-amendment\//.test(doc.format)) {
    throw new WorkbenchError('wrong-file', 'This is an amendment file (prior, broad and scoped books). Open one of the public examples, or import the prior book as the baseline and a candidate book as the proposal.');
  }
  if (has(doc, 'sha256') && isObj(doc.book)) {
    const book = fromDocBook(doc.book);
    const digest = bookDigest(book);
    if (typeof doc.sha256 !== 'string' || doc.sha256.toLowerCase() !== digest) {
      throw new WorkbenchError('digest-mismatch', `This checked file was changed: it records fingerprint ${String(doc.sha256).slice(0, 12)}… but its book hashes to ${digest.slice(0, 12)}…. Re-export it or import the raw book instead.`, { recorded: doc.sha256, actual: digest });
    }
    return { kind: 'checked', book, digest, checked: true, notes };
  }
  if (isObj(doc.book)) {
    const book = fromDocBook(doc.book);
    return { kind: 'document', book, digest: bookDigest(book), checked: false, source: typeof doc.source === 'string' ? doc.source : undefined, notes: ['A policy document with no fingerprint: nothing proves it is unchanged since it was saved.'] };
  }
  const book = fromDocBook(doc);
  return { kind: 'raw', book, digest: bookDigest(book), checked: false, notes: ['A raw book with no fingerprint: nothing proves it is unchanged since it was saved.'] };
}

/** The checked form of a book. */
export const checkedBook = (book) => ({ sha256: bookDigest(book), book });

// ---- labeled Markdown -------------------------------------------------------------------------

export { rcParseSource as parseSource, rcRenderSource as renderSource, rcCheckSource as checkSource };

/** Findings that stop a save: the book and the Markdown disagree about a rule's wording. */
export function sourceErrors(book, md) {
  return rcCheckSource(book, md).filter((f) => f.severity === 'error');
}

const FINDING_TEXT = {
  'source-missing': (r) => `Rule ${r} has no paragraph "${r}. …" in the Markdown.`,
  'source-drift': (r) => `The Markdown paragraph for ${r} does not match the wording in the book, character for character.`,
  'source-duplicate-label': (r) => `The Markdown has more than one paragraph labeled ${r}.`,
  'source-orphan': (r) => `The Markdown has a paragraph labeled ${r} that no rule uses.`,
};
export const describeFinding = (f) => (FINDING_TEXT[f.code] ?? ((r) => `${f.code}: ${r}`))(f.rule);

/** Append "ID. text" for a new rule to labeled Markdown, keeping everything else exactly as it was. */
export function appendRuleToSource(md, rule) {
  const base = String(md ?? '').replace(/\s+$/, '');
  return `${base}${base ? '\n\n' : ''}${rule.id}. ${rule.source}\n`;
}

/** Replace the paragraph for rule `id` (when present). Used when the owner rewrites a rule's wording. */
export function setRuleInSource(md, id, text) {
  const paras = String(md).replace(/\r\n?/g, '\n').split(/(\n[ \t]*\n)/);
  let done = false;
  const out = paras.map((p) => {
    const m = /^(\s*)(\S+?)\.[ \t]+([\s\S]*)$/.exec(p);
    if (!done && m && m[2] === id && !p.trim().startsWith('#')) { done = true; return `${m[1]}${id}. ${text}`; }
    return p;
  });
  return done ? out.join('') : appendRuleToSource(md, { id, source: text });
}

export function nextRuleId(book) {
  const ids = new Set(book.rules.map((r) => r.id));
  const last = book.rules.length ? book.rules[book.rules.length - 1].id : 'R0';
  const m = /^(.*?)(\d+)$/.exec(last);
  const prefix = m ? m[1] : 'R';
  let n = m ? Number(m[2]) + 1 : 1;
  while (ids.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

export const sameFacts = (a, b) => canonical(a) === canonical(b);
