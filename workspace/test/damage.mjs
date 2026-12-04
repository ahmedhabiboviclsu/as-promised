// Random damage for differential tests: turns a valid book into one with several kinds of structural problems.
// Shared by validate-differential.test.mjs and prepare.test.mjs. Not a test file.

const JUNK = [undefined, null, 0, 1, '', ' ', 'x', 'R01', 'R02', true, false, [], ['R01'], ['R01', 'R01'], ['nope'], {}, { decide: 'x' }, { set: {} }, { set: { d0: true } }, { decide: 'a', set: { d0: true } }, { derive: { d1: false } }, { b0: true }, { d0: 'maybe' }];

export function damage(book, r) {
  const b = structuredClone(book);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const n = 1 + Math.floor(r() * 3);
  for (let i = 0; i < n; i++) {
    const rule = pick(b.rules.filter((x) => x && typeof x === 'object' && !Array.isArray(x)));
    switch (Math.floor(r() * 14)) {
      case 0: rule[pick(['id', 'source', 'status', 'when', 'then', 'overrides'])] = pick(JUNK); break;
      case 1: delete rule[pick(['id', 'source', 'status', 'when', 'then', 'overrides'])]; break;
      case 2: rule.overrides = [pick(b.rules.filter((x) => x && typeof x === 'object')).id, pick(b.rules.filter((x) => x && typeof x === 'object')).id, ...(r() < 0.3 ? [rule.id] : [])]; break; // cycles, repeats, self
      case 3: rule.id = pick(b.rules.filter((x) => x && typeof x === 'object')).id; break; // repeated id
      case 4: rule.when = { ...(rule.when && typeof rule.when === 'object' ? rule.when : {}), [pick(['b0', 'd0', 'd1', 'zz', 'region', 'risk', 'route'])]: pick(JUNK) }; break;
      case 5: rule.then = { set: { [pick(['d0', 'd1', 'd2', 'risk', 'route', 'b0', 'q'])]: pick([true, false, 'low', 'x', null]) } }; break;
      case 6: b.rules.splice(Math.floor(r() * b.rules.length), 0, pick([null, 5, 'x', [], {}, { id: 'N' + i }, { id: 'a b', source: 's', status: 'approved', then: { decide: 'z' } }])); break;
      case 7: b.inputs[pick(Object.keys(b.inputs))] = pick([[], [true, true], ['a', 'a'], [1], 'x', null, [true, 'a']]); break;
      case 8: b.derived = pick([undefined, null, [], ['d0', 'd1'], ['d9'], 'x', { d0: 'boolean', d1: { type: 'boolean' }, d2: { values: ['a'] } }, { d0: [true, true] }, Object.keys(b.inputs).length ? { [Object.keys(b.inputs)[0]]: [true] } : {}]); break;
      case 9: b.precedents = pick([undefined, null, [], [{ id: 'p', facts: {}, expected: 'zz' }], [{ id: 'p', facts: {}, expected: 'allow' }, { id: 'p', facts: {}, expected: 'deny' }], [5, {}], 'x']); break;
      case 10: b.fieldLabels = pick([undefined, null, { b0: 'Label', zz: 'x', d0: '' }, [], { d0: 'ok' }]); break;
      case 11: b.name = pick(['', '  ', 5, undefined, 'fine']); break;
      case 12: { const k = pick(Object.keys(b.inputs)); b.inputs[k] = [...b.inputs[k], ...pick([[], ['extra'], [true]])]; break; }
      default: if (rule.then && typeof rule.then === 'object') rule.then = { ...rule.then, [pick(['derive', 'set', 'decide'])]: pick(JUNK) };
    }
  }
  return b;
}
