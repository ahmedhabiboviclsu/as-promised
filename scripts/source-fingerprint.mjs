// Fingerprint the promise checker's source, public commands and root regression tests.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function filesUnder(relative) {
  const files = [];
  for (const entry of await readdir(join(root, relative), { withFileTypes: true })) {
    const name = relative + '/' + entry.name;
    if (entry.isDirectory()) files.push(...await filesUnder(name));
    else if (entry.isFile()) files.push(name);
  }
  return files;
}

const paths = (await Promise.all(['src', 'bin', 'test'].map(filesUnder))).flat().sort();
const lines = await Promise.all(paths.map(async (name) =>
  sha256(await readFile(join(root, name))) + '  ' + name
));
console.log(sha256(lines.join('\n') + '\n'));
