#!/usr/bin/env node
// node integration/bin/pr-files.mjs --base SHA --head SHA [--repo DIR] [--guard-dir loom/guard] [--policy policy.json] [--summary FILE] [--fail-on-protected] [--quiet]
// Read-only. Exit 0 ok, 1 protected file changed (only with --fail-on-protected), 2 usage, 3 could not run.
import { parseArgs } from 'node:util';
import { runChangedFiles } from '../src/pr-files.mjs';

let values;
try {
  ({ values } = parseArgs({
    options: { base: { type: 'string' }, head: { type: 'string' }, repo: { type: 'string' }, 'guard-dir': { type: 'string' }, policy: { type: 'string' }, summary: { type: 'string' }, 'fail-on-protected': { type: 'boolean' }, quiet: { type: 'boolean' } },
    strict: true,
  }));
} catch (e) {
  process.stderr.write(`${e.message}\nusage: pr-files.mjs --base SHA --head SHA [--repo DIR] [--guard-dir D] [--policy P] [--summary FILE] [--fail-on-protected] [--quiet]\n`);
  process.exit(2);
}
const { code, markdown } = runChangedFiles({
  base: values.base, head: values.head, repo: values.repo, guardDir: values['guard-dir'], policy: values.policy,
  failOnProtected: values['fail-on-protected'], summaryFile: values.summary,
});
if (!values.quiet) process.stdout.write(`${markdown}\n`);
process.exitCode = code;
