// Shared fixtures for the legacy-tool and draft tests: a temporary workspace with books, a
// relocated copy of the plugin, and helpers. Everything lives under one temporary directory that
// the caller removes with `cleanup()`.
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const repoRoot = resolve(pluginRoot, '..');

// The public evaluate_calculation answer. The text channel is the evaluator's own document. The structured channel keeps
// that document and adds these diagnostics beside it, with the same values the answer had before the text view existed.
const EVALUATE_DIAGNOSTICS = ['publicMode', 'policy', 'facts', 'requiresSecondCall', 'nextStep', 'backend'];
/** True when a call is a public full or partial evaluation (not help, not native, not a sealed receipt). */
export const isPublicEvaluation = (args) => args.facts_json !== undefined && args.receipt !== true && args.help !== true && args.mode === undefined;
/** Asserts the two channels of a public evaluation: text is the bare document, structured adds the diagnostics. */
export function assertEvaluateChannels(text, structured, args) {
  if (args.receipt === true) return assert.deepEqual(text, structured, 'a sealed receipt is the bare document in both channels');
  if (!isPublicEvaluation(args)) return assert.deepEqual(text, structured, 'the text content is the same JSON as structuredContent');
  const diagnostics = args.partial === true ? [...EVALUATE_DIAGNOSTICS, 'goal'] : EVALUATE_DIAGNOSTICS;
  for (const k of diagnostics) {
    assert.ok(Object.hasOwn(structured, k), `structured channel keeps ${k}`);
    assert.ok(!Object.hasOwn(text, k), `text channel omits ${k}`);
  }
  assert.deepEqual(text, Object.fromEntries(Object.entries(structured).filter(([k]) => !diagnostics.includes(k))), 'the text is the evaluator document');
}

const rule = (id, source, when, then, overrides = [], status = 'approved') => ({ id, source, when, then, overrides, status });

// Parking: a derived fact (restricted), an override chain, and a draft rule with no authority.
export const PARKING = {
  name: 'parking',
  inputs: { vehicle: ['car', 'truck'], permit: ['none', 'resident'] },
  derived: { restricted: [true, false] },
  rules: [
    rule('P0', 'Parking without a permit is fined.', {}, { decide: 'fine' }),
    rule('P1', 'Resident permit holders may park.', { permit: 'resident' }, { decide: 'allowed' }, ['P0']),
    rule('P2', 'Trucks are restricted vehicles.', { vehicle: 'truck' }, { set: { restricted: true } }),
    rule('P3', 'Restricted vehicles are fined even with a resident permit.', { restricted: true, permit: 'resident' }, { decide: 'fine' }, ['P1']),
    rule('P4', 'Draft: everyone may park on weekends.', {}, { decide: 'allowed' }, ['P0'], 'draft'),
  ],
  precedents: [{ id: 'car-resident', facts: { vehicle: 'car', permit: 'resident' }, expected: 'allowed' }],
};

export const PARKING_SOURCE = `# parking

${PARKING.rules.map((r) => `${r.id}. ${r.source}`).join('\n\n')}
`;

export const FEES = {
  name: 'fees',
  inputs: { tier: ['basic', 'premium'] },
  derived: {},
  rules: [
    rule('F0', 'Late payments carry the standard fee.', {}, { decide: 'standard_fee' }),
    rule('F1', 'Premium customers have the fee waived.', { tier: 'premium' }, { decide: 'waived' }, ['F0']),
  ],
  precedents: [{ id: 'premium-waived', facts: { tier: 'premium' }, expected: 'waived' }],
};

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** Every file under `dir` as { relative path: sha256 }, so two states can be compared exactly. */
export function snapshot(dir) {
  const out = {};
  if (!existsSync(dir)) return out;
  for (const rel of readdirSync(dir, { recursive: true }).sort()) {
    const abs = join(dir, rel);
    const st = statSync(abs);
    out[rel.split('\\').join('/')] = st.isDirectory() ? 'dir' : sha256(readFileSync(abs));
  }
  return out;
}

export function makeFixture() {
  const tmp = mkdtempSync(join(tmpdir(), 'loom-legacy-'));
  const installed = join(tmp, 'installed plugin copy');
  cpSync(pluginRoot, installed, { recursive: true, filter: (src) => !src.includes(`${join(pluginRoot, '.runtime')}`) });
  const ws = join(tmp, 'work space');
  mkdirSync(join(ws, 'books'), { recursive: true });
  mkdirSync(join(ws, 'catalog', 'rulebooks'), { recursive: true });
  writeFileSync(join(ws, 'books', 'parking.json'), `${JSON.stringify({ book: PARKING, source: PARKING_SOURCE }, null, 2)}\n`);
  writeFileSync(join(ws, 'books', 'parking.source.md'), PARKING_SOURCE);
  writeFileSync(join(ws, 'books', 'fees.json'), `${JSON.stringify({ book: FEES }, null, 2)}\n`); // same name as the catalog book
  writeFileSync(join(ws, 'catalog', 'rulebooks', 'fees.json'), `${JSON.stringify({ book: { ...FEES, name: 'fees' } }, null, 2)}\n`);
  writeFileSync(join(ws, 'catalog', 'rulebooks', 'only-catalog.json'), `${JSON.stringify(FEES)}\n`); // raw book shape
  writeFileSync(join(ws, 'books', 'broken.json'), '{ "book": ');
  writeFileSync(join(ws, 'books', 'notes.json'), '{ "hello": "world" }');
  let linked = false;
  try {
    symlinkSync(join(ws, 'books', 'parking.json'), join(ws, 'books', 'linked.json'));
    linked = true;
  } catch { /* creating links needs a privilege on some systems; the test notes it */ }
  return { tmp, installed, ws, linked, cleanup: () => rmSync(tmp, { recursive: true, force: true }) };
}

export const serverIn = (fx) => join(fx.installed, 'server', 'index.mjs');
export const draftServerIn = (fx) => join(fx.installed, 'server', 'draft-index.mjs');
