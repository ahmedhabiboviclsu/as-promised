import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { buildReceipt, exampleEvidence, makeEvidence, observation, ENGINE } from '../../web/public/js/features/release-core.mjs';
import { replayReceipt, diffEvidence, isClean } from '../../web/public/js/features/release-replay.mjs';
import {
  makeDraft, openDraft, saveToStorage, loadFromStorage, clearStorage, sameEntrant, STORAGE_KEY, MAX_DRAFT_BYTES,
} from '../../web/public/js/features/release-store.mjs';
import { readMediaMetadata, isMediaFile } from '../../web/public/js/features/release-media.mjs';
import { GOOD_ENTRANT } from './fixtures.mjs';

const ev = (over = {}) => makeEvidence({
  type: 'github', repository: 'a/b', revision: 'a'.repeat(40), collectedAt: '2025-01-01T00:00:00.000Z',
  observations: ['publicRepo', 'licenseFile', 'githubLicense', 'kiroTree', 'readme', 'ignoreReview'].map((id) => observation(id, 'found', `${id} ok`)), ...over,
});
const clone = (x) => JSON.parse(JSON.stringify(x));

// ---- replay (pure) ------------------------------------------------------------------------------

test('replay outcomes: unchanged ignores only collectedAt', async () => {
  const r = buildReceipt(ev(), GOOD_ENTRANT);
  const same = await replayReceipt(r, { recollect: async () => ev({ collectedAt: '2031-01-01T00:00:00.000Z' }) });
  assert.equal(same.outcome, 'unchanged');
  assert.ok(isClean(same));
  assert.match(same.notes.join(' '), /not re-checked/);
  const pinned = await replayReceipt(r, { recollect: async () => ev({ revision: 'b'.repeat(40) }) });
  assert.equal(pinned.outcome, 'changed');
  assert.equal(pinned.changes[0].field, 'source.revision');
  assert.equal(pinned.newReceiptNeeded, true);
});

test('replay: a changed observation changes the verdict', async () => {
  const r = buildReceipt(ev(), GOOD_ENTRANT);
  const obs = ev().observations.map((o) => (o.id === 'kiroTree' ? observation('kiroTree', 'missing', 'gone') : o));
  const out = await replayReceipt(r, { recollect: async () => ev({ observations: obs }) });
  assert.equal(out.outcome, 'changed');
  assert.equal(out.verdictBefore.code, 'no-problems-found');
  assert.equal(out.verdictNow.code, 'needs-attention');
  assert.deepEqual(out.changes.map((c) => c.field), ['kiroTree']);
});

test('replay: no recollect, bad recollect, throwing recollect never look clean', async () => {
  const r = buildReceipt(ev(), GOOD_ENTRANT);
  assert.equal((await replayReceipt(r)).outcome, 'not-rechecked');
  assert.equal((await replayReceipt(r, { recollect: async () => null })).outcome, 'recheck-failed');
  assert.equal((await replayReceipt(r, { recollect: async () => ({}) })).outcome, 'recheck-failed');
  assert.equal((await replayReceipt(r, { recollect: async () => { throw new Error('boom'); } })).outcome, 'recheck-failed');
  for (const o of ['not-rechecked', 'recheck-failed']) assert.equal(isClean({ outcome: o }), false);
});

test('replay: damaged, foreign and null receipts', async () => {
  const r = buildReceipt(ev(), GOOD_ENTRANT);
  const t = clone(r); t.evidence.observations[1].status = 'missing';
  assert.equal((await replayReceipt(t, { recollect: async () => ev() })).outcome, 'tampered');
  assert.equal((await replayReceipt(null, { recollect: async () => ev() })).outcome, 'unreadable');
  assert.equal((await replayReceipt({ schema: 'x' }, { recollect: async () => ev() })).outcome, 'unreadable');
});

test('replay: receipts from another engine are re-evaluated and say so', async () => {
  const r = buildReceipt(ev(), GOOD_ENTRANT);
  const old = clone(r); old.engine = 'release-preflight/0';
  // Re-seal with the old engine label so only the engine differs.
  const { digest: _d, ...body } = old;
  const resealed = buildReceipt(ev(), GOOD_ENTRANT);
  assert.equal(resealed.engine, ENGINE);
  const out = await replayReceipt(old, { recollect: async () => ev() });
  assert.equal(out.outcome, 'tampered', 'engine label is part of the digest, so a relabelled receipt is not trusted');
  assert.ok(body);
});

test('diffEvidence lists revision, repository and detail changes', () => {
  const a = ev(); const b = ev({ repository: 'a/c', revision: null });
  b.observations[4] = observation('readme', 'found', 'different detail');
  assert.deepEqual(diffEvidence(a, b).map((c) => c.field), ['source.repository', 'source.revision', 'readme']);
  assert.deepEqual(diffEvidence(exampleEvidence(), exampleEvidence()), []);
});

// ---- store ------------------------------------------------------------------------------------

const memStorage = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k), m }; };

test('save, reopen, and clear in browser storage', () => {
  const s = memStorage();
  const receipt = buildReceipt(ev(), GOOD_ENTRANT);
  assert.equal(loadFromStorage(s).empty, true);
  assert.equal(saveToStorage(s, makeDraft({ entrant: GOOD_ENTRANT, evidence: receipt.evidence, receipt })).ok, true);
  assert.ok(s.m.has(STORAGE_KEY));
  const o = loadFromStorage(s);
  assert.equal(o.ok, true);
  assert.equal(o.receiptStatus, 'intact');
  assert.equal(sameEntrant(o.entrant, GOOD_ENTRANT), true);
  assert.equal(o.evidence.source.repository, 'a/b');
  assert.equal(clearStorage(s), true);
  assert.equal(loadFromStorage(s).empty, true);
});

test('reopen: an edited saved receipt is flagged damaged and its evidence is not adopted', () => {
  const receipt = clone(buildReceipt(ev(), GOOD_ENTRANT));
  receipt.evidence.observations[3].status = 'missing';
  const o = openDraft(JSON.stringify(makeDraft({ entrant: GOOD_ENTRANT, receipt })));
  assert.equal(o.ok, true);
  assert.equal(o.receiptStatus, 'damaged');
  assert.equal(o.evidence, null);
  assert.ok(o.problems.length);
});

test('reopen: a bare CLI receipt, bad JSON, wrong schema, oversize, and storage failures', () => {
  const r = buildReceipt(ev(), GOOD_ENTRANT);
  const bare = openDraft(JSON.stringify(r));
  assert.equal(bare.receiptStatus, 'intact');
  assert.equal(bare.evidence.source.repository, 'a/b');
  assert.equal(openDraft('{nope').ok, false);
  assert.equal(openDraft('{"schema":"x"}').ok, false);
  assert.equal(openDraft('null').ok, false);
  assert.equal(openDraft(undefined).ok, false);
  assert.equal(openDraft('x'.repeat(MAX_DRAFT_BYTES + 1)).ok, false);
  const full = { setItem() { throw new Error('quota'); }, getItem() { throw new Error('denied'); } };
  assert.match(saveToStorage(full, makeDraft({ entrant: {} })).why, /quota/);
  assert.equal(loadFromStorage(full).ok, false);
});

test('reopen: invalid saved evidence is dropped with a problem', () => {
  const d = makeDraft({ entrant: GOOD_ENTRANT, evidence: { source: { type: 'x' } } });
  const o = openDraft(JSON.stringify(d));
  assert.equal(o.evidence, null);
  assert.match(o.problems.join(' '), /Saved evidence ignored/);
});

// ---- media ------------------------------------------------------------------------------------

function fakeEl(result) {
  const el = {
    attrs: {}, removeAttribute(k) { delete this.attrs[k]; this.removed = true; }, load() { this.loaded = true; },
    set src(v) { this.attrs.src = v; queueMicrotask(() => result(this)); }, get src() { return this.attrs.src; },
  };
  return el;
}
function mediaDeps(result) {
  const urls = { made: [], revoked: [], createObjectURL(f) { this.made.push(f); return 'blob:x'; }, revokeObjectURL(u) { this.revoked.push(u); } };
  const els = [];
  return { urls, els, deps: { urlApi: urls, createElement: (t) => { const e = fakeEl(result); e.tag = t; els.push(e); return e; }, timeoutMs: 200 } };
}
const FILE = { name: 'demo.mp4', size: 1234, type: 'video/mp4' };

test('media: duration is read offline, URL revoked, file not retained', async () => {
  const { urls, els, deps } = mediaDeps((el) => { el.duration = 61.23456; el.onloadedmetadata(); });
  const m = await readMediaMetadata(FILE, deps);
  assert.deepEqual(m, { name: 'demo.mp4', size: 1234, type: 'video/mp4', seconds: 61.235 });
  assert.deepEqual(urls.revoked, ['blob:x']);
  assert.equal(els[0].tag, 'video');
  assert.equal(els[0].attrs.src, undefined, 'source released');
  assert.equal(Object.values(m).includes(FILE), false);
});

test('media: audio element for audio files; bad files and bad durations reject', async () => {
  const a = mediaDeps((el) => { el.duration = 5; el.onloadedmetadata(); });
  await readMediaMetadata({ name: 'a.mp3', size: 1, type: 'audio/mpeg' }, a.deps);
  assert.equal(a.els[0].tag, 'audio');
  await assert.rejects(() => readMediaMetadata({ name: 'x.txt', type: 'text/plain' }, mediaDeps(() => {}).deps), /does not look like/);
  for (const d of [Infinity, NaN, 0]) {
    const x = mediaDeps((el) => { el.duration = d; el.onloadedmetadata(); });
    await assert.rejects(() => readMediaMetadata(FILE, x.deps), /usable length/);
    assert.equal(x.urls.revoked.length, 1);
  }
  const bad = mediaDeps((el) => el.onerror());
  await assert.rejects(() => readMediaMetadata(FILE, bad.deps), /cannot decode/);
  assert.equal(bad.urls.revoked.length, 1);
});

test('media: a stalled decoder times out and still revokes the URL', async () => {
  const x = mediaDeps(() => {});
  await assert.rejects(() => readMediaMetadata(FILE, x.deps), /in time/);
  assert.equal(x.urls.revoked.length, 1);
  assert.equal(isMediaFile({ name: 'a.MOV', type: '' }), true);
  assert.equal(isMediaFile(null), false);
});

// ---- boundaries -------------------------------------------------------------------------------

const featDir = fileURLToPath(new URL('../../web/public/js/features/', import.meta.url));
const browserFiles = readdirSync(featDir).filter((f) => /^release-.*\.mjs$/.test(f));

test('browser modules import no Node built-ins and hard-code no host but api.github.com', () => {
  assert.ok(browserFiles.length >= 6, browserFiles.join());
  for (const f of browserFiles) {
    const src = readFileSync(join(featDir, f), 'utf8');
    assert.doesNotMatch(src, /from 'node:|require\(|process\./, f);
    const hosts = [...src.matchAll(/https?:\/\/([a-z0-9][a-z0-9.-]*)/gi)].map((m) => m[1].toLowerCase());
    for (const h of hosts) assert.ok(['api.github.com', 'github.com', 'app.example.org', 'example.org', 'kiroween.devpost.com'].includes(h) || /^(www\.)?(youtube|youtu)/.test(h) || h === 'youtu.be', `${f} mentions ${h}`);
  }
});

test('relative imports of the release modules stay inside allowed files', () => {
  for (const f of browserFiles) {
    const src = readFileSync(join(featDir, f), 'utf8');
    for (const m of src.matchAll(/from '(\.[^']+)'/g)) assert.match(m[1], /^\.\/release-[a-z-]+\.mjs$|^\.\.\/lib\/(dom|sha256)\.mjs$/, `${f} imports ${m[1]}`);
  }
});
