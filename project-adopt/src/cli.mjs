// Command line for project-adopt. `run(argv, io)` returns the exit code and writes only to io.stdout / io.stderr,
// so the bins, the tests and the root dispatcher all use the same code.
//
//   init-pack <slug> <destination>        write a standalone starter into a destination that does not exist
//   pr-report <profile> <base> <head>     plain Markdown review of two revisions (folders or full SHAs)
import { parseArgs } from 'node:util';
import { initPack, PACKS, ALIASES, PackError } from './pack.mjs';
import { runReport, EXIT } from './report.mjs';
import { profileNames } from './profiles.mjs';

export const USAGE = `Usage:
  project-adopt init-pack <slug> <destination>
      Writes the starter named <slug> (${Object.keys(PACKS).join(', ')}) into <destination>, which must not exist.
      Nothing is overwritten. The starter needs only Node 20 or later: no install step.
  project-adopt pr-report <profile> <base> <head> [--repo DIR] [--summary FILE]
      Reads two revisions and prints a plain Markdown review. Profiles: ${profileNames().join(', ')}.
      <base> and <head> are folders, or full 40-character commit or tree SHAs read from --repo (default .).
      Exit 0 pass, 1 findings, 2 usage, 3 could not run. Writes no commit, index entry or ref.
`;

export async function run(argv, io = {}) {
  const stdout = io.stdout ?? ((s) => process.stdout.write(s));
  const stderr = io.stderr ?? ((s) => process.stderr.write(s));
  const [command, ...rest] = argv;
  const usage = (message) => { stderr(`${message}\n\n${USAGE}`); return EXIT.usage; };
  if (command === undefined || command === 'help' || command === '--help' || command === '-h') { stdout(USAGE); return command === undefined ? EXIT.usage : EXIT.pass; }

  if (command === 'init-pack') {
    let parsed;
    try { parsed = parseArgs({ args: rest, options: { target: { type: 'string' }, list: { type: 'boolean' } }, allowPositionals: true, strict: true }); } catch (e) { return usage(e.message); }
    const { values, positionals } = parsed;
    if (values.list) {
      stdout(`${Object.values(PACKS).map((p) => `${p.name}\t${p.title}`).join('\n')}\n`);
      return EXIT.pass;
    }
    const [slug, dest, ...extra] = positionals;
    if (extra.length || (dest !== undefined && values.target !== undefined)) return usage('give the destination once, as an argument or with --target');
    const destination = dest ?? values.target;
    if (slug === undefined) return usage('init-pack needs a pack name (a slug) and a destination');
    if (destination === undefined) return usage('init-pack needs a destination that does not exist yet');
    try {
      const r = initPack(slug, destination);
      const alias = Object.hasOwn(ALIASES, slug) ? ` (${slug} is the older name of ${r.pack})` : '';
      stdout(`Created ${r.pack}${alias} in ${r.dir} (${r.files.length} files).\nNext: cd "${r.dir}" && node cli.mjs check && node cli.mjs serve\n`);
      return EXIT.pass;
    } catch (e) {
      if (!(e instanceof PackError)) throw e;
      if (e.code === 'refused') { stderr(`${e.message}\n`); return EXIT.fail; }
      return usage(e.message);
    }
  }

  if (command === 'pr-report') {
    let parsed;
    try { parsed = parseArgs({ args: rest, options: { repo: { type: 'string' }, summary: { type: 'string' }, 'max-combinations': { type: 'string' } }, allowPositionals: true, strict: true }); } catch (e) { return usage(e.message); }
    const { values, positionals } = parsed;
    if (positionals.length < 2 || positionals.length > 3) return usage('pr-report needs <profile> <base> <head>');
    if (positionals.length === 2 && profileNames().includes(positionals[0])) return usage('pr-report needs both a base and a head after the profile');
    const [profile, base, head] = positionals.length === 3 ? positionals : ['legacy', ...positionals];
    let maxCombinations;
    if (values['max-combinations'] !== undefined) {
      maxCombinations = Number(values['max-combinations']);
      if (!Number.isInteger(maxCombinations) || maxCombinations < 1) return usage('--max-combinations must be a positive integer');
    }
    const r = await runReport({ profile, base, head, repo: values.repo, summaryFile: values.summary, maxCombinations });
    stdout(`${r.markdown}\n`);
    return r.code;
  }
  return usage(`unknown command ${JSON.stringify(command)}`);
}
