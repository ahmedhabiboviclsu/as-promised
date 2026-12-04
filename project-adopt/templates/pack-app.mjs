// Standalone policy app for the checked rulebooks in one folder. Node.js 22.12 or newer. No dependencies, no network.
//
//   queryPack(root, name, facts)   one case: { kind, outcome, deciding, trace }
//   createPackApp(root)            an HTTP server: a form over the checked policy, at GET /
//   node app.mjs                   serves the policy in this folder on 127.0.0.1 (PORT, default 4177)
//
// Every call reads rulebooks/<name>.json and policies/<name>.md again. A rulebook whose sha256 does not match its
// book, or whose Markdown does not quote the rules exactly, is refused instead of evaluated.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { rcCompileBook, rcDecide, rcErrorsOf, rcValidateBook } from '../../web/public/js/features/replay-compat-engine.mjs';

const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_FILE_BYTES = 1024 * 1024;
const DEFAULT_PORT = 4177;

/** The request asks for something the policy cannot answer (bad facts, or a field outside the policy). Served as 400. */
class InputError extends Error {}
/** A checked file is missing, altered or inconsistent. The app refuses to answer. Served as 409. */
class CheckError extends Error {}

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function readText(path, label) {
  let bytes;
  try { bytes = readFileSync(path); } catch (e) { throw new CheckError(`${label} cannot be read: ${e.code ?? e.message}`); }
  if (bytes.length > MAX_FILE_BYTES) throw new CheckError(`${label} is larger than ${MAX_FILE_BYTES} bytes`);
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '');
}

function policyName(name) {
  if (typeof name !== 'string' || !SLUG.test(name)) throw new InputError(`${JSON.stringify(name)} is not a policy name in this folder`);
  return name;
}

/** The Markdown source: its title and one { id, text } entry per "ID. sentence" line. */
function parseQuotes(markdown) {
  let title = null;
  const entries = [];
  for (const line of markdown.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    const heading = /^# (.+)$/.exec(line);
    if (heading && title === null) { title = heading[1].trim(); continue; }
    const entry = /^([^\s.]+)\. (.*)$/.exec(line);
    if (entry) entries.push({ id: entry[1], text: entry[2] });
  }
  return { title, entries };
}

/** Read one policy and check it: the checksum, the book's name, and that every rule quotes its Markdown sentence. */
function readChecked(root, name) {
  policyName(name);
  const jsonLabel = `rulebooks/${name}.json`;
  let doc;
  try { doc = JSON.parse(readText(join(root, 'rulebooks', `${name}.json`), jsonLabel)); } catch (e) {
    if (e instanceof CheckError) throw e;
    throw new CheckError(`${jsonLabel} is not valid JSON`);
  }
  if (!isObj(doc) || typeof doc.sha256 !== 'string' || !isObj(doc.book) || !isObj(doc.book.inputs) || !Array.isArray(doc.book.rules)) {
    throw new CheckError(`${jsonLabel} is not a checked rulebook`);
  }
  const book = doc.book;
  if (doc.sha256 !== sha256(JSON.stringify(book))) throw new CheckError(`${jsonLabel} does not match its sha256: it was edited after it was checked`);
  if (book.name !== name) throw new CheckError(`${jsonLabel} names its book ${JSON.stringify(book.name)}, not ${JSON.stringify(name)}`);
  const quotes = parseQuotes(readText(join(root, 'policies', `${name}.md`), `policies/${name}.md`));
  const quoted = book.rules.every((r) => quotes.entries.some((e) => e.id === r.id && e.text === r.source));
  if (quotes.title !== name || quotes.entries.length !== book.rules.length || !quoted) {
    throw new CheckError(`policies/${name}.md does not quote the rules of ${name} exactly`);
  }
  return book;
}

/** Every fact must be one value from its input's domain, and no other fact may appear. */
function checkFacts(book, facts) {
  if (!isObj(facts)) throw new InputError('facts must be an object such as {"service":"priority"}');
  for (const key of Object.keys(facts)) {
    if (!Object.hasOwn(book.inputs, key)) throw new InputError(`${JSON.stringify(key)} is not a fact of this policy`);
  }
  for (const [key, domain] of Object.entries(book.inputs)) {
    if (!Array.isArray(domain) || !domain.includes(facts[key])) throw new InputError(`${key} must be one of ${JSON.stringify(domain)}`);
  }
  return facts;
}

/** Validate the checked book and publish every matching rule, including suppressed rules. */
function decide(book, name, facts) {
  const errors = rcErrorsOf(rcValidateBook(book));
  if (errors.length) throw new CheckError(`rulebooks/${name}.json is not a valid policy: ${errors[0].message}`);
  const result = rcDecide(rcCompileBook(book), facts);
  const byId = (a, b) => a.localeCompare(b, 'en');
  const trace = result.trace.sort((a, b) => byId(a.id, b.id)).map((row) => ({
    id: row.id,
    source: row.source,
    matched: row.matchedFacts,
    effect: row.effect,
    overriddenBy: row.overriddenBy.sort(byId),
  }));
  return { kind: result.kind, outcome: result.outcome, deciding: result.deciding.sort(byId), trace };
}

/** The checked decision for one case. `facts` holds one value from each input of the policy. */
export function queryPack(root, name, facts) {
  const book = readChecked(root, name);
  return decide(book, name, checkFacts(book, facts));
}

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const label = (value) => escapeHtml(String(value).replace(/[-_]/g, ' '));

function page(title, body) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} - Policy</title>
<style>
body {margin:0; font:17px/1.55 system-ui, sans-serif; color:#2d233c; background:#faf7ef}
header {background:#2d233c; color:#fff5df; padding:16px 24px; font-weight:700}
main {max-width:900px; margin:auto; padding:32px 24px}
section, form {border:1px solid #d7cdbf; background:#fffefa; padding:20px; border-radius:12px; margin:16px 0}
.fields {display:grid; gap:14px; grid-template-columns:repeat(auto-fit,minmax(160px,1fr))}
label {display:grid; gap:5px; font-weight:650}
select, button {font:inherit; border:1px solid #8e8496; border-radius:6px; padding:8px 12px}
button {margin-top:18px; color:#fff; background:#2d233c; cursor:pointer}
li {margin:6px 0}
</style></head><body><header>Policy</header><main>${body}</main></body></html>`;
}

/** The form's facts: exactly one allowed value for each input. */
function factsFromForm(book, params) {
  const allowed = new Set(['book', 'decide', ...Object.keys(book.inputs).map((key) => `fact.${key}`)]);
  for (const key of params.keys()) {
    if (!allowed.has(key)) throw new InputError('A field in this request is outside the current policy.');
  }
  const facts = {};
  for (const [key, domain] of Object.entries(book.inputs)) {
    const values = params.getAll(`fact.${key}`);
    const choice = domain.find((value) => JSON.stringify(value) === values[0]);
    if (values.length !== 1 || choice === undefined) throw new InputError(`Select one current value for ${key}.`);
    facts[key] = choice;
  }
  return facts;
}

function verdictSection(result) {
  const outcome = result.outcome === null ? 'No single decision' : label(result.outcome);
  const clauses = result.trace.filter((r) => result.deciding.includes(r.id)).map((c) => `<li><strong>${escapeHtml(c.id)}</strong>: ${escapeHtml(c.source)}</li>`).join('');
  return `<section aria-labelledby="outcome"><h2 id="outcome">${outcome}</h2><h3>Deciding clauses</h3><ul>${clauses}</ul></section>`;
}

function bookNames(root) {
  const dir = join(root, 'rulebooks');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).filter((n) => SLUG.test(n)).sort();
}

function policyPage(root, params) {
  const names = bookNames(root);
  if (names.length === 0) throw new CheckError('rulebooks/ holds no checked policy');
  const name = params.get('book') ?? names[0];
  if (params.getAll('book').length > 1 || !names.includes(name)) throw new InputError('Choose a policy in this folder.');
  const book = readChecked(root, name);
  const facts = params.has('decide') ? factsFromForm(book, params) : null;
  const result = facts ? decide(book, name, facts) : null;
  const chooser = names.length > 1
    ? `<form method="get"><label>Policy<select name="book">${names.map((n) => `<option value="${escapeHtml(n)}"${n === name ? ' selected' : ''}>${label(n)}</option>`).join('')}</select></label><button>Open policy</button></form>`
    : '';
  const fields = Object.entries(book.inputs).map(([key, domain]) => {
    const id = `fact.${escapeHtml(key)}`;
    const options = domain.map((value) => `<option value="${escapeHtml(JSON.stringify(value))}"${facts && facts[key] === value ? ' selected' : ''}>${label(value)}</option>`).join('');
    return `<div><label for="${id}">${label(key)}</label><select id="${id}" name="${id}">${options}</select></div>`;
  }).join('');
  return page(name, `<h1>${label(name)}</h1>${chooser}<form method="get"><h2>Case facts</h2><input type="hidden" name="book" value="${escapeHtml(name)}"><input type="hidden" name="decide" value="1"><div class="fields">${fields}</div><button>Check decision</button></form>${result ? verdictSection(result) : ''}`);
}

/** An HTTP server for the checked policy. Only GET and HEAD at "/"; every other request is refused. */
export function createPackApp(root) {
  return createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    let url;
    try { url = new URL(req.url ?? '/', 'http://127.0.0.1'); } catch {
      res.writeHead(400).end();
      return;
    }
    if (url.pathname !== '/') {
      res.writeHead(404).end();
      return;
    }
    try {
      res.end(policyPage(root, url.searchParams));
    } catch (err) {
      const status = err instanceof InputError ? 400 : 409;
      const message = err instanceof Error ? err.message : 'The policy could not be checked.';
      res.writeHead(status).end(page('Review required', `<h1>Review required</h1><p>${escapeHtml(message)}</p><p><a href="/">Open the policy</a></p>`));
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error('PORT must be an integer from 0 to 65535.');
    process.exitCode = 2;
  } else {
    const server = createPackApp(dirname(fileURLToPath(import.meta.url)));
    server.on('error', (err) => {
      console.error(err.message);
      process.exitCode = 1;
    });
    server.listen(port, '127.0.0.1', () => {
      console.log(`Policy app ready at http://127.0.0.1:${server.address().port}`);
    });
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close());
  }
}
