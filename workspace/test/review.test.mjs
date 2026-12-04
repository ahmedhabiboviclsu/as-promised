import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFileSync, existsSync, renameSync } from 'node:fs';
import { previewChange, approveChange, commitFiles, withLock, loadCandidate } from '../src/review.mjs';
import { checkBook, selectBook, createWorkspace } from '../src/workspace.mjs';
import { saveDraft } from '../src/drafts.mjs';
import { PreparedCache } from '../src/cache.mjs';
import { sealBook } from '../src/book.mjs';
import { withTmp, layout, shipping, md, write, read, listing, newWs, clone } from './helpers.mjs';

/** Candidate that adds the late-local exception and its own precedent. Honors every promise. */
const regional = () => {
  const b = shipping();
  b.rules.push({ id: 'RegionalCredit', source: 'Late local shipments earn a credit.', when: { arrival: 'late', zone: 'local' }, then: { decide: 'service_credit' }, overrides: ['S1'], status: 'approved' });
  b.precedents.push({ id: 'repair', facts: { service: 'standard', arrival: 'late', zone: 'local' }, expected: 'service_credit' });
  return b;
};
const put = (dir, name, book, source) => {
  const f = path.join(dir, name);
  write(f, `${JSON.stringify(sealBook(book), null, 2)}\n`);
  if (source !== undefined) write(f.replace(/\.json$/, '.md'), source);
  return f;
};
const setup = (dir) => { layout(dir, { ship: shipping() }); return newWs(dir); };

test('a harmless rename keeps every promise and changes no decision', async () => {
  await withTmp(async (dir) => {
    const ws = setup(dir);
    const b = shipping();
    b.rules[1].id = 'PriorityLate';
    b.precedents[0].id = 'renamed-case';
    const f = put(dir, 'cand.json', b, md(b));
    const r = previewChange(ws, 'ship', { file: f, sourceFile: f.replace('.json', '.md') });
    assert.equal(r.promotable, true, JSON.stringify(r.blockers));
    assert.deepEqual(r.decisionChanges, { total: 8, changed: 0, examples: [] });
    assert.deepEqual(r.promises.counts, { upheld: 2 });
    assert.match(r.digest, /^[0-9a-f]{64}$/);
    assert.deepEqual(r.warnings.map((w) => w.code), []);
  });
});

test('a genuine reversal blocks promotion and names the case, facts, clause and sentence', async () => {
  await withTmp(async (dir) => {
    const ws = setup(dir);
    const b = shipping();
    b.rules.push({ id: 'Cut', source: 'Remote priority shipments are not credited.', when: { service: 'priority', zone: 'remote' }, then: { decide: 'no_credit' }, overrides: ['S2'], status: 'approved' });
    const f = put(dir, 'cand.json', b, md(b));
    const r = previewChange(ws, 'ship', { file: f });
    assert.equal(r.promotable, false);
    const blocker = r.blockers.find((x) => x.code === 'promise-not-upheld');
    assert.equal(blocker.precedent, 'late-priority-remote');
    assert.equal(blocker.status, 'reversed');
    assert.deepEqual(blocker.deciding, [{ id: 'Cut', source: 'Remote priority shipments are not credited.' }]);
    const row = r.promises.results.find((p) => p.id === 'late-priority-remote');
    assert.deepEqual([row.expected, row.actual, row.baselineStatus], ['service_credit', 'no_credit', 'upheld']);
    assert.ok(r.decisionChanges.changed > 0);
  });
});

test('original expectations win: an edited expectation is refused, a removed precedent is still checked', async () => {
  await withTmp(async (dir) => {
    const ws = setup(dir);
    const edited = shipping();
    edited.precedents[0].expected = 'no_credit';
    edited.rules[1].then.decide = 'no_credit';
    const r1 = previewChange(ws, 'ship', { file: put(dir, 'c1.json', edited, md(edited)) });
    assert.ok(r1.blockers.some((x) => x.code === 'expectation-edited' && x.baselineExpected === 'service_credit' && x.candidateExpected === 'no_credit'));
    assert.equal(r1.promotable, false);

    const removed = shipping();
    removed.precedents = [];
    removed.rules[1].then.decide = 'no_credit';
    const r2 = previewChange(ws, 'ship', { file: put(dir, 'c2.json', removed, md(removed)) });
    assert.equal(r2.promotable, false, 'dropping the case does not drop the promise');
    assert.ok(r2.blockers.some((x) => x.code === 'promise-not-upheld' && x.precedent === 'late-priority-remote'));
    assert.ok(r2.warnings.some((x) => x.code === 'precedent-removed'));
  });
});

test('blockers: gaps, conflicts, unreachable, stale or missing source, invalid, renamed', async () => {
  await withTmp(async (dir) => {
    const ws = setup(dir);
    const codes = (b, src) => previewChange(ws, 'ship', { file: put(dir, 'c.json', b, src ?? md(b)) }).blockers.map((x) => x.code);
    const gap = shipping(); gap.rules[1].overrides = []; gap.rules.shift();
    assert.ok(codes(gap).includes('gaps'));
    const conflict = shipping(); conflict.rules.push({ id: 'X', source: 'x', when: { zone: 'local' }, then: { decide: 'service_credit' }, overrides: [], status: 'approved' });
    assert.ok(codes(conflict).includes('conflicts'));
    const dead = shipping(); dead.rules.push({ id: 'Dead', source: 'dead', when: { service: 'priority', arrival: 'late' }, then: { decide: 'service_credit' }, overrides: [], status: 'approved' }); dead.rules[1].overrides = ['S1', 'Dead'];
    assert.ok(codes(dead).includes('unreachable-always-overridden'));
    const drifted = regional();
    assert.ok(codes(drifted, md(shipping())).includes('source-missing'));
    const stale = shipping(); stale.rules[0].source = 'A shipment earns no credit.';
    assert.ok(codes(stale, md(shipping())).includes('source-drift'), 'rule text changed but the labeled source still has the old sentence');
    const invalid = shipping(); invalid.rules[1].when.zone = 'moon';
    assert.ok(codes(invalid).includes('invalid-candidate'));
    const renamed = shipping(); renamed.name = 'other';
    assert.ok(codes(renamed).includes('name-changed'));
  });
});

test('without a new source file the existing source is checked against the candidate rules', async () => {
  await withTmp(async (dir) => {
    const ws = setup(dir);
    const same = shipping(); // unchanged text: the current policies/ship.md still matches
    same.rules[1].overrides = ['S1'];
    const ok = previewChange(ws, 'ship', { file: put(dir, 'a.json', same) });
    assert.deepEqual([ok.promotable, ok.candidate.source.from], [true, 'base']);
    const r = regional();
    const bad = previewChange(ws, 'ship', { file: put(dir, 'b.json', r) });
    assert.equal(bad.promotable, false);
    assert.ok(bad.blockers.some((x) => x.code === 'source-missing' && x.rule === 'RegionalCredit'));
  });
});

test('preview writes nothing; candidates may be checked, raw, {book,source}, or integration drafts', async () => {
  await withTmp(async (dir) => {
    const ws = setup(dir);
    const before = listing(dir);
    const r = regional();
    const shapes = {
      checked: put(dir, 'cand-checked.json', r, md(r)),
    };
    write(path.join(dir, 'cand-raw.json'), JSON.stringify(r));
    write(path.join(dir, 'cand-bs.json'), JSON.stringify({ book: r, source: md(r) }));
    write(path.join(dir, 'cand-int.json'), JSON.stringify({ schema: 'loom.policy-draft/1', status: 'draft', document: { book: r, source: md(r) } }));
    const digests = [];
    for (const [file, src] of [[shapes.checked, 'cand-checked.md'], ['cand-raw.json', 'cand-checked.md'], ['cand-bs.json'], ['cand-int.json']]) {
      const rep = previewChange(ws, 'ship', { file: path.join(dir, path.basename(file)), ...(src ? { sourceFile: path.join(dir, src) } : {}) });
      assert.equal(rep.promotable, true, `${file}: ${JSON.stringify(rep.blockers)}`);
      assert.equal(rep.decisionChanges.changed, 1);
      digests.push(rep.digest);
    }
    assert.equal(new Set(digests).size, 1, 'the digest names content, not file shape');
    assert.throws(() => previewChange(ws, 'ship', { file: path.join(dir, 'nope.json') }), { code: 'file-not-found' });
    write(path.join(dir, 'bad.json'), '{x');
    assert.throws(() => previewChange(ws, 'ship', { file: path.join(dir, 'bad.json') }), { code: 'malformed-json' });
    assert.deepEqual(listing(dir).filter((p) => !p.startsWith('cand') && p !== 'bad.json'), before);
  });
});

test('approve needs a digest, and a named or explicit reviewer', async () => {
  await withTmp(async (dir) => {
    const ws = setup(dir);
    const r = regional();
    const f = put(dir, 'cand.json', r, md(r));
    const src = path.join(dir, 'cand.md');
    const { digest } = previewChange(ws, 'ship', { file: f, sourceFile: src });
    const cand = { file: f, sourceFile: src };
    await assert.rejects(approveChange(ws, { book: 'ship', candidate: cand, digest }), { code: 'needs-approval' });
    await assert.rejects(approveChange(ws, { book: 'ship', candidate: cand, digest, reviewedBy: '   ' }), { code: 'needs-approval' });
    await assert.rejects(approveChange(ws, { book: 'ship', candidate: cand, digest, explicitReviewed: 'yes' }), { code: 'needs-approval' });
    await assert.rejects(approveChange(ws, { book: 'ship', candidate: cand, reviewedBy: 'Ahmed' }), { code: 'needs-digest' });
    await assert.rejects(approveChange(ws, { book: 'ship', candidate: cand, digest: 'f'.repeat(64), reviewedBy: 'Ahmed' }), { code: 'digest-mismatch' });
    assert.deepEqual(listing(dir).filter((p) => p.startsWith('rulebooks') || p.startsWith('policies')), ['policies', 'policies/ship.md', 'rulebooks', 'rulebooks/ship.json']);
  });
});

test('approve replaces book, source and approval record together; expectations are preserved', async () => {
  await withTmp(async (dir) => {
    const ws = setup(dir);
    const r = regional();
    const f = put(dir, 'cand.json', r, md(r));
    const cand = { file: f, sourceFile: path.join(dir, 'cand.md') };
    const { digest } = previewChange(ws, 'ship', cand);
    const out = await approveChange(ws, { book: 'ship', candidate: cand, digest, reviewedBy: 'Ahmed' });
    assert.equal(out.status, 'applied');
    assert.equal(read(path.join(dir, 'policies', 'ship.md')), md(r));
    const after = JSON.parse(read(path.join(dir, 'rulebooks', 'ship.json')));
    assert.deepEqual(Object.keys(after), ['sha256', 'book']);
    assert.equal(after.book.rules.length, 3);
    assert.deepEqual(after.book.precedents.slice(0, 2), shipping().precedents, 'original expectations are untouched');
    const rec = JSON.parse(read(out.written.at(-1)));
    assert.deepEqual([rec.reviewedBy, rec.explicitReviewed, rec.attestation, rec.baseSha256 === sealBook(shipping()).sha256], ['Ahmed', false, { source: 'invoker', verified: false }, true]);
    assert.deepEqual(rec.preservedExpectations.map((p) => [p.id, p.expected]), [['late-priority-remote', 'service_credit'], ['on-time-standard-local', 'no_credit']]);
    assert.equal(checkBook(ws, 'ship').ok, true, 'the replaced book still verifies, including its checksum and source');
    assert.equal(listing(path.join(dir, 'rulebooks')).includes('.loom-lock'), false, 'the lock is released');
    assert.equal(listing(path.join(dir, 'rulebooks')).some((n) => n.endsWith('.tmp')), false);

    // Retrying the same approval is safe and writes nothing.
    const again = await approveChange(ws, { book: 'ship', candidate: cand, digest, reviewedBy: 'Ahmed' });
    assert.equal(again.status, 'already-applied');
  });
});

test('explicit reviewed approval records no name and says so', async () => {
  await withTmp(async (dir) => {
    const ws = setup(dir);
    const r = regional();
    const f = put(dir, 'cand.json', r, md(r));
    const cand = { file: f, sourceFile: path.join(dir, 'cand.md') };
    const { digest } = previewChange(ws, 'ship', cand);
    const out = await approveChange(ws, { book: 'ship', candidate: cand, digest, explicitReviewed: true });
    assert.deepEqual([out.approval.reviewedBy, out.approval.explicitReviewed], [null, true]);
  });
});

test('approve refuses a blocked candidate and changes nothing', async () => {
  await withTmp(async (dir) => {
    const ws = setup(dir);
    const b = shipping();
    b.rules.push({ id: 'Cut', source: 'Remote priority shipments are not credited.', when: { service: 'priority', zone: 'remote' }, then: { decide: 'no_credit' }, overrides: ['S2'], status: 'approved' });
    const f = put(dir, 'cand.json', b, md(b));
    const cand = { file: f, sourceFile: path.join(dir, 'cand.md') };
    const { digest } = previewChange(ws, 'ship', cand);
    const before = [read(path.join(dir, 'rulebooks', 'ship.json')), read(path.join(dir, 'policies', 'ship.md'))];
    const out = await approveChange(ws, { book: 'ship', candidate: cand, digest, reviewedBy: 'Ahmed' });
    assert.equal(out.status, 'refused');
    assert.ok(out.blockers.some((x) => x.code === 'promise-not-upheld'));
    assert.deepEqual([read(path.join(dir, 'rulebooks', 'ship.json')), read(path.join(dir, 'policies', 'ship.md'))], before);
    assert.equal(existsSync(path.join(dir, 'rulebooks', '.approvals')), false);
  });
});

test('approve refuses a candidate that drops, renames or rewrites a protected case, even when every decision still matches', async () => {
  await withTmp(async (dir) => {
    const ws = setup(dir);
    const live = [() => read(path.join(dir, 'rulebooks', 'ship.json')), () => read(path.join(dir, 'policies', 'ship.md'))];
    const before = live.map((f) => f());
    const variants = {
      'protected-case-removed': (b) => { b.precedents = b.precedents.slice(1); },
      renamed: (b) => { b.precedents[0].id = 'renamed-case'; },
      'protected-case-expectation-changed': (b) => { b.precedents[0].expected = 'no_credit'; b.rules[1].then.decide = 'no_credit'; },
      'protected-case-facts-changed': (b) => { b.precedents[0].facts = { ...b.precedents[0].facts, zone: b.precedents[0].facts.zone === 'local' ? 'remote' : 'local' }; },
    };
    for (const [code, edit] of Object.entries(variants)) {
      const b = shipping();
      edit(b);
      const f = put(dir, 'cand.json', b, md(b));
      const cand = { file: f, sourceFile: path.join(dir, 'cand.md') };
      const { digest } = previewChange(ws, 'ship', cand);
      const out = await approveChange(ws, { book: 'ship', candidate: cand, digest, reviewedBy: 'Ahmed' });
      assert.equal(out.status, 'refused', code);
      assert.ok(out.blockers.some((x) => x.code.startsWith('protected-case-') || x.code === 'expectation-edited' || x.code === 'promise-not-upheld'), code);
      assert.deepEqual(live.map((fn) => fn()), before, code);
      assert.equal(existsSync(path.join(dir, 'rulebooks', '.approvals')), false, code);
    }
  });
});

test('a changed base or candidate after preview makes the digest stale', async () => {
  await withTmp(async (dir) => {
    const ws = setup(dir);
    const r = regional();
    const f = put(dir, 'cand.json', r, md(r));
    const cand = { file: f, sourceFile: path.join(dir, 'cand.md') };
    const { digest } = previewChange(ws, 'ship', cand);
    write(path.join(dir, 'cand.md'), `${md(r)}\n`); // source bytes changed (still in sync)
    await assert.rejects(approveChange(ws, { book: 'ship', candidate: cand, digest, reviewedBy: 'A' }), { code: 'digest-mismatch' });
    write(path.join(dir, 'cand.md'), md(r));
    const other = shipping(); other.rules[0].source = 'A different base sentence.';
    layout(dir, { ship: other }, {});
    await assert.rejects(approveChange(ws, { book: 'ship', candidate: cand, digest, reviewedBy: 'A' }), { code: 'digest-mismatch' }, 'the base changed after the preview');
  });
});

test('failure while replacing restores every file', async () => {
  await withTmp(async (dir) => {
    const ws = setup(dir);
    const r = regional();
    const f = put(dir, 'cand.json', r, md(r));
    const cand = { file: f, sourceFile: path.join(dir, 'cand.md') };
    const { digest } = previewChange(ws, 'ship', cand);
    const before = [read(path.join(dir, 'rulebooks', 'ship.json')), read(path.join(dir, 'policies', 'ship.md'))];
    let n = 0;
    const fsOps = { rename: (a, b) => { if (++n === 2) throw new Error('disk full'); return renameSync(a, b); } };
    await assert.rejects(approveChange(ws, { book: 'ship', candidate: cand, digest, reviewedBy: 'A', fsOps }), { code: 'commit-failed' });
    assert.deepEqual([read(path.join(dir, 'rulebooks', 'ship.json')), read(path.join(dir, 'policies', 'ship.md'))], before);
    assert.deepEqual(listing(path.join(dir, 'rulebooks')), ['ship.json'], 'no temp, lock or approval files remain');
    assert.equal(listing(path.join(dir, 'policies')).join(), 'ship.md');
    // The same approval still works afterwards.
    assert.equal((await approveChange(ws, { book: 'ship', candidate: cand, digest, reviewedBy: 'A' })).status, 'applied');
  });
});

test('commitFiles restores earlier contents and removes files it created', async () => {
  await withTmp(async (dir) => {
    const a = path.join(dir, 'a.txt');
    const b = path.join(dir, 'sub', 'b.txt');
    writeFileSync(a, 'old');
    let n = 0;
    assert.throws(() => commitFiles([{ path: a, text: 'new-a' }, { path: b, text: 'new-b' }], { rename: (x, y) => { if (++n === 2) throw new Error('boom'); return renameSync(x, y); } }), { code: 'commit-failed' });
    assert.equal(read(a), 'old');
    assert.equal(existsSync(b), false);
    commitFiles([{ path: a, text: 'new-a' }, { path: b, text: 'new-b' }]);
    assert.deepEqual([read(a), read(b)], ['new-a', 'new-b']);
  });
});

test('concurrent approvals of the same candidate apply once', async () => {
  await withTmp(async (dir) => {
    const ws = setup(dir);
    const r = regional();
    const f = put(dir, 'cand.json', r, md(r));
    const cand = { file: f, sourceFile: path.join(dir, 'cand.md') };
    const { digest } = previewChange(ws, 'ship', cand);
    const results = await Promise.all([1, 2, 3, 4].map((i) => approveChange(newWs(dir), { book: 'ship', candidate: cand, digest, reviewedBy: `R${i}` })));
    assert.deepEqual(results.map((x) => x.status).sort(), ['already-applied', 'already-applied', 'already-applied', 'applied']);
    assert.equal(checkBook(ws, 'ship').ok, true);
    assert.equal(listing(path.join(dir, 'rulebooks')).filter((p) => p.startsWith('.approvals/')).length, 1);
  });
});

test('concurrent approvals of different candidates: one wins, the other sees a stale digest', async () => {
  await withTmp(async (dir) => {
    const ws = setup(dir);
    const r1 = regional();
    const r2 = regional();
    r2.rules[2].source = 'Late local shipments earn a credit, always.';
    const c1 = { file: put(dir, 'c1.json', r1, md(r1)), sourceFile: path.join(dir, 'c1.md') };
    const c2 = { file: put(dir, 'c2.json', r2, md(r2)), sourceFile: path.join(dir, 'c2.md') };
    const d1 = previewChange(ws, 'ship', c1).digest;
    const d2 = previewChange(ws, 'ship', c2).digest;
    const settled = await Promise.allSettled([
      approveChange(newWs(dir), { book: 'ship', candidate: c1, digest: d1, reviewedBy: 'A' }),
      approveChange(newWs(dir), { book: 'ship', candidate: c2, digest: d2, reviewedBy: 'B' }),
    ]);
    assert.equal(settled.filter((s) => s.status === 'fulfilled' && s.value.status === 'applied').length, 1);
    assert.equal(settled.filter((s) => s.status === 'rejected' && s.reason.code === 'digest-mismatch').length, 1);
    assert.equal(checkBook(ws, 'ship').ok, true, 'book and source still agree');
  });
});

test('lock: waits for a live owner, takes over a dead or old one, releases on error', async () => {
  await withTmp(async (dir) => {
    const lock = path.join(dir, '.loom-lock');
    writeFileSync(lock, JSON.stringify({ pid: process.pid, token: 'live' }));
    await assert.rejects(withLock(dir, async () => 1, { timeoutMs: 150 }), { code: 'locked' });
    writeFileSync(lock, JSON.stringify({ pid: 2 ** 22 + 12345, token: 'dead' }));
    assert.equal(await withLock(dir, async () => 'took-over', { timeoutMs: 500 }), 'took-over');
    assert.equal(existsSync(lock), false);
    writeFileSync(lock, JSON.stringify({ pid: process.pid, token: 'old' }));
    assert.equal(await withLock(dir, async () => 'old-taken', { timeoutMs: 500, staleMs: -1 }), 'old-taken');
    await assert.rejects(withLock(dir, async () => { throw new Error('inside'); }), /inside/);
    assert.equal(existsSync(lock), false);
    assert.deepEqual(listing(dir), []);
  });
});

test('books from the packaged catalog are read-only', async () => {
  await withTmp(async (dir) => {
    const cat = layout(path.join(dir, 'cat'), { shipped: shipping() });
    const ws = createWorkspace({ cwd: path.join(dir, 'empty'), env: {}, cache: new PreparedCache(), catalogDir: cat });
    const r = regional();
    const f = put(dir, 'cand.json', r, md(r));
    await assert.rejects(approveChange(ws, { book: 'shipped', candidate: { file: f, sourceFile: path.join(dir, 'cand.md') }, digest: 'a'.repeat(64), reviewedBy: 'A' }), { code: 'read-only-origin' });
  });
});

test('approval keeps the existing file format (raw and {book, source})', async () => {
  await withTmp(async (dir) => {
    for (const fmt of ['raw', 'book-source']) {
      const d = path.join(dir, fmt);
      layout(d, { ship: shipping() }, { format: fmt });
      const ws = newWs(d);
      const r = regional();
      write(path.join(d, 'cand.json'), JSON.stringify({ book: r, source: md(r) }));
      const cand = { file: path.join(d, 'cand.json') };
      const { digest } = previewChange(ws, 'ship', cand);
      assert.equal((await approveChange(ws, { book: 'ship', candidate: cand, digest, reviewedBy: 'A' })).status, 'applied');
      const written = JSON.parse(read(path.join(d, 'rulebooks', 'ship.json')));
      if (fmt === 'raw') assert.deepEqual(Object.keys(written).slice(0, 2), ['name', 'inputs']);
      else assert.deepEqual(Object.keys(written), ['book', 'source']);
      assert.equal(checkBook(newWs(d), 'ship').ok, true, fmt);
    }
  });
});

test('drafts: saved inertly, previewed, and promoted only through approve', async () => {
  await withTmp(async (dir) => {
    const ws = setup(dir);
    const r = regional();
    const saved = saveDraft(ws, { candidate: { book: r }, source: md(r), base: 'ship', title: 'Late local credit' });
    assert.equal(saved.status, 'saved');
    assert.equal(saved.valid, true);
    assert.equal(saveDraft(ws, { candidate: { book: r }, source: md(r), base: 'ship', title: 'Late local credit' }).status, 'unchanged');
    assert.deepEqual(listing(dir).filter((p) => p.startsWith('rulebooks') || p.startsWith('policies')), ['policies', 'policies/ship.md', 'rulebooks', 'rulebooks/ship.json']);
    assert.ok(existsSync(path.join(dir, '.loom-drafts', `${saved.id}.json`)));
    const cand = { file: path.join(dir, '.loom-drafts', `${saved.id}.json`) };
    assert.equal(loadCandidate(ws, cand).kind, 'workspace-draft');
    const { digest, promotable } = previewChange(ws, 'ship', cand);
    assert.equal(promotable, true);
    assert.equal((await approveChange(ws, { book: 'ship', candidate: cand, digest, reviewedBy: 'A' })).status, 'applied');
    assert.equal(selectBook(ws, 'ship').book.rules.length, 3);
    assert.throws(() => saveDraft(ws, { candidate: 5 }), { code: 'needs-candidate' });
    assert.throws(() => saveDraft(ws, { candidate: { nope: 1 } }), { code: 'not-a-book' });
  });
});
