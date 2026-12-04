// Slow-path commands of the front door: help, status, demo, power, test.
// Loaded only when one of these commands runs, never on a one-case fast path.
// `demo` and `test` spawn child Node processes on purpose: they exercise each
// entry the way a user would, and isolate the suites from each other.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ALIASES, COMMANDS, MODULES, ROOT, entryOf } from './registry.mjs';

const p = (...parts) => join(ROOT, ...parts);
export const version = () => JSON.parse(readFileSync(p('package.json'), 'utf8')).version;

// Files every install must contain. `status` checks them. Optional sibling modules
// are reported separately and never counted as present unless their entry exists.
const REQUIRED = [
  ['promise checker', ['src/audit.mjs', 'bin/promise-audit.mjs']],
  ['web app', ['web/server.mjs', 'web/public/index.html', 'web/public/js/app.mjs']],
  ['finite', ['finite/cli.mjs']],
  ['calculations', ['calculations/cli.js', 'calculations/examples/booking.json']],
  ['interchange', ['interchange/bin/interchange.js', 'interchange/fixtures/png-1.0-ihdr.csv']],
  ['integration', ['integration/bin/loom-integrate.mjs', 'integration/bin/loom-policy.mjs', 'integration/bin/pr-review.mjs', 'integration/runtime/guard-hook.mjs', 'integration/templates/github-workflow.yml', 'integration/templates/kiro-hook.json', 'integration/templates/guard.policy.json', 'integration/templates/guard.config.json', 'integration/examples/policy.json']],
  ['power', ['power/plugin.json', 'power/mcp.json', 'power/server/index.mjs', 'power/scripts/handshake.mjs', 'power/skills/check-promise/SKILL.md']],
];

function run(file, args, opts = {}) {
  const r = spawnSync(process.execPath, [file, ...args], { stdio: 'inherit', ...opts });
  if (r.error) {
    process.stderr.write(`as-promised: cannot run ${file}: ${r.error.message}\n`);
    return 1;
  }
  return r.status ?? 1;
}

const capture = (file, args, opts = {}) => spawnSync(process.execPath, [file, ...args], { encoding: 'utf8', cwd: ROOT, maxBuffer: 16 * 1024 * 1024, ...opts });

export function incomplete(what) {
  process.stderr.write(`as-promised: this install is incomplete. Missing: ${what}. Reinstall the package or restore the file. Run "as-promised status".\n`);
  return 3;
}

export function usage() {
  const lines = Object.entries(COMMANDS).map(([n, m]) => `  ${n.padEnd(22)}${m.help}`);
  return `as-promised ${version()}  (Node ${process.versions.node})

Usage: as-promised <command> [args]

${lines.join('\n')}
  decide BOOKING        Guided refund desk decision for one booking id (offline JSON). Other forms run "finite decide".
  list|query|explain|drift|preview|approve
                        Workspace rule book commands (same as "workspace <word>")
  expenses <sub>        quote | compare | compare-expenses (same as quote / compare-expenses)
  mcp <sub>             workspace | workspace-draft | power: MCP servers on stdio
  power                 Kiro Power: power path | power handshake | power self-check
  demo                  Run the judges demo against bundled samples (offline, read-only)
  test                  Run every suite: test [--verbose] [--require-prereqs] [--require-all] [--only a,b]
  status                Check required modules and list optional modules (exit 1 if a required one is missing)
  version               Print the version

Aliases: ${Object.entries(ALIASES).map(([a, t]) => `${a}=${t.join(' ')}`).join(', ')}
Not delivered yet means exit 3 with the missing path. Other exit codes follow the underlying command (2 is a usage or input error).
Full list and performance notes: docs/ENTRY-POINTS.md
`;
}

export function status() {
  let missingAny = false;
  for (const [name, files] of REQUIRED) {
    const missing = files.filter((f) => !existsSync(p(...f.split('/'))));
    if (missing.length) missingAny = true;
    process.stdout.write(`${name.padEnd(18)}${missing.length ? `MISSING ${missing.join(', ')}` : 'present'}\n`);
  }
  process.stdout.write('\nOptional modules (reported, never faked):\n');
  for (const [mod, meta] of Object.entries(MODULES)) {
    if (meta.required) continue;
    // A registry entry may name the directories it lives in (typed-eval lives in typed/); otherwise it is its own directory.
    const dirs = meta.modules ?? [mod];
    const cmds = Object.keys(COMMANDS).filter((c) => (COMMANDS[c].modules ?? []).some((m) => dirs.includes(m)));
    const found = cmds.filter((c) => entryOf(c));
    const dirPresent = dirs.every((d) => existsSync(p(d)));
    const state = !dirPresent ? 'not delivered' : found.length ? `entries: ${found.join(', ')}` : 'directory present, no command entry yet';
    process.stdout.write(`${mod.padEnd(18)}${state}\n`);
  }
  return missingAny ? 1 : 0;
}

export function power(args) {
  const [sub = 'path', ...rest] = args;
  const server = p('power', 'server', 'index.mjs');
  const handshake = p('power', 'scripts', 'handshake.mjs');
  if (!existsSync(server)) return incomplete('power/server/index.mjs');
  if (sub === 'path') {
    process.stdout.write(`${p('power')}\n`);
    return 0;
  }
  if (sub === 'handshake') return existsSync(handshake) ? run(handshake, rest) : incomplete('power/scripts/handshake.mjs');
  if (sub === 'self-check') return run(server, ['--self-check']);
  process.stderr.write('Usage: as-promised power [path|handshake|self-check]\n');
  return 2;
}

export const runTests = (rest) => (existsSync(p('scripts', 'test-all.mjs')) ? run(p('scripts', 'test-all.mjs'), rest) : incomplete('scripts/test-all.mjs'));

export function demo() {
  const gone = REQUIRED.flatMap(([, files]) => files).filter((f) => !existsSync(p(...f.split('/'))));
  if (gone.length) return incomplete(gone.join(', '));
  let failed = 0;
  const step = (title, ok, detail) => {
    process.stdout.write(`\n[${ok ? 'ok' : 'FAIL'}] ${title}\n`);
    if (detail) process.stdout.write(`${detail.replace(/^/gm, '     ')}\n`);
    if (!ok) failed += 1;
  };
  const json = (r) => {
    try {
      return JSON.parse(r.stdout);
    } catch {
      return null;
    }
  };
  process.stdout.write(`As Promised demo. Offline, read-only, bundled fictional data.\n`);

  // 1. Promise check on the shipping samples.
  const a = capture(p('bin', 'promise-audit.mjs'), [p('samples', 'previous.review.json'), p('samples', 'later.policy.json')]);
  try {
    const { cases } = JSON.parse(a.stdout);
    const detail = cases
      .map((c) => `${c.id.padEnd(24)} ${c.status.padEnd(9)} expected ${c.expected}, actual ${c.actual}  [${c.deciding.map((d) => d.id).join(', ')}]`)
      .join('\n');
    const rev = cases.find((c) => c.status === 'reversed');
    const quote = rev?.deciding[0] ? `\nReversal ${rev.id}: ${rev.deciding[0].id}: "${rev.deciding[0].source}"` : '';
    step('Promise check (late, standard, remote delivery)', a.status === 0 && Boolean(rev), detail + quote);
  } catch (e) {
    step('Promise check', false, a.stderr || e.message);
  }

  // 2. Finite decision table: every combination of the shipping exhibit gets exactly one outcome.
  const fin = capture(p('finite', 'cli.mjs'), ['analyze', 'exhibit:shipping']);
  const fj = json(fin);
  step('Finite table analysis (shipping exhibit)', fin.status === 0 && fj?.ok === true && fj.total === 8 && fj.counts?.decided === 8, fj ? `${fj.total} combinations, ${fj.counts.decided} decided, ${fj.counts.undecided} undecided, ${fj.counts.conflict} in conflict` : fin.stderr);

  // 3. PNG 1.0 decision table.
  const png = capture(p('interchange', 'bin', 'interchange.js'), ['png']);
  const tail = png.stdout.trim().split('\n').pop();
  step('PNG 1.0 colour type / bit depth table', png.status === 0 && /15 allowed, 10 rejected, 25 total/.test(tail), tail);

  const tmp = mkdtempSync(join(tmpdir(), 'loom-demo-'));
  try {
    // 4. Exact calculation: $30 booking, 2 of 3 hours unused.
    const facts = join(tmp, 'facts.json');
    writeFileSync(facts, JSON.stringify({ price: '30.00 USD', hoursBooked: '3 h', hoursUnused: '2 h', community: false }));
    const c = capture(p('calculations', 'cli.js'), ['run', p('calculations', 'examples', 'booking.json'), facts]);
    const display = json(c)?.display ?? null;
    step('Calculation: booking refund', c.status === 0 && display === '20.00 USD', display ? `private booking refund: ${display}` : c.stderr);

    // 5. Opt-in Kiro guard: install into a scratch project, then replay two synthetic hook events.
    const proj = join(tmp, 'project');
    mkdirSync(proj);
    const set = capture(p('integration', 'bin', 'loom-integrate.mjs'), ['setup', '--target', proj, '--kiro-guard', '--apply']);
    const hook = join(proj, 'loom', 'guard', 'guard-hook.mjs');
    const ev = (name) => readFileSync(p('integration', 'examples', 'events', name), 'utf8');
    const okEdit = existsSync(hook) ? capture(hook, [], { cwd: proj, input: ev('team-setting-edit.json') }) : null;
    const badEdit = existsSync(hook) ? capture(hook, [], { cwd: proj, input: ev('protected-expectation-edit.json') }) : null;
    step(
      'Workflow guard (team setting allowed, expected outcome blocked)',
      set.status === 0 && okEdit?.status === 0 && badEdit?.status === 2,
      `team setting edit: exit ${okEdit?.status}; edit to an expected outcome: exit ${badEdit?.status} (2 = blocked)\n${(badEdit?.stderr ?? set.stderr ?? '').trim().split('\n')[0]}`,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  // 6. Kiro Power over stdio MCP.
  const h = capture(p('power', 'scripts', 'handshake.mjs'), []);
  const hj = json(h);
  step('Kiro Power (MCP over stdio)', h.status === 0 && hj?.ok && hj.example?.status === 'reversed', hj ? `tools: ${hj.tools.join(', ')}\n${hj.example.summary}` : h.stderr);

  process.stdout.write(`\n${failed ? `${failed} step(s) failed.` : 'All demo steps passed.'}\nNext: as-promised start   (web app at http://127.0.0.1:4170/)\n`);
  return failed ? 1 : 0;
}
