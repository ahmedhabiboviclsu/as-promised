// Public evidence order: the same policy gives the same published rows whatever order its rules are stored or fire in.
// Every example runs the normal root CLI (`node bin/as-promised.mjs ...`) in a child process, on fixtures written here
// as literal JSON in two storage orders. Nothing is read from the shipped catalog except where a test says so.
//
// The contract (docs/PUBLIC-ENTRY.md): public trace rows {id, source, matched, effect, overriddenBy}, `deciding` and every
// override list are in English locale order of the rule id (R1, R10, R5; alphaOpen before BetaNight), never in storage,
// derivation-round or code-unit order. The engine's own chronological trace is untouched (`workspace decide`, --native).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = path.join(ROOT, 'bin', 'as-promised.mjs');
const made = [];
const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), 'pe-order-')); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const lib = (...p) => import(pathToFileURL(path.join(ROOT, ...p)).href);

function run(argv, cwd) {
  const r = spawnSync(process.execPath, [ENTRY, ...argv], { cwd, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, out: () => JSON.parse(r.stdout), error: () => JSON.parse(r.stderr).error };
}
const english = new Intl.Collator('en');
const sorted = (ids) => [...ids].sort((a, b) => english.compare(a, b));

const rule = (id, when, then, overrides = []) => ({ id, source: `${id} clause.`, when, then, overrides, status: 'approved' });
const markdown = (book) => `# ${book.name}\n\n${book.rules.map((r) => `${r.id}. ${r.source}`).join('\n\n')}\n`;
const reversed = (book) => ({ ...book, rules: [...book.rules].reverse() });

/** A project directory (./rulebooks + ./policies) holding the book, with its labeled source. */
function project(book) {
  const cwd = tmp();
  mkdirSync(path.join(cwd, 'rulebooks'));
  mkdirSync(path.join(cwd, 'policies'));
  writeFileSync(path.join(cwd, 'rulebooks', `${book.name}.json`), JSON.stringify(book));
  writeFileSync(path.join(cwd, 'policies', `${book.name}.md`), markdown(book));
  return cwd;
}

/**
 * Two CHECKED books with the same four clauses. ZuluQualifies derives qualified=true from certified; MiddleBase is the
 * default; AlphaQuick (on the derived fact) and BetaQuick (on urgent) both override it and both pay fast.
 */
const TRACE_BOOK = {
  name: 'trace-book',
  inputs: { certified: [false, true], urgent: [false, true] },
  derived: { qualified: [true] },
  rules: [
    rule('ZuluQualifies', { certified: true }, { set: { qualified: true } }),
    rule('MiddleBase', {}, { decide: 'ordinary' }),
    rule('AlphaQuick', { qualified: true }, { decide: 'fast' }, ['MiddleBase']),
    rule('BetaQuick', { urgent: true }, { decide: 'fast' }, ['MiddleBase']),
  ],
  precedents: [],
};
const CASES = [
  { facts: { certified: true, urgent: true }, trace: ['AlphaQuick', 'BetaQuick', 'MiddleBase', 'ZuluQualifies'], winners: ['AlphaQuick', 'BetaQuick'], outcome: 'fast' },
  { facts: { certified: false, urgent: true }, trace: ['BetaQuick', 'MiddleBase'], winners: ['BetaQuick'], outcome: 'fast' },
  { facts: { certified: true, urgent: false }, trace: ['AlphaQuick', 'MiddleBase', 'ZuluQualifies'], winners: ['AlphaQuick'], outcome: 'fast' },
];

test('query: the two storage orders of one policy give byte-identical public evidence', () => {
  const a = project(TRACE_BOOK);
  const b = project(reversed(TRACE_BOOK));
  for (const c of CASES) {
    const ra = run(['query', 'trace-book', JSON.stringify(c.facts)], a);
    const rb = run(['query', 'trace-book', JSON.stringify(c.facts)], b);
    assert.equal(ra.status, 0, ra.stderr);
    assert.equal(ra.stdout, rb.stdout, `${JSON.stringify(c.facts)}: stdout differs between storage orders`);
    const out = ra.out();
    assert.deepEqual(out.trace.map((t) => t.id), c.trace);
    assert.deepEqual(out.deciding, c.winners);
    assert.equal(out.outcome, c.outcome);
    for (const row of out.trace) {
      assert.deepEqual(Object.keys(row), ['id', 'source', 'matched', 'effect', 'overriddenBy']);
      assert.deepEqual(row.overriddenBy, sorted(row.overriddenBy));
    }
  }
});

test('query: one outcome from two rules lists both winners, and the default names both overriders, in canonical order', () => {
  for (const book of [TRACE_BOOK, reversed(TRACE_BOOK)]) {
    const out = run(['query', 'trace-book', '{"certified":true,"urgent":true}'], project(book)).out();
    assert.deepEqual(out.deciding, ['AlphaQuick', 'BetaQuick']);
    const middle = out.trace.find((t) => t.id === 'MiddleBase');
    assert.deepEqual(middle.overriddenBy, ['AlphaQuick', 'BetaQuick']);
    assert.deepEqual(middle.effect, { decide: 'ordinary' });
    const zulu = out.trace.find((t) => t.id === 'ZuluQualifies');
    assert.deepEqual(zulu, { id: 'ZuluQualifies', source: 'ZuluQualifies clause.', matched: { certified: true }, effect: { set: { qualified: true } }, overriddenBy: [] });
  }
});

test('consult: the trace of a complete case equals the query trace, in either storage order', () => {
  for (const book of [TRACE_BOOK, reversed(TRACE_BOOK)]) {
    const cwd = project(book);
    for (const c of CASES) {
      const facts = JSON.stringify(c.facts);
      const q = run(['query', 'trace-book', facts], cwd).out();
      const t = run(['consult', 'trace-book', facts, 'trace'], cwd).out();
      assert.deepEqual(t.trace, q.trace);
      assert.deepEqual(t.winningRules, q.deciding);
      assert.deepEqual(t.trace.map((r) => r.id), c.trace);
    }
  }
});

test('mixed-case ids follow the English locale order, not code-unit order', () => {
  const lab = {
    name: 'lab-access',
    inputs: { badge: [false, true], night: [false, true] },
    derived: { cleared: [true] },
    rules: [
      rule('zuluBadge', { badge: true }, { set: { cleared: true } }),
      rule('Middle', {}, { decide: 'deny' }),
      rule('alphaOpen', { cleared: true }, { decide: 'allow' }, ['Middle']),
      rule('BetaNight', { night: true }, { decide: 'allow' }, ['Middle']),
    ],
    precedents: [],
  };
  const facts = '{"badge":true,"night":true}';
  const want = ['alphaOpen', 'BetaNight', 'Middle', 'zuluBadge'];
  assert.notDeepEqual(want, [...want].sort(), 'the fixture must tell locale order from code-unit order');
  const outs = [lab, reversed(lab)].map((book) => run(['query', 'lab-access', facts], project(book)));
  assert.equal(outs[0].stdout, outs[1].stdout);
  assert.deepEqual(outs[0].out().trace.map((t) => t.id), want);
  assert.deepEqual(outs[0].out().deciding, ['alphaOpen', 'BetaNight']);
  assert.deepEqual(outs[0].out().trace.find((t) => t.id === 'Middle').overriddenBy, ['alphaOpen', 'BetaNight']);
});

test('check: the rules of a conflict are listed in English locale order (R1, R10, R5), in either storage order', () => {
  const clash = {
    name: 'clash',
    inputs: { zone: ['a'] },
    derived: {},
    rules: [rule('R5', {}, { decide: 'five' }), rule('R10', {}, { decide: 'ten' }), rule('R1', {}, { decide: 'one' })],
    precedents: [],
  };
  const files = [clash, reversed(clash)].map((book) => {
    const cwd = tmp();
    writeFileSync(path.join(cwd, 'book.json'), JSON.stringify(book));
    return run(['check', 'book.json'], cwd);
  });
  for (const r of files) {
    assert.equal(r.status, 1);
    assert.deepEqual(r.out()[0].problems, [{ facts: { zone: 'a' }, kind: 'conflict', rules: ['R1 \u00b7 R1 clause.', 'R10 \u00b7 R10 clause.', 'R5 \u00b7 R5 clause.'] }]);
  }
  assert.equal(files[0].stdout, files[1].stdout);
});

test('check original: every conflict lists its rules in English locale order', () => {
  const [x] = run(['check', 'original'], tmp()).out();
  const conflicts = x.problems.filter((p) => p.kind === 'conflict');
  assert.equal(conflicts.length, 54);
  for (const p of conflicts) {
    const ids = p.rules.map((s) => s.split(' \u00b7 ')[0]);
    assert.deepEqual(ids, sorted(ids), JSON.stringify(p.facts));
  }
  assert.ok(conflicts.some((p) => p.rules.some((s) => s.startsWith('R10 '))), 'the draft has an R10 conflict that would sort after R5 numerically');
});

test('decide: the booking trace keeps the English locale order', () => {
  const out = run(['decide', 'LA-204'], tmp()).out();
  assert.deepEqual(out.trace.map((t) => t.id), ['R1', 'R11', 'R6']);
  assert.deepEqual(out.deciding, ['R6']);
});

// ---- receipts: a new owner policy, newly issued and reopened ---------------------------------------------------------

/** A NEW owner policy (not the bundled catalog) as {book, source} with its complete labeled source. */
const doc = (book) => ({ book, source: markdown(book) });
const LAB = {
  name: 'lab-access',
  inputs: { badge: [false, true], night: [false, true] },
  derived: { cleared: [true] },
  rules: [
    rule('zuluBadge', { badge: true }, { set: { cleared: true } }),
    rule('Middle', {}, { decide: 'deny' }),
    rule('alphaOpen', { cleared: true }, { decide: 'allow' }, ['Middle']),
    rule('BetaNight', { night: true }, { decide: 'allow' }, ['Middle']),
  ],
  precedents: [{ id: 'badge-only', facts: { badge: true, night: false }, expected: 'allow' }],
};
const LAB_FACTS = [{ badge: true, night: true }, { badge: false, night: true }, { badge: true, night: false }];

test('verdict and amendment receipts of a new owner policy reopen with identical evidence in both storage orders', async () => {
  const V = await lib('web', 'public', 'js', 'features', 'replay-compat-verify.mjs');
  const { portableEngine } = await lib('web', 'public', 'js', 'features', 'replay-compat-engine.mjs');
  const forward = doc(LAB);
  const backward = doc(reversed(LAB));
  const widened = doc({ ...LAB, rules: [...LAB.rules, rule('Omega', { badge: false, night: false }, { decide: 'deny' }, [])], precedents: LAB.precedents });
  const cwd = tmp();
  const seal = (kind, base, candidate, selected) => {
    const body = { verifier: V.RC_REVIEW_VERIFIER, kind, base, baseId: V.rcVersionId(base) };
    if (candidate) Object.assign(body, { candidate, candidateId: V.rcVersionId(candidate) });
    return V.rcSealReview({ ...body, selected, evidence: V.rcComputeEvidence(portableEngine, base, candidate ?? null, selected) });
  };
  let issued = 0;
  const evidence = { verdict: [], amendment: [] };
  for (const [label, base] of [['forward', forward], ['backward', backward]]) {
    for (const [i, selected] of LAB_FACTS.entries()) {
      for (const kind of ['verdict', 'amendment']) {
        // Amendment: the same policy in the other storage order (nothing may change) with a clause added to it.
        const candidate = kind === 'amendment' ? (label === 'forward' ? widened : doc({ ...widened.book, rules: [...widened.book.rules].reverse() })) : null;
        const file = `${kind}-${label}-${i}.json`;
        writeFileSync(path.join(cwd, file), `${JSON.stringify(seal(kind, base, candidate, selected), null, 2)}\n`);
        const r = run(['replay', file], cwd);
        assert.equal(r.status, 0, `${file}: ${r.stderr}`);
        const out = r.out();
        assert.equal(out.verified, true, file);
        evidence[kind][label === 'forward' ? i : i + LAB_FACTS.length] = out.evidence;
        issued++;
      }
    }
  }
  assert.equal(issued, 12);
  for (const kind of ['verdict', 'amendment']) {
    for (let i = 0; i < LAB_FACTS.length; i++) assert.deepEqual(evidence[kind][i], evidence[kind][i + LAB_FACTS.length], `${kind} #${i}`);
  }
  // The trace the receipt carries is the public one: locale order, both winners.
  assert.deepEqual(evidence.verdict[0].trace.map((t) => t.id), ['alphaOpen', 'BetaNight', 'Middle', 'zuluBadge']);
  assert.deepEqual(evidence.verdict[0].deciding, ['alphaOpen', 'BetaNight']);
  // Omega adds a second clause (same outcome) to exactly one assignment: one explanation-only change, no outcome change.
  assert.deepEqual([evidence.amendment[0].changed, evidence.amendment[0].explanationOnly, evidence.amendment[0].passed], [0, 1, true]);
});

test('a reordered copy is no change: an amendment from one storage order to the other changes and explains nothing', async () => {
  const V = await lib('web', 'public', 'js', 'features', 'replay-compat-verify.mjs');
  const { portableEngine } = await lib('web', 'public', 'js', 'features', 'replay-compat-engine.mjs');
  const { finiteEngines } = await lib('replay-compat', 'src', 'engines.mjs');
  const base = doc(TRACE_BOOK);
  const candidate = doc(reversed(TRACE_BOOK));
  for (const c of CASES) {
    const evidence = V.rcComputeEvidence(portableEngine, base, candidate, c.facts);
    assert.deepEqual([evidence.changed, evidence.explanationOnly, evidence.passed], [0, 0, true]);
    assert.deepEqual(evidence.after.trace.map((t) => t.id), c.trace);
    assert.deepEqual(evidence.after.deciding, c.winners);
    const receipt = V.rcSealReview({ verifier: V.RC_REVIEW_VERIFIER, kind: 'amendment', base, baseId: V.rcVersionId(base), candidate, candidateId: V.rcVersionId(candidate), selected: c.facts, evidence });
    const verified = V.rcVerifyReview(receipt, { engines: finiteEngines() });
    assert.equal(verified.ok, true, JSON.stringify(verified.refused));
  }
});

test('a case package of a new owner policy reopens to the same consultation in both storage orders', () => {
  const cwd = tmp();
  const outs = [LAB, reversed(LAB)].map((book, i) => {
    writeFileSync(path.join(cwd, `lab-${i}.json`), JSON.stringify(doc(book)));
    const issued = run(['case-package', `lab-${i}.json`, JSON.stringify(LAB_FACTS[0])], cwd);
    assert.equal(issued.status, 0, issued.stderr);
    writeFileSync(path.join(cwd, `package-${i}.json`), issued.stdout);
    const reopened = run(['replay', `package-${i}.json`], cwd);
    assert.equal(reopened.status, 0, reopened.stderr);
    return reopened.out();
  });
  assert.equal(outs[0].verified, true);
  assert.deepEqual(outs[0].evidence, outs[1].evidence);
  assert.deepEqual(outs[0].evidence.trace.map((t) => t.id), ['alphaOpen', 'BetaNight', 'Middle', 'zuluBadge']);
  assert.deepEqual(outs[0].evidence.winningRules, ['alphaOpen', 'BetaNight']);
});
