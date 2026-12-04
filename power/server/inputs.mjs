// Shared argument checking, bounds and the bundled catalogue of fictional policies.
// Everything a tool accepts passes through here before any library code runs.
import { readFileSync, readdirSync } from 'node:fs';
import { ToolError, isObject, isScalar } from './errors.mjs';
import { TABLE_FORMAT, importPolicyDocument, openPolicyFile, validateTable } from './vendor/finite/index.mjs';

export const LIMITS = Object.freeze({
  maxDocumentChars: 500_000, // a policy or review passed as a JSON string
  maxReceiptChars: 2_000_000, // a replay receipt passed as JSON text (archived reviews can be this large)
  maxRules: 500,
  maxPrecedents: 1000,
  // finite tables
  maxFields: 12,
  maxDerived: 12,
  maxValuesPerField: 50,
  maxRows: 300,
  maxTablePrecedents: 500,
  maxCombinations: 50_000, // completions enumerated for one consultation
  // teaching searches 2^fields candidates, each over every completion, so it is bounded harder
  maxTeachFields: 8,
  maxTeachRows: 100,
  maxTeachCombinations: 2_000,
  maxAnswers: 20,
  maxRejections: 20,
  maxChangeItems: 50,
  // calculations
  maxCalcDepth: 40,
  maxCalcNodes: 20_000,
  maxCalcFactChars: 100_000,
  maxCalcCompletions: 20_000,
  maxCases: 100,
  maxCounterexamples: 20,
  // any single result
  maxResultChars: 900_000,
});

export function rejectUnknown(args, allowed) {
  const extra = Object.keys(args).filter((k) => !allowed.includes(k));
  if (extra.length > 0) {
    throw new ToolError('INVALID_INPUT', `unknown argument(s): ${extra.join(', ')}. Allowed: ${allowed.join(', ')}`);
  }
}

export function asDocument(value, label) {
  let doc = value;
  if (typeof value === 'string') {
    if (value.length > LIMITS.maxDocumentChars) {
      throw new ToolError('LIMIT_EXCEEDED', `\`${label}\` is ${value.length} characters; the limit is ${LIMITS.maxDocumentChars}`);
    }
    try {
      doc = JSON.parse(value.charCodeAt(0) === 0xfeff ? value.slice(1) : value);
    } catch (e) {
      throw new ToolError('INVALID_DOCUMENT', `\`${label}\` is not valid JSON: ${e.message}`);
    }
  }
  if (!isObject(doc)) throw new ToolError('INVALID_INPUT', `\`${label}\` must be a JSON object or a string containing one`);
  return doc;
}

// Depth and node count of arbitrary JSON, iteratively, so hostile nesting cannot blow the stack.
export function jsonShape(root) {
  let nodes = 0;
  let depth = 0;
  const stack = [[root, 1]];
  while (stack.length > 0) {
    const [v, d] = stack.pop();
    nodes += 1;
    if (d > depth) depth = d;
    if (v !== null && typeof v === 'object') for (const c of Object.values(v)) stack.push([c, d + 1]);
  }
  return { nodes, depth };
}

export function checkJsonBounds(doc, label, { maxDepth = LIMITS.maxCalcDepth, maxNodes = LIMITS.maxCalcNodes } = {}) {
  const { nodes, depth } = jsonShape(doc);
  if (depth > maxDepth) throw new ToolError('LIMIT_EXCEEDED', `\`${label}\` is nested ${depth} levels deep; the limit is ${maxDepth}`);
  if (nodes > maxNodes) throw new ToolError('LIMIT_EXCEEDED', `\`${label}\` has ${nodes} JSON values; the limit is ${maxNodes}`);
}

export function checkInt(value, label, { min, max, fallback }) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ToolError('INVALID_INPUT', `\`${label}\` must be an integer from ${min} to ${max}`);
  }
  return value;
}

export function checkScalarFacts(facts, label, { allowEmpty = true } = {}) {
  if (!isObject(facts) || !Object.values(facts).every(isScalar)) {
    throw new ToolError('INVALID_INPUT', `\`${label}\` must be an object of strings, numbers or booleans`);
  }
  if (Object.keys(facts).length > LIMITS.maxFields * 2) throw new ToolError('LIMIT_EXCEEDED', `\`${label}\` has too many entries`);
  if (!allowEmpty && Object.keys(facts).length === 0) throw new ToolError('INVALID_INPUT', `\`${label}\` must not be empty`);
  return facts;
}

export function checkCase(value, label) {
  if (!isObject(value)) throw new ToolError('INVALID_INPUT', `\`${label}\` must be an object with \`facts\` and \`expected\``);
  checkScalarFacts(value.facts, `${label}.facts`);
  if (!isScalar(value.expected)) throw new ToolError('INVALID_INPUT', `\`${label}.expected\` must be a string, number or boolean`);
  return { facts: value.facts, expected: value.expected };
}

// ---------- bundled fictional policies ----------

const dataDir = (sub) => new URL(`./data/${sub}`, import.meta.url);
const cache = new Map();

function loadDir(sub) {
  if (!cache.has(sub)) {
    const dir = dataDir(`${sub}/`);
    const entries = readdirSync(dir).filter((n) => n.endsWith('.json')).sort().map((file) => ({
      name: file.replace(/\.json$/, ''),
      doc: JSON.parse(readFileSync(new URL(file, dir), 'utf8')),
    }));
    cache.set(sub, entries);
  }
  return cache.get(sub);
}

export const finiteExhibits = () => loadDir('exhibits');
export const calculationExamples = () => loadDir('calculations');
export const readSample = (name) => JSON.parse(readFileSync(new URL(`./data/${name}`, import.meta.url), 'utf8'));

function findNamed(list, name, what) {
  const hit = list.find((e) => e.name === name);
  if (!hit) {
    throw new ToolError('POLICY_NOT_FOUND', `no bundled ${what} named "${name}"`, { available: list.map((e) => e.name) });
  }
  return hit;
}
export const findExhibit = (name) => findNamed(finiteExhibits(), name, 'exhibit');
export const findCalculation = (name) => findNamed(calculationExamples(), name, 'calculation example');

// ---------- finite tables ----------

function checkTableSize(table, { teaching = false } = {}) {
  const lim = (n, max, what) => {
    if (n > max) throw new ToolError('LIMIT_EXCEEDED', `policy has ${n} ${what}; the limit is ${max}${teaching ? ' for teaching' : ''}`);
  };
  const need = (ok, what) => {
    if (!ok) throw new ToolError('INVALID_DOCUMENT', `policy is missing a valid \`${what}\``);
  };
  need(isObject(table.fields), 'fields');
  need(Array.isArray(table.rows), 'rows');
  need(Array.isArray(table.outcomes), 'outcomes');
  need(table.derived === undefined || isObject(table.derived), 'derived');
  need(table.precedents === undefined || Array.isArray(table.precedents), 'precedents');
  lim(Object.keys(table.fields).length, teaching ? LIMITS.maxTeachFields : LIMITS.maxFields, 'fields');
  lim(Object.keys(table.derived ?? {}).length, LIMITS.maxDerived, 'derived facts');
  lim(table.rows.length, teaching ? LIMITS.maxTeachRows : LIMITS.maxRows, 'rows');
  lim((table.precedents ?? []).length, LIMITS.maxTablePrecedents, 'precedents');
  for (const [k, f] of [...Object.entries(table.fields), ...Object.entries(table.derived ?? {})]) {
    if (isObject(f) && Array.isArray(f.values)) lim(f.values.length, LIMITS.maxValuesPerField, `values for "${k}"`);
  }
  checkJsonBounds(table, 'policy', { maxDepth: 12, maxNodes: 50_000 });
}

/** Turn any accepted policy form into a validated finite table. */
export function toTable(value, { label = 'policy', teaching = false } = {}) {
  const doc = asDocument(value, label);
  let table;
  if (doc.format === 'finite-policy/1') {
    checkJsonBounds(doc, label, { maxDepth: 14, maxNodes: 60_000 });
    table = openPolicyFile(doc); // verifies the content against its recorded id
  } else if (doc.format === 'finite-exhibit/1' && isObject(doc.table)) table = doc.table;
  else if (doc.format === TABLE_FORMAT) table = doc;
  else if (isObject(doc.book) || (isObject(doc.inputs) && Array.isArray(doc.rules))) {
    const book = doc.book ?? doc;
    if (Array.isArray(book.rules) && book.rules.length > LIMITS.maxRules) {
      throw new ToolError('LIMIT_EXCEEDED', `policy has ${book.rules.length} rules; the limit is ${LIMITS.maxRules}`);
    }
    checkJsonBounds(doc, label, { maxDepth: 12, maxNodes: 60_000 });
    table = importPolicyDocument(doc);
  } else {
    throw new ToolError('INVALID_DOCUMENT', `\`${label}\` is not a finite table (format "${TABLE_FORMAT}"), a finite-policy file, an exhibit or a { book } policy document`);
  }
  checkTableSize(table, { teaching });
  const errors = validateTable(table).filter((d) => d.severity === 'error');
  if (errors.length > 0) {
    throw new ToolError('INVALID_DOCUMENT', `the policy has ${errors.length} error(s). First: ${errors[0].message}`, { diagnostics: errors.slice(0, 10) });
  }
  return table;
}

/** `exhibit` (bundled name) or `policy` (supplied). Exactly one. */
export function resolvePolicy(args, opts = {}) {
  const hasExhibit = args.exhibit !== undefined;
  const hasPolicy = args.policy !== undefined;
  if (hasExhibit === hasPolicy) {
    throw new ToolError('INVALID_INPUT', 'give exactly one of `exhibit` (a bundled policy name from list_policies) or `policy` (your own finite policy)');
  }
  if (hasExhibit) {
    if (typeof args.exhibit !== 'string') throw new ToolError('INVALID_INPUT', '`exhibit` must be a string');
    const ex = findExhibit(args.exhibit);
    return { table: toTable(ex.doc, { ...opts, label: 'exhibit' }), source: 'bundled-exhibit', exhibit: ex };
  }
  return { table: toTable(args.policy, opts), source: 'supplied', exhibit: null };
}

