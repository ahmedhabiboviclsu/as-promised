import { build, transform } from 'esbuild';
import { createRequire } from 'node:module';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GENERATED_RUNTIMES, SHARED_CODEC_FILES, helperModules, typedModules } from '../../web/features/public-calculation-api.mjs';
import { adaptGuidedCatalogForHosting } from './api-guided-build.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const require = createRequire(import.meta.url);

async function fixtureFiles() {
  const paths = new Set([
    'catalog/index.json', 'catalog/assignments.json', 'catalog/src/released-data.mjs',
    'workspace/src/workspace.mjs', 'workspace/src/engine.mjs', 'workspace/src/book.mjs',
    'guided/data/airline-refunds.fallback.json', 'integration/runtime/decide.mjs',
    'finite/exhibits/shipping.json', 'interchange/fixtures/png-1.0-ihdr.csv',
    'interchange/src/engine.js', 'interchange/src/kernel.js', 'src/audit.mjs',
  ]);
  for (const [dir, extension] of [['catalog/rulebooks','.json'],['catalog/amendments','.json'],['catalog/policies','.md'],['calculation-policies','.json']]) {
    for (const file of await readdir(path.join(root, dir))) if (file.endsWith(extension)) paths.add(dir + '/' + file);
  }
  for (const file of await typedModules()) paths.add('typed/' + file);
  for (const file of await helperModules()) paths.add('public-calculation/' + file);
  for (const parts of [...Object.values(SHARED_CODEC_FILES), ...Object.values(GENERATED_RUNTIMES)]) paths.add(parts.join('/'));
  return Object.fromEntries(await Promise.all([...paths].sort().map(async file => ['/app/' + file, await readFile(path.join(root,file),'utf8')])));
}

export async function bundleApi(output) {
  const files = await fixtureFiles();
  const map = {
    'node:crypto':'node-helpers.mjs', 'node:url':'node-helpers.mjs', 'node:os':'node-helpers.mjs',
    'node:child_process':'node-helpers.mjs', 'node:fs':'fixture-fs.mjs', 'node:fs/promises':'fixture-fs.mjs',
  };
  await build({
    entryPoints:[path.join(here,'api-entry.mjs')], outfile:path.join(output,'hosted-api.mjs'),
    bundle:true, format:'esm', platform:'browser', target:'es2022', minify:true, keepNames:true,
    legalComments:'eof', inject:[path.join(here,'globals.mjs')],
    plugins:[{name:'published-project',setup(builder) {
      builder.onResolve({filter:/^as-promised:fixture-files$/}, () => ({path:'files',namespace:'fixtures'}));
      builder.onLoad({filter:/.*/,namespace:'fixtures'}, () => ({contents:JSON.stringify(files),loader:'json'}));
      builder.onResolve({filter:/^node:/}, ({path: name}) => name === 'node:path'
        ? {path:require.resolve('path-browserify')}
        : map[name] ? {path:path.join(here,map[name])} : undefined);
      builder.onLoad({filter:/\.[cm]?js$/}, async ({path: file}) => {
        const rel=path.relative(root,file).split(path.sep).join('/');
        if (rel.startsWith('scripts/hosted-app/') || rel.startsWith('../')) return;
        let source=await readFile(file,'utf8');
        if (rel==='guided/catalog-model.mjs') source=adaptGuidedCatalogForHosting(source);
        if (rel==='guided/synthetic-model.mjs') source=source.replace('import(pathToFileURL(file).href)', "import('../integration/runtime/decide.mjs')");
        // Use per-file URLs because the Node handlers resolve fixtures relative to their own module.
        const compiled = await transform(source, { define: { 'import.meta.url': JSON.stringify('file:///app/'+rel) }, target: 'es2022' });
        return {contents:compiled.code,loader:'js',resolveDir:path.dirname(file)};
      });
    }}],
  });
}
