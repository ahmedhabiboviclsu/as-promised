// Runs a module entry file for the front door and for the installed bin shims.
//
// Default: in this process. process.argv is rewritten to what the entry would see if
// it were started directly (node <entry> ...args), then the entry is imported. Its own
// "run only when started directly" guard, exit code and stdin/stdout handling behave
// exactly as they do natively, and no second Node process is started.
// LOOM_SPAWN=1 restores the old behavior: one child Node process per command.
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { ROOT, COMMANDS, entryOf, missingMessage, route } from './registry.mjs';

/** Exit code 3 means the install, or an optional module, is incomplete. */
export const EXIT_INCOMPLETE = 3;

export async function runEntry(file, args) {
  if (process.env.LOOM_SPAWN === '1') {
    const { spawnSync } = await import('node:child_process');
    const r = spawnSync(process.execPath, [file, ...args], { stdio: 'inherit' });
    if (r.error) {
      process.stderr.write(`as-promised: cannot run ${file}: ${r.error.message}\n`);
      return 1;
    }
    return r.status ?? 1;
  }
  process.argv = [process.argv[0], realpathSync(file), ...args];
  await import(pathToFileURL(file).href);
  return process.exitCode ?? 0;
}

/** Run one registered command by name. Missing entry: message on stderr and exit 3. */
export async function runCommand(name, args) {
  const file = entryOf(name);
  if (!file) {
    process.stderr.write(missingMessage(name));
    return EXIT_INCOMPLETE;
  }
  return runEntry(file, args);
}

/** Entry used by the small installed bins: `node bin/<shim>.mjs args` runs one registered command. */
export async function shim(name, extraArgs = []) {
  const code = await runCommand(name, [...extraArgs, ...process.argv.slice(2)]);
  if (code) process.exitCode = code;
}

export { ROOT, COMMANDS, route };
