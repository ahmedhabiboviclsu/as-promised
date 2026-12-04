// Wrapper run by .kiro/hooks/promise-audit-fixture.json on a protected fixture save.
// Runs the focused protected-promise test and appends one JSONL record to
// .runtime/evidence/promise-audit.jsonl (git-ignored). Exit code mirrors the test.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = ['later.policy.json', 'previous.review.json'];
const TEST = 'test/protected-promise.test.mjs';

// The hook event arrives as JSON on stdin. Absent or unparsable stdin is recorded as null,
// so a manual run is distinguishable from a real hook firing.
async function readEvent() {
  if (process.stdin.isTTY) return null;
  const text = await new Promise((resolve) => {
    let data = '';
    const timer = setTimeout(() => resolve(data), 2000);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => (data += c));
    process.stdin.on('end', () => {
      clearTimeout(timer);
      resolve(data);
    });
    process.stdin.on('error', () => resolve(data));
  });
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const event = await readEvent();

const hash = createHash('sha256');
const files = {};
for (const name of FIXTURES) {
  let bytes;
  try {
    bytes = readFileSync(join(root, 'test', 'fixtures', 'protected', name));
  } catch (e) {
    bytes = Buffer.from(`unreadable:${e.code}`);
  }
  files[name] = createHash('sha256').update(bytes).digest('hex');
  hash.update(name).update('\0').update(bytes).update('\0');
}

const run = spawnSync(process.execPath, ['--test', '--test-reporter=spec', TEST], {
  cwd: root,
  encoding: 'utf8',
  env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
});
const status = run.status ?? 1;
const diagnostic = `${run.stdout ?? ''}${run.stderr ?? ''}${run.error ? `\nspawn error: ${run.error.message}` : ''}`;

const record = {
  timestamp: new Date().toISOString(),
  result: status === 0 ? 'pass' : 'fail',
  exitCode: status,
  fixtureDigest: hash.digest('hex'),
  fixtureFiles: files,
  hookEvent: event && {
    name: event.hook_event_name ?? null,
    sessionId: event.session_id ?? null,
    file: event.tool_input?.path ?? event.file_path ?? event.path ?? null,
  },
  pid: process.pid,
  diagnostic,
};

const dir = join(root, '.runtime', 'evidence');
mkdirSync(dir, { recursive: true });
appendFileSync(join(dir, 'promise-audit.jsonl'), `${JSON.stringify(record)}\n`);

if (status !== 0) process.stderr.write(diagnostic);
else process.stdout.write(`protected promises upheld (${record.fixtureDigest.slice(0, 12)})\n`);
process.exit(status);
