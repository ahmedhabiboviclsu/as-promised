import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capabilities, CORE_MOUNTS, resolveCore, ROOT, SAMPLE_FILES } from '../../web/server.mjs';
import { ALIASES, ROUTES } from '../../web/public/js/routes.mjs';
import {
  GENERATED_RUNTIMES, helperModules, SHARED_CODEC_FILES, typedModules,
} from '../../web/features/public-calculation-api.mjs';

const publicDir = join(ROOT, 'web', 'public');
const here = dirname(fileURLToPath(import.meta.url));

async function copy(source, target) {
  await mkdir(dirname(target), { recursive: true });
  await copyFile(source, target);
}

async function filesBelow(directory) {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
}

async function publishCore(output) {
  for (const name of ['audit.mjs', 'src/audit.mjs']) {
    await copy(resolveCore(name), join(output, 'core', name));
  }
  for (const mount of CORE_MOUNTS) {
    for (const file of await filesBelow(mount.dir)) {
      const name = mount.prefix + relative(mount.dir, file).split(sep).join('/');
      if (resolveCore(name)) await copy(file, join(output, 'core', name));
    }
  }
}

async function publishCalculatorModules(output) {
  const directory = join(output, 'api', 'public-calculation', 'm');
  const modules = {
    ...SHARED_CODEC_FILES,
    ...GENERATED_RUNTIMES,
  };
  for (const name of await typedModules()) modules['typed/' + name] = ['typed', name];
  for (const name of await helperModules()) modules['public-calculation/' + name] = ['public-calculation', name];
  for (const [route, source] of Object.entries(modules)) {
    await copy(join(ROOT, ...source), join(directory, route));
  }
}

/** Write the same shell for each public route, with its asset paths relative to that route's directory. */
export async function buildShell(outputDirectory) {
  const output = resolve(outputDirectory);
  await mkdir(output, { recursive: true });
  for (const file of await filesBelow(publicDir)) {
    if (['.css', '.js', '.mjs'].includes(extname(file))) {
      await copy(file, join(output, relative(publicDir, file)));
    }
  }
  await copy(join(here, 'bootstrap.mjs'), join(output, 'bootstrap.mjs'));
  await publishCore(output);
  await publishCalculatorModules(output);
  const api = join(output, 'api');
  for (const name of SAMPLE_FILES) await copy(join(ROOT, 'samples', name), join(api, 'samples', name));
  await writeFile(join(api, 'capabilities'), JSON.stringify(await capabilities()));
  await writeFile(join(output, 'healthz'), JSON.stringify({ ok: true }));

  const template = await readFile(join(publicDir, 'index.html'), 'utf8');
  const routes = ['', ...ROUTES.map((route) => route.path.slice(1)), ...ALIASES.map((alias) => alias.path.slice(1))];
  for (const route of routes) {
    const directory = join(output, route);
    const root = route ? '../'.repeat(route.split('/').length) : './';
    const html = template
      .replace('<title>', `<meta name="app-root" content="${root}">\n<title>`)
      .replace('href="/styles.css"', `href="${root}styles.css"`)
      .replace('src="/js/app.mjs"', `src="${root}bootstrap.mjs"`)
      .replace(' It makes no network calls beyond this local server.', '');
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'index.html'), html);
  }
}
