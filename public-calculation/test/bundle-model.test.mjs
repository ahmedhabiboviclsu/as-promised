import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { collectModules, buildOfflineHtml, importsOf, offlineRuntimeSource, OFFLINE_ENTRY } from '../bundle.mjs';
import { parseAnswer, answerText, displayAnswer, describeInput, consultView, recompute, closureOf, askingStep } from '../model.mjs';
import { fingerprintOf, formatMinor, parseMinor, formatValue, currencyExponent, inputSpecs } from '../policy-info.mjs';
import { prepareExploreTyped } from '../../typed/public-explore.mjs';
import { loadPublicExample } from '../../typed/examples-public/index.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = async (p) => readFileSync(`${root}${p}`, 'utf8');

test('the offline bundle lists every module before the modules that need it, ends with the page, and sees every import', async () => {
  const b = await collectModules(OFFLINE_ENTRY, read);
  assert.equal(b.order.at(-1), OFFLINE_ENTRY);
  assert.equal(new Set(b.order).size, b.order.length);
  for (const [path, f] of Object.entries(b.files)) {
    const seen = [...f.text.matchAll(/(?:^|[\s;}])(?:import|export)\s*[^'";]*?from\s*(['"])(\.{1,2}\/[^'"]+)\1/gm)].map((m) => m[2]);
    assert.deepEqual(Object.keys(f.imports).sort(), [...new Set(seen)].sort(), `${path} imports`);
    for (const dep of Object.values(f.imports)) assert.ok(b.order.indexOf(dep) < b.order.indexOf(path), `${dep} before ${path}`);
  }
  for (const needed of ['typed/public-runtime.mjs', 'typed/public-case.mjs', 'typed/public-explore-consult.mjs', 'public-calculation/model.mjs', 'public-calculation/share.mjs']) assert.ok(b.order.includes(needed), needed);
  assert.ok(!b.order.some((p) => /review-engine|review-model|-node\.mjs|examples-public/.test(p)), 'the offline page carries no review engine and no node adapter');
});

test('modules that the offline page cannot carry are refused', () => {
  assert.throws(() => importsOf('a.mjs', "const m = await import('./b.mjs');"), { code: 'BAD_MODULE' });
  assert.throws(() => importsOf('a.mjs', "import './b.mjs';\n"), { code: 'BAD_MODULE' });
  assert.throws(() => importsOf('a.mjs', "import { x } from 'node:fs';\n"), { code: 'BAD_MODULE' });
  assert.throws(() => importsOf('a.mjs', "import { x } from '../../../outside.mjs';\nexport const y = 1;"), { code: 'BAD_MODULE' });
  assert.deepEqual(importsOf('dir/a.mjs', "import { x } from './b.mjs';\nexport { y } from '../c.mjs';\nexport * from './d.mjs';\n"), [
    { spec: './b.mjs', path: 'dir/b.mjs' }, { spec: '../c.mjs', path: 'c.mjs' }, { spec: './d.mjs', path: 'dir/d.mjs' }]);
});

test('the exported page is one inert HTML file: policy and case round-trip through JSON, nothing can break out of the script', async () => {
  const policy = loadPublicExample('library', 'after');
  policy.steps[0].source = 'Hostile </script><script>alert(1)</script> <!-- text \u2028 \u2029 "quotes" & more';
  const runtime = await offlineRuntimeSource(read);
  const html = buildOfflineHtml({ title: 'A <b>title</b> & "more"', policy }, runtime);
  assert.equal((html.match(/<script/gi) ?? []).length, 2, 'exactly the data element and the prebuilt runtime');
  assert.equal((html.match(/<\/script>/gi) ?? []).length, 2);
  assert.ok(!/<script[^>]*\ssrc=|<link\b|<img\b|<iframe\b|<form action/i.test(html));
  assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:">/);
  assert.doesNotMatch(html, /loom-modules|blob:/, 'the page makes no blob URL for a module');
  assert.ok(html.includes(`<script>${runtime}</script>`), 'the runtime is embedded as it was built');
  assert.match(html, /<title>A &lt;b&gt;title&lt;\/b&gt; &amp; &quot;more&quot;<\/title>/);
  const data = JSON.parse(/<script id="loom-data" type="application\/json">(.*?)<\/script>/s.exec(html)[1]);
  assert.deepEqual(data.policy, policy);
  assert.equal(data.fingerprint, fingerprintOf(policy));
  assert.throws(() => buildOfflineHtml({}, runtime), { code: 'BAD_ARGUMENT' });
  assert.throws(() => buildOfflineHtml({ policy }, { files: {} }), { code: 'BAD_ARGUMENT' });
});

test('the prebuilt runtime is read and refused by its text: a missing file, or a close tag in any letter case, cannot be embedded', async () => {
  assert.equal(await offlineRuntimeSource(read), readFileSync(`${root}public-calculation/generated/consultation-runtime.js`, 'utf8'));
  await assert.rejects(offlineRuntimeSource(async () => { throw new Error('ENOENT'); }), { code: 'BAD_MODULE' });
  await assert.rejects(offlineRuntimeSource(async () => ''), { code: 'BAD_MODULE' });
  await assert.rejects(offlineRuntimeSource(async () => 'var a = "x</SCRIPT>";'), { code: 'BAD_MODULE' });
  await assert.rejects(offlineRuntimeSource(async () => 'var a = "<!--";'), { code: 'BAD_MODULE' });
  const policy = loadPublicExample('library', 'after');
  assert.throws(() => buildOfflineHtml({ policy }, '/* </Script */'), { code: 'BAD_MODULE' });
});

test('a custom module registry still exports through its blob loader, with the policy that allows blob: scripts', async () => {
  const files = await collectModules(OFFLINE_ENTRY, read);
  const policy = loadPublicExample('library', 'after');
  const html = buildOfflineHtml({ title: 'Custom registry', policy }, files);
  assert.equal((html.match(/<script/g) ?? []).length, 3, 'exactly the data, the modules and the boot script');
  assert.equal((html.match(/<\/script>/g) ?? []).length, 3);
  assert.match(html, /script-src 'unsafe-inline' blob:/);
  const mods = JSON.parse(/<script id="loom-modules" type="application\/json">(.*?)<\/script>/s.exec(html)[1]);
  assert.deepEqual(mods.order, files.order);
  assert.equal(mods.files['typed/public-runtime.mjs'].text, readFileSync(`${root}typed/public-runtime.mjs`, 'utf8'));
  assert.throws(() => buildOfflineHtml({}, files), { code: 'BAD_ARGUMENT' });
});

test('money and quantities are exact decimals in both directions', () => {
  assert.equal(formatMinor(12345, 'USD'), '123.45');
  assert.equal(formatMinor(-5, 'USD'), '-0.05');
  assert.equal(formatMinor(100, 'JPY'), '100');
  assert.equal(formatMinor(1500, 'BHD'), '1.500');
  assert.equal(parseMinor('123.45', 'USD'), 12345);
  assert.equal(parseMinor('123.456', 'USD'), null);
  assert.equal(parseMinor('0.5', 'USD'), 50);
  assert.equal(parseMinor('1e3', 'USD'), null);
  assert.equal(parseMinor('9007199254740992', 'JPY'), null);
  assert.equal(currencyExponent('EUR'), 2);
  assert.equal(formatValue(3000, { type: 'quantity', unit: 'kg', scale: 1000 }), '3.000 kg');
  assert.equal(formatValue(true), 'yes');
});

test('answers parse, display and reload for every kind of input', () => {
  const policy = {
    format: 'loom-typed-1', name: 'kinds',
    inputs: { b: { type: 'boolean' }, e: { type: 'enum', values: ['x', 'y'] }, d: { type: 'date', min: '2026-01-01', max: '2026-12-31' }, m: { type: 'money', currency: 'USD', min: 0 }, i: { type: 'integer', min: 0, max: 9 },
      q: { type: 'quantity', unit: 'kg', scale: 1000, min: 0 }, l: { type: 'list', maxItems: 3, items: { c: { type: 'enum', values: ['s', 'h'] }, a: { type: 'money', currency: 'USD' } } } },
    steps: [{ id: 'S', source: 's', expr: { ref: 'i' } }], outputs: { o: 'S' }, precedents: [],
  };
  const cases = { b: ['yes', true], e: ['y', 'y'], d: ['2026-05-01', '2026-05-01'], m: ['12.50', 1250], i: ['7', 7], q: ['1.5', 1500], l: ['s, 1.00\nh, 2.50', [{ c: 's', a: 100 }, { c: 'h', a: 250 }]] };
  for (const [name, [text, raw]] of Object.entries(cases)) {
    assert.deepEqual(parseAnswer(policy, name, text), raw, name);
    assert.deepEqual(parseAnswer(policy, name, answerText(policy, name, raw)), raw, `${name} reloads`);
    assert.ok(displayAnswer(policy, name, raw).length > 0);
    assert.ok(describeInput(policy, name).hint.length > 0);
  }
  for (const [name, text] of [['b', 'maybe'], ['e', 'z'], ['d', '2026-02-30'], ['d', 'tomorrow'], ['m', '1.234'], ['m', '-1'], ['i', '10'], ['i', '1.5'], ['q', '1.5555'], ['l', 's, 1.00, extra'], ['l', 'a\nb\nc\nd']]) {
    assert.throws(() => parseAnswer(policy, name, text), { code: 'BAD_ANSWER' }, `${name}: ${text}`);
  }
  assert.equal(displayAnswer(policy, 'm', 1250), '12.50 USD');
  assert.equal(displayAnswer(policy, 'l', [{ c: 's', a: 1 }]), '1 item');
  assert.equal(displayAnswer(policy, 'm', undefined), 'not answered');
});

test('consultView gives the next question with the step that asks it, the options by case and the cited answer', () => {
  const policy = loadPublicExample('library', 'after');
  const program = prepareExploreTyped(policy);
  let v = consultView(program, { kind: 'book' }, 'feeCents');
  assert.equal(v.complete, false);
  assert.equal(v.next.input, 'returned');
  assert.equal(v.next.clause.id, 'L1');
  assert.match(v.next.clause.source, /Count the whole days/);
  assert.deepEqual(v.outputs[0].options.map((o) => [o.display, o.count]), [['0.00 USD', 3], ['1.50 USD', 1]]);
  v = consultView(program, { kind: 'equipment', returned: '2026-04-03' }, 'feeCents');
  assert.equal(v.complete, true);
  assert.equal(v.next, null);
  assert.deepEqual([v.outputs[0].display, v.outputs[0].step, v.outputs[0].basis], ['3.00 USD', 'L3', 'all completions']);
  v = consultView(program, { kind: 'equipment', due: '2026-04-01', returned: '2026-04-03' }, 'feeCents');
  assert.equal(v.outputs[0].basis, 'execution', 'with every fact given the policy is simply run');
  assert.deepEqual(v.unused.map((u) => u.id), ['L2'], 'the book branch is on the path but was not needed');
  assert.deepEqual(v.trace.map((t) => t.id), ['L1', 'L3', 'L4']);
  // goal not given: every output
  v = consultView(program, { kind: 'book', returned: '2026-04-04' }, null);
  assert.deepEqual(v.outputs.map((o) => [o.name, o.decided]), [['feeCents', true]], 'the primary goal is the default');
  const r = recompute(program, { kind: 'book', due: '2026-04-01', returned: '2026-04-04' });
  assert.deepEqual(r.outputs.map((o) => [o.name, o.display, o.step]), [['daysLate', '3', 'L1'], ['feeCents', '1.50 USD', 'L2']]);
});

test('the asking step is the first one on the goal path that names the input', () => {
  const policy = loadPublicExample('reimbursement', 'after');
  const c = closureOf(policy, 'payableCents');
  assert.ok(c.steps.length > 3 && c.inputs.has('expenseType'));
  const a = askingStep(policy, 'payableCents', 'expenseType');
  assert.ok(a && policy.steps.find((s) => s.id === a.id).source === a.source);
  assert.equal(askingStep(policy, 'payableCents', 'nope'), null);
  for (const spec of inputSpecs(policy)) assert.ok(describeInput(policy, spec).label.length > 0);
});
