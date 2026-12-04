// Feature calls run against the same request handlers as the local server.
// Ordinary assets and user-initiated external requests use the browser's fetch unchanged.
const site = new URL('./', import.meta.url);
const networkFetch = globalThis.fetch.bind(globalThis);

globalThis.fetch = async function hostedFetch(input, init) {
  const url = new URL(input instanceof Request ? input.url : input, document.baseURI);
  if (url.origin !== site.origin) return networkFetch(input, init);
  const path = url.pathname.startsWith(site.pathname)
    ? '/' + url.pathname.slice(site.pathname.length)
    : url.pathname;
  if (!path.startsWith('/api/')) return networkFetch(input, init);

  const request = new Request(input, init);
  if (path === '/api/capabilities' || path.startsWith('/api/samples/') || path.startsWith('/api/public-calculation/m/')) {
    if (!['GET', 'HEAD'].includes(request.method)) {
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
    }
    return networkFetch(new URL(path.slice(1) + url.search, site), request);
  }
  const { handleHostedRequest } = await import('./hosted-api.mjs');
  return handleHostedRequest(request, path);
};

await import('./js/app.mjs');
