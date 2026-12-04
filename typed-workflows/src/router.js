// Importable command router. Browser-compatible: all file access goes through the `io` object you pass in.
//
//   const out = await runCommand(['consult', '--policy', 'library:shipping-quote', '--set', 'zone=domestic'], io);   // argv form
//   const out = await runCommand({ command: 'case-seal', policy, facts, id: 'c1', expected: { fee: '5.00 USD' } }, io); // object form
//
// io (all optional): { readText(path) -> Promise<string>, writeText(path, text) -> Promise<void>,
//                      exists(path) -> Promise<boolean>, runtimeSource() -> Promise<string>, now() -> string }
// Argv form reads file options through io.readText. Object form never touches files: pass parsed values.
// Result: { ok, command, exitCode, result?, error?, wrote? }.  Exit codes: 0 done, 2 bad input, 3 a verification failed.
// A "reversed" promise in a review is a finding, not a failure: exit 0.
import { tfail, isObj, isCoded, errorJson, parseJsonText } from './util.js';
import { libraryPolicy, listLibrary } from './library.js';
import { prepareTypedLocal } from './compile.js';
import { probeTyped, consultTyped, whatIfTyped } from './consult.js';
import { compareTraces } from './compare.js';
import { sealCase, verifyCase, replayCase, reviewTyped, sealReview, replayReview, toPortable, toCompact, CASE_FORMAT, REVIEW_FORMAT } from './evidence.js';
import { authorPolicy, amendPolicy, FORM_TEMPLATES, CSV_TEMPLATE } from './authoring.js';
import { createTypedArtifact } from './artifact.js';

const J = 'json', T = 'text', L = 'list', B = 'bool', S = 'string';
const COMMON = { out: S, force: B };
export const COMMANDS = Object.freeze({
  consult: { summary: 'Ask for the next fact needed and show every output that is already settled.', opts: { policy: J, facts: J, set: L, outputs: S, limit: S } },
  probe: { summary: 'Show what each output is with partial facts, and what it depends on.', opts: { policy: J, facts: J, set: L, outputs: S, limit: S } },
  whatif: { summary: 'Find the smallest input changes that change one output.', opts: { policy: J, facts: J, set: L, output: S, target: S, 'max-inputs': S, limit: S, candidates: J } },
  compare: { summary: 'Compare two policy revisions on given cases, including source-trace changes.', opts: { policy: J, later: J, cases: L, facts: J, outputs: S, limit: S } },
  'case-seal': { summary: 'Seal a case: bind the policy, facts, outputs and deciding sources.', opts: { ...COMMON, policy: J, facts: J, set: L, id: S, outputs: S, expect: L, expected: J, 'approved-by': S, title: S, note: S, compact: B, limit: S } },
  'case-replay': { summary: 'Verify a sealed case and replay it, optionally against a later policy.', opts: { case: J, policy: J, limit: S } },
  'case-export': { summary: 'Export a sealed case as portable JSON, compact JSON or standalone offline HTML.', opts: { ...COMMON, case: J, format: S } },
  review: { summary: 'Replay sealed cases against a later policy.', opts: { case: L, policy: J, limit: S } },
  'review-seal': { summary: 'Seal a review of cases against a later policy.', opts: { ...COMMON, case: L, policy: J, title: S, reviewer: S, 'approved-by': L, compact: B, limit: S } },
  'review-replay': { summary: 'Verify a sealed review from its own contents.', opts: { review: J, policy: J } },
  'review-export': { summary: 'Export a sealed review as JSON or standalone offline HTML.', opts: { ...COMMON, review: J, format: S } },
  template: { summary: 'Print a starter form, a rates CSV, or a built-in library policy. Use --list to see them.', opts: { ...COMMON, list: B }, positional: 'kind' },
  author: { summary: 'Turn a form (and optional rates CSV) into a typed policy, or amend a policy.', opts: { ...COMMON, form: J, csv: T, policy: J, changes: J } },
  init: { summary: 'Write a starter workspace (policy, facts, README) into a folder without overwriting.', opts: { ...COMMON, library: S }, positional: 'dir' },
});

const exitFor = (code) => (code === 'VERIFICATION_FAILED' ? 3 : 2);

function parseArgv(argv) {
  const [command, ...rest] = argv;
  const spec = COMMANDS[command];
  if (!spec) tfail('USAGE', `unknown command ${JSON.stringify(command)}; commands: ${Object.keys(COMMANDS).join(', ')}`);
  const raw = {};
  const positional = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('--')) { positional.push(a); continue; }
    let [k, v] = a.slice(2).split(/=(.*)/s, 2);
    const kind = spec.opts[k];
    if (!kind) tfail('USAGE', `${command}: unknown option --${k}; options: ${Object.keys(spec.opts).map((x) => `--${x}`).join(' ')}`);
    if (kind === B) { raw[k] = v === undefined ? true : v !== 'false'; continue; }
    if (v === undefined) { v = rest[++i]; if (v === undefined || v.startsWith('--')) tfail('USAGE', `${command}: --${k} needs a value`); }
    if (kind === L) (raw[k] = raw[k] || []).push(v); else raw[k] = v;
  }
  if (positional.length > (spec.positional ? 1 : 0)) tfail('USAGE', `${command}: unexpected argument ${JSON.stringify(positional[spec.positional ? 1 : 0])}`);
  if (spec.positional && positional[0] !== undefined) raw[spec.positional] = positional[0];
  return { command, raw, spec, fromFiles: true };
}

function fromObject(req) {
  const { command, ...raw } = req;
  const spec = COMMANDS[command];
  if (!spec) tfail('USAGE', `unknown command ${JSON.stringify(command)}; commands: ${Object.keys(COMMANDS).join(', ')}`);
  const keyOf = (k) => k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    const key = keyOf(k);
    if (!(key in spec.opts) && key !== spec.positional) tfail('USAGE', `${command}: unknown option ${k}`);
    out[key] = v;
  }
  return { command, raw: out, spec, fromFiles: false };
}

async function readJson(io, path) {
  if (!io.readText) tfail('NO_FILE_ACCESS', 'this environment cannot read files; pass parsed values instead');
  let t;
  try { t = await io.readText(path); } catch (e) { tfail('FILE_UNREADABLE', `cannot read ${path}: ${e && e.message}`); }
  return parseJsonText(t, path);
}
async function readTextFile(io, path) {
  if (!io.readText) tfail('NO_FILE_ACCESS', 'this environment cannot read files; pass parsed values instead');
  try { return await io.readText(path); } catch (e) { return tfail('FILE_UNREADABLE', `cannot read ${path}: ${e && e.message}`); }
}

async function resolveOptions(p, io) {
  const o = {};
  for (const [k, v] of Object.entries(p.raw)) {
    const kind = p.spec.opts[k];
    if (!p.fromFiles) { o[k] = v; continue; }
    if (kind === J) o[k] = typeof v === 'string' && v.startsWith('library:') ? v : await readJson(io, v);
    else if (kind === T) o[k] = await readTextFile(io, v);
    else if (kind === L && ['case', 'cases'].includes(k)) o[k] = await Promise.all(v.map((x) => readJson(io, x)));
    else o[k] = v;
  }
  return o;
}

const asPolicy = (v, what = 'a policy') => {
  if (typeof v === 'string' && v.startsWith('library:')) return libraryPolicy(v.slice(8)) || tfail('LIBRARY_UNKNOWN', `no built-in policy ${v.slice(8)}; built-ins: ${listLibrary().map((l) => l.id).join(', ')}`);
  return isObj(v) ? v : tfail('MISSING_OPTION', `${what} is required (--policy <file|library:id>)`);
};
const parseScalar = (s) => { try { return JSON.parse(s); } catch { return s; } };
function factsOf(o) {
  const f = { ...(isObj(o.facts) ? o.facts : {}) };
  for (const kv of o.set || []) {
    const m = /^([A-Za-z]\w*)=(.*)$/s.exec(kv);
    if (!m) tfail('USAGE', `--set expects name=value, got ${JSON.stringify(kv)}`);
    f[m[1]] = parseScalar(m[2]);
  }
  return f;
}
const names = (v) => (v === undefined ? undefined : Array.isArray(v) ? v : String(v).split(',').map((s) => s.trim()).filter(Boolean));
const num = (v) => (v === undefined ? undefined : Number(v));
const flat = (arr) => (arr || []).flatMap((x) => (Array.isArray(x) ? x : [x]));
function expectedOf(o) {
  const e = isObj(o.expected) ? { ...o.expected } : {};
  for (const kv of o.expect || []) {
    const m = /^([A-Za-z][\w-]*)=(.+)$/s.exec(kv);
    if (!m) tfail('USAGE', `--expect expects output=value, got ${JSON.stringify(kv)}`);
    e[m[1]] = m[2];
  }
  return Object.keys(e).length ? e : undefined;
}
function caseDocs(o, key = 'case') {
  const docs = flat(o[key]);
  if (!docs.length) tfail('MISSING_OPTION', `at least one sealed case is required (--${key} <file>)`);
  return docs;
}
const one = (o, k) => (o[k] === undefined ? tfail('MISSING_OPTION', `--${k} is required`) : o[k]);

async function emit(io, o, name, text, wrote) {
  if (!o.out) return false;
  if (!io.writeText) tfail('NO_FILE_ACCESS', 'this environment cannot write files');
  if (!o.force && io.exists && await io.exists(o.out)) tfail('FILE_EXISTS', `${o.out} already exists; nothing was overwritten (use --force to replace it)`);
  await io.writeText(o.out, text);
  wrote.push(o.out);
  return true;
}
const pretty = (x) => `${JSON.stringify(x, null, 2)}\n`;

const HANDLERS = {
  consult: (o) => consultTyped(prepareTypedLocal(asPolicy(o.policy)), factsOf(o), { outputs: names(o.outputs), limit: num(o.limit) }),
  probe: (o) => probeTyped(prepareTypedLocal(asPolicy(o.policy)), factsOf(o), { outputs: names(o.outputs), limit: num(o.limit) }),
  whatif: (o) => {
    const c = prepareTypedLocal(asPolicy(o.policy));
    const target = o.target === undefined ? undefined : String(o.target);
    return whatIfTyped(c, factsOf(o), { output: o.output, target, maxInputs: o['max-inputs'] === undefined ? 1 : num(o['max-inputs']), limit: num(o.limit), candidates: o.candidates });
  },
  compare: (o) => {
    let cases = flat(o.cases);
    if (cases.length === 1 && isObj(cases[0]) && Array.isArray(cases[0].cases)) cases = cases[0].cases;
    if (!cases.length) { const f = factsOf(o); if (Object.keys(f).length) cases = [{ id: 'facts', facts: f }]; }
    return compareTraces(asPolicy(o.policy, 'the earlier policy'), asPolicy(o.later, 'the later policy (--later)'), cases, { outputs: names(o.outputs), limit: num(o.limit) });
  },
  review: (o) => reviewTyped(caseDocs(o), asPolicy(o.policy, 'the later policy'), { limit: num(o.limit) }),
  'review-replay': (o) => replayReview(one(o, 'review'), { policy: o.policy === undefined ? undefined : asPolicy(o.policy) }),
  'case-replay': (o) => {
    const doc = one(o, 'case');
    if (!isObj(doc) || doc.format !== CASE_FORMAT) tfail('BAD_CASE', `not a ${CASE_FORMAT} document`);
    const later = o.policy === undefined ? undefined : asPolicy(o.policy);
    const verification = verifyCase(doc);
    return { verification, replay: replayCase(doc, later, { limit: num(o.limit) }), replayedAgainst: later === undefined ? 'the policy sealed in the case' : 'the policy you supplied' };
  },
  template: (o) => {
    if (o.list || !o.kind) return { forms: Object.keys(FORM_TEMPLATES), csv: 'csv', library: listLibrary(), usage: 'template <kind> prints one; author --form <file> builds a policy' };
    if (o.kind === 'csv') return { csv: CSV_TEMPLATE, text: true };
    if (o.kind.startsWith('library:')) return asPolicy(o.kind);
    return FORM_TEMPLATES[o.kind] ? JSON.parse(JSON.stringify(FORM_TEMPLATES[o.kind])) : tfail('UNKNOWN_TEMPLATE', `no template ${JSON.stringify(o.kind)}; try one of ${Object.keys(FORM_TEMPLATES).join(', ')}, csv, library:<id>`);
  },
  author: (o) => {
    if (o.changes !== undefined) return amendPolicy(asPolicy(o.policy, 'the policy to amend (--policy)'), o.changes);
    return authorPolicy(one(o, 'form'), { csv: o.csv });
  },
};

async function runAsync(p, io, wrote) {
  const { command } = p;
  const o = await resolveOptions(p, io);
  const h = HANDLERS[command];
  if (h) {
    const result = h(o);
    if (command === 'author' && o.out) {
      await emit(io, o, command, pretty(result.policy), wrote);
      return { result: { written: o.out, fingerprint: result.fingerprint, notes: result.notes, warnings: result.warnings } };
    }
    if (command === 'template' && o.out) {
      await emit(io, o, command, result.text ? result.csv : pretty(result), wrote);
      return { result: { written: o.out } };
    }
    if (command === 'case-replay' && !result.verification.ok) return { result, failure: 'VERIFICATION_FAILED', message: 'the sealed case failed verification; see result.verification.checks' };
    if (command === 'review-replay' && !result.ok) return { result, failure: 'VERIFICATION_FAILED', message: 'the sealed review failed verification; see result.checks' };
    return { result };
  }
  const now = io.now ? io.now() : undefined;
  if (command === 'case-seal') {
    const doc = sealCase(asPolicy(o.policy), { id: one(o, 'id'), facts: factsOf(o), outputs: names(o.outputs), expected: expectedOf(o), approvedBy: o['approved-by'], title: o.title, note: o.note, now, compact: o.compact, limit: num(o.limit) });
    if (await emit(io, o, command, pretty(doc), wrote)) return { result: { id: doc.id, coverage: doc.coverage, hash: doc.hash, embedding: doc.policyRef ? 'library-reference' : 'full', written: o.out } };
    return { result: doc };
  }
  if (command === 'review-seal') {
    const approvals = (o['approved-by'] || []).map((by) => ({ by }));
    const doc = sealReview(caseDocs(o), asPolicy(o.policy, 'the later policy'), { title: o.title, reviewer: o.reviewer, approvals: approvals.length ? approvals : undefined, now, compact: o.compact, limit: num(o.limit) });
    if (await emit(io, o, command, pretty(doc), wrote)) return { result: { summary: doc.results.summary, hash: doc.hash, written: o.out } };
    return { result: doc };
  }
  if (command === 'case-export' || command === 'review-export') {
    const doc = one(o, command === 'case-export' ? 'case' : 'review');
    const want = command === 'case-export' ? CASE_FORMAT : REVIEW_FORMAT;
    if (!isObj(doc) || doc.format !== want) tfail('BAD_DOCUMENT', `not a ${want} document`);
    const fmt = o.format || 'json';
    let text;
    if (fmt === 'json') text = pretty(toPortable(doc));
    else if (fmt === 'compact') text = pretty(toCompact(doc));
    else if (fmt === 'html') {
      if (!io.runtimeSource) tfail('NO_RUNTIME', 'this environment cannot supply the engine source needed for standalone HTML');
      text = createTypedArtifact({ document: doc, runtimeSource: await io.runtimeSource() });
    } else tfail('USAGE', `--format must be json, compact or html (got ${JSON.stringify(fmt)})`);
    if (await emit(io, o, command, text, wrote)) return { result: { format: fmt, bytes: text.length, written: o.out } };
    return { result: { format: fmt, content: text } };
  }
  if (command === 'init') {
    if (!io.writeText || !io.exists) tfail('NO_FILE_ACCESS', 'init needs writeText and exists');
    const dir = String(o.dir || '.').replace(/[\\/]+$/, '');
    const policy = o.library ? asPolicy(`library:${o.library}`) : authorPolicy(FORM_TEMPLATES.variants).policy;
    const c = prepareTypedLocal(policy);
    const sample = {};
    for (const d of c.describeFacts()) sample[d.name] = d.type === 'money' ? `10.00 ${d.cur}` : d.type === 'date' ? '2025-03-01' : d.type === 'enum' ? d.values[0] : d.type === 'bool' ? false : (Array.isArray(d.domain) ? d.domain[0] : 1);
    const files = {
      'policy.typed.json': pretty(policy),
      'facts.json': pretty(sample),
      'README.txt': `Typed workflow starter\n\n  policy.typed.json  the loom-typed-1 policy (edit the form and re-author, or amend)\n  facts.json         example facts\n\nTry:\n  typed-workflows consult --policy policy.typed.json --facts facts.json\n  typed-workflows case-seal --policy policy.typed.json --facts facts.json --id first --expect <output>=<value> --out first.case.json\n`,
    };
    const clash = [];
    for (const f of Object.keys(files)) if (await io.exists(`${dir}/${f}`)) clash.push(f);
    if (clash.length) tfail('FILE_EXISTS', `${dir} already has ${clash.join(', ')}; nothing was written`);
    for (const [f, t] of Object.entries(files)) { await io.writeText(`${dir}/${f}`, t); wrote.push(`${dir}/${f}`); }
    return { result: { dir, files: Object.keys(files), outputs: c.outputIds } };
  }
  return tfail('USAGE', `command ${command} has no handler`);
}

export async function runCommand(request, io = {}) {
  let command = Array.isArray(request) ? request[0] : request && request.command;
  const wrote = [];
  try {
    if (Array.isArray(request) ? !request.length : !isObj(request)) tfail('USAGE', `give a command: ${Object.keys(COMMANDS).join(', ')}`);
    const p = Array.isArray(request) ? parseArgv(request) : fromObject(request);
    command = p.command;
    const r = await runAsync(p, io, wrote);
    if (r.failure) return { ok: false, command, exitCode: 3, result: r.result, error: { code: r.failure, message: r.message }, ...(wrote.length ? { wrote } : {}) };
    return { ok: true, command, exitCode: 0, result: r.result, ...(wrote.length ? { wrote } : {}) };
  } catch (e) {
    if (!isCoded(e)) throw e;
    return { ok: false, command, exitCode: exitFor(e.code), error: errorJson(e), ...(wrote.length ? { wrote } : {}) };
  }
}

