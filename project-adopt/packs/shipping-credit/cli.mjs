#!/usr/bin/env node
// Starter CLI. Stdout is JSON except `serve` and `matrix export`.
// Exit 0 ok, 1 a check says no (a valid report), 2 bad usage or input.
import { parseArgs } from 'node:util';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { discover, readRulebook, coverage, checkPromises, allCases, bookChecksum, isSlug } from './lib/rulebook.mjs';
import { consult } from './lib/consult.mjs';
import { parseMatrix, checkMatrix, exportMatrix, importMatrix, adoptDraft } from './lib/matrix.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const HELP = `Usage: node cli.mjs <command> [--rulebook NAME]
  list                         rulebooks found now, with state ok | drift | altered | invalid
  check                        every rulebook: quotes match the Markdown, every input combination has one decision, every protected example holds
  promises                     the protected examples with the rules' answer and deciding clause
  cases                        all input combinations with decision and deciding clause
  consult [--set fact=value]   decide from partial facts (repeat --set)
  seal FILE.json               print the file with its sha256 updated (writes nothing)
  matrix check FILE.csv [--set fact=value]
  matrix export --rows AXIS --cols AXIS [--set fact=value]
  matrix import FILE.csv --out DRAFT.json [--set fact=value]    draft rules only; refuses to overwrite
  matrix adopt DRAFT.json --name NEW                            writes rulebooks/NEW.json and policies/NEW.md (rules stay draft); refuses to overwrite
  serve [--port N]             offline consult page on http://127.0.0.1:N/ (default 4180)
--rulebook defaults to the first rulebook in name order.
`;

class Usage extends Error {}
const out = (v) => process.stdout.write(`${JSON.stringify(v, null, 2)}\n`);

function sets(list = []) {
  const facts = {};
  for (const s of list) {
    const i = s.indexOf('=');
    if (i < 1) throw new Usage(`--set needs fact=value, got ${JSON.stringify(s)}`);
    facts[s.slice(0, i)] = s.slice(i + 1);
  }
  return facts;
}

/** The chosen rulebook, or an exit-1 report when it cannot be used (drift is a finding, not a usage error). */
function chosen(name) {
  if (name !== undefined && !isSlug(name)) throw new Usage('--rulebook uses letters, digits, - and _');
  const r = name === undefined ? discover(ROOT)[0] : readRulebook(ROOT, name);
  if (!r) throw new Usage('there is no rulebook in rulebooks/');
  if (r.problems[0]?.code === 'unreadable') throw new Usage(r.problems[0].message);
  if (r.state !== 'ok') { out({ ok: false, name: r.name, state: r.state, problems: r.problems }); const e = new Error('rulebook problems'); e.exitCode = 1; throw e; }
  return r;
}

function writeNew(path, text) {
  try { writeFileSync(path, text, { flag: 'wx' }); } catch (e) {
    if (e.code === 'EEXIST') throw new Usage(`${path} already exists; choose a new name (nothing was overwritten)`);
    throw new Usage(`cannot write ${path}: ${e.code ?? e.message}`);
  }
}

function readFile(file) {
  try { return readFileSync(file, 'utf8'); } catch (e) { throw new Usage(`cannot read ${file}: ${e.code ?? e.message}`); }
}

async function main(argv) {
  const [command, ...rest] = argv;
  const opts = { set: { type: 'string', multiple: true }, port: { type: 'string' }, out: { type: 'string' }, rows: { type: 'string' }, cols: { type: 'string' }, rulebook: { type: 'string' }, name: { type: 'string' } };
  let parsed;
  try { parsed = parseArgs({ args: rest, options: opts, allowPositionals: true, strict: true }); } catch (e) { throw new Usage(e.message); }
  const { values, positionals } = parsed;

  switch (command) {
    case 'list': {
      out({ rulebooks: discover(ROOT).map(({ name, state, problems }) => ({ name, state, problems })) });
      return 0;
    }
    case 'check': {
      const all = values.rulebook === undefined ? discover(ROOT) : [readRulebook(ROOT, values.rulebook)];
      if (all.length === 0) throw new Usage('there is no rulebook in rulebooks/');
      const reports = all.map((r) => {
        if (r.state !== 'ok') return { name: r.name, ok: false, state: r.state, problems: r.problems };
        const cov = coverage(r.doc);
        const promises = checkPromises(r.doc, r.promises);
        const ok = cov.undecided.length === 0 && cov.conflict.length === 0 && promises.every((x) => x.holds);
        return { name: r.name, ok, state: r.state, rules: r.doc.book.rules.length, coverage: cov, promises: promises.map(({ id, expected, actual, status, holds }) => ({ id, expected, actual, status, holds })) };
      });
      const ok = reports.every((r) => r.ok);
      out(reports.length === 1 ? reports[0] : { ok, rulebooks: reports });
      return ok ? 0 : 1;
    }
    case 'promises': {
      const r = chosen(values.rulebook);
      const rows = checkPromises(r.doc, r.promises);
      out({ name: r.name, ok: rows.every((x) => x.holds), promises: rows });
      return rows.every((x) => x.holds) ? 0 : 1;
    }
    case 'cases': {
      const r = chosen(values.rulebook);
      out({ name: r.name, digest: r.digest, cases: allCases(r.doc) });
      return 0;
    }
    case 'consult': {
      const r = chosen(values.rulebook);
      try { out({ name: r.name, digest: r.digest, ...consult(r, sets(values.set)) }); } catch (e) { if (e instanceof RangeError) throw new Usage(e.message); throw e; }
      return 0;
    }
    case 'seal': {
      const [file] = positionals;
      if (!file) throw new Usage('seal needs a rulebook file');
      let doc;
      try { doc = JSON.parse(readFile(file).replace(/^\uFEFF/, '')); } catch (e) { throw new Usage(`${file} is not valid JSON: ${e.message}`); }
      if (doc === null || typeof doc !== 'object' || doc.book === null || typeof doc.book !== 'object') throw new Usage(`${file} needs a "book" object`);
      process.stdout.write(`${JSON.stringify({ sha256: bookChecksum(doc.book), book: doc.book }, null, 2)}\n`);
      return 0;
    }
    case 'matrix': {
      const [sub, file] = positionals;
      if (!['check', 'export', 'import', 'adopt'].includes(sub)) throw new Usage('matrix needs check, export, import or adopt');
      if (sub === 'adopt') {
        if (!file) throw new Usage('matrix adopt needs a draft file');
        if (!values.name) throw new Usage('matrix adopt needs --name NEW');
        let draft;
        try { draft = JSON.parse(readFile(file)); } catch (e) { throw new Usage(`${file} is not valid JSON: ${e.message}`); }
        const r = adoptDraft(draft, values.name);
        if (!r.ok) { out({ ok: false, problems: r.problems }); return 1; }
        const json = join(ROOT, 'rulebooks', `${values.name}.json`);
        const md = join(ROOT, 'policies', `${values.name}.md`);
        writeNew(json, r.json);
        try { writeNew(md, r.markdown); } catch (e) { try { rmSync(json); } catch { /* keep the original error */ } throw e; }
        out({ ok: true, wrote: [`rulebooks/${values.name}.json`, `policies/${values.name}.md`], note: 'All rules are draft. The owner approves them by editing status, then runs seal and check.' });
        return 0;
      }
      const rb = chosen(values.rulebook);
      const context = sets(values.set);
      try {
        if (sub === 'export') {
          if (!values.rows || !values.cols) throw new Usage('matrix export needs --rows and --cols');
          process.stdout.write(exportMatrix(rb, { rowAxis: values.rows, colAxis: values.cols, context }));
          return 0;
        }
        if (!file) throw new Usage(`matrix ${sub} needs a CSV file`);
        const m = parseMatrix(readFile(file));
        if (!m.ok) { out({ ok: false, problems: m.problems }); return 1; }
        if (sub === 'check') { const r = checkMatrix(rb, m, context); out(r); return r.ok ? 0 : 1; }
        if (!values.out) throw new Usage('matrix import needs --out DRAFT.json');
        const r = importMatrix(m, { context });
        if (!r.ok) { out({ ok: false, problems: r.problems }); return 1; }
        writeNew(values.out, `${JSON.stringify({ note: 'Draft rules. Nothing here decides anything until the owner approves them.', inputs: rb.doc.book.inputs, rules: r.rules, sourceLines: r.sourceLines }, null, 2)}\n`);
        out({ ok: true, wrote: values.out, rules: r.rules.length });
        return 0;
      } catch (e) { if (e instanceof RangeError) throw new Usage(e.message); throw e; }
    }
    case 'serve': {
      const port = values.port === undefined ? 4180 : Number(values.port);
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Usage('--port must be 0-65535');
      const { startConsultServer } = await import('./lib/server.mjs');
      const { url } = await startConsultServer({ port, root: ROOT });
      process.stdout.write(`Consult page at ${url} (Ctrl+C to stop)\n`);
      return null;
    }
    case undefined: case 'help': case '--help':
      process.stdout.write(HELP);
      return 0;
    default:
      throw new Usage(`unknown command ${JSON.stringify(command)}`);
  }
}

try {
  const code = await main(process.argv.slice(2));
  if (code !== null) process.exitCode = code;
} catch (e) {
  if (e instanceof Usage) { process.stderr.write(`${e.message}\n\n${HELP}`); process.exitCode = 2; }
  else if (e.exitCode) process.exitCode = e.exitCode;
  else { process.stderr.write(`${e.stack}\n`); process.exitCode = 2; }
}
