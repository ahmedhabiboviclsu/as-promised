// The prebuilt offline runtimes (offline-runtime/build.mjs). Checks the manifest against the input hashes of the checkout, the
// inline-script safety of both scripts, the public worksheet exports, the served route, and the standard CLI exports that embed them.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { MANIFEST_PATH, TARGETS, checkOfflineRuntimes, escapeInline } from '../offline-runtime/build.mjs';
import * as worksheet from '../typed/public-author-browser.mjs';
import { GENERATED_RUNTIMES } from '../web/features/public-calculation-api.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = path.join(ROOT, 'bin', 'as-promised.mjs');
const CLOSE_OR_OPEN = /<\/script|<script|<!--/i;
const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), 'loom-offline-')); made.push(d); return d; };
const repo = (p) => readFileSync(path.join(ROOT, ...p.split('/')));
const run = (cwd, ...argv) => spawnSync(process.execPath, [ENTRY, ...argv], { cwd, encoding: 'utf8' });

// ---- freshness by input hashes ---------------------------------------------------------------------------------------

test('the manifest matches the checkout: every input, the builder and both outputs have the hash the build recorded', async () => {
  const r = await checkOfflineRuntimes();
  assert.deepEqual(r.problems, []);
  assert.equal(r.ok, true);
});

test('an edit to a transitive source, a new import, a changed output and a missing input each make the check fail', async () => {
  const edited = await checkOfflineRuntimes({ read: (p) => (p === 'typed/public-runtime.mjs' ? Buffer.concat([repo(p), Buffer.from('\n// edit\n')]) : repo(p)) });
  assert.equal(edited.ok, false);
  assert.ok(edited.problems.some((m) => /typed\/public-runtime\.mjs changed since the build/.test(m)), edited.problems.join('\n'));

  const added = await checkOfflineRuntimes({
    read: (p) => (p === 'public-calculation/offline-app.mjs' ? Buffer.concat([Buffer.from("import { x } from '../typed/public-review-engine.mjs';\n"), repo(p)]) : repo(p)),
  });
  assert.ok(added.problems.some((m) => /typed\/public-review-engine\.mjs is imported now but was not in the build/.test(m)), added.problems.join('\n'));

  const output = TARGETS.find((t) => t.id === 'consultation').output;
  const outChanged = await checkOfflineRuntimes({ read: (p) => (p === output ? Buffer.concat([repo(p), Buffer.from('\n')]) : repo(p)) });
  assert.ok(outChanged.problems.some((m) => m.startsWith(`${output} does not match`)), outChanged.problems.join('\n'));

  const gone = await checkOfflineRuntimes({ read: (p) => { if (p === 'typed/public-author-browser.mjs') throw new Error('gone'); return repo(p); } });
  assert.ok(gone.problems.some((m) => /typed\/public-author-browser\.mjs is missing/.test(m)), gone.problems.join('\n'));

  const manifest = await checkOfflineRuntimes({ read: (p) => (p === MANIFEST_PATH ? Buffer.from('{not json') : repo(p)) });
  assert.equal(manifest.ok, false);
  assert.ok(manifest.problems[0].includes(MANIFEST_PATH), manifest.problems[0]);
});

// ---- inline-script safety and classic-script compilation ----------------------------------------------------------------

test('both prebuilt scripts contain no close tag, open tag or HTML comment in any letter case, and compile as classic scripts', () => {
  for (const t of TARGETS) {
    const text = readFileSync(path.join(ROOT, ...t.output.split('/')), 'utf8');
    assert.equal(CLOSE_OR_OPEN.exec(text), null, `${t.output} has an inline-script token`);
    assert.doesNotThrow(() => new vm.Script(text, { filename: t.output }), `${t.output} compiles as a classic script`);
    assert.ok(text.length > 1_000, `${t.output} is a full script`);
    assert.ok(t.id === 'worksheet-ui' || text.length > 10_000, `${t.output} is a full bundle`);
  }
});

test('escapeInline keeps the value of a string that held a close tag, and changes no other text', () => {
  const { text, escaped } = escapeInline('var s = "</SCRIPT><!--";\nvar t = "<b>";');
  assert.equal(escaped, 2);
  assert.doesNotMatch(text, CLOSE_OR_OPEN);
  assert.equal(vm.runInNewContext(`${text}; s`), '</SCRIPT><!--');
  assert.equal(vm.runInNewContext(`${text}; t`), '<b>');
  assert.deepEqual(escapeInline('var n = 1;'), { text: 'var n = 1;', escaped: 0 });
});

// ---- the worksheet runtime -------------------------------------------------------------------------------------------------

test('the worksheet runtime defines all the worksheet exports, ready at once, with no module registry', async () => {
  const text = repo('typed/generated/worksheet-runtime.js').toString('utf8');
  const ctx = { URL, TextEncoder, TextDecoder, Blob, crypto: globalThis.crypto, console };
  vm.createContext(ctx);
  new vm.Script(text, { filename: 'worksheet-runtime.js' }).runInContext(ctx);
  const G = ctx.LoomPublicTyped;
  assert.equal(G.format, 'loom-public-typed-bundle-1');
  assert.equal(G.entry, 'typed/public-author-browser.mjs');
  assert.equal(G.modules, 24);
  const names = Object.keys(worksheet).sort();
  assert.ok(names.includes('templateEol'), 'the browser API includes template line-ending support');
  assert.equal(names.length, 51, 'the complete worksheet API includes the template helper');
  assert.deepEqual(Object.keys(G.api).sort(), names);
  for (const n of names) assert.equal(typeof G.api[n], typeof worksheet[n], n);
  assert.equal(await G.ready, G.api, 'ready resolves to the same exports');
  assert.equal(typeof G.api.compilePublicTyped, 'function');
});

// ---- the served route and the standard CLI -------------------------------------------------------------------------------------

test('the calculator API serves exactly the generated scripts the exports embed, by name', () => {
  assert.deepEqual(Object.keys(GENERATED_RUNTIMES).sort(), TARGETS.map((t) => t.output).sort());
  for (const p of Object.keys(GENERATED_RUNTIMES)) assert.doesNotThrow(() => repo(p), p);
});

test('typed-init from the standard CLI writes a page that embeds the prebuilt worksheet runtime and page script, and no module registry', () => {
  const cwd = tmp();
  const csv = path.join(ROOT, 'typed', 'fixtures', 'rates', 'kwd-archive.csv');
  const r = run(cwd, 'typed-init', csv, 'proj');
  assert.equal(r.status, 0, r.stderr);
  const html = readFileSync(path.join(cwd, 'proj', 'index.html'), 'utf8');
  assert.ok(html.includes(`<script>${repo('typed/generated/worksheet-runtime.js').toString('utf8')}</script>`), 'the runtime is embedded as built');
  assert.ok(html.includes(`<script>${repo('typed/generated/worksheet-ui.js').toString('utf8')}</script>`), 'the minified page script is embedded as built');
  assert.doesNotMatch(html, /id="loom-modules"|script-src[^;"]*blob:/);
  assert.equal(html.match(/<\/script/gi).length, 3, 'data, runtime and page script');
});

test('typed-case-export from the standard CLI writes a page that embeds the prebuilt consultation runtime and no module registry', () => {
  const cwd = tmp();
  writeFileSync(path.join(cwd, 'facts.json'), '{"kind":"equipment"}');
  const policy = path.join(ROOT, 'calculation-policies', 'library-lending.json');
  const sealed = run(cwd, 'typed-case-seal', policy, 'facts.json', 'feeCents');
  assert.equal(sealed.status, 0, sealed.stderr);
  writeFileSync(path.join(cwd, 'case.json'), sealed.stdout);
  const out = run(cwd, 'typed-case-export', 'case.json', 'new.html');
  assert.equal(out.status, 0, out.stderr);
  const html = readFileSync(path.join(cwd, 'new.html'), 'utf8');
  assert.ok(html.includes(`<script>${repo('public-calculation/generated/consultation-runtime.js').toString('utf8')}</script>`));
  assert.doesNotMatch(html, /id="loom-modules"|script-src[^;"]*blob:/);
  assert.equal(html.match(/<\/script/gi).length, 2, 'data and runtime');
  const again = run(cwd, 'typed-case-export', 'case.json', 'new.html');
  assert.notEqual(again.status, 0, 'an existing file is never replaced');
});
