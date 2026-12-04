// Teardown helpers for test files that own a browser, a local HTTP server or a temporary directory.
//
// release() runs every step even when an earlier one fails. Setup can stop part way (a browser that never started, a server
// that is listening while the browser launch throws), and a close can fail. Each owned resource gets its own step, so a failed
// browser close still closes the server and removes the directory. The first error is rethrown after all steps have run.
//
// closeServer() stops listening and drops open keep-alive connections, so a listener is never left behind by a test that failed
// before its browser started. A server that never listened is already closed and resolves at once.

/** Runs each step in order. Every step runs; the first error is rethrown at the end. */
export async function release(...steps) {
  let first = null;
  for (const step of steps) {
    try {
      await step();
    } catch (err) {
      first ??= err;
    }
  }
  if (first) throw first;
}

/** Stops an HTTP server and resolves once it has closed. Accepts undefined, so a skipped setup needs no guard. */
export function closeServer(server) {
  return new Promise((ok) => {
    if (!server?.listening) {
      ok();
      return;
    }
    server.close(() => ok());
    server.closeAllConnections?.();
  });
}
