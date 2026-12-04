import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { importMatrix } from './matrix.js';
import { scaffoldPolicy } from './scaffold.js';
import { pngDocument, PNG_STANDARD_URL, PNG_W3C_URL } from './png.js';
import { prepare } from './engine.js';
import { preflight, reviewRevisions, verifyReceipt, parseAttestations } from './preflight.js';

export const USAGE = `interchange <command>

  matrix <file.csv> --name NAME [--out FILE] [--strict] [--starter DIR]
      Import a two-axis CSV matrix. Prints {ok, diagnostics, coverage, document} as JSON.
      --starter writes a runnable starter (with tests) for the imported book.
      Exit 1 on errors (or on coverage gaps with --strict).
  png [--json]
      Show the 25 PNG 1.0 color-type/bit-depth decisions and the standard URL.
  scaffold <dir> --name NAME --axis NAME=v1,v2 [--axis ...] [--default DECISION]
      Write a runnable starter policy with tests into a new or empty directory.
  preflight --candidate REV_OR_URL [--base REV_OR_URL] [--repo DIR] [--policy PATH]
            [--attest key=value ...] [--timestamp] [--out FILE] [--max N]
      Read-only release preflight. Prints a receipt. Exit 0 pass, 1 fail, 3 incomplete.
  review --base REV_OR_URL --candidate REV_OR_URL [--repo DIR] [--policy PATH] [--max N]
      Compare two pinned revisions. Exit 0 pass, 1 fail, 3 unavailable.
  verify <receipt.json>
      Recompute a receipt digest. Exit 0 if it matches, 1 if not.

REV_OR_URL is a local Git revision or https://github.com/OWNER/REPO/(commit|tree)/REF.
Exit 2 means a usage error.`;

class UsageError extends Error {}

function maxOf(s) {
  if (s === undefined) return undefined;
  if (!/^[1-9][0-9]*$/.test(s)) throw new UsageError('--max must be a positive integer');
  return Number(s);
}

/**
 * Run the CLI. `io` = {out(text), err(text)} lets callers capture output. Returns the exit code.
 * @param {string[]} argv
 * @param {{out?:(s:string)=>void, err?:(s:string)=>void, fetchImpl?:Function, sources?:object, cwd?:string}} io
 */
export async function main(argv, io = {}) {
  const out = io.out || ((s) => process.stdout.write(s));
  const err = io.err || ((s) => process.stderr.write(s));
  try {
    return await run(argv, { ...io, out, err });
  } catch (e) {
    if (e instanceof UsageError || e.code?.startsWith?.('ERR_PARSE_ARGS')) { err(`${e.message}\n\n${USAGE}\n`); return 2; }
    err(`error: ${e.message}\n`);
    return 1;
  }
}

async function run(argv, io) {
  const [cmd, ...rest] = argv;
  const json = (v) => io.out(JSON.stringify(v, null, 2) + '\n');
  const opt = (options, allowPositionals = false) => parseArgs({ args: rest, options, allowPositionals, strict: true });
  switch (cmd) {
    case 'matrix': {
      const { values, positionals } = opt({ name: { type: 'string' }, out: { type: 'string' }, strict: { type: 'boolean' }, starter: { type: 'string' } }, true);
      if (positionals.length !== 1 || !values.name) throw new UsageError('matrix needs <file.csv> and --name');
      const r = importMatrix(readFileSync(positionals[0], 'utf8'), { name: values.name });
      if (values.out && r.document) writeFileSync(values.out, JSON.stringify(r.document, null, 2) + '\n');
      if (values.starter && r.document) r.starter = scaffoldPolicy({ dir: values.starter, document: r.document });
      json(r);
      return !r.ok || (values.strict && r.coverage.uncovered.length) ? 1 : 0;
    }
    case 'png': {
      const { values } = opt({ json: { type: 'boolean' } });
      const doc = pngDocument();
      const rows = [];
      const engine = prepare(doc);
      for (const ct of doc.book.inputs.color_type) for (const bd of doc.book.inputs.bit_depth) { const r = engine.evaluate({ color_type: ct, bit_depth: bd }); rows.push({ color_type: ct, bit_depth: bd, decision: r.decision, citation: r.citations[0] }); }
      if (values.json) { json({ standard: PNG_STANDARD_URL, w3c: PNG_W3C_URL, decisions: rows }); return 0; }
      io.out(`PNG 1.0 standard: ${PNG_STANDARD_URL}\n(also ${PNG_W3C_URL})\n\ncolor_type  bit_depth  decision\n`);
      for (const r of rows) io.out(`${r.color_type.padEnd(11)} ${r.bit_depth.padEnd(10)} ${r.decision}\n`);
      io.out(`\n${rows.filter((r) => r.decision === 'allowed').length} allowed, ${rows.filter((r) => r.decision !== 'allowed').length} rejected, ${rows.length} total\n`);
      return 0;
    }
    case 'scaffold': {
      const { values, positionals } = opt({ name: { type: 'string' }, axis: { type: 'string', multiple: true }, default: { type: 'string' } }, true);
      if (positionals.length !== 1 || !values.name || !values.axis?.length) throw new UsageError('scaffold needs <dir>, --name and at least one --axis');
      const inputs = {};
      for (const a of values.axis) {
        const i = a.indexOf('=');
        if (i < 1) throw new UsageError(`--axis must be NAME=v1,v2: ${a}`);
        inputs[a.slice(0, i)] = a.slice(i + 1).split(',');
      }
      const r = scaffoldPolicy({ dir: positionals[0], name: values.name, inputs, defaultDecision: values.default });
      io.out(`wrote ${r.files.length} files to ${r.dir}\nnext: cd ${r.dir} && npm test\n`);
      return 0;
    }
    case 'preflight': {
      const { values } = opt({ candidate: { type: 'string' }, base: { type: 'string' }, repo: { type: 'string' }, policy: { type: 'string' }, attest: { type: 'string', multiple: true }, timestamp: { type: 'boolean' }, out: { type: 'string' }, max: { type: 'string' } });
      if (!values.candidate) throw new UsageError('preflight needs --candidate');
      const receipt = await preflight({
        candidate: values.candidate, base: values.base, repo: values.repo || io.cwd, policyPath: values.policy,
        attestations: parseAttestations(values.attest), generatedAt: values.timestamp ? new Date().toISOString() : undefined,
        fetchImpl: io.fetchImpl, sources: io.sources, maxCombinations: maxOf(values.max),
      });
      if (values.out) writeFileSync(values.out, JSON.stringify(receipt, null, 2) + '\n');
      json(receipt);
      return receipt.verdict === 'pass' ? 0 : receipt.verdict === 'fail' ? 1 : 3;
    }
    case 'review': {
      const { values } = opt({ base: { type: 'string' }, candidate: { type: 'string' }, repo: { type: 'string' }, policy: { type: 'string' }, max: { type: 'string' } });
      if (!values.base || !values.candidate) throw new UsageError('review needs --base and --candidate');
      const r = await reviewRevisions({ base: values.base, candidate: values.candidate, repo: values.repo || io.cwd, policyPath: values.policy, fetchImpl: io.fetchImpl, sources: io.sources, maxCombinations: maxOf(values.max) });
      json(r);
      return r.status !== 'ok' ? 3 : r.review.verdict === 'pass' ? 0 : 1;
    }
    case 'verify': {
      const { positionals } = opt({}, true);
      if (positionals.length !== 1) throw new UsageError('verify needs <receipt.json>');
      const ok = verifyReceipt(JSON.parse(readFileSync(positionals[0], 'utf8')));
      io.out(ok ? 'digest matches\n' : 'digest does not match\n');
      return ok ? 0 : 1;
    }
    case undefined: case '--help': case '-h': case 'help':
      io.out(USAGE + '\n');
      return cmd === undefined ? 2 : 0;
    default:
      throw new UsageError(`unknown command ${cmd}`);
  }
}
