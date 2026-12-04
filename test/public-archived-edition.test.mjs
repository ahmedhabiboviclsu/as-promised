// `typed-example <name> before|after|broad` and the MCP example arguments resolve the owners' archived edition (the same
// documents the public calculator and the shared reference codec use). The current authored exhibit stays one flag
// (`--native`) or one argument (`edition: "native"`) away.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dispatchPublic } from '../bin/public-entry.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lib = (...p) => import(pathToFileURL(path.join(ROOT, ...p)).href);
const json = (r) => JSON.parse(r.stdout);

const POLICY_ORDER = ['title', 'description', 'before', 'after', 'broad', 'facts', 'profile'];
const QUANTITY_ORDER = ['title', 'description', 'facts', 'before', 'after', 'profile'];
// Titles, descriptions and key orders of the historical whole documents, written out here so the test does not read the helper.
const HISTORICAL = {
  library: ['Library lending', 'Give books two free overdue days. Preserve the equipment fee.', POLICY_ORDER],
  reimbursement: ['Travel reimbursement', 'Lower the meal ceiling from $75 to $50 and review 180 receipts.', POLICY_ORDER],
  invoice: ['Invoice payment', 'Count service lines, exclude hardware and apply one cap to the entire invoice.', POLICY_ORDER],
  rounding: ['Half-cent boundary', 'A $1 meal cap hides a rate change across 180 receipts. A 50-cent claim exposes it.', POLICY_ORDER],
  calendar: ['Permit deadlines', "Close one office on a local holiday and protect the other office\u2019s deadline.", POLICY_ORDER],
  energy: ['Electricity tariff', 'Calculate marginal energy bands in thousandths of a kilowatt-hour and round the total to cents.', QUANTITY_ORDER],
  freight: ['Freight by weight', 'Convert a shipment from grams to billable tenths of a kilogram and apply a marginal rate.', QUANTITY_ORDER],
};

test('typed-example: the seven archived examples in historical order; --native is the current exhibit; the list is unchanged', async () => {
  const archived = await lib('typed', 'examples-public', 'archived.mjs');
  const registry = await lib('typed', 'examples-public', 'index.mjs');
  assert.deepEqual(Object.keys(HISTORICAL).sort(), [...registry.PUBLIC_EXAMPLE_NAMES].sort());
  assert.deepEqual(json(await dispatchPublic(['typed-example'])).map((e) => e.name), registry.PUBLIC_EXAMPLE_NAMES);
  for (const [name, [title, description, order]] of Object.entries(HISTORICAL)) {
    const hasBroad = registry.loadPublicExample(name).broad !== undefined;
    const whole = json(await dispatchPublic(['typed-example', name]));
    assert.deepEqual(Object.keys(whole), order.filter((k) => k !== 'broad' || hasBroad), `${name} key order`);
    assert.equal(whole.title, title, `${name} title`);
    assert.equal(whole.description, description, `${name} description`);
    assert.ok(!('name' in whole), `${name} has no name key`);
    assert.deepEqual(whole.before, archived.loadArchivedPublicExample(name, 'before'), `${name} whole before`);
    assert.deepEqual(whole.after, archived.loadArchivedPublicExample(name, 'after'), `${name} whole after`);
    if (hasBroad) assert.deepEqual(whole.broad, archived.loadArchivedPublicExample(name, 'broad'), `${name} whole broad`);
    assert.deepEqual(whole.facts, registry.loadPublicExample(name, 'facts'), `${name} whole facts`);
    assert.deepEqual(whole.profile, archived.loadArchivedPublicExample(name, 'profile'), `${name} whole profile`);
    assert.deepEqual(json(await dispatchPublic(['typed-example', name, '--native'])), registry.loadPublicExample(name), `${name} native whole`);

    for (const section of ['before', 'after', 'broad']) {
      if (section === 'broad' && !hasBroad) {
        const r = await dispatchPublic(['typed-example', name, section]);
        assert.equal(r.exit, 2, `${name} has no broad version`);
        assert.equal(JSON.parse(r.stderr).error.code, 'NO_SUCH_SECTION');
        continue;
      }
      assert.deepEqual(json(await dispatchPublic(['typed-example', name, section])), archived.loadArchivedPublicExample(name, section), `${name}/${section}`);
      assert.deepEqual(json(await dispatchPublic(['typed-example', name, section, '--native'])), registry.loadPublicExample(name, section), `${name}/${section} native`);
    }
    assert.deepEqual(json(await dispatchPublic(['typed-example', name, 'profile'])), archived.loadArchivedPublicExample(name, 'profile'), `${name} profile`);
    assert.deepEqual(json(await dispatchPublic(['typed-example', name, 'profile', '--native'])), registry.loadPublicExample(name, 'profile'), `${name} profile native`);
    assert.deepEqual(json(await dispatchPublic(['typed-example', name, 'facts'])), registry.loadPublicExample(name, 'facts'), `${name} facts`);
    assert.equal(json(await dispatchPublic(['typed-example', name, 'title'])), title, `${name} title section`);
    assert.equal(json(await dispatchPublic(['typed-example', name, 'description'])), description, `${name} description section`);
    assert.equal(json(await dispatchPublic(['typed-example', name, 'title', '--native'])), registry.loadPublicExample(name, 'title'), `${name} native title`);
  }
  const bad = await dispatchPublic(['typed-example', 'no-such', 'before']);
  assert.equal(bad.exit, 2);
  assert.equal(JSON.parse(bad.stderr).error.code, 'UNKNOWN_EXAMPLE');
  const badWhole = await dispatchPublic(['typed-example', 'no-such']);
  assert.equal(JSON.parse(badWhole.stderr).error.code, 'UNKNOWN_EXAMPLE');
});

test('a case reference made from the CLI document opens on the shared reader and on the public calculator codec', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(path.join(tmpdir(), 'pe-arch-'));
  try {
    const doc = json(await dispatchPublic(['typed-example', 'library', 'after']));
    writeFileSync(path.join(dir, 'after.json'), JSON.stringify(doc));
    const ref = json(await dispatchPublic(['case-reference', path.join(dir, 'after.json'), '{"kind":"book"}', 'feeCents'], { cwd: dir })).reference;
    assert.equal(ref, 'MfAnrKSbxuy5CtzaDQ_YFxEBAQ', 'the CLI reference of kind=book and goal feeCents is the genuine link code');
    const code = await lib('public-calculation', 'reference-code.mjs');
    assert.deepEqual(code.decodeCase(doc, ref), { goal: 'feeCents', facts: { kind: 'book' }, bytes: 19 });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
