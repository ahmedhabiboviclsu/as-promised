import { execFileSync } from 'node:child_process';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildShell } from './shell-build.mjs';
import { bundleApi } from './bundle-api.mjs';

if (!process.argv[2]) throw new Error('Usage: node scripts/hosted-app/build.mjs <site-output-directory>');
const here = dirname(fileURLToPath(import.meta.url));
const output = resolve(process.argv[2]);
await mkdir(output, { recursive: true });
await Promise.all([buildShell(output), bundleApi(output)]);
execFileSync(process.execPath, [join(here, '../build-judge-demo.mjs'), join(output, 'shipping'), '--hosted']);
await writeFile(join(output, '.nojekyll'), '');

// Keep license notices with the browser distribution, including BrowserFS's bundled notices.
const packages = ['@noble/hashes','browserfs','buffer','path-browserify','base64-js','ieee754','async','lodash','pako'];
const licenses = await Promise.all(packages.map(async (name) =>
  name + '\n\n' + await readFile(join(here,'node_modules',name,'LICENSE'),'utf8')));
const license = await readFile(join(here,'../../LICENSE'),'utf8');
await writeFile(join(output,'licenses.txt'), [license,...licenses].join('\n\n'));
console.log('Built the full browser application and standalone shipping review in ' + output);
