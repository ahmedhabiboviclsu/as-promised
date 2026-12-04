// The counterfactual of the published explain text: the nearest change of the facts to a different decided outcome.
// Fields are read in declared order, a tie goes to the first candidate visited, three or more changed fields may be
// needed, and a gap or a conflict has no counterfactual.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { DEFAULT_SERVER, McpStdioClient } from '../scripts/mcp-client.mjs';

const rule = (id, source, when, then, overrides = []) => ({ id, source, when, then, overrides, status: 'approved' });
const book = (name, inputs, rules) => ({ name, inputs, derived: {}, rules, precedents: [] });
const sourceOf = (b) => `# ${b.name}\n\n${b.rules.map((r) => `${r.id}. ${r.source}`).join('\n\n')}\n`;

// "alpha" is declared before "zeta" but sorts after it. Either field alone gives go.
const DECLARED_ORDER = book('declared-order', { alpha: ['off', 'on'], zeta: ['off', 'on'] }, [
  rule('R0', 'Otherwise stop.', {}, { decide: 'stop' }),
  rule('R1', 'Go when zeta is on.', { zeta: 'on' }, { decide: 'go' }, ['R0']),
  rule('R2', 'Go when alpha is on.', { alpha: 'on' }, { decide: 'go' }, ['R0']),
]);

// Yes needs all three fields on, so the nearest counterfactual changes three fields.
const ALL_THREE = book('all-three', { a: ['off', 'on'], b: ['off', 'on'], c: ['off', 'on'] }, [
  rule('R0', 'Otherwise no.', {}, { decide: 'no' }),
  rule('R1', 'Yes only when a, b and c are all on.', { a: 'on', b: 'on', c: 'on' }, { decide: 'yes' }, ['R0']),
]);

// A gap: a is off, so nothing applies. Turning a on would give yes, but there is no decision to change from.
const GAP = book('gap-only', { a: ['off', 'on'] }, [rule('R1', 'Yes when a is on.', { a: 'on' }, { decide: 'yes' })]);

// A conflict: with a and b both on, two rules decide differently. Changing b alone would give no.
const CLASH = book('clash', { a: ['off', 'on'], b: ['off', 'on'] }, [
  rule('R1', 'Yes when a is on.', { a: 'on' }, { decide: 'yes' }),
  rule('R2', 'No when b is on.', { b: 'on' }, { decide: 'no' }),
]);

const BOOKS = [DECLARED_ORDER, ALL_THREE, GAP, CLASH];

const cleanEnv = () => {
  const e = { ...process.env };
  for (const k of ['LOOM_PROJECT_DIR', 'PRECEDENT_LOOM_RULEBOOKS', 'LOOM_WORKSPACE_DIR', 'LOOM_CATALOG_DIR']) delete e[k];
  return e;
};

let tmp;
let client;

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'loom-counterfactual-'));
  mkdirSync(join(tmp, 'rulebooks'));
  mkdirSync(join(tmp, 'policies'));
  for (const b of BOOKS) {
    writeFileSync(join(tmp, 'rulebooks', `${b.name}.json`), `${JSON.stringify({ book: b })}\n`);
    writeFileSync(join(tmp, 'policies', `${b.name}.md`), sourceOf(b));
  }
  client = new McpStdioClient({ serverPath: DEFAULT_SERVER, cwd: tmp, env: cleanEnv() });
  await client.handshake();
});

after(async () => {
  await client.close();
  rmSync(tmp, { recursive: true, force: true });
});

/** The first text JSON of a successful explain call, as a text-only client reads it. */
async function explained(args) {
  const r = (await client.callTool('explain', args)).result;
  assert.equal(r.isError, false, r.content?.[0]?.text);
  return JSON.parse(r.content[0].text);
}

describe('explain counterfactual', () => {
  test('a tie at one changed field goes to the first candidate in declared field order', async () => {
    const e = await explained({ book: 'declared-order', facts: { alpha: 'off', zeta: 'off' } });
    assert.equal(e.outcome, 'stop');
    // Sorted order would visit alpha first. Declared order visits the last field fastest, so the zeta change comes first.
    assert.deepEqual(e.counterfactual, { changes: { zeta: 'on' }, outcome: 'go' });
  });

  test('the nearest counterfactual may change three fields when no one- or two-field change gives the outcome', async () => {
    const e = await explained({ book: 'all-three', facts: { a: 'off', b: 'off', c: 'off' } });
    assert.equal(e.outcome, 'no');
    assert.deepEqual(e.counterfactual, { changes: { a: 'on', b: 'on', c: 'on' }, outcome: 'yes' });
  });

  test('a gap or a conflict has no counterfactual, even when a different decision is one change away', async () => {
    const gap = await explained({ book: 'gap-only', facts: { a: 'off' } });
    assert.equal(gap.kind, 'gap');
    assert.equal(gap.counterfactual, null);

    const clash = await explained({ book: 'clash', facts: { a: 'on', b: 'on' } });
    assert.equal(clash.kind, 'conflict');
    assert.equal(clash.counterfactual, null);
  });
});
