export { Buffer } from 'buffer/index.js';

// The bundled handlers run in an isolated copy of the published project.
export const process = { env: {}, argv: [], platform: 'browser', cwd: () => '/app' };
