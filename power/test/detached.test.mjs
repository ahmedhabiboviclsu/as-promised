// The existing public-interface suites, run against a PACKED copy of the Power instead of this folder.
//
// test/legacy-public, legacy-text, public-interop and legacy start the server through scripts/mcp-client.mjs DEFAULT_SERVER. With
// LOOM_POWER_UNDER_TEST set that is <packed>/server/index.mjs, so every call below goes to a Power that sits in a temporary folder
// beside nothing: no repository, no node_modules. The suites' expected values still come from this repository's libraries, called in
// the test process.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pack } from '../scripts/pack.mjs';
import { cleanEnv, pluginRoot } from './standalone-fixtures.mjs';

let root;
let power;
before(() => {
  root = mkdtempSync(join(tmpdir(), 'loom-detached-'));
  power = join(root, 'loom-rebuild-review');
  pack(power);
});
after(() => rmSync(root, { recursive: true, force: true }));

for (const file of ['legacy-public.test.mjs', 'legacy-text.test.mjs', 'public-interop.test.mjs', 'legacy.test.mjs', 'review-channels.test.mjs']) {
  test(`${file} passes against the packed Power`, { timeout: 600_000 }, () => {
    const r = spawnSync(process.execPath, ['--test', join(pluginRoot, 'test', file)], { cwd: pluginRoot, encoding: 'utf8', env: cleanEnv({ LOOM_POWER_UNDER_TEST: power }), timeout: 600_000 });
    const tail = `${r.stdout}${r.stderr}`.split('\n').filter((l) => /^(ℹ|# )?\s*(tests|pass|fail)\b|✖/.test(l)).slice(-12).join('\n');
    assert.equal(r.status, 0, tail || `${r.stdout}${r.stderr}`.slice(-2000));
    assert.match(r.stdout, /(ℹ|#) fail 0/);
  });
}
