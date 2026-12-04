// Interoperability, kept apart from the public-runtime tests: the same public documents run through the
// alternate path (typed/exchange-input.mjs -> native typed/analyze.mjs) with the default reader options. Facts are translated to the native input
// shapes from the declared input types only. Every example passes: there are no known gaps and no todo tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareExchange } from '../../exchange-input.mjs';
import { compilePublicTyped } from '../../public-runtime.mjs';
import { PUBLIC_EXAMPLE_NAMES, loadPublicExample } from '../index.mjs';

function nativeValue(spec, v) {
  if (spec.type === 'money') return { minor: v, currency: spec.currency };
  if (spec.type === 'quantity') return { scaled: v, unit: spec.unit };
  if (spec.type === 'list') return v.map((row) => Object.fromEntries(Object.entries(row).map(([k, x]) => [k, nativeValue(spec.items[k], x)])));
  return v;
}
const nativeFacts = (policy, facts) => Object.fromEntries(Object.entries(facts).map(([k, v]) => [k, nativeValue(policy.inputs[k], v)]));
const flat = (o) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k] !== null && typeof o[k] === 'object' && 'scaled' in o[k] ? o[k].scaled : o[k]]));

for (const name of PUBLIC_EXAMPLE_NAMES) {
  test(`interop: ${name} gives the same outputs and deciding steps on the native path`, () => {
    const ex = loadPublicExample(name);
    for (const v of ['before', 'after', 'broad']) {
      if (!ex[v]) continue;
      const alt = prepareExchange(ex[v]);
      const pub = compilePublicTyped(ex[v]);
      for (const c of ex.profile.cases) {
        const a = alt.evaluate(nativeFacts(ex[v], c.facts), { evidence: 'deciding' });
        const p = pub.evaluate(c.facts, { trace: false });
        assert.deepEqual(flat(a.outputs), flat(p.outputs), `${name}.${v} ${c.id}`);
        assert.deepEqual(flat(a.deciding), flat(p.deciding), `${name}.${v} ${c.id} deciding`);
      }
    }
  });
}
