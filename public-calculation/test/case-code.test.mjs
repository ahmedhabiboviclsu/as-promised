import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeCase, decodeCase, tryDecodeCase, fromBase64Url, toBase64Url } from '../case-code.mjs';
import { loadPublicExample, PUBLIC_EXAMPLE_NAMES } from '../../typed/examples-public/index.mjs';
import { inputSpecs } from '../policy-info.mjs';

const lib = loadPublicExample('library', 'after');

test('a library case is a 24-character code that decodes to the same facts and goal', () => {
  const facts = { kind: 'equipment', due: '2026-04-01', returned: '2026-04-03' };
  const code = encodeCase(lib, { facts, goal: 'feeCents' }, 'library/after');
  assert.match(code, /^[A-Za-z0-9_-]{24}$/);
  assert.deepEqual(decodeCase(lib, code, 'library/after'), { goal: 'feeCents', facts, bytes: 18 });
  // every partial subset of the library facts, with and without a goal
  const names = Object.keys(facts);
  for (let mask = 0; mask < 8; mask++) {
    const part = Object.fromEntries(names.filter((_, i) => mask & (1 << i)).map((n) => [n, facts[n]]));
    for (const goal of [null, 'daysLate', 'feeCents']) {
      const c = encodeCase(lib, { facts: part, goal }, 'library/after');
      assert.ok(c.length >= 24 && c.length <= 26, c);
      const d = decodeCase(lib, c, 'library/after');
      assert.deepEqual(d.facts, part);
      assert.equal(d.goal, goal);
    }
  }
});

test('the encoding is deterministic and independent of fact key order', () => {
  const a = encodeCase(lib, { facts: { returned: '2026-04-02', kind: 'book' }, goal: 'feeCents' }, 'library/after');
  const b = encodeCase(lib, { facts: { kind: 'book', returned: '2026-04-02' }, goal: 'feeCents' }, 'library/after');
  assert.equal(a, b);
});

test('every changed character, a wrong section and a changed policy are refused', () => {
  const code = encodeCase(lib, { facts: { kind: 'book', returned: '2026-04-04' }, goal: 'feeCents' }, 'library/after');
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let refused = 0, total = 0;
  for (let i = 0; i < code.length; i++) {
    for (const ch of [alphabet[(alphabet.indexOf(code[i]) + 1) % 64], alphabet[(alphabet.indexOf(code[i]) + 17) % 64]]) {
      total++;
      const bad = code.slice(0, i) + ch + code.slice(i + 1);
      const r = tryDecodeCase(lib, bad, 'library/after');
      if (!r.ok) refused++;
    }
  }
  assert.equal(refused, total, 'no single-character change may decode');
  assert.equal(tryDecodeCase(lib, code, 'library/before').code, 'NOT_AUTHENTIC');
  assert.equal(tryDecodeCase(loadPublicExample('library', 'before'), code, 'library/after').code, 'NOT_AUTHENTIC');
  const edited = structuredClone(lib);
  edited.steps[1].source += ' ';
  assert.equal(tryDecodeCase(edited, code, 'library/after').code, 'NOT_AUTHENTIC');
  for (const junk of ['', 'a', '!!!!', code + 'A', code.slice(1), 'A'.repeat(40)]) assert.equal(tryDecodeCase(lib, junk, 'library/after').ok, false, junk);
});

test('non-canonical base64url and out-of-domain facts are refused', () => {
  assert.throws(() => fromBase64Url('AB'), { code: 'BAD_CODE' }); // unused bits set
  assert.deepEqual([...fromBase64Url(toBase64Url(Uint8Array.from([1, 2, 3, 4, 5])))], [1, 2, 3, 4, 5]);
  assert.throws(() => encodeCase(lib, { facts: { returned: '2026-05-01' } }, 'library/after'), { code: 'OUT_OF_DOMAIN' });
  assert.throws(() => encodeCase(lib, { facts: { kind: 'laptop' } }, 'library/after'), { code: 'OUT_OF_DOMAIN' });
  assert.throws(() => encodeCase(lib, { facts: { nope: 1 } }, 'library/after'), { code: 'BAD_FACT' });
  assert.throws(() => encodeCase(lib, { facts: {}, goal: 'nope' }, 'library/after'), { code: 'BAD_ARGUMENT' });
  assert.throws(() => encodeCase(lib, { facts: {} }, 'bad context'), { code: 'BAD_ARGUMENT' });
});

test('every bundled example round-trips partial facts of every value type, including lists, money and open integers', () => {
  let n = 0;
  for (const name of PUBLIC_EXAMPLE_NAMES) {
    for (const section of ['before', 'after']) {
      const policy = loadPublicExample(name, section);
      const sample = loadPublicExample(name, 'facts');
      const names = inputSpecs(policy).map((i) => i.name);
      for (const drop of [-1, ...names.keys()]) {
        const facts = Object.fromEntries(names.filter((_, i) => i !== drop).map((k) => [k, sample[k]]));
        const goal = Object.keys(policy.outputs).sort()[0];
        const code = encodeCase(policy, { facts, goal }, `${name}/${section}`);
        const back = decodeCase(policy, code, `${name}/${section}`);
        assert.deepEqual({ goal: back.goal, facts: back.facts }, { goal, facts });
        n++;
      }
    }
  }
  assert.ok(n > 40, `round-tripped ${n} cases`);
});

test('open numbers: extremes, negatives and one-sided bounds survive', () => {
  const policy = {
    format: 'loom-typed-1', name: 'x',
    inputs: { free: { type: 'integer' }, atLeast: { type: 'integer', min: -5 }, atMost: { type: 'integer', max: 10 }, qty: { type: 'quantity', unit: 'kg', scale: 1000, min: 0 }, d: { type: 'date' }, b: { type: 'boolean' } },
    steps: [{ id: 'S', source: 's', expr: { op: 'add', args: [{ ref: 'free' }, 1] } }], outputs: { o: 'S' }, precedents: [],
  };
  const vals = [0, 1, -1, 2 ** 40, -(2 ** 40), Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER];
  for (const v of vals) {
    const facts = { free: v, atLeast: Math.max(-5, Math.min(v, 2 ** 52)), atMost: Math.min(10, v), qty: Math.max(0, Math.abs(v)), d: '9999-12-31', b: v > 0 };
    const code = encodeCase(policy, { facts, goal: 'o' }, 'draft/current');
    assert.deepEqual(decodeCase(policy, code, 'draft/current').facts, facts, String(v));
  }
  const d = encodeCase(policy, { facts: { d: '0001-01-01' } }, 'draft/current');
  assert.equal(decodeCase(policy, d, 'draft/current').facts.d, '0001-01-01');
});
