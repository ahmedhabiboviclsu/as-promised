// Rates in the Author section. A historic rates CSV (type,name,category,from,through,current,proposed,date,expected,currency,
// categoryField,dateField,source), a workspace JSON or a review receipt is read here by the public CSV compiler
// (typed/public-author.mjs, the code `typed-init` runs). The result shows the current and proposed fee of each rate row with
// its CSV line and source, each named case with its expected fee, the row and clause that decide it, and the verdict. The
// downloads are the workspace, the sealed receipt, the standalone calculator and the rates file. The same files reopen here
// through the import control. Nothing is sent to the server. A workspace without rate rows (any other policy) is shown as its
// generic review: its named cases come first, and no rate table is drawn.
import { download, h } from '../lib/dom.mjs';
import { slug } from './public-calculation-ui.mjs';

export const WORKSPACE_KEYS = ['title', 'before', 'after', 'profile', 'facts'];
const RECEIPT = 'loom-typed-receipt-1';
const errText = (e) => `${e.code ? `${e.code}: ` : ''}${e.message}`;

// A file as text: UTF-8, or UTF-16 with its byte order mark (what a Windows shell redirect writes). Size is guarded.
export async function readUploaded(file, limit = 8 * 1024 * 1024) {
  if (file.size > limit) throw new Error(`The file is ${file.size} bytes; the limit is ${limit}.`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  return new TextDecoder('utf-8').decode(bytes);
}

// The kind of text a file or paste holds: 'rates' (the historic CSV), 'workspace' (the JSON of typed-init), 'receipt' (the
// review receipt JSON), or null (anything else, which the caller handles as before).
export function kindOf(author, text) {
  const t = String(text).replace(/^\uFEFF/, '');
  if (/^\s*\{/.test(t)) {
    let doc;
    try { doc = JSON.parse(t); } catch { return null; }
    if (doc?.format === RECEIPT) return 'receipt';
    if (doc && typeof doc === 'object' && !Array.isArray(doc) && WORKSPACE_KEYS.every((k) => k in doc)) return 'workspace';
    return null;
  }
  return author.detectRatesFormat(t) === 'original' ? 'rates' : null;
}

// The rate-row ids of a model, as the built tables name them (the name, or rate-N for a blank name).
const idOf = (r, i) => (r.name ? r.name : `rate-${i + 1}`);

// Reads one text. Throws an Error whose message is for the person (and whose `issues` lists the CSV problems) when the text
// cannot be used. Returns the result otherwise.
export async function analyse(ctx, kind, text, name = 'rates') {
  const author = await ctx.typed('public-author');
  if (kind === 'rates') {
    const a = author.analyzeRatesCsv(text);
    if (!a.ok) {
      const err = new Error(`${name} has ${a.errors.length} problem${a.errors.length === 1 ? '' : 's'} and was not used.`);
      err.issues = a.errors.slice(0, 8).map((e) => ({ line: e.line ?? null, message: e.message }));
      throw err;
    }
    const lineById = new Map(a.model.rates.map((r, i) => [idOf(r, i), a.lines.rates[i]]));
    return { kind, name, title: a.workspace.title, ws: a.workspace, report: a.report, csv: text, describe: author.describeWorkspace(a.workspace, a.report, lineById) };
  }
  if (kind === 'workspace') {
    let read;
    try { read = author.authorInput(text); } catch (e) { throw new Error(`${name} is not a usable workspace: ${e.message}`); }
    return { kind, name, title: read.workspace.title, ws: read.workspace, report: read.report, csv: null, describe: author.describeWorkspace(read.workspace, read.report) };
  }
  // a receipt: it must replay to the verdict it records. The workspace is rebuilt from its own members.
  let receipt;
  try { receipt = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch (e) { throw new Error(`${name} is not valid JSON: ${e.message}`); }
  const check = author.checkWorkspaceReceipt(receipt, null);
  if (!check.ok) throw new Error(`${name} does not verify: it was changed after it was sealed, or it is not a review receipt.`);
  const first = receipt.profile?.cases?.[0];
  const ws = { title: receipt.before?.name ?? 'Reviewed policy', before: receipt.before, after: receipt.after, profile: receipt.profile, facts: first?.facts ?? {} };
  const report = receipt.report ?? null;
  return { kind, name, title: ws.title, ws, report, csv: null, receiptReplayed: check.passed, receiptText: String(text), describe: author.describeWorkspace(ws, report) };
}

// What the working policy keeps of a result so that it survives navigation, Save and a reload: the named cases (the profile) and
// the little the workspace has besides its two policies. policy and ase are the draft's own copies of after and before, so
// the workspace is rebuilt from them in the member order typed-author writes.
export function draftExtras(res) {
  const { title, description, facts, profile } = res.ws;
  return {
    profile,
    rates: { kind: res.kind, name: res.name, title, ...(description !== undefined ? { description } : {}), facts, ...(res.csv ? { csv: res.csv } : {}), ...(res.receiptReplayed !== undefined ? { receiptReplayed: res.receiptReplayed } : {}), ...(res.receiptText !== undefined ? { receiptText: res.receiptText } : {}) },
  };
}

// The result of a saved draft, read again from what it kept. Returns null when the draft keeps none or the saved parts do not
// belong together (a damaged or edited saved draft is not shown as a result).
export async function restore(ctx, draft) {
  const saved = draft?.rates;
  if (!saved || !draft.profile || !draft.base) return null;
  try {
    const author = await ctx.typed('public-author');
    const ws = { title: saved.title, ...(saved.description !== undefined ? { description: saved.description } : {}), before: draft.base, after: draft.policy, profile: draft.profile, facts: saved.facts };
    let res;
    if (saved.kind === 'rates' && typeof saved.csv === 'string') {
      res = await analyse(ctx, 'rates', saved.csv, saved.name);
      if (!sameJson(res.ws.before, ws.before) || !sameJson(res.ws.after, ws.after) || !sameJson(res.ws.profile, ws.profile)) res = null;
    }
    if (!res) {
      const read = author.authorWorkspaceDetailed(ws);
      res = { kind: saved.kind, name: saved.name, title: read.workspace.title, ws: read.workspace, report: read.report, csv: saved.csv ?? null, ...(saved.receiptReplayed !== undefined ? { receiptReplayed: saved.receiptReplayed } : {}), ...(saved.receiptText !== undefined ? { receiptText: saved.receiptText } : {}), describe: author.describeWorkspace(read.workspace, read.report) };
    }
    return res;
  } catch { return null; }
}
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// The sealed receipt of a workspace: the review is run again here, and the seal is made from its result.
export async function sealed(ctx, ws) {
  const author = await ctx.typed('public-author');
  return author.sealWorkspace(ws);
}

// The standalone calculator page (index.html of typed-init), built in the page from the same browser bundle.
export async function standaloneHtml(ctx, res) {
  const [pageMod, bundleMod, author] = await Promise.all([ctx.typed('public-author-page'), ctx.typed('public-author-bundle'), ctx.typed('public-author')]);
  const receipt = author.sealWorkspace(res.ws);
  // The same prebuilt runtime the CLI embeds (typed-init), served by the calculator API under its generated name.
  const bundleSource = await bundleMod.runtimeSource((p) => ctx.rt.moduleText(p));
  const uiSource = await bundleMod.uiSource((p) => ctx.rt.moduleText(p));
  return pageMod.buildCalculatorHtml({ workspace: res.ws, receipt, bundleSource, uiSource, ...(res.csv ? { ratesCsv: res.csv.replace(/^\uFEFF/, '') } : {}) });
}

const money = (text) => (text === null || text === undefined ? '-' : text);

function downloadsOf(ctx, res, announce) {
  const busy = (fn) => async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try { await fn(); } catch (err) { announce?.(errText(err)); } finally { b.disabled = false; }
  };
  return h('div', { class: 'pc-actions', 'data-testid': 'pc-rt-downloads' },
    h('button', { type: 'button', 'data-testid': 'pc-rt-dl-workspace', onclick: () => download(`${slug(res.title)}.workspace.json`, `${JSON.stringify(res.ws, null, 2)}\n`, 'application/json') }, 'Download workspace JSON'),
    // An imported receipt is downloaded exactly as it was imported (the same bytes, the same fingerprint). Sealing again is a
    // separate, deliberate act: it issues fresh evidence.
    res.receiptText !== undefined
      ? h('button', { type: 'button', 'data-testid': 'pc-rt-dl-receipt', onclick: () => download(`${slug(res.title)}.receipt.json`, res.receiptText, 'application/json') }, 'Download imported receipt (unchanged)')
      : null,
    h('button', { type: 'button', class: 'secondary', 'data-testid': res.receiptText !== undefined ? 'pc-rt-issue-receipt' : 'pc-rt-dl-receipt', onclick: busy(async () => {
      const r = await sealed(ctx, res.ws);
      download(`${slug(res.title)}.receipt.json`, `${JSON.stringify(r, null, 2)}\n`, 'application/json');
      announce?.(res.receiptText !== undefined ? 'Fresh review receipt issued.' : 'Review receipt downloaded.');
    }) }, res.receiptText !== undefined ? 'Issue a fresh receipt' : 'Download review receipt'),
    h('button', { type: 'button', class: 'secondary', 'data-testid': 'pc-rt-dl-html', onclick: busy(async () => {
      download(`${slug(res.title)}.calculator.html`, await standaloneHtml(ctx, res), 'text/html');
      announce?.('Standalone calculator downloaded.');
    }) }, 'Download standalone calculator'),
    res.csv ? h('button', { type: 'button', class: 'secondary', 'data-testid': 'pc-rt-dl-csv', onclick: () => download(`${slug(res.title)}.rates.csv`, res.csv, 'text/csv') }, 'Download rates CSV') : null);
}

// Paints a result into `box`. `note` is the sentence the author view adds about the working policy it set.
export function paint(ctx, box, res, { note = '', announce } = {}) {
  const d = res.describe;
  const v = d.verdict;
  const changed = d.cases.filter((c) => c.changed).length;
  const failing = v !== null && !v.passed;
  const byCase = new Map();
  for (const f of v?.failures ?? []) {
    if (!byCase.has(f.id)) byCase.set(f.id, []);
    byCase.get(f.id).push(f.code ?? f.message);
  }
  // A workspace with rate rows is a rates project; any other workspace (or receipt) is a generic project, whose first view is
  // its named-case review.
  const ratesProject = res.kind === 'rates' || d.rows.length > 0;
  const origin = res.kind === 'rates' ? `CSV ${res.name}`
    : res.kind === 'workspace' ? `Workspace ${res.name}`
      : `Receipt ${res.name}${res.receiptReplayed ? ', verified by replay' : ''}`;
  const sizes = ratesProject ? `${d.rows.length} rate rows, ${d.cases.length} named cases.` : `${d.cases.length} named case${d.cases.length === 1 ? '' : 's'}.`;
  const what = ratesProject ? 'expected fee' : 'expected result';
  const verdict = h('p', { class: `pc-status ${failing ? 'refused' : 'settled'}`, role: 'status', 'data-testid': 'pc-rt-verdict' },
    v === null ? 'No review was run for this input.'
      : failing ? `Review failed: ${v.failures.length} finding${v.failures.length === 1 ? '' : 's'}. The policy is still usable; the ${what} the owner wrote is kept.`
        : `Review passed: ${d.cases.length} named case${d.cases.length === 1 ? '' : 's'} kept, ${changed} changed.`);
  const failures = failing ? h('ul', { 'data-testid': 'pc-rt-failures', class: 'pc-checks' }, [...byCase].map(([id, codes]) => h('li', { 'data-case': id }, `${id}: ${codes.join(', ')}`))) : null;
  const rows = ratesProject ? [
    h('h3', {}, 'Rate rows: current and proposed'),
    h('div', { class: 'tablewrap' }, h('table', { 'data-testid': 'pc-rt-rows' },
      h('thead', {}, h('tr', {}, ['Row', 'CSV line', 'Category', 'From', 'Through', 'Current', 'Proposed', 'Cited source'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, d.rows.map((r) => h('tr', { 'data-row': r.id, class: r.changed ? 'changed' : '' },
        h('td', {}, r.id),
        h('td', { class: 'num' }, r.line ?? '-'),
        h('td', { class: 'wide' }, r.category),
        h('td', { class: 'num' }, r.from ?? 'start'),
        h('td', { class: 'num' }, r.through ?? 'open'),
        h('td', { class: 'num' }, money(r.currentDisplay)),
        h('td', { class: 'num' }, r.changed ? h('strong', {}, money(r.proposedDisplay)) : money(r.proposedDisplay)),
        h('td', { class: 'wide' }, r.source)))))),
  ] : [];
  const cases = [
    h('h3', {}, 'Named cases'),
    h('div', { class: 'tablewrap' }, h('table', { 'data-testid': 'pc-rt-cases' },
      h('thead', {}, h('tr', {}, ['Case', 'Kind', 'Category and date', 'Expected', 'Current', 'Proposed', 'Decided by', 'Verdict'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, d.cases.map((c) => h('tr', { 'data-case': c.id, class: c.passed ? '' : 'bad' },
        h('td', { class: 'wide' }, c.id),
        h('td', {}, c.kind === 'protected' ? 'Protected (unchanged)' : 'Expected (changed)'),
        h('td', {}, Object.values(c.facts).join(', ')),
        h('td', { class: 'num' }, money(c.expectedDisplay)),
        h('td', { class: 'num', 'data-testid': 'pc-rt-current' }, money(c.before.display)),
        h('td', { class: 'num', 'data-testid': 'pc-rt-proposed' }, money(c.after.display)),
        h('td', { class: 'wide' }, c.after.row ? `row ${c.after.row.id}, clause ${c.after.clause}: ${c.after.clauseSource}`
          : c.after.clause ? `clause ${c.after.clause}: ${c.after.clauseSource}` : `no row (${c.after.error ?? 'none'})`),
        h('td', { class: c.passed ? 'ok' : 'bad' }, c.passed ? 'Kept' : `Failed (${c.failures.join(', ') || `${what} differs`})`)))))),
  ];
  box.hidden = false;
  box.replaceChildren(
    h('h2', { id: 'pc-rt-h', tabindex: -1 }, `${ratesProject ? 'Rates' : 'Review'}: ${res.title}`),
    h('p', { class: 'meta', 'data-testid': 'pc-rt-source' }, `${origin}: ${sizes}`, note ? ` ${note}` : ''),
    verdict,
    failures,
    ...(ratesProject ? [...rows, ...cases] : cases),
    h('h3', {}, 'Download'),
    h('p', { class: 'meta' }, 'Reopen the workspace or the receipt with Import here, or open the standalone calculator in any browser without a server.'),
    downloadsOf(ctx, res, announce));
}

// Paints a refusal (an input the compiler could not use) into `box`. The loaded policy is left as it was.
export function refuse(box, err) {
  box.hidden = false;
  box.replaceChildren(
    h('h2', { id: 'pc-rt-h', tabindex: -1 }, 'Rates not used'),
    h('p', { class: 'alert', role: 'alert', 'data-testid': 'pc-rt-refused' }, err.message),
    err.issues?.length ? h('ul', { 'data-testid': 'pc-rt-issues' }, err.issues.map((i) => h('li', {}, i.message))) : null);
}

