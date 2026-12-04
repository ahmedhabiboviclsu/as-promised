// Focused check run by the Kiro save hook (.kiro/hooks/promise-audit-fixture.kiro.hook).
// The owner-approved promises below must stay upheld. A reversal elsewhere in the
// report does not fail this test; a reversal of a protected promise does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { preparePolicy } from '../src/audit.mjs';

const fixture = (n) => readFileSync(new URL(`./fixtures/protected/${n}`, import.meta.url), 'utf8');
const PROTECTED = ['on-time-standard-local', 'repair', 'late-priority-remote'];

test('protected promises stay upheld by the fixture policy', () => {
  const report = preparePolicy(fixture('later.policy.json')).audit(fixture('previous.review.json'));
  for (const id of PROTECTED) {
    const c = report.cases.find((x) => x.id === id);
    assert.ok(c, `protected case ${id} is in the report`);
    assert.equal(
      c.status,
      'upheld',
      `${id} ${JSON.stringify(c.facts)} expected ${c.expected}, got ${c.actual} (${c.status}) from ${c.deciding.map((d) => `${d.id}: ${d.source}`).join(' | ')}`,
    );
  }
});
