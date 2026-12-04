#!/usr/bin/env node
// One front door for As Promised. A command runs its module entry in this process
// (see bin/lib/run.mjs), so behavior, flags and exit codes match running that entry
// directly and a one-case command starts no second Node process. Only the registry and
// the module a command needs are imported. Help, status, demo and test live in
// bin/lib/meta.mjs and load only when asked for. Nothing here reimplements module logic.
import { route } from './lib/registry.mjs';

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 12)) {
  process.stderr.write(`as-promised needs Node.js 22.12 or later (found ${process.versions.node}).\n`);
  process.exit(2);
}

let argv = process.argv.slice(2);
let code = 0;
let handled = false;

// Public command words (list, query, quote, decide <booking id>, ...) are answered first by the lazily
// loaded public adapter, before the historical aliases. For any other argv it reads and writes nothing.
// "native <cmd>" requests the native form, and words the adapter does not own fall through below.
if (argv.length > 0) {
  const pub = await (await import('./public-entry.mjs')).dispatchPublic(argv);
  if (pub.matched) {
    if (pub.stdout) process.stdout.write(pub.stdout);
    if (pub.stderr) process.stderr.write(pub.stderr);
    code = pub.exit;
    handled = true;
  } else if (pub.nativeArgv) {
    argv = pub.nativeArgv;
  }
}
const [first, ...rest] = argv;

if (handled) {
  // answered by the public adapter
} else if (first === undefined || ['help', '--help', '-h'].includes(first)) {
  const meta = await import('./lib/meta.mjs');
  process.stdout.write(meta.usage());
  code = first === undefined ? 2 : 0;
} else if (['version', '--version', '-v'].includes(first)) {
  process.stdout.write(`${(await import('./lib/meta.mjs')).version()}\n`);
} else if (first === 'status') {
  code = (await import('./lib/meta.mjs')).status();
} else if (first === 'power') {
  code = (await import('./lib/meta.mjs')).power(rest);
} else if (first === 'demo') {
  code = (await import('./lib/meta.mjs')).demo();
} else if (first === 'test') {
  code = (await import('./lib/meta.mjs')).runTests(rest);
} else {
  const r = route(argv);
  if (r.special === 'booking') {
    code = await (await import('./lib/booking.mjs')).decideBooking(r.id);
  } else if (r.name) {
    code = await (await import('./lib/run.mjs')).runCommand(r.name, r.args);
  } else if (r.usage) {
    process.stderr.write(r.usage);
    code = 2;
  } else {
    const meta = await import('./lib/meta.mjs');
    process.stderr.write(`as-promised: unknown command "${first}"\n\n${meta.usage()}`);
    code = 2;
  }
}
// Do not call process.exit: a server entry ("start", an MCP server) keeps running.
if (code) process.exitCode = code;
