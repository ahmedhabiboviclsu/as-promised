#!/usr/bin/env node
// Hook command for .kiro/hooks/redraft-on-source-change.json (disabled by default).
//   node power/scripts/redraft.mjs [file.source.md | policies/<name>.md] [--dry-run]
// The saved file arrives as JSON on stdin (Kiro) or as the first argument. Writes one
// <name>.draft.json into the drafts directory and nothing else. Never approves a rule.
import { ToolError } from '../server/errors.mjs';
import { pathFromEvent, redraftFile } from '../server/draft-hooks.mjs';

async function readEvent() {
  if (process.stdin.isTTY) return null;
  const text = await new Promise((resolveText) => {
    let data = '';
    const timer = setTimeout(() => resolveText(data), 2000);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { data += c; });
    process.stdin.on('end', () => { clearTimeout(timer); resolveText(data); });
    process.stdin.on('error', () => resolveText(data));
  });
  try { return JSON.parse(text); } catch { return null; }
}
const args = process.argv.slice(2);
const given = args.find((a) => !a.startsWith('--'));
const event = given ? null : await readEvent();
const file = given ?? pathFromEvent(event);
if (!file) {
  process.stderr.write('redraft: no file named by the hook event or the arguments\n');
  process.exit(1);
}
const cwd = typeof event?.cwd === 'string' && event.cwd !== '' ? event.cwd : process.cwd();
try {
  const r = redraftFile(file, { cwd, dryRun: args.includes('--dry-run') });
  process.stdout.write(r.lines.join('\n') + '\n');
  process.exit(r.exitCode);
} catch (e) {
  if (!(e instanceof ToolError)) throw e;
  process.stderr.write('redraft: ' + e.code + ': ' + e.message + '\n');
  process.exit(1);
}