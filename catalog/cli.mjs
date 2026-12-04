#!/usr/bin/env node
// Thin command line over the catalog module. Stdout is JSON (or HTML for `exhibit --html`).
// Exit 0 ok, 1 a valid report that says no (verify problems, no decision, drift), 2 bad usage.
import { pathToFileURL } from 'node:url';
import { CATALOG_DIR, assignments, checkCatalog, evaluate, loadCatalog, verifyEntry, writeCatalog } from './src/index.mjs';

const USAGE = `Usage: node catalog/cli.mjs <command>
  list                          policies with digest, rule and assignment counts
  verify                        check digests, structure, policy text and generated files
  show <slug>                   the stored rulebook { sha256, book }
  decide <slug> --set k=v ...   decide one complete fact set (or --facts JSON)
  assignments [slug]            every assignment with its deciding rule IDs
  exhibit <slug> [--html]       prior versus proposed exhibit (airline-refunds, kiro-workspace-demo)
  build [--write]               check generated files against the definitions; --write regenerates them
`;

class Usage extends Error {}

function parseArgs(argv) {
  const pos = [];
  const sets = [];
  const flags = new Set();
  let facts = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--set') { if (i + 1 >= argv.length) throw new Usage('--set needs field=value'); sets.push(argv[++i]); }
    else if (a === '--facts') { if (i + 1 >= argv.length) throw new Usage('--facts needs JSON'); facts = argv[++i]; }
    else if (a.startsWith('--')) flags.add(a);
    else pos.push(a);
  }
  return { pos, sets, flags, facts };
}

export function run(argv, dir = CATALOG_DIR) {
  const { pos, sets, flags, facts } = parseArgs(argv);
  const [cmd, slug] = pos;
  if (!cmd || cmd === 'help' || flags.has('--help')) return { code: 0, out: USAGE };
  const out = (v, code = 0) => ({ code, out: JSON.stringify(v, null, 2) + '\n' });
  if (cmd === 'build') {
    if (flags.has('--write')) return out({ ok: true, written: writeCatalog(dir) });
    const c = checkCatalog(dir);
    return out(c, c.ok ? 0 : 1);
  }
  const cat = loadCatalog(dir);
  const find = () => {
    const p = cat.policies.find((x) => x.slug === slug);
    if (!p) throw new Usage(`unknown policy ${JSON.stringify(slug)}; known: ${cat.policies.map((x) => x.slug).join(', ')}`);
    return p;
  };
  switch (cmd) {
    case 'list':
      return out({ total: cat.index.total, policies: cat.policies.map(({ slug: s, title, sha256, rules, assignments: n, notice }) => ({ slug: s, title, sha256, rules, assignments: n, notice })) });
    case 'verify': {
      const results = cat.policies.map((p) => ({ slug: p.slug, ...verifyEntry(p.entry) }));
      const drift = checkCatalog(dir);
      const ok = results.every((r) => r.ok) && drift.ok;
      return out({ ok, results, drift }, ok ? 0 : 1);
    }
    case 'show':
      return out(find().entry);
    case 'decide': {
      const p = find();
      const book = p.entry.book;
      let given = {};
      if (facts) { try { given = JSON.parse(facts); } catch { throw new Usage('--facts is not valid JSON'); } }
      for (const s of sets) {
        const i = s.indexOf('=');
        if (i < 1) throw new Usage(`--set needs field=value, got ${JSON.stringify(s)}`);
        const k = s.slice(0, i);
        const dom = book.inputs[k];
        if (!dom) throw new Usage(`unknown input ${JSON.stringify(k)}; inputs: ${Object.keys(book.inputs).join(', ')}`);
        const match = dom.find((v) => String(v) === s.slice(i + 1));
        if (match === undefined) throw new Usage(`${k} must be one of ${dom.join(', ')}`);
        given[k] = match;
      }
      const r = evaluate(book, given);
      return out({ slug: p.slug, facts: given, ...r }, r.kind === 'decided' ? 0 : 1);
    }
    case 'assignments':
      if (slug) return out({ slug, assignments: assignments(find().entry.book) });
      return out(cat.assignments);
    case 'exhibit': {
      const p = find();
      if (!p.exhibitDoc) throw new Usage(`${slug} has no exhibit`);
      return flags.has('--html') ? { code: 0, out: p.exhibitHtml } : out(p.exhibitDoc);
    }
    default:
      throw new Usage(`unknown command ${JSON.stringify(cmd)}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const r = run(process.argv.slice(2));
    process.stdout.write(r.out);
    process.exitCode = r.code;
  } catch (e) {
    if (!(e instanceof Usage)) throw e;
    process.stderr.write(JSON.stringify({ ok: false, error: { code: 'usage', message: e.message } }) + '\n' + USAGE);
    process.exitCode = 2;
  }
}
