#!/usr/bin/env node
// Write this Power's hook and agent files into ONE project, with the Power's absolute path in every command, so
// they resolve whatever working directory Kiro launches them from.
//
//   node <power>/scripts/install-kiro.mjs --target <project>            plan only (default): prints what would be written
//   node <power>/scripts/install-kiro.mjs --target <project> --apply    write the files that do not exist yet
//
// Files (all inside <project>/.kiro/):
//   hooks/loom-check-on-rule-save.json         enabled: read-only check when a rule book or its source is saved
//   hooks/loom-redraft-on-source-change.json   disabled: the owner enables it
//   agents/loom-drafter.json                   draft-only agent
//
// A file that exists is never overwritten, merged or deleted (identical content is reported as unchanged, anything
// else as a conflict and nothing at all is written). Nothing outside <project>/.kiro is touched: not the Power, not
// the user's global Kiro settings. No git, no network. Exit 0 plan or applied, 1 conflict, 2 usage.
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentDocument, hookDocuments, serialize } from './kiro-config.mjs';

const powerDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function plan(target) {
  const project = realpathSync(resolve(target));
  if (!lstatSync(project).isDirectory()) throw new Error(`${project} is not a directory`);
  const options = { mode: 'absolute', powerDir: realpathSync(powerDir) };
  const hooks = hookDocuments(options);
  const entries = [
    ['.kiro/hooks/loom-check-on-rule-save.json', serialize(hooks['check-on-rule-save.json'])],
    ['.kiro/hooks/loom-redraft-on-source-change.json', serialize(hooks['redraft-on-source-change.json'])],
    ['.kiro/agents/loom-drafter.json', serialize(agentDocument(options))],
  ].map(([rel, text]) => {
    const abs = join(project, ...rel.split('/'));
    let action = 'create';
    if (existsSync(abs) || isLink(abs)) {
      const st = lstatSync(abs);
      action = st.isFile() && !st.isSymbolicLink() && readFileSync(abs, 'utf8') === text ? 'unchanged' : 'conflict';
    }
    return { path: rel, abs, text, action };
  });
  return { project, powerDir: options.powerDir, entries };
}

const isLink = (p) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };

export function apply(p) {
  if (p.entries.some((e) => e.action === 'conflict')) return [];
  const written = [];
  for (const e of p.entries) {
    if (e.action !== 'create') continue;
    mkdirSync(dirname(e.abs), { recursive: true });
    writeFileSync(e.abs, e.text, { flag: 'wx' });
    written.push(e.path);
  }
  return written;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--target');
  const target = at >= 0 ? args[at + 1] : undefined;
  const unknown = args.filter((a, i) => !(a === '--apply' || a === '--target' || i === at + 1));
  if (!target || unknown.length > 0) {
    process.stderr.write('usage: node install-kiro.mjs --target <project> [--apply]\n');
    process.exit(2);
  }
  try {
    const p = plan(target);
    const doApply = args.includes('--apply');
    const written = doApply ? apply(p) : [];
    for (const e of p.entries) process.stdout.write(`${doApply && written.includes(e.path) ? 'wrote' : e.action}: ${e.path}\n`);
    const conflicts = p.entries.filter((e) => e.action === 'conflict');
    if (conflicts.length > 0) {
      process.stderr.write(`install-kiro: ${conflicts.length} file(s) already exist with other content; nothing was written. Merge by hand.\n`);
      process.exit(1);
    }
    process.stdout.write(`${doApply ? 'applied' : 'plan only (add --apply to write)'}: commands name ${p.powerDir}\n`);
  } catch (e) {
    process.stderr.write(`install-kiro: ${e.message}\n`);
    process.exit(2);
  }
}
