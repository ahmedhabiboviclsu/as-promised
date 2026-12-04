import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { decide } from '../../integration/runtime/decide.mjs';
import { buildDesk, listBookings } from '../desk.mjs';
import { createSource } from '../source.mjs';
import { RulebookError } from '../errors.mjs';
import { EXPECTED, REFS, ROOT, copyProject, editKeepingTime, emptyRoot, outbound } from './helpers.mjs';

const real = () => createSource({ root: ROOT, allowFallback: false }).get();
const CLI = join(ROOT, 'bin', 'as-promised.mjs');

test('the default source is the real catalog: bookings, routes and facts come from catalog released data', async () => {
  const model = await real();
  assert.equal(model.kind, 'catalog');
  assert.equal(model.data.synthetic, false);
  assert.equal(model.data.path, 'catalog/rulebooks/airline-refunds.json');
  assert.equal(model.data.source.path, 'catalog/policies/airline-refunds.md');
  assert.equal(model.data.source.status, 'in-sync');
  assert.match(model.data.sha256, /^[0-9a-f]{64}$/);
  const { BOOKINGS } = await import('../../catalog/src/released-data.mjs');
  assert.deepEqual(listBookings(model).map((b) => [b.id, b.route, b.facts]), BOOKINGS.map((b) => [b.id, b.route, b.facts]));
  assert.deepEqual(model.data.approvals, { recorded: false, approvedBy: null });
});

test('each registered ref gets its outcome and deciding rule from the checked engine', async () => {
  const model = await real();
  for (const ref of REFS) {
    const d = buildDesk(model, ref);
    const want = EXPECTED[ref];
    assert.equal(d.booking, ref);
    assert.equal(d.route, want.route, ref);
    assert.equal(d.kind, 'decision', ref);
    assert.equal(d.outcome, want.outcome, ref);
    assert.equal(d.decision.outcome, want.outcome, ref);
    assert.deepEqual(d.deciding, want.deciding, ref);
    assert.equal(d.winners.length, want.deciding.length);
    assert.equal(d.results.scoped.expected, want.outcome, `${ref} is expected to keep or reach its outcome`);
    assert.equal(d.results.scoped.status, ref === 'LA-482' ? 'fixed' : 'kept', ref);
  }
});

test('LA-482 is Austin to Chicago, unused standard fare, short delay: travel credit by R2 originally, full refund by R8 now', async () => {
  const d = buildDesk(await real(), 'LA-482');
  assert.deepEqual(d.facts, { fare: 'standard', disruption: 'delay_under_3h', cancelled_within_24h: false, ticket_state: 'unused' });
  assert.equal(d.route, 'Austin to Chicago');
  assert.deepEqual([d.results.original.outcome, d.results.original.deciding], ['travel_credit', ['R2']]);
  assert.equal(d.results.original.status, 'unfixed');
  assert.deepEqual([d.results.scoped.outcome, d.results.scoped.deciding], ['full_refund', ['R8']]);
  assert.deepEqual(d.results.broad.deciding, ['R8']);
  assert.equal(d.winners[0].source, 'For delays under three hours, unused standard tickets receive a full refund; all other tickets retain their fare terms.');
  assert.deepEqual(d.trace.map((t) => t.id), ['R11', 'R2', 'R8']);
  assert.deepEqual(d.trace.find((t) => t.id === 'R2').overriddenBy, ['R8']);
  assert.deepEqual(Object.keys(d.trace[0]), ['id', 'source', 'matched', 'effect', 'overriddenBy']);
});

test('broad versus scoped, fix and preserve, sentence and protected regression use the sealed catalog amendment', async () => {
  const d = buildDesk(await real(), 'LA-482');
  assert.equal(d.exceptions.ruleId, 'R8');
  assert.equal(d.exceptions.scopedApplies, true);
  assert.equal(d.sentence.before, 'A delay of under three hours does not change the terms of your fare.');
  assert.equal(d.sentence.broad, 'For delays under three hours, every unused ticket receives a full refund.');
  assert.match(d.sentence.after, /unused standard tickets/);
  assert.equal(d.passengers.fix.id, 'LA-482');
  assert.deepEqual([d.passengers.fix.original, d.passengers.fix.scoped, d.passengers.fix.broad], ['travel_credit', 'full_refund', 'full_refund']);
  assert.equal(d.passengers.preserve.id, 'preserve');
  assert.deepEqual([d.passengers.preserve.original, d.passengers.preserve.scoped, d.passengers.preserve.broad], ['travel_credit', 'travel_credit', 'travel_credit']);
  assert.equal(d.regression.scoped.protectedOk, true);
  assert.equal(d.regression.scoped.targetOk, true);
  assert.equal(d.regression.original.targetOk, false);
  assert.equal(d.regression.broad.protectedOk, true, 'the catalog records no registered booking that the broad exception reverses');
  // What the catalog does show: the broad sentence also changes basic and award short-delay tickets.
  assert.equal(d.changes.total, 96);
  assert.deepEqual([d.changes.repaired, d.changes.broad, d.changes.collateral], [1, 3, 2]);
  assert.deepEqual(d.passengers.collateral.map((c) => [c.facts.fare, c.scoped.outcome, c.broad.outcome, c.registered]), [['basic', 'no_refund', 'full_refund', null], ['award', 'points_returned', 'full_refund', null]]);
  assert.match(d.sentence.note, /changes 2 other kinds of ticket/);
  assert.equal(d.data.amendment.repairedMatchesAmendment, true);
});

test('downloads: repaired policy is a proposal with no approval, trace, regression report, policy text', async () => {
  const d = buildDesk(await real(), 'LA-516');
  assert.deepEqual(d.downloads.map((f) => f.filename), ['airline-refunds-repaired-policy.json', 'LA-516-decision-trace.json', 'protected-regression.md', 'airline-refunds-policy.md']);
  const policy = JSON.parse(d.downloads[0].text);
  assert.equal(policy.approvedBy, null);
  assert.equal(policy.proposal, true);
  assert.equal(policy.policy.sha256, d.data.sha256);
  assert.equal(JSON.parse(d.downloads[1].text).results.scoped.outcome, 'points_returned');
  assert.match(d.downloads[2].text, /\| LA-482 \(to fix\) \| full_refund \| travel_credit \| unfixed \|/);
  assert.match(d.downloads[3].text, /^# airline-refunds/);
});

test('an unknown booking is an error and is never replaced by another booking', async () => {
  const model = await real();
  for (const bad of ['LA-999', undefined, null, 5, 'la-204']) assert.throws(() => buildDesk(model, bad), (e) => e instanceof RulebookError && e.code === 'unknown_booking');
});

test('the public CLI and the guided desk give the same booking, route, facts, kind, outcome, deciding, trace and winners for every ref', async () => {
  const model = await real();
  for (const ref of REFS) {
    const cli = spawnSync(process.execPath, [CLI, 'decide', ref], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, OPENAI_API_KEY: '' } });
    assert.equal(cli.status, 0, `${ref}: ${cli.stderr}`);
    const printed = JSON.parse(cli.stdout);
    const d = buildDesk(model, ref);
    for (const k of ['booking', 'route', 'facts', 'kind', 'outcome', 'deciding', 'trace', 'winners']) assert.deepEqual(d[k], printed[k], `${ref} ${k}`);
  }
});

test('native `as-promised native decide REF` prints the guided desk with the same CLI fields and exits 0', () => {
  const r = spawnSync(process.execPath, [CLI, 'native', 'decide', 'LA-629'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, OPENAI_API_KEY: '' } });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.schema, 'guided-desk/3');
  assert.deepEqual([out.booking, out.kind, out.outcome, out.deciding], ['LA-629', 'decision', 'partial_refund', ['R9']]);
  const bad = spawnSync(process.execPath, [CLI, 'native', 'decide', 'LA-000'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(bad.status, 2);
});

// ---- active root, changed files, content (not size or time) detection -------------------------------

test('a different active root is honored: the desk reads that root, not this checkout', async () => {
  const p = copyProject();
  try {
    editKeepingTime(join(p.root, 'catalog', 'src', 'released-data.mjs'), (t) => t.replace("route: 'Austin to Chicago'", "route: 'Austin to Chicagu'"));
    const model = await createSource({ root: p.root, allowFallback: false }).get();
    assert.equal(buildDesk(model, 'LA-482').route, 'Austin to Chicagu');
    assert.equal(buildDesk(await real(), 'LA-482').route, 'Austin to Chicago');
  } finally { p.cleanup(); }
});

test('same-size, same-time edits are detected by content: policy text, checked book, released bookings, amendment', async () => {
  const p = copyProject();
  try {
    const source = createSource({ root: p.root, allowFallback: false });
    const warm = buildDesk(await source.get(), 'LA-482');
    assert.equal(warm.data.source.status, 'in-sync');
    const md = join(p.root, 'catalog', 'policies', 'airline-refunds.md');
    const json = join(p.root, 'catalog', 'rulebooks', 'airline-refunds.json');

    // 1. Markdown differs from the rules by one letter, same size, same time: refused as source drift.
    const m = editKeepingTime(md, (t) => t.replace('unused standard tickets receive', 'unused standard tickets recEive'));
    assert.deepEqual([m.sizeBefore === m.sizeAfter, m.sameTime], [true, true]);
    await assert.rejects(source.get(), (e) => e instanceof RulebookError && e.code === 'catalog_source_drift');
    editKeepingTime(md, (t) => t.replace('recEive', 'receive'));
    assert.equal((await source.get()).data.source.status, 'in-sync', 'restored text is accepted again');

    // 2. Rules changed without resealing, same size, same time: the checksum fails.
    editKeepingTime(json, (t) => t.replace('unused standard tickets receive', 'unused standard tickets recEive'));
    await assert.rejects(source.get(), (e) => e instanceof RulebookError && /^catalog_/.test(e.code));
    editKeepingTime(json, (t) => t.replace('recEive', 'receive'));
    await source.get();

    // 3. A legitimate change of the same size (book resealed and Markdown updated together) shows up in the desk.
    const B = await import('../../workspace/src/book.mjs');
    const reseal = (text) => {
      const doc = JSON.parse(text);
      const old = doc.sha256;
      doc.book.rules.find((r) => r.id === 'R8').source = doc.book.rules.find((r) => r.id === 'R8').source.replace('unused standard tickets receive', 'unused standard tickets recEive');
      return text.replace('unused standard tickets receive', 'unused standard tickets recEive').replace(old, B.bookSha256(doc.book));
    };
    const j = editKeepingTime(json, reseal);
    editKeepingTime(md, (t) => t.replace('unused standard tickets receive', 'unused standard tickets recEive'));
    assert.deepEqual([j.sizeBefore === j.sizeAfter, j.sameTime], [true, true]);
    const changed = buildDesk(await source.get(), 'LA-482');
    assert.match(changed.winners[0].source, /recEive/);
    assert.notEqual(changed.data.sha256, warm.data.sha256);
    assert.equal(changed.data.amendment.repairedMatchesAmendment, false, 'the live book no longer equals the amendment\'s scoped book');
    assert.equal(changed.outcome, 'full_refund');

    // 4. Registered bookings: a same-size change in released-data.mjs is picked up.
    editKeepingTime(join(p.root, 'catalog', 'src', 'released-data.mjs'), (t) => t.replace("route: 'Seattle to Denver'", "route: 'Seattle to Denvar'"));
    assert.equal(buildDesk(await source.get(), 'LA-317').route, 'Seattle to Denvar');

    // 5. The sealed amendment: a same-size change breaks its checksum and the desk says so.
    editKeepingTime(join(p.root, 'catalog', 'amendments', 'airline-refunds.json'), (t) => t.replace('every unused ticket receives', 'every unused ticket receivEs'));
    await assert.rejects(source.get(), (e) => e instanceof RulebookError && e.code === 'amendment_checksum_mismatch');
  } finally { p.cleanup(); }
});

test('a catalog that exists but is broken is an error, never the synthetic fallback', async () => {
  const p = copyProject();
  try {
    editKeepingTime(join(p.root, 'catalog', 'rulebooks', 'airline-refunds.json'), (t) => `{ broken${t.slice(8)}`);
    await assert.rejects(createSource({ root: p.root, helper: { decide } }).get(), (e) => e instanceof RulebookError && /^catalog_/.test(e.code));
  } finally { p.cleanup(); }
});

test('synthetic fallback: only when the real files do not exist, explicit about it, and it still checks itself', async () => {
  const e = emptyRoot();
  try {
    const model = await createSource({ root: e.root, helper: { decide, name: 'test-helper' } }).get();
    assert.equal(model.kind, 'synthetic-fallback');
    assert.equal(model.data.synthetic, true);
    assert.match(model.data.note, /SYNTHETIC/);
    assert.match(model.title, /synthetic fallback/);
    const d = buildDesk(model, 'LA-482');
    assert.equal(d.data.synthetic, true);
    assert.deepEqual([d.booking, d.kind, d.outcome, d.deciding], ['LA-482', 'decision', 'full_refund', ['R5']]);
    assert.equal(d.regression.broad.protectedOk, false);
    await assert.rejects(createSource({ root: e.root, helper: { decide }, allowFallback: false }).get(), (err) => err.code === 'data_unavailable');
    const liar = await createSource({ root: e.root, helper: { decide: (p, f) => ({ ...decide(p, f), decision: 'full_refund' }) } }).get().catch((x) => x);
    assert.ok(liar instanceof RulebookError, 'a helper that disagrees with the rules is refused');
  } finally { e.cleanup(); }
  assert.deepEqual(outbound.blocked, []);
});
