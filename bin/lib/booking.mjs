// `as-promised decide BOOKING`: one booking through the guided desk, offline.
//
// Imports only guided/handler.mjs (and what it loads). The model provider is forced to
// null, so no environment key is read and no model call can happen. Prints the desk
// view that GET /api/guided/desk?booking=ID returns, as JSON.
// Exit: 0 decided, 1 no single decision or data unusable, 2 unknown booking or bad id, 3 guided not delivered.
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { abs } from './registry.mjs';

export async function decideBooking(id) {
  const file = abs('guided/handler.mjs');
  if (!existsSync(file)) {
    process.stderr.write('as-promised: "decide BOOKING" needs module guided (guided/handler.mjs), which is not delivered.\n');
    return 3;
  }
  const { createGuidedHandler } = await import(pathToFileURL(file).href);
  const handler = createGuidedHandler({ provider: null });
  const out = await handler.handle({ method: 'GET', url: `/api/guided/desk?booking=${encodeURIComponent(id)}`, headers: {}, remote: 'cli' });
  if (!out) {
    process.stderr.write('as-promised: the guided handler did not answer.\n');
    return 1;
  }
  const body = JSON.parse(out.body);
  if (out.status !== 200) {
    process.stderr.write(`as-promised: ${body.error?.message ?? 'request failed'} (${body.error?.code ?? out.status})\n`);
    return out.status === 404 || out.status === 400 ? 2 : 1;
  }
  process.stdout.write(`${JSON.stringify(body, null, 2)}\n`);
  return body.outcome == null ? 1 : 0;
}
