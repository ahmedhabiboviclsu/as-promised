// Archive links of the /review desk, without a browser: the link factory, the historical replay helper, the review
// API behind them, the owner totals, and the interop with replay-compat receipts. Everything is checked against
// independent code paths: catalog/src/historical.mjs for the books and counts, replay-compat/src for the receipt
// (workspace engine, public checker) and node:crypto for the fingerprint.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import * as audit from '../../src/audit.mjs';
import { historicalReview } from '../../catalog/src/historical.mjs';
import { validateBook as catalogValidate, digestBook } from '../../catalog/src/core.mjs';
import { replayDocument } from '../../replay-compat/src/replay.mjs';
import { independentReceipt } from './archive-oracle.mjs';
import { handleReviewApi, handleNodeRequest, FIXTURE_IDS as API_FIXTURES, EXAMPLE_IDS } from '../features/review-api.mjs';
import { bookDigest, WorkbenchError } from '../public/js/features/review-workbench/book.mjs';
import { prepare, explain } from '../public/js/features/review-workbench/engine.mjs';
import { assess } from '../public/js/features/review-workbench/amend.mjs';
import {
  FIXTURE_IDS, ARCHIVE_FORMAT, archiveLinkFor, archiveReceipt, publicFactsAt, publicIndexOf, publicTotal, ownerTotals, replayArchive, buildArchiveLink,
} from '../public/js/features/review-workbench/archive.mjs';
import { parseLink, parseArchiveLink, parseAnyLink, replayLink, buildLink } from '../public/js/features/review-workbench/link.mjs';
import { readIntent } from '../public/js/features/review-workbench/intent.mjs';
import { createReviewSession } from '../public/js/features/review-workbench/session.mjs';
import { viewFor } from '../public/js/features/review-workbench.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, '../..');
const api = (path, method = 'GET') => handleReviewApi({ method, path });
const archive = (id) => api(`/api/review/archive/${id}`).body;
const fetchArchive = async (id) => { const r = api(`/api/review/archive/${id}`); if (r.status !== 200) throw Object.assign(new Error(r.body.error.message), { code: 'unknown-edition' }); return r.body; };
const fetchEdition = async (e) => { const r = api(`/api/review/edition/${e}`); if (r.status !== 200) throw Object.assign(new Error(r.body.error.message), { code: 'unknown-edition' }); return r.body; };
const fetchJson = async (u) => { const r = api(u); if (r.status !== 200) throw Object.assign(new Error(r.body.error.message), { status: r.status }); return r.body; };
const replay = (link, extra = {}) => replayLink(link, { fetchArchive, fetchEdition, checker: audit, ...extra });
const flip = (hex, i = 0) => hex.slice(0, i) + (hex[i] === '0' ? '1' : '0') + hex.slice(i + 1);
const TOTALS = { shipping: 8, 'airline-broad': 96, 'airline-narrow': 96, 'kiro-narrow': 2, 'airline-active': 96 };

// ---- the registered fixtures and the wire ---------------------------------------------------------------------------------

test('five registered fixtures; four are listed examples and the API and the helper agree on the names', () => {
  assert.deepEqual([...FIXTURE_IDS], ['shipping', 'airline-broad', 'airline-narrow', 'kiro-narrow', 'airline-active']);
  assert.deepEqual(API_FIXTURES, [...FIXTURE_IDS]);
  assert.deepEqual(api('/api/review/examples').body.examples.map((e) => e.id), EXAMPLE_IDS);
  assert.deepEqual(api('/api/review/archive').body.fixtures.map((f) => [f.id, f.assignments]), FIXTURE_IDS.map((id) => [id, TOTALS[id]]));
  for (const id of FIXTURE_IDS) assert.equal(api(`/api/review/example/${id}`).status, 200, id);
  assert.equal(api('/api/review/archive/nope').status, 404);
  assert.equal(api('/api/review/archive/..%2Fx').status, 404);
  assert.equal(api('/api/review/archive/shipping', 'POST').status, 405);
});

test('the archive is the real historical source: same books, byte for byte, as catalog historicalReview', () => {
  for (const id of ['shipping', 'airline-broad', 'airline-narrow', 'kiro-narrow']) {
    const want = historicalReview(id);
    const ar = archive(id);
    assert.equal(ar.format, ARCHIVE_FORMAT);
    assert.equal(JSON.stringify(ar.verdict.book), JSON.stringify(want.baseline.book), `${id} baseline book bytes`);
    assert.equal(ar.verdict.source, want.baseline.source);
    assert.equal(JSON.stringify(ar.amendment.candidate.book), JSON.stringify(want.proposal.book), `${id} proposal book bytes`);
    assert.equal(ar.amendment.candidate.source, want.proposal.source);
    assert.equal(ar.amendment.candidate.sha256, digestBook(want.proposal.book));
    assert.deepEqual(ar.comparison.counts, want.comparison.counts);
    assert.deepEqual(ar.scenario, { repair: want.scenario.repair, protect: want.scenario.protect });
    const ex = api(`/api/review/example/${id}`).body;
    assert.equal(ex.baseline.sha256, want.baseline.sha256, `${id} example baseline is the historical baseline`);
  }
  // airline-active: verdicts are about the active released book (what narrow proposes), amendments go from the historical baseline to it.
  const active = archive('airline-active');
  const narrow = historicalReview('airline-narrow');
  assert.equal(active.verdict.sha256, narrow.proposal.sha256);
  assert.equal(active.amendment.base.sha256, narrow.baseline.sha256);
  assert.equal(active.amendment.candidate.sha256, narrow.proposal.sha256);
  assert.equal(active.verdict.sha256, JSON.parse(readFileSync(join(ROOT, 'catalog/rulebooks/airline-refunds.json'), 'utf8')).sha256, 'it is the released rulebook');
});

test('byte fidelity: airline baseline and broad keep R8 in the public key set, the shipping amendment names its third clause Exception', async () => {
  const r8 = (b) => b.rules.find((r) => r.id === 'R8').then;
  for (const id of ['airline-broad', 'airline-narrow']) assert.deepEqual(r8(archive(id).verdict.book), { set: { fare_terms: 'unchanged' } }, `${id} baseline`);
  assert.deepEqual(r8(archive('airline-broad').amendment.candidate.book), { set: { fare_terms: 'unchanged' } });
  assert.deepEqual(r8(archive('airline-narrow').amendment.candidate.book), { decide: 'full_refund' });
  // the wire keeps `set`: the JSON that crosses HTTP is not normalized to derive
  const server = createServer(async (req, res) => { if (!(await handleNodeRequest(req, res))) { res.writeHead(404); res.end(); } });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  try {
    const text = await (await fetch(`http://127.0.0.1:${server.address().port}/api/review/archive/airline-broad`)).text();
    assert.ok(text.includes('"then":{"set":{"fare_terms":"unchanged"}}'));
    assert.ok(!text.includes('"derive"'));
  } finally { server.close(); }
  // the catalog accepts the public effect, and the portable engine validates it
  for (const id of FIXTURE_IDS) for (const d of [archive(id).verdict, archive(id).amendment.candidate]) {
    assert.deepEqual(catalogValidate(d.book), [], id);
    assert.ok(prepare(d.book).ok, id);
  }
  const ship = archive('shipping');
  assert.deepEqual(ship.amendment.candidate.book.rules.map((r) => r.id), ['S1', 'S2', 'Exception']);
  assert.deepEqual(ship.amendment.candidate.book.precedents.map((c) => c.id), ['late-priority-remote', 'on-time-standard-local', 'repair']);
  assert.match(ship.amendment.candidate.source, /\n\nException\. Late local shipments earn a service credit\.\n$/);
  assert.deepEqual(ship.scenario.repair, { id: 'repair', facts: { service: 'standard', arrival: 'late', zone: 'local' }, expected: 'service_credit' });
  // the base shipping book is otherwise untouched: the proposal is exactly base + the third clause + the repair case
  assert.deepEqual({ ...ship.amendment.candidate.book, rules: ship.amendment.candidate.book.rules.slice(0, 2), precedents: ship.amendment.candidate.book.precedents.slice(0, 2) }, ship.amendment.base.book);
  assert.equal(ship.amendment.candidate.source.slice(0, ship.amendment.base.source.length), ship.amendment.base.source);
});

// ---- the public index -----------------------------------------------------------------------------------------------------

test('the public index is zero-based, in declaration order, the last input varies fastest', () => {
  const ship = archive('shipping').verdict.book;
  assert.equal(publicTotal(ship), 8);
  assert.deepEqual(publicFactsAt(ship, 0), { service: 'standard', arrival: 'on_time', zone: 'local' });
  assert.deepEqual(publicFactsAt(ship, 1), { service: 'standard', arrival: 'on_time', zone: 'remote' });
  assert.deepEqual(publicFactsAt(ship, 2), { service: 'standard', arrival: 'late', zone: 'local' });
  assert.deepEqual(publicFactsAt(ship, 7), { service: 'priority', arrival: 'late', zone: 'remote' });
  assert.equal(publicIndexOf(ship, { zone: 'remote', service: 'priority', arrival: 'late' }), 7, 'the order of the keys in the facts does not matter');
  // the catalog's recorded numbering (n, one-based, row-major) is this index plus one
  const rows = JSON.parse(readFileSync(join(ROOT, 'catalog/assignments.json'), 'utf8')).assignments.filter((a) => a.slug === 'airline-refunds');
  const book = archive('airline-active').verdict.book;
  for (const row of rows) assert.deepEqual(publicFactsAt(book, row.n - 1), row.facts, `n=${row.n}`);
  for (const bad of [-1, 96, 1.5, NaN, '3', null, undefined, Infinity]) assert.throws(() => publicFactsAt(book, bad), (e) => e instanceof WorkbenchError && e.code === 'bad-index', String(bad));
  assert.throws(() => publicIndexOf(ship, { service: 'standard', arrival: 'late' }), (e) => e.code === 'bad-facts');
  assert.throws(() => publicIndexOf(ship, { service: 'standard', arrival: 'late', zone: 'moon' }), (e) => e.code === 'bad-facts');
});

// ---- the fingerprint ------------------------------------------------------------------------------------------------------

test('the fingerprint is the review-1 receipt fingerprint: independently recomputed with another engine and node:crypto', () => {
  for (const id of FIXTURE_IDS) {
    const ar = archive(id);
    const total = TOTALS[id];
    for (const kind of ['verdict', 'amendment']) {
      for (const index of new Set([0, 1, Math.floor(total / 2), total - 1])) {
        const want = independentReceipt(ar, kind, index);
        const got = archiveLinkFor(ar, { kind, index });
        assert.equal(got.fingerprint, want.fingerprint, `${id} ${kind} ${index}`);
        assert.equal(got.link, `/review#loom/${id}/${kind}/${index}/${want.fingerprint}`);
        assert.equal(JSON.stringify(got.receipt), JSON.stringify(want), `${id} ${kind} ${index}: the sealed receipt is byte-identical`);
        assert.notEqual(got.fingerprint, bookDigest(kind === 'verdict' ? ar.verdict.book : ar.amendment.candidate.book), 'not a book digest');
      }
    }
  }
});

test('replay-compat verifies the receipt of a link with three engines; a reworded retained clause is reported, and refused only with the strict rule', async () => {
  // The airline R2 (broad) and the Kiro K1 (narrow) are reworded on purpose. replay-compat reports that and accepts the
  // genuine receipt; its opt-in strict source rule (strictSource / --strict-source) refuses only that one comparison.
  for (const [id, kind, index, expectStrict] of [['shipping', 'amendment', 2, []], ['airline-broad', 'amendment', 0, ['source']], ['airline-narrow', 'verdict', 40, []], ['kiro-narrow', 'amendment', 0, ['source']], ['airline-active', 'verdict', 95, []]]) {
    const receipt = archiveReceipt(archive(id), { kind, index });
    const r = await replayDocument(receipt);
    assert.deepEqual(r.checks.filter((c) => !c.ok).map((c) => c.name), [], `${id} ${kind}`);
    assert.equal(r.ok, true);
    const strict = await replayDocument(receipt, { strictSource: true });
    assert.deepEqual(strict.checks.filter((c) => !c.ok).map((c) => c.name), expectStrict, `${id} ${kind} strict`);
    for (const name of ['fingerprint', 'base-id', 'engines-agree', 'evidence', 'audit-agrees']) assert.ok(r.checks.find((c) => c.name === name)?.ok, `${id} ${name}`);
    assert.deepEqual(r.engines, ['workspace/src', 'replay-compat/portable', 'src/audit.mjs']);
  }
  const receipt = structuredClone(archiveReceipt(archive('shipping'), { kind: 'amendment', index: 2 }));
  receipt.evidence.after.outcome = 'no_credit';
  assert.equal((await replayDocument(receipt)).ok, false);
});

test('the receipt carries the selected case in declaration order and the exact {book, source} pair', () => {
  const r = archiveReceipt(archive('shipping'), { kind: 'amendment', index: 2 });
  assert.deepEqual(Object.keys(r), ['verifier', 'kind', 'base', 'baseId', 'candidate', 'candidateId', 'selected', 'evidence', 'fingerprint']);
  assert.deepEqual(Object.keys(r.base), ['book', 'source']);
  assert.deepEqual(Object.keys(r.selected), ['service', 'arrival', 'zone']);
  assert.deepEqual(r.evidence.after.deciding, ['Exception']);
  assert.equal(r.evidence.before.outcome, 'no_credit');
  const v = archiveReceipt(archive('shipping'), { kind: 'verdict', index: 2 });
  assert.deepEqual(Object.keys(v), ['verifier', 'kind', 'base', 'baseId', 'selected', 'evidence', 'fingerprint']);
});

// ---- the factory and replay -----------------------------------------------------------------------------------------------

test('every fixture, both kinds and every assignment: the link the factory makes reopens, verified', async () => {
  let n = 0;
  for (const id of FIXTURE_IDS) {
    const ar = archive(id);
    for (const kind of ['verdict', 'amendment']) {
      for (let index = 0; index < TOTALS[id]; index++) {
        const { link, facts } = archiveLinkFor(ar, { kind, index });
        const r = await replay(link);
        assert.equal(r.ok, true, `${link}: ${JSON.stringify(r.refusal)}`);
        assert.equal(r.format, 'archive');
        assert.equal(r.index, index);
        assert.deepEqual(r.facts, facts);
        assert.equal(r.kind, kind);
        n++;
      }
    }
  }
  assert.equal(n, 2 * (8 + 96 + 96 + 2 + 96));
});

test('a link for a dynamically selected case: the facts choose the index and the fingerprint', async () => {
  const ar = archive('airline-broad');
  const facts = { fare: 'standard', disruption: 'none', cancelled_within_24h: false, ticket_state: 'unused' };
  const made = archiveLinkFor(ar, { kind: 'amendment', facts });
  assert.equal(made.index, publicIndexOf(ar.verdict.book, facts));
  const r = await replay(made.link);
  assert.equal(r.ok, true);
  assert.deepEqual(r.facts, facts);
  assert.equal(r.before.label, 'travel_credit');
  assert.equal(r.after.label, 'full_refund');
  assert.deepEqual(r.reversed, ['preserve'], 'a reversal is a finding, not a refusal');
  // another selection gives another fingerprint
  const other = archiveLinkFor(ar, { kind: 'amendment', facts: { ...facts, disruption: 'delay_under_3h' } });
  assert.notEqual(other.fingerprint, made.fingerprint);
});

test('a link built outside this module (independent receipt, plain string) reopens, in any accepted spelling', async () => {
  const ar = archive('shipping');
  const ext = independentReceipt(ar, 'amendment', 2).fingerprint;
  for (const link of [
    `/review#loom/shipping/amendment/2/${ext}`, `https://example.org/review#loom/shipping/amendment/2/${ext.toUpperCase()}`, `#/review#loom/shipping/amendment/2/${ext}`,
    `#/review?loom=shipping%2Famendment%2F2%2F${ext}`, `loom/shipping/amendment/2/${ext}`, ` /review#loom/shipping/amendment/2/${ext}\n`, `/review#loom/shipping/amendment/2/${ext}?x=1`,
  ]) {
    const r = await replay(link);
    assert.equal(r.ok, true, link);
    assert.equal(r.sha256, ext);
  }
});

test('invalid links fail: every flipped hex digit, wrong index, wrong kind, wrong fixture, a book digest, a one-based index', async () => {
  const ar = archive('airline-narrow');
  const { fingerprint } = archiveLinkFor(ar, { kind: 'amendment', index: 17 });
  const base = (fp, i = 17, kind = 'amendment', fx = 'airline-narrow') => `/review#loom/${fx}/${kind}/${i}/${fp}`;
  const refused = async (link, code) => { const r = await replay(link); assert.equal(r.ok, false, link); assert.equal(r.refusal.code, code, `${link}: ${r.refusal.code}`); return r; };
  for (let i = 0; i < 64; i++) await refused(base(flip(fingerprint, i)), 'link-changed');
  await refused(base(fingerprint, 16), 'link-changed'); // index minus one
  await refused(base(fingerprint, 18), 'link-changed'); // index plus one: the one-based reading of the same assignment
  await refused(base(fingerprint, 17, 'verdict'), 'link-changed');
  await refused(base(fingerprint, 17, 'amendment', 'airline-broad'), 'link-changed');
  await refused(base(bookDigest(ar.amendment.candidate.book)), 'link-changed');
  await refused(base(bookDigest(ar.verdict.book), 17, 'verdict'), 'link-changed');
  await refused(base(fingerprint, 96), 'bad-index');
  await refused(base(fingerprint, 100000), 'bad-index');
  await refused(base(fingerprint, 17, 'amendment', 'airline-gone'), 'unknown-edition');
  for (const bad of ['', 'nonsense', `/review#loom/airline-narrow/amendment/17`, `/review#loom/airline-narrow/amendment/17/${fingerprint}/extra`, `/review#loom/airline-narrow/opinion/17/${fingerprint}`,
    `/review#loom/airline-narrow/amendment/-1/${fingerprint}`, `/review#loom/airline-narrow/amendment/1.5/${fingerprint}`, `/review#loom/airline-narrow/amendment/017/${fingerprint}`, `/review#loom/airline-narrow/amendment/x/${fingerprint}`,
    `/review#loom/airline-narrow/amendment/17/${fingerprint.slice(1)}`, `/review#loom/airline-narrow/amendment/17/${fingerprint}0`, `/review#loom/airline-narrow/amendment/17/${'g'.repeat(64)}`, `/review#loom/../amendment/17/${fingerprint}`]) {
    const r = await replay(bad);
    assert.equal(r.ok, false, bad);
    assert.equal(r.refusal.code, 'bad-link', bad);
  }
});

test('the fixture airline-active takes a verdict of the active book and an amendment from the historical baseline', async () => {
  const active = archive('airline-active');
  const narrow = archive('airline-narrow');
  const v = archiveLinkFor(active, { kind: 'verdict', index: 5 });
  const nv = archiveLinkFor(narrow, { kind: 'verdict', index: 5 });
  assert.notEqual(v.fingerprint, nv.fingerprint, 'narrow verdicts are about the historical baseline, active verdicts about the active book');
  assert.equal(archiveLinkFor(active, { kind: 'amendment', index: 5 }).fingerprint === archiveLinkFor(narrow, { kind: 'amendment', index: 5 }).fingerprint, true, 'the same books give the same receipt');
  const r = await replay(v.link);
  assert.equal(r.ok, true);
  assert.equal(r.explanation.label, explain(prepare(historicalReview('airline-narrow').proposal.book), r.facts).label, 'decided over the active released book');
  assert.deepEqual(r.book, historicalReview('airline-narrow').proposal.book);
});
// ---- nothing is stored per fingerprint ------------------------------------------------------------------------------------

test('no answer, link or fingerprint is stored: no 64-hex literal in the shipped link, archive or API sources', () => {
  const files = [
    ...readdirSync(join(ROOT, 'web/public/js/features/review-workbench')).filter((f) => f.endsWith('.mjs')).map((f) => join(ROOT, 'web/public/js/features/review-workbench', f)),
    join(ROOT, 'web/features/review-api.mjs'), join(ROOT, 'web/public/js/features/review-workbench.mjs'),
  ];
  for (const f of files) assert.doesNotMatch(readFileSync(f, 'utf8'), /\b[0-9a-fA-F]{64}\b/, f);
  assert.deepEqual(api('/api/review/archive/shipping').body && Object.keys(api('/api/review/archive/shipping').body).sort(),
    ['adoption', 'amendment', 'approvals', 'comparison', 'edition', 'format', 'id', 'mode', 'notice', 'scenario', 'title', 'verdict']);
});

test('the fingerprint follows the content: changing a book, a source, a case or the selected assignment changes it', async () => {
  const ar = archive('shipping');
  const base = archiveLinkFor(ar, { kind: 'amendment', index: 2 });
  const edited = (edit) => { const c = structuredClone(ar); edit(c); return archiveLinkFor(c, { kind: 'amendment', index: 2 }).fingerprint; };
  assert.notEqual(edited((c) => { c.amendment.candidate.book.rules[2].then.decide = 'no_credit'; }), base.fingerprint);
  assert.notEqual(edited((c) => { const s = 'Late local shipments earn a service credit.'; c.amendment.candidate.book.rules[2].source = `${s} `; c.amendment.candidate.source = c.amendment.candidate.source.replace(s, `${s} `); }), base.fingerprint);
  assert.notEqual(edited((c) => { c.amendment.candidate.book.rules[2].id = 'S3'; c.amendment.candidate.source = c.amendment.candidate.source.replace('Exception.', 'S3.'); }), base.fingerprint, 'the clause id is part of the receipt');
  assert.notEqual(edited((c) => { c.amendment.base.book.precedents[0].id = 'other'; }), base.fingerprint);
  assert.equal(edited(() => {}), base.fingerprint, 'and the same content gives the same fingerprint every time');
  // a server that serves other books cannot make an old link verify
  const r = await replay(base.link, { fetchArchive: async () => { const c = structuredClone(ar); c.amendment.candidate.book.rules[2].then.decide = 'no_credit'; c.amendment.candidate.sha256 = bookDigest(c.amendment.candidate.book); return c; } });
  assert.equal(r.ok, false);
  assert.equal(r.refusal.code, 'link-changed');
  // a book that no longer matches the fingerprint recorded next to it is altered evidence
  const altered = await replay(base.link, { fetchArchive: async () => { const c = structuredClone(ar); c.amendment.candidate.book.rules[2].then.decide = 'no_credit'; return c; } });
  assert.equal(altered.refusal.code, 'evidence-altered');
  // Markdown that disagrees with its book is refused
  const drift = await replay(base.link, { fetchArchive: async () => { const c = structuredClone(ar); c.amendment.candidate.source = c.amendment.candidate.source.replace('Late local', 'Late nearby'); return c; } });
  assert.equal(drift.refusal.code, 'source-drift');
  // totals the archive records but the books do not produce are not accepted
  const lying = await replay(base.link, { fetchArchive: async () => { const c = structuredClone(ar); c.comparison.counts.explanationOnly += 1; return c; } });
  assert.equal(lying.refusal.code, 'evidence-differs');
});

// ---- link parsing ---------------------------------------------------------------------------------------------------------

test('archive and edition links are told apart; the earlier edition links still replay', async () => {
  const fp = 'a'.repeat(64);
  assert.deepEqual(parseArchiveLink(`/review#loom/shipping/verdict/0/${fp}`), { fixture: 'shipping', kind: 'verdict', index: 0, sha256: fp });
  assert.throws(() => parseLink(`/review#loom/shipping/verdict/0/${fp}`), (e) => e.code === 'bad-link', 'an edition link starts at 1');
  assert.throws(() => parseArchiveLink(`/review#loom/airline-refunds/verdict/1/${fp}`), (e) => e.code === 'bad-link', 'airline-refunds is an edition, not a fixture');
  assert.deepEqual(Object.keys(parseAnyLink(`/review#loom/shipping/verdict/3/${fp}`)).sort(), ['archive', 'legacy']);
  assert.deepEqual(Object.keys(parseAnyLink(`/review#loom/shipping/verdict/0/${fp}`)), ['archive']);
  assert.deepEqual(Object.keys(parseAnyLink(`/review#loom/airline-refunds/verdict/3/${fp}`)), ['legacy']);
  assert.equal(buildArchiveLink({ fixture: 'shipping', kind: 'verdict', index: 0, fingerprint: fp, origin: 'http://x' }), `http://x/review#loom/shipping/verdict/0/${fp}`);
  for (const bad of [{ fixture: 'x', kind: 'verdict', index: 0, fingerprint: fp }, { fixture: 'shipping', kind: 'x', index: 0, fingerprint: fp }, { fixture: 'shipping', kind: 'verdict', index: -1, fingerprint: fp }, { fixture: 'shipping', kind: 'verdict', index: 0, fingerprint: 'abc' }]) {
    assert.throws(() => buildArchiveLink(bad), (e) => e.code === 'bad-link');
  }
  // the edition `shipping` still answers its earlier link (one-based index, book digest), through the fallback
  const ed = api('/api/review/edition/shipping').body;
  const old = await replay(buildLink({ edition: 'shipping', kind: 'verdict', index: 3, sha256: ed.rulebook.sha256 }));
  assert.equal(old.ok, true, JSON.stringify(old.refusal));
  assert.equal(old.format, undefined, 'replayed as an edition link');
  assert.equal(old.index, 3);
  const bad = await replay(buildLink({ edition: 'shipping', kind: 'verdict', index: 3, sha256: 'b'.repeat(64) }));
  assert.equal(bad.ok, false);
  assert.equal(bad.refusal.code, 'link-changed');
  assert.ok(bad.checks.some((c) => c.name === 'edition-link'), 'both readings are reported');
});

// ---- owner totals ---------------------------------------------------------------------------------------------------------

test('owner totals: real counts from every assignment, the winner-change subset kept apart from the full explanation-only set', async () => {
  const want = { shipping: [8, 1, 1, 1, 0], 'airline-broad': [96, 2, 6, 0, 1], 'airline-narrow': [96, 1, 23, 1, 0], 'kiro-narrow': [2, 1, 0, 0, 0] };
  for (const [id, [total, changed, explanationOnly, winnerChanged, reversed]] of Object.entries(want)) {
    const ar = archive(id);
    const a = assess({ baseline: ar.amendment.base, proposal: ar.amendment.candidate, cases: { repair: ar.scenario.repair, protect: [ar.scenario.protect] }, checker: audit });
    assert.deepEqual(ownerTotals(a), { total, outcomeChanges: changed, explanationOnly, winnerChanged, reversedProtected: reversed }, id);
    const h = historicalReview(id).comparison.counts;
    assert.deepEqual([h.total, h.outcomeChanges, h.explanationOnly, h.reversedProtected], [total, changed, explanationOnly, reversed], `${id} agrees with the catalog`);
    const r = await replay(archiveLinkFor(ar, { kind: 'amendment', index: 0 }).link);
    assert.deepEqual(r.totals, ownerTotals(a));
  }
  // what the explanation-only rows say differs, for narrow: matched, overridden and wording changes, not only winners
  const n = archive('airline-narrow');
  const a = assess({ baseline: n.amendment.base, proposal: n.amendment.candidate, cases: { repair: n.scenario.repair, protect: [n.scenario.protect] } });
  const parts = new Set(a.impacts.explanationOnly.flatMap((e) => e.parts));
  assert.ok(parts.has('matched') && parts.has('overridden') && parts.has('winning'), [...parts].join());
  assert.equal(a.impacts.explanationOnly.filter((e) => !e.winnerChanged).length, 22);
  // the broad candidate: nothing changes winner, six keep the result with a different explanation, and preserve is reversed
  const b = archive('airline-broad');
  const ba = assess({ baseline: b.amendment.base, proposal: b.amendment.candidate, cases: { repair: b.scenario.repair, protect: [b.scenario.protect] }, checker: audit });
  assert.deepEqual(ba.promises.filter((p) => p.reversed).map((p) => p.id), ['preserve']);
  assert.equal(ba.canSave, false);
  assert.equal(assess({ baseline: n.amendment.base, proposal: n.amendment.candidate, cases: { repair: n.scenario.repair, protect: [n.scenario.protect] }, checker: audit }).canSave, true);
});

// ---- location intent ------------------------------------------------------------------------------------------------------

test('readIntent: both URL forms select the fixture and teach; other URLs are untouched', () => {
  assert.deepEqual(readIntent({ search: '?fixture=shipping&teach=1' }), { fixture: 'shipping', requested: 'shipping', teach: true });
  assert.deepEqual(readIntent({ hash: '#/review?fixture=shipping&teach=1' }), { fixture: 'shipping', requested: 'shipping', teach: true });
  assert.deepEqual(readIntent({ hash: '#/review?teach=1&fixture=kiro-narrow#x' }), { fixture: 'kiro-narrow', requested: 'kiro-narrow', teach: true });
  for (const id of FIXTURE_IDS) assert.equal(readIntent({ search: `?fixture=${id}&teach=1` }).fixture, id);
  assert.deepEqual(readIntent({ search: '?fixture=airline-broad' }), { fixture: 'airline-broad', requested: 'airline-broad', teach: false });
  assert.equal(readIntent({ search: '?fixture=shipping&teach' }).teach, true);
  for (const off of ['0', 'false', 'no', 'off', 'FALSE']) assert.equal(readIntent({ search: `?fixture=shipping&teach=${off}` }).teach, false, off);
  assert.deepEqual(readIntent({ search: '?fixture=nope&teach=1' }), { fixture: null, requested: 'nope', teach: true });
  assert.deepEqual(readIntent({ search: '?fixture=%3Cb%3E' }), { fixture: null, requested: '<b>', teach: false });
  for (const loc of [{}, { hash: '#/review' }, { hash: '#/review/new' }, { search: '?view=review-new' }, { hash: '#loom/a/verdict/1/x' }, { hash: '#/review?loom=a%2Fverdict%2F1%2Fx' }]) {
    assert.deepEqual(readIntent(loc), { fixture: null, requested: null, teach: false }, JSON.stringify(loc));
  }
  assert.equal(viewFor({ query: 'fixture=shipping&teach=1', pathname: '/review' }), 'review');
});

// ---- the session ----------------------------------------------------------------------------------------------------------

const memStore = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }; };
const session = () => createReviewSession({ fetchJson, checker: audit, storage: memStore(), now: () => '2026-01-01T00:00:00.000Z', engineSource: async () => readFileSync(join(ROOT, 'web/public/js/features/replay-compat-engine.mjs'), 'utf8') });

test('openFixture selects the fixture and opens the teach interaction in one call; an unknown fixture is an error', async () => {
  for (const id of FIXTURE_IDS) {
    const s = session();
    const r = await s.openFixture(id, { teach: true });
    assert.equal(r.ok, true, id);
    assert.equal(s.state.example, id);
    assert.equal(s.state.teachOpen, true);
    assert.equal(s.state.mode, 'amendment');
  }
  const s = session();
  await s.openFixture('shipping');
  assert.equal(s.state.teachOpen, false, 'no teach, no teach interaction');
  assert.equal(s.state.plan.status, 'ready', 'the shipping teach interaction has its candidate scopes');
  assert.equal(s.state.plan.scopes.filter((x) => x.plausible).length, 4);
  s.openTeach();
  assert.equal(s.state.teachOpen, true);
  await s.loadExample('kiro-narrow');
  assert.equal(s.state.teachOpen, false, 'loading anything else closes it');
  const bad = await session().openFixture('../etc', { teach: true });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'unknown-fixture');
  assert.equal(session().openTeach().ok, false, 'nothing to teach before a baseline is open');
});

test('the desk shares archive links for a loaded fixture, and the links reopen; an edited proposal gets none', async () => {
  for (const id of ['airline-broad', 'airline-narrow', 'kiro-narrow']) {
    const s = session();
    await s.loadExample(id);
    const links = await s.links();
    assert.match(links.amendment, new RegExp(`^/review#loom/${id}/amendment/\\d+/[0-9a-f]{64}$`));
    assert.match(links.verdict, new RegExp(`^/review#loom/${id}/verdict/\\d+/[0-9a-f]{64}$`));
    for (const l of Object.values(links)) assert.equal((await s.replay(l)).ok, true, l);
    assert.equal(s.state.replay.format, 'archive');
    const [, idx] = /amendment\/(\d+)\//.exec(links.amendment);
    assert.equal(Number(idx), publicIndexOf(s.state.baseline.book, s.state.repair.facts), 'the amendment link is for the repair case');
    s.setFacts({ ...s.state.facts, ...Object.fromEntries(Object.entries(s.state.baseline.book.inputs).map(([k, v]) => [k, v.at(-1)])) });
    const moved = await s.links();
    assert.equal(Number(/verdict\/(\d+)\//.exec(moved.verdict)[1]), TOTALS[id] - 1, 'the verdict link follows the chosen facts');
    s.editProposal(`${s.state.proposalText.trimEnd()}\n`);
    assert.equal(s.state.proposalFrom, 'manual');
    assert.equal(Object.hasOwn(await s.links(), 'amendment'), true, 'a whitespace-only edit keeps the books');
    const other = JSON.parse(s.state.proposalText); other.name = `${other.name}-x`;
    s.editProposal(JSON.stringify(other));
    assert.equal(Object.hasOwn(await s.links(), 'amendment'), false, 'other books are not the fixture');
  }
  const s = session();
  await s.openFixture('shipping');
  assert.deepEqual(Object.keys(await s.links()), ['verdict']);
});

test('a fixture with no teach need still loads: airline-active has the active book and no proposal', async () => {
  const s = session();
  assert.equal((await s.openFixture('airline-active', { teach: true })).ok, true);
  assert.equal(s.state.proposalText, '');
  assert.equal(s.state.baseline.digest, archive('airline-active').verdict.sha256);
});

test('replayArchive refuses without an archive, and reports every check it ran', async () => {
  const r = await replayArchive({ fixture: 'shipping', kind: 'verdict', index: 0, sha256: 'a'.repeat(64) }, {});
  assert.equal(r.refusal.code, 'unknown-edition');
  const ok = await replay(archiveLinkFor(archive('kiro-narrow'), { kind: 'amendment', index: 0 }).link);
  assert.deepEqual(ok.checks.map((c) => c.name), ['link', 'archive', 'subject', 'baseline-seal', 'baseline-book', 'baseline-source', 'candidate-seal', 'candidate-book', 'candidate-source', 'index', 'receipt', 'fingerprint', 'public-checker', 'owner-totals']);
  assert.ok(ok.checks.every((c) => c.ok));
  const noChecker = await replay(archiveLinkFor(archive('kiro-narrow'), { kind: 'verdict', index: 1 }).link, { checker: null });
  assert.equal(noChecker.ok, true);
  assert.match(noChecker.checks.find((c) => c.name === 'public-checker').detail, /not available/);
});
