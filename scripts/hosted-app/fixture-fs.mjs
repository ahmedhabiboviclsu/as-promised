// Package files preserve their exact source text. Generated import starters use
// a private in-memory filesystem, destroyed when the browser tab is closed.
import BrowserFS from 'browserfs/dist/browserfs.min.js';
import path from 'path-browserify';
import { Buffer } from 'buffer/index.js';
import files from 'as-promised:fixture-files';
import { fileURLToPath } from './node-helpers.mjs';

BrowserFS.initialize(new BrowserFS.FileSystem.InMemory());
const disk = BrowserFS.BFSRequire('fs');
const nameOf = (value) => value instanceof URL ? fileURLToPath(value) : value;

export function mkdirSync(value, options) {
  const name = nameOf(value);
  if (options?.recursive) {
    if (disk.existsSync(name)) return;
    mkdirSync(path.dirname(name), options);
  }
  disk.mkdirSync(name, typeof options === 'number' ? options : undefined);
}
mkdirSync('/tmp');
for (const [file, text] of Object.entries(files)) {
  mkdirSync(path.dirname(file), { recursive: true });
  disk.writeFileSync(file, text, 'utf8');
}

export const existsSync = (value) => disk.existsSync(nameOf(value));
export const statSync = (value) => {
  const stat = disk.statSync(nameOf(value));
  stat.mtimeMs = stat.mtime.getTime();
  return stat;
};
export const lstatSync = statSync;
export function readdirSync(value, options) {
  const dir = nameOf(value);
  const names = disk.readdirSync(dir);
  if (!options?.withFileTypes) return names;
  return names.map((name) => Object.assign(disk.statSync(path.join(dir, name)), { name }));
}
export function readFileSync(value, encoding) {
  const bytes = disk.readFileSync(nameOf(value));
  const buf = Buffer.from(bytes);
  return encoding ? buf.toString(typeof encoding === 'string' ? encoding : encoding.encoding) : buf;
}
export function writeFileSync(value, contents, options) {
  disk.writeFileSync(nameOf(value), typeof contents === 'string' ? contents : BrowserFS.BFSRequire('buffer').Buffer.from(contents), options);
}
export function mkdtempSync(prefix) {
  const name = prefix + crypto.randomUUID();
  mkdirSync(name);
  return name;
}
export function rmSync(value, options = {}) {
  const name = nameOf(value);
  if (options.force && !disk.existsSync(name)) return;
  if (disk.statSync(name).isDirectory()) {
    if (options.recursive) for (const f of disk.readdirSync(name)) rmSync(path.join(name, f), options);
    disk.rmdirSync(name);
  } else disk.unlinkSync(name);
}
export const readFile = async (...args) => readFileSync(...args);
export const readdir = async (...args) => readdirSync(...args);
