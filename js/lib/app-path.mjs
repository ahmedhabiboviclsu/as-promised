// The static shell declares the installation directory relative to each route's index.
const rootMeta = globalThis.document?.querySelector?.('meta[name="app-root"]');
export const hosted = Boolean(rootMeta);
export const appRoot = hosted ? new URL(rootMeta.content, document.URL).pathname : '/';
export const appPath = (path) => appRoot.slice(0, -1) + path;

// Local review desks also accept relative links. Published links carry the full site address.
export const shareUrl = (path, origin = hosted ? location.origin : '') => origin + appPath(path);
