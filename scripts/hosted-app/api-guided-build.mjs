// The local desk reloads four JS modules from the checkout. The hosted release
// ships one immutable revision, so let the browser bundler resolve those imports.
// Apply this only to guided/catalog-model.mjs in the bundler's source loader.
export function adaptGuidedCatalogForHosting(source) {
  const imports = new Map([
    ['import(`${pathToFileURL(file).href}?c=${sha.slice(0, 16)}`)', "import('../catalog/src/released-data.mjs')"],
    ...['workspace', 'engine', 'book'].map((name) => [
      `import(pathToFileURL(at('workspace/src/${name}.mjs')).href)`, `import('../workspace/src/${name}.mjs')`,
    ]),
  ]);
  for (const [dynamic, bundled] of imports) {
    if (!source.includes(dynamic)) throw new Error(`Unknown guided catalog loader: expected ${dynamic}`);
    source = source.replace(dynamic, bundled);
  }
  return source;
}
