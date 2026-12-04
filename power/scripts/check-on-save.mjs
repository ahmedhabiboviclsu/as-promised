#!/usr/bin/env node
// Hook command for .kiro/hooks/check-on-rule-save.json.
//   node power/scripts/check-on-save.mjs [file] [--json]
// Read-only: checks a saved rule book (rulebooks/<name>.json) or its labeled source (policies/<name>.md,
// <name>.source.md) and prints findings. Exit 1 for an error: a book that does not load, a source sentence
// that differs from an approved rule, or an approved promise that the later policy reverses. Other
// findings (undecided or missing-input promises, draft rules) are reported for the owner and exit 0.
import { ToolError } from '../server/errors.mjs';
import { checkSavedFile, pathFromEvent } from '../server/draft-hooks.mjs';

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
  process.stderr.write('check: no file named by the hook event or the arguments\n');
  process.exit(1);
}
const cwd = typeof event?.cwd === 'string' && event.cwd !== '' ? event.cwd : process.cwd();
try {
  const r = checkSavedFile(file, { cwd });
  process.stdout.write(args.includes('--json') ? JSON.stringify({ exitCode: r.exitCode, report: r.report }, null, 2) + '\n' : r.lines.join('\n') + '\n');
  process.exit(r.exitCode);
} catch (e) {
  if (!(e instanceof ToolError)) throw e;
  process.stderr.write('check: ' + e.code + ': ' + e.message + '\n');
  process.exit(1);
}