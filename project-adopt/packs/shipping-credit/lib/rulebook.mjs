// Checked rulebooks and their companion Markdown. Standalone: Node built-ins and ./audit.mjs only.
//
//   rulebooks/<name>.json   { "sha256": "...", "book": { name, inputs, derived, rules, precedents, questions? } }
//   policies/<name>.md      "# <name>", then one "ID. sentence" paragraph per rule
//
// Every call reads the files again. Nothing is cached by size or modified time, so an edit that keeps the
// byte length or restores the timestamp is still seen.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { preparePolicy, AuditInputError } from './audit.mjs';

export const MAX_COMBINATIONS = 50000;
export const MAX_FILE_BYTES = 1024 * 1024;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SHA = /^[0-9a-fA-F]{64}$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isScalar = (v) => ['string', 'number', 'boolean'].includes(typeof v);
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

export const isSlug = (s) => typeof s === 'string' && SLUG.test(s);
/** The checksum a checked document carries: SHA-256 of the compact JSON of its book. */
export const bookChecksum = (book) => sha256(JSON.stringify(book));

/** Parse the companion Markdown: { title, entries:[{id,text}] }. CRLF and a BOM are tolerated. */
export function parseSource(markdown) {
  const out = { title: null, entries: [] };
  for (const line of String(markdown).replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (line.trim() === '') continue;
    const h = /^# (.+)$/.exec(line);
    if (h && out.title === null) { out.title = h[1].trim(); continue; }
    const m = /^([^\s.]+)\. (.*)$/.exec(line);
    if (m) out.entries.push({ id: m[1], text: m[2] });
  }
  return out;
}

function readText(path) {
  const text = readFileSync(path);
  if (text.length > MAX_FILE_BYTES) throw Object.assign(new Error(`file is over ${MAX_FILE_BYTES} bytes`), { code: 'E2BIG' });
  return new TextDecoder('utf-8', { fatal: true }).decode(text);
}

const problem = (code, message, extra = {}) => ({ code, message, ...extra });

/**
 * Check a rulebook's quotes against its Markdown. Pure. Returns problems; none means every rule quotes
 * its sentence exactly and the Markdown holds no sentence without a rule.
 */
export function sourceDrift(book, markdown) {
  const out = [];
  const src = parseSource(markdown);
  if (src.title !== book.name) out.push(problem('source-title', `Markdown heading ${JSON.stringify(src.title)} differs from the rulebook name ${JSON.stringify(book.name)}`));
  const byId = new Map(src.entries.map((e) => [e.id, e.text]));
  const ids = new Set(book.rules.map((r) => r.id));
  for (const r of book.rules) {
    if (!byId.has(r.id)) out.push(problem('source-missing', `the Markdown has no sentence for rule ${r.id}`, { rule: r.id }));
    else if (byId.get(r.id) !== r.source) out.push(problem('source-drift', `rule ${r.id} quotes ${JSON.stringify(r.source)} but the Markdown says ${JSON.stringify(byId.get(r.id))}`, { rule: r.id }));
  }
  for (const e of src.entries) if (!ids.has(e.id)) out.push(problem('source-extra', `the Markdown has a sentence ${e.id} with no rule`, { rule: e.id }));
  return out;
}

/**
 * Read one rulebook by file name (without .json). Never throws for bad content.
 * state: ok | drift (quotes and Markdown disagree) | altered (checksum) | invalid (unreadable or rejected by the audit).
 */
export function readRulebook(root, name) {
  const base = { name, state: 'invalid', problems: [], doc: null, promises: [], questions: {}, digest: null };
  if (!isSlug(name)) return { ...base, problems: [problem('bad-name', 'rulebook names use letters, digits, - and _')] };
  let jsonText;
  try { jsonText = readText(join(root, 'rulebooks', `${name}.json`)); } catch (e) {
    return { ...base, problems: [problem('unreadable', `cannot read rulebooks/${name}.json: ${e.code ?? e.message}`)] };
  }
  let mdText = null;
  let mdError = null;
  try { mdText = readText(join(root, 'policies', `${name}.md`)); } catch (e) { mdError = e.code ?? e.message; }
  const digest = sha256(`${jsonText}\0${mdText ?? ''}`);

  let doc;
  try { doc = JSON.parse(jsonText.replace(/^\uFEFF/, '')); } catch (e) {
    return { ...base, digest, problems: [problem('bad-json', `rulebooks/${name}.json is not valid JSON: ${e.message}`)] };
  }
  if (!isObj(doc) || !isObj(doc.book) || !isObj(doc.book.inputs) || !Array.isArray(doc.book.rules)) {
    return { ...base, digest, problems: [problem('not-a-rulebook', 'the file needs {"sha256", "book"} with book.inputs and book.rules')] };
  }
  const book = doc.book;
  if (doc.sha256 !== undefined && (typeof doc.sha256 !== 'string' || !SHA.test(doc.sha256) || doc.sha256.toLowerCase() !== bookChecksum(book))) {
    return { ...base, digest, state: 'altered', problems: [problem('checksum', 'the book does not match its sha256: it was edited after it was checked')] };
  }
  const structural = [];
  if (typeof book.name !== 'string' || book.name === '') structural.push(problem('bad-name', 'book.name must be a non-empty string'));
  book.rules.forEach((r, i) => {
    if (!isObj(r) || typeof r.id !== 'string' || typeof r.source !== 'string') structural.push(problem('bad-rule', `rule #${i + 1} needs a string id and source`));
  });
  const precedents = book.precedents ?? [];
  if (!Array.isArray(precedents)) structural.push(problem('bad-precedents', 'book.precedents must be a list'));
  else {
    const seen = new Set();
    precedents.forEach((p, i) => {
      if (!isObj(p) || typeof p.id !== 'string' || !isObj(p.facts) || !Object.values(p.facts).every(isScalar) || !isScalar(p.expected)) structural.push(problem('bad-precedent', `precedent #${i + 1} needs id, facts and expected`));
      else if (seen.has(p.id)) structural.push(problem('bad-precedent', `duplicate precedent id ${p.id}`));
      else seen.add(p.id);
    });
  }
  if (structural.length) return { ...base, digest, problems: structural };

  const bare = { book: { ...book, precedents: [] } };
  try { preparePolicy(bare); } catch (e) {
    if (!(e instanceof AuditInputError)) throw e;
    return { ...base, digest, problems: [problem('audit-rejected', e.message)] };
  }
  const questions = isObj(book.questions) ? Object.fromEntries(Object.entries(book.questions).filter(([, v]) => typeof v === 'string').map(([k, v]) => [k, { prompt: v }])) : {};
  const common = { ...base, digest, doc: bare, promises: precedents, questions };
  if (mdText === null) return { ...common, state: 'drift', problems: [problem('source-missing', `policies/${name}.md is missing (${mdError}); the quotes cannot be checked`)] };
  const drift = sourceDrift(book, mdText);
  if (drift.length) return { ...common, state: 'drift', problems: drift };
  return { ...common, state: 'ok', problems: [] };
}

/** Look at rulebooks/ now. Sorted by name. A file whose name is not a valid slug is skipped. */
export function discover(root) {
  let names = [];
  try { names = readdirSync(join(root, 'rulebooks')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).filter(isSlug); } catch { /* no folder: nothing to offer */ }
  return names.sort().map((n) => readRulebook(root, n));
}

export function inputSpace(inputs) { return Object.values(inputs).reduce((n, v) => n * v.length, 1); }

/** Every combination of the input values, in declaration order. Throws RangeError above the limit. */
export function enumerateFacts(inputs, limit = MAX_COMBINATIONS) {
  const size = inputSpace(inputs);
  if (size > limit) throw new RangeError(`input space has ${size} combinations, above the limit of ${limit}`);
  let out = [{}];
  for (const [k, vals] of Object.entries(inputs)) out = out.flatMap((f) => vals.map((v) => ({ ...f, [k]: v })));
  return out;
}

const label = (row) => (row.status === 'upheld' || row.status === 'reversed' ? 'decision' : row.status);

/** Evaluate fact sets with the bundled audit. Each result: {outcome, decision, citations, missing}. */
export function evaluateMany(doc, factsList) {
  if (factsList.length === 0) return [];
  const audit = preparePolicy(doc).audit({ candidate: { book: { precedents: factsList.map((facts, i) => ({ id: `#${i}`, facts, expected: null })) } } });
  return audit.cases.map((row) => ({ outcome: label(row), decision: row.actual, citations: row.deciding.map((c) => ({ id: c.id, source: c.source })), missing: row.missing }));
}

/** Every input combination must have exactly one decision. */
export function coverage(doc, limit = MAX_COMBINATIONS) {
  const facts = enumerateFacts(doc.book.inputs, limit);
  const out = { combinations: facts.length, decided: 0, undecided: [], conflict: [] };
  evaluateMany(doc, facts).forEach((r, i) => {
    if (r.outcome === 'decision') out.decided++;
    else if (r.outcome === 'conflict') out.conflict.push({ facts: facts[i], citations: r.citations });
    else out.undecided.push({ facts: facts[i], outcome: r.outcome });
  });
  return out;
}

/** A promise holds only when the rules give exactly the expected decision. */
export function checkPromises(doc, promises) {
  if (promises.length === 0) return [];
  const audit = preparePolicy(doc).audit({ candidate: { book: { precedents: promises.map((p) => ({ id: p.id, facts: p.facts, expected: p.expected })) } } });
  return audit.cases.map((row) => ({
    id: row.id, facts: row.facts, expected: row.expected, status: row.status, actual: row.actual,
    holds: row.status === 'upheld', citations: row.deciding.map((c) => ({ id: c.id, source: c.source })), missing: row.missing,
  }));
}

/** All input combinations with their decision and deciding clauses. Used by `cases` and by the parity tests. */
export function allCases(doc) {
  const facts = enumerateFacts(doc.book.inputs);
  return evaluateMany(doc, facts).map((r, i) => ({ facts: facts[i], outcome: r.outcome, decision: r.decision, deciding: r.citations.map((c) => c.id) }));
}
