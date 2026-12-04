// Public consult: answer "what happens, and what should I ask next?" from partial facts.
//
//   const pc = preparePublicConsult(book);          // compile once
//   pc.consult({ fare: 'flex' }, 'winners');        // fast, repeatable
//
// Evaluation is delegated to the checked engine (engine.mjs `decide`), so a complete set of
// facts always gets exactly the engine's decision, conflict or gap and its evidence. This module
// adds: input validation, grouping of every compatible completion, rule citations, and a
// next-question strategy for three evidence levels (outcome | winners | trace).
//
// Storage: every complete assignment maps to one interned evidence id (Int32Array). An evidence
// record holds its outcome code, winner-set code and frozen trace rows, so all three goals share
// one table. Requests only count integers; trace objects are never serialized per request.
// Only node:fs/node:path/node:url are used (CLI part). No network, no child processes.
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WorkspaceError, toErrorJson } from './errors.mjs';
import { readBookText, bookSha256, MAX_FILE_BYTES } from './book.mjs';
import { prepareBook } from './prepare.mjs';
import { decide, requireFacts, DEFAULT_LIMIT } from './engine.mjs';
import { isObj, has, deepFreeze } from './json.mjs';

export const DETAILS = Object.freeze(['outcome', 'winners', 'trace']);
export const STRATEGY_EXACT = 'minimum-mean-questions';
export const STRATEGY_GREEDY = 'greedy-partition';
/**
 * Largest product of (domain size + 1) over all book inputs for which the exact strategy is used.
 * The choice depends on the book only, not on which facts a request supplies.
 */
export const EXACT_STATE_LIMIT = 4096;
const EAGER_LIMIT = 20_000;
/** Largest book (complete assignments) that can be exported as a browser snapshot. */
export const SNAPSHOT_CELL_LIMIT = 4096;
const MEMO_LIMIT = 1024;

const collator = new Intl.Collator('en');
const cmp = (a, b) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);

function unwrapBook(input) {
  if (typeof input === 'string') return readBookText(input, 'book').book;
  if (!isObj(input)) throw new WorkspaceError('not-a-book', 'A book must be an object (or JSON text).');
  if (has(input, 'sha256')) {
    if (!isObj(input.book)) throw new WorkspaceError('not-a-book', 'A checked book needs a `book` object.');
    if (typeof input.sha256 !== 'string' || input.sha256.toLowerCase() !== bookSha256(input.book)) {
      throw new WorkspaceError('checksum-mismatch', 'The book does not match its sha256.');
    }
    return input.book;
  }
  return isObj(input.book) ? input.book : input;
}

function positive(name, v, dflt) {
  if (v === undefined) return dflt;
  if (!Number.isSafeInteger(v) || v < 1) throw new WorkspaceError('bad-option', `${name} must be a positive integer.`, { option: name });
  return v;
}

/**
 * Compile a book once.
 * @param {object|string} bookInput raw book, {book}, checked {sha256, book}, or JSON text
 * @param {{limit?:number, exactLimit?:number, eagerLimit?:number}} [options]
 *   limit: most completions one request may enumerate (default engine DEFAULT_LIMIT)
 *   exactLimit: largest product of (domain size + 1) over all inputs for the exact strategy (default 4096)
 *   eagerLimit: evaluate every complete state during prepare when the book has at most this many (default 20000)
 */
export function preparePublicConsult(bookInput, options = {}) {
  const limit = positive('limit', options.limit, DEFAULT_LIMIT);
  const exactLimit = positive('exactLimit', options.exactLimit, EXACT_STATE_LIMIT);
  const eagerLimit = positive('eagerLimit', options.eagerLimit, EAGER_LIMIT);
  let book;
  try { book = structuredClone(unwrapBook(bookInput)); } catch (e) {
    if (e instanceof WorkspaceError) throw e;
    throw new WorkspaceError('not-a-book', `The book cannot be copied: ${e.message}`);
  }
  const { errors, compiled: c } = prepareBook(book); // one check and one compile of the copy; the compiled book copies what it needs
  if (errors.length) throw new WorkspaceError('invalid-book', `${errors.length} validation error(s). First: ${errors[0].message}`, { diagnostics: errors });
  deepFreeze(book);
  const names = c.inputNames;
  const doms = names.map((n) => [...c.domains.get(n)]);
  const sizes = doms.map((d) => d.length);
  const strides = new Array(names.length);
  let total = 1;
  for (let i = names.length - 1; i >= 0; i--) { strides[i] = total; total *= sizes[i]; }
  if (!Number.isSafeInteger(total)) throw new WorkspaceError('book-too-large', 'The number of complete assignments exceeds 2^53.');
  const alpha = names.map((_, i) => i).sort((a, b) => cmp(names[a], names[b]));
  const ruleIndex = new Map(book.rules.map((r, i) => [r.id, i]));
  const ruleSource = book.rules.map((r) => r.source);
  const ruleId = book.rules.map((r) => r.id);

  const stats = { evaluations: 0, requests: 0, memoHits: 0 };
  const evs = [];
  const evIntern = new Map();
  const outcomeIntern = new Map();
  const winnersIntern = new Map();
  const intern = (m, k) => { let v = m.get(k); if (v === undefined) { v = m.size; m.set(k, v); } return v; };
  const table = total <= limit ? new Int32Array(total).fill(-1) : null;
  const sparse = table ? null : new Map();

  function evaluate(index) {
    stats.evaluations++;
    const facts = {};
    for (let i = 0; i < names.length; i++) facts[names[i]] = doms[i][Math.floor(index / strides[i]) % sizes[i]];
    const res = decide(c, facts);
    const rows = [...res.trace]
      .sort((a, b) => cmp(a.id, b.id))
      .map((t) => ({
        id: t.id,
        source: ruleSource[ruleIndex.get(t.id)],
        matched: { ...t.matchedFacts },
        effect: 'decide' in t.effect ? { decide: t.effect.decide } : { set: { ...t.effect.set } },
        overriddenBy: [...t.overriddenBy].sort(cmp),
      }));
    const winners = [...res.deciding].sort(cmp);
    // Interned once per distinct evidence while compiling, never per request.
    const sig = JSON.stringify([res.kind, res.outcome, winners, rows.map((r) => [r.id, r.overriddenBy])]);
    let id = evIntern.get(sig);
    if (id === undefined) {
      id = evs.length;
      evIntern.set(sig, id);
      evs.push(deepFreeze({
        kind: res.kind,
        outcome: res.outcome,
        outcomeCode: intern(outcomeIntern, JSON.stringify([res.kind, res.outcome])),
        winnersCode: intern(winnersIntern, JSON.stringify([res.kind, res.outcome, winners])),
        winners,
        rows,
        matchIdx: rows.map((r) => ruleIndex.get(r.id)),
        winIdx: winners.map((w) => ruleIndex.get(w)),
      }));
    }
    return id;
  }
  function evAt(index) {
    if (table) { const v = table[index]; return v >= 0 ? v : (table[index] = evaluate(index)); }
    let v = sparse.get(index);
    if (v === undefined) { if (sparse.size >= 200_000) sparse.clear(); v = evaluate(index); sparse.set(index, v); }
    return v;
  }
  if (table && total <= eagerLimit) for (let i = 0; i < total; i++) table[i] = evaluate(i);

  const code = (level, evId) => (level === 0 ? evs[evId].outcomeCode : level === 1 ? evs[evId].winnersCode : evId);
  const choiceMemo = new Map();
  let bookStates = 1;
  for (const s of sizes) { bookStates *= s + 1; if (bookStates > exactLimit) break; }
  const exact = bookStates <= exactLimit;

  /** Exact strategy: minimize the expected number of further questions over uniformly likely completions. */
  function exactChoice(level, fixed, free, base) {
    const R = free.map((i) => sizes[i] + 1);
    const S = new Array(free.length);
    let L = 1;
    for (let j = 0; j < free.length; j++) { S[j] = L; L *= R[j]; }
    const unan = new Int32Array(L).fill(-2);
    const cost = new Float64Array(L).fill(-1);
    const best = new Int16Array(L).fill(-1);
    const digit = (s, j) => Math.floor(s / S[j]) % R[j];
    const order = free.map((_, j) => j).sort((a, b) => cmp(names[free[a]], names[free[b]]));
    const unanOf = (s) => {
      if (unan[s] !== -2) return unan[s];
      let j = 0;
      while (j < free.length && digit(s, j) !== 0) j++;
      let out;
      if (j === free.length) {
        let idx = base;
        for (let k = 0; k < free.length; k++) idx += (digit(s, k) - 1) * strides[free[k]];
        out = code(level, evAt(idx));
      } else {
        out = unanOf(s + S[j]);
        for (let v = 1; v < sizes[free[j]] && out !== -1; v++) if (unanOf(s + (v + 1) * S[j]) !== out) out = -1;
      }
      return (unan[s] = out);
    };
    const costOf = (s) => {
      if (cost[s] >= 0) return cost[s];
      if (unanOf(s) !== -1) return (cost[s] = 0);
      let n = 1;
      for (let j = 0; j < free.length; j++) if (digit(s, j) === 0) n *= sizes[free[j]];
      let bestCost = Infinity;
      for (const j of order) {
        if (digit(s, j) !== 0) continue;
        let sum = n; // every one of the n completions pays for this question
        for (let v = 0; v < sizes[free[j]]; v++) sum += costOf(s + (v + 1) * S[j]);
        if (sum < bestCost) { bestCost = sum; best[s] = j; }
      }
      return (cost[s] = bestCost);
    };
    costOf(0);
    return names[free[best[0]]];
  }

  /** Greedy strategy: the question whose answers leave the smallest weighted within-branch Gini impurity. */
  function greedyChoice(level, free, base, completions) {
    const hist = free.map((i) => Array.from({ length: sizes[i] }, () => new Map()));
    const digits = free.map(() => 0);
    for (let n = 0; n < completions; n++) {
      let idx = base;
      for (let j = 0; j < free.length; j++) idx += digits[j] * strides[free[j]];
      const k = code(level, evAt(idx));
      for (let j = 0; j < free.length; j++) { const m = hist[j][digits[j]]; m.set(k, (m.get(k) ?? 0) + 1); }
      for (let j = free.length - 1; j >= 0; j--) { if (++digits[j] < sizes[free[j]]) break; digits[j] = 0; }
    }
    let bestJ = -1;
    let bestA = 0n;
    let bestNv = 1n;
    const order = free.map((_, j) => j).sort((a, b) => cmp(names[free[a]], names[free[b]]));
    for (const j of order) {
      const nv = completions / sizes[free[j]];
      let a = 0;
      for (const m of hist[j]) { let sq = 0; for (const x of m.values()) sq += x * x; a += nv * nv - sq; }
      const A = BigInt(a);
      const Nv = BigInt(nv);
      // impurity = A / (N * Nv); N is common, so compare A / Nv.
      if (bestJ < 0 || A * bestNv < bestA * Nv) { bestJ = j; bestA = A; bestNv = Nv; }
    }
    return names[free[bestJ]];
  }

  const row = (r) => ({ id: r.id, source: r.source, matched: { ...r.matched }, effect: 'decide' in r.effect ? { decide: r.effect.decide } : { set: { ...r.effect.set } }, overriddenBy: [...r.overriddenBy] });

  function consult(partialFacts = {}, detail = 'outcome') {
    const level = DETAILS.indexOf(detail);
    if (level < 0) throw new WorkspaceError('bad-detail', `detail must be one of ${DETAILS.join(', ')}.`, { allowed: [...DETAILS] });
    const facts = partialFacts === undefined || partialFacts === null ? {} : partialFacts;
    if (!isObj(facts) || (Object.getPrototypeOf(facts) !== Object.prototype && Object.getPrototypeOf(facts) !== null)) {
      throw new WorkspaceError('bad-facts', 'Facts must be a plain object of field: value.');
    }
    requireFacts(c, facts, { partial: true });
    stats.requests++;
    const fixed = names.map((n) => {
      const v = has(facts, n) ? facts[n] : undefined;
      return v === undefined || v === null ? -1 : doms[names.indexOf(n)].indexOf(v);
    });
    const free = [];
    let base = 0;
    let completions = 1;
    for (let i = 0; i < names.length; i++) {
      if (fixed[i] < 0) { free.push(i); completions *= sizes[i]; } else base += fixed[i] * strides[i];
    }
    if (completions > limit) throw new WorkspaceError('bound-exceeded', `${completions} completions exceed the limit of ${limit}. Supply more facts.`, { count: completions, limit });

    const counts = new Map();
    const outcomeOrder = [];
    const outcomeCount = new Map();
    const levels = new Set();
    const winnersSeen = new Set();
    const digits = free.map(() => 0);
    for (let n = 0; n < completions; n++) {
      let idx = base;
      for (let j = 0; j < free.length; j++) idx += digits[j] * strides[free[j]];
      const id = evAt(idx);
      counts.set(id, (counts.get(id) ?? 0) + 1);
      const e = evs[id];
      if (!outcomeCount.has(e.outcomeCode)) { outcomeOrder.push(id); outcomeCount.set(e.outcomeCode, 0); }
      outcomeCount.set(e.outcomeCode, outcomeCount.get(e.outcomeCode) + 1);
      levels.add(code(level, id));
      winnersSeen.add(e.winnersCode);
      for (let j = free.length - 1; j >= 0; j--) { if (++digits[j] < sizes[free[j]]) break; digits[j] = 0; }
    }

    const outcomes = outcomeOrder.map((id) => ({ kind: evs[id].kind, outcome: evs[id].outcome, cases: outcomeCount.get(evs[id].outcomeCode) }));
    const matched = new Map();
    const winning = new Map();
    for (const [id, n] of counts) {
      const e = evs[id];
      for (const i of e.matchIdx) matched.set(i, (matched.get(i) ?? 0) + n);
      for (const i of e.winIdx) winning.set(i, (winning.get(i) ?? 0) + n);
    }
    const citations = [...matched].map(([i, m]) => ({ id: ruleId[i], source: ruleSource[i], matched: m, winning: winning.get(i) ?? 0 }))
      .sort((a, b) => b.winning - a.winning || b.matched - a.matched || cmp(a.id, b.id));

    const only = counts.size === 1 ? evs[counts.keys().next().value] : null;
    const sameWinners = winnersSeen.size === 1 ? evs[outcomeOrder[0]] : null;
    const winningRules = sameWinners ? [...sameWinners.winners] : null;
    const trace = only ? only.rows.map(row) : null;

    let next = null;
    if (levels.size > 1) {
      const memoKey = `${level}|${fixed.join(',')}`;
      let key = choiceMemo.get(memoKey);
      if (key === undefined) {
        key = exact ? exactChoice(level, fixed, free, base) : greedyChoice(level, free, base, completions);
        if (choiceMemo.size >= MEMO_LIMIT) choiceMemo.clear();
        choiceMemo.set(memoKey, key);
      } else stats.memoHits++;
      next = { key, values: [...doms[names.indexOf(key)]] };
    }
    return {
      book: book.name,
      detail,
      compatible: completions,
      total,
      complete: next === null,
      next,
      outcomes,
      winningRules,
      trace,
      citations,
      strategy: exact ? STRATEGY_EXACT : STRATEGY_GREEDY,
    };
  }

  /**
   * The finite outcomes of the whole book as plain data, so a browser can run the same consult without a server:
   * every complete assignment's evidence id (`cells`, last input varying fastest), the distinct evidence records
   * and the rule list. Null when the book has more than `maxCells` assignments (or more than `limit`): such a book
   * is only consulted through the live server. Evaluates every assignment once (cached afterwards).
   */
  function snapshot(maxCells = SNAPSHOT_CELL_LIMIT) {
    if (total > maxCells || total > limit) return null;
    for (let i = 0; i < total; i++) evAt(i);
    return {
      name: book.name,
      names: [...names],
      domains: doms.map((d) => [...d]),
      exact,
      rules: book.rules.map((r) => ({ id: r.id, source: r.source })),
      evidence: evs.map((e) => ({
        kind: e.kind,
        outcome: e.outcome,
        outcomeCode: e.outcomeCode,
        winnersCode: e.winnersCode,
        winners: [...e.winIdx],
        rows: e.rows.map((r, j) => ({ rule: e.matchIdx[j], matched: { ...r.matched }, effect: 'decide' in r.effect ? { decide: r.effect.decide } : { set: { ...r.effect.set } }, overriddenBy: [...r.overriddenBy] })),
      })),
      cells: Array.from(table),
    };
  }

  return Object.freeze({
    name: book.name,
    total,
    inputs: deepFreeze(Object.fromEntries(names.map((n, i) => [n, [...doms[i]]]))),
    consult,
    snapshot,
    /** Counters for tests and diagnostics: evaluations, requests, memoHits, distinct evidence. */
    stats: () => ({ ...stats, evidence: evs.length, outcomes: outcomeIntern.size, winnerSets: winnersIntern.size }),
  });
}

// ---- CLI adapter ------------------------------------------------------------

export const HELP = `Usage: public-consult <book.json | catalog-id> [options]

Consult a rule book with partial facts.

  --fact key=value     a known input (repeatable). Text matches a string value first, then true/false.
  --facts '<json>'     known inputs as a JSON object (exact types, e.g. {"vip":false})
  --detail <level>     outcome (default), winners or trace
  --catalog <dir>      catalog directory holding rulebooks/<id>.json (default: ../catalog next to this file)
  --limit <n>          most completions to enumerate
  --json               print the public JSON result
  --help               this text

Exit codes: 0 ok, 2 usage or validation error.`;

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const DEFAULT_CATALOG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'catalog');

function parseArgs(argv) {
  const o = { positional: [], fact: [], facts: null, detail: 'outcome', json: false, help: false, catalog: null, limit: undefined };
  const need = (i, flag) => { if (i + 1 >= argv.length) throw new WorkspaceError('usage', `${flag} needs a value.`); return argv[i + 1]; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') o.json = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--fact') { const v = need(i++, a); const eq = v.indexOf('='); if (eq < 1) throw new WorkspaceError('usage', `--fact needs key=value, got "${v}".`); o.fact.push([v.slice(0, eq), v.slice(eq + 1)]); }
    else if (a === '--facts') o.facts = need(i++, a);
    else if (a === '--detail') o.detail = need(i++, a);
    else if (a === '--catalog') o.catalog = need(i++, a);
    else if (a === '--limit') { const n = Number(need(i++, a)); if (!Number.isSafeInteger(n) || n < 1) throw new WorkspaceError('usage', '--limit needs a positive integer.'); o.limit = n; }
    else if (a.startsWith('--')) throw new WorkspaceError('usage', `Unknown option ${a}.`);
    else o.positional.push(a);
  }
  return o;
}

function loadBookArg(arg, cwd, catalogDir) {
  let file = path.resolve(cwd, arg);
  if (!(existsSync(file) && lstatSync(file).isFile())) {
    if (!SAFE_ID.test(arg)) throw new WorkspaceError('book-not-found', `No book file or catalog id "${arg}".`);
    file = path.join(catalogDir, 'rulebooks', `${arg}.json`);
    if (!existsSync(file)) throw new WorkspaceError('book-not-found', `No book file or catalog id "${arg}" (looked in ${path.join(catalogDir, 'rulebooks')}).`);
  }
  const st = lstatSync(file);
  if (!st.isFile()) throw new WorkspaceError('not-a-file', `${file} is not a regular file.`);
  if (st.size > MAX_FILE_BYTES) throw new WorkspaceError('file-too-large', `${file} is ${st.size} bytes; the limit is ${MAX_FILE_BYTES}.`);
  return readFileSync(file, 'utf8');
}

export function renderText(r) {
  const lines = [`${r.book} (${r.detail}): ${r.compatible} of ${r.total} completions`];
  for (const o of r.outcomes) lines.push(`  ${o.kind}${o.outcome === null ? '' : ` ${o.outcome}`}: ${o.cases}`);
  lines.push(r.next ? `Next question: ${r.next.key} (${r.next.values.map((v) => JSON.stringify(v)).join(', ')}) [${r.strategy}]` : 'No further question needed.');
  if (r.winningRules) lines.push(`Winning rules: ${r.winningRules.join(', ') || 'none'}`);
  if (r.trace) for (const t of r.trace) lines.push(`  trace ${t.id}${t.overriddenBy.length ? ` (overridden by ${t.overriddenBy.join(', ')})` : ''}: ${t.source}`);
  for (const c of r.citations) lines.push(`  cite ${c.id} matched=${c.matched} winning=${c.winning}: ${c.source}`);
  return `${lines.join('\n')}\n`;
}

/**
 * Run the CLI. Returns the exit code; writes to io.stdout / io.stderr (default process streams).
 * @param {string[]} argv arguments after the script name
 * @param {{stdout?:{write:Function}, stderr?:{write:Function}, cwd?:string, catalogDir?:string}} [io]
 */
export function main(argv, io = {}) {
  const out = io.stdout ?? process.stdout;
  const err = io.stderr ?? process.stderr;
  const cwd = io.cwd ?? process.cwd();
  let json = argv.includes('--json');
  try {
    const o = parseArgs(argv);
    json = o.json;
    if (o.help) { out.write(`${HELP}\n`); return 0; }
    if (o.positional.length !== 1) throw new WorkspaceError('usage', 'Give exactly one book file or catalog id.');
    const catalogDir = path.resolve(cwd, o.catalog ?? io.catalogDir ?? DEFAULT_CATALOG_DIR);
    const pc = preparePublicConsult(loadBookArg(o.positional[0], cwd, catalogDir), { limit: o.limit });
    let facts = {};
    if (o.facts !== null) {
      let parsed;
      try { parsed = JSON.parse(o.facts); } catch (e) { throw new WorkspaceError('usage', `--facts is not valid JSON: ${e.message}`); }
      if (!isObj(parsed)) throw new WorkspaceError('usage', '--facts must be a JSON object.');
      facts = parsed;
    }
    const entries = [];
    const seen = new Set(Object.keys(facts));
    for (const [k, text] of o.fact) {
      if (seen.has(k)) throw new WorkspaceError('usage', `Fact "${k}" is given more than once.`);
      seen.add(k);
      const dom = pc.inputs[k];
      let v = text;
      if (dom && !dom.includes(text) && (text === 'true' || text === 'false') && dom.includes(text === 'true')) v = text === 'true';
      entries.push([k, v]);
    }
    facts = Object.fromEntries([...Object.entries(facts), ...entries]);
    const result = pc.consult(facts, o.detail);
    out.write(json ? `${JSON.stringify(result, null, 2)}\n` : renderText(result));
    return 0;
  } catch (e) {
    if (!(e instanceof WorkspaceError)) throw e;
    err.write(json ? `${JSON.stringify(toErrorJson(e), null, 2)}\n` : `Error [${e.code}]: ${e.message}\n`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
