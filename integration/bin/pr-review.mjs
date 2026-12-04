#!/usr/bin/env node
// node integration/bin/pr-review.mjs --base SHA --head SHA [--repo DIR] [--policy PATH] [--summary FILE]
// Read-only. Exit 0 pass, 1 expectation not honored, 2 usage, 3 review could not run.
import { parseArgs } from 'node:util';
import { runReview } from '../src/pr-review.mjs';

let values;
try {
  ({ values } = parseArgs({
    options: { base: { type: 'string' }, head: { type: 'string' }, repo: { type: 'string' }, policy: { type: 'string' }, summary: { type: 'string' }, quiet: { type: 'boolean' } },
    strict: true,
  }));
} catch (e) {
  process.stderr.write(`${e.message}\nusage: pr-review.mjs --base SHA --head SHA [--repo DIR] [--policy PATH] [--summary FILE] [--quiet]\n`);
  process.exit(2);
}
const { code, markdown } = await runReview({ base: values.base, head: values.head, repo: values.repo, policy: values.policy, summaryFile: values.summary });
if (!values.quiet) process.stdout.write(`${markdown}\n`);
process.exitCode = code;
