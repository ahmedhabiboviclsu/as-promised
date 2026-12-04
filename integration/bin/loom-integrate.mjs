#!/usr/bin/env node
// Opt-in installer and verifier for the integration templates.
//
//   loom-integrate setup  --target DIR (--kiro-guard | --github-review | --power-recipes)... [options]
//   loom-integrate verify --target DIR [--mcp] [options]
//
// Exit codes (same meaning everywhere): 0 ok, 1 finding (verify failed), 2 usage or unsafe target,
// 3 could not run. A setup dry run exits 0.
import { parseArgs } from 'node:util';
import { EXIT } from '../runtime/codes.mjs';
import { apply, notes, plan, SetupError } from '../src/setup.mjs';
import { renderText, verify } from '../src/verify.mjs';

const USAGE = `usage:
  loom-integrate.mjs setup  --target DIR (--kiro-guard | --github-review | --power-recipes)... [options]
  loom-integrate.mjs verify --target DIR [--mcp] [options]

setup components (nothing is installed unless you name one):
  --kiro-guard         local Kiro PreToolUse guard, its policy, config, manifest and runtime
  --github-review      read-only pull-request workflow (promise review and protected-file report)
  --power-recipes      sample recipes for domain owners, copied to loom/recipes/

options:
  --policy-path P      project-relative policy file that holds expected outcomes (default policy.json)
  --protect P          extra approved file or folder (folder ends in /) to protect; repeatable.
                       rulebooks/, calculation-policies/ and policies/ are always protected
  --draft-dir D        draft area, inert and never protected (default .loom-drafts)
  --loom-dir D         where the As Promised checkout lives on the base branch (default tools/loom), workflow only
  --fail-on-protected  workflow fails when a pull request changes a protected file (default: report only)
  --apply              (setup) write the files. Without it, only print the plan
  --mcp                (verify) also run the read-only Power calls from the recipes
  --power-dir D        (verify) Power folder (default: the power/ folder of this checkout)
  --recipes D          (verify) recipe folder (default: <target>/loom/recipes, else the bundled samples)
  --json               print JSON

Existing files are never overwritten.`;

const fail = (msg) => { process.stderr.write(`${msg}\n\n${USAGE}\n`); process.exit(EXIT.USAGE); };

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === undefined || cmd === '--help' || cmd === '-h' || cmd === 'help') {
  process.stdout.write(`${USAGE}\n`);
  process.exit(cmd === undefined ? EXIT.USAGE : EXIT.OK);
}
if (cmd !== 'setup' && cmd !== 'verify') fail(`unknown command ${cmd}`);

let values;
try {
  ({ values } = parseArgs({
    args: rest, strict: true,
    options: {
      target: { type: 'string' }, 'kiro-guard': { type: 'boolean' }, 'github-review': { type: 'boolean' }, 'power-recipes': { type: 'boolean' },
      'policy-path': { type: 'string' }, 'loom-dir': { type: 'string' }, protect: { type: 'string', multiple: true }, 'draft-dir': { type: 'string' },
      'fail-on-protected': { type: 'boolean' }, apply: { type: 'boolean' }, json: { type: 'boolean' },
      mcp: { type: 'boolean' }, 'power-dir': { type: 'string' }, recipes: { type: 'string' },
    },
  }));
} catch (e) { fail(e.message); }

try {
  if (cmd === 'verify') {
    const r = await verify({ target: values.target, policyPath: values['policy-path'], protect: values.protect, draftDir: values['draft-dir'], mcp: values.mcp, powerDir: values['power-dir'], recipesDir: values.recipes });
    process.stdout.write(values.json ? `${JSON.stringify(r, null, 2)}\n` : renderText(r));
    process.exitCode = r.exit;
  } else {
    const components = ['kiro-guard', 'github-review', 'power-recipes'].filter((c) => values[c]);
    const p = plan({
      target: values.target, components, policyPath: values['policy-path'], loomDir: values['loom-dir'],
      protect: values.protect, draftDir: values['draft-dir'], failOnProtected: values['fail-on-protected'],
    });
    const written = values.apply ? apply(p) : [];
    const out = {
      mode: values.apply ? 'apply' : 'dry-run',
      target: p.target,
      files: p.entries.map(({ component, path, action }) => ({ component, path, action })),
      written,
      notes: notes(p),
    };
    if (values.json) process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
    else {
      process.stdout.write(`${out.mode} for ${out.target}\n`);
      for (const f of out.files) process.stdout.write(`  ${f.action.padEnd(20)} ${f.path}\n`);
      for (const n of out.notes) process.stdout.write(`note: ${n}\n`);
      if (!values.apply) process.stdout.write('Nothing was written. Re-run with --apply to create the files marked "create".\n');
    }
  }
} catch (e) {
  if (e instanceof SetupError) fail(e.message);
  throw e;
}