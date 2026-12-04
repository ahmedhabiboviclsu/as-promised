import { sha256 } from '@noble/hashes/sha2.js';
import { Buffer } from 'buffer/index.js';

export function createHash(algorithm) {
  if (algorithm !== 'sha256') throw new Error(`Unsupported digest: ${algorithm}`);
  const hash = sha256.create();
  return {
    update(data, encoding) {
      hash.update(typeof data === 'string' ? Buffer.from(data, encoding) : data);
      return this;
    },
    digest(encoding) {
      const bytes = Buffer.from(hash.digest());
      if (encoding === 'base64url') return bytes.toString('base64').replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
      return encoding ? bytes.toString(encoding) : bytes;
    },
  };
}
export const randomBytes = (length) => Buffer.from(crypto.getRandomValues(new Uint8Array(length)));
export const tmpdir = () => '/tmp';
export function fileURLToPath(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'file:') throw new Error('Expected a packaged file URL');
  return decodeURIComponent(parsed.pathname);
}
export const pathToFileURL = (path) => new URL(path.split('/').map(encodeURIComponent).join('/'), 'file:///');
export function execFileSync() {
  throw new Error('Local Git subprocesses require the downloaded app. Use a public GitHub revision for this check.');
}
