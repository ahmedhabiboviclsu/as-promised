// The public expense link (web/public/js/features/expense-public-link.mjs) and the pricer that keeps receipt edits
// cheap (expense-engine.mjs), checked in Node against the library and against independent SHA-256 constructions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as core from '../src/index.mjs';
import {
  PUBLIC_LINK_ROUTE, findPublicLink, isPublicLink, isPackageLink, publicOrder, scheduleDigest, linkDigest, releasedMatch,
  buildPublicLink, parsePublicLink, verifyPublicLink,
} from '../../web/public/js/features/expense-public-link.mjs';
import { createPricer } from '../../web/public/js/features/expense-engine.mjs';
import * as X from '../../web/public/js/features/replay-compat-expense.mjs';

const sha = (t) => createHash('sha256').update(t, 'utf8').digest('hex');
const BASE_DIGEST = '0febeee5042968b1a5fcd0a380295aea686d79e8b1df1b59d369996c49310e72';
const proposed = { version: 'WL-2026.9', terms: { meals: { rateBps: 9000, capCents: 6000 }, lodging: { rateBps: 8000, capCents: 18000 } } };
const receipt = { disruption: 'delay', expenseType: 'meals', claimedCents: 10000, voucherCents: 500 };
const build = (over = {}) => buildPublicLink(core, { base: core.BASE_SCHEDULE, proposed, receipt, ...over }, { origin: 'https://loom.example' });
const swap = (text, a, b) => { assert.ok(text.includes(a), `${a} not in link`); return text.replace(a, b); };
const split = (link) => ({ head: link.slice(0, link.lastIndexOf('/')), digest: link.slice(link.lastIndexOf('/') + 1) });

test('baseline digest: SHA-256 of the compact released schedule in public key order', () => {
  assert.equal(scheduleDigest(core, publicOrder(core, core.BASE_SCHEDULE)), BASE_DIGEST);
  assert.equal(sha(JSON.stringify(core.BASE_SCHEDULE)), BASE_DIGEST);
  assert.equal(JSON.stringify(core.BASE_SCHEDULE), '{"version":"WL-2026.1","terms":{"meals":{"rateBps":10000,"capCents":7500},"lodging":{"rateBps":8000,"capCents":18000}}}');
  // the native canonical form sorts keys (lodging before meals, capCents before rateBps); the public packet does not use it
  assert.notEqual(sha(core.canonicalJson(core.BASE_SCHEDULE)), BASE_DIGEST);
  const reversed = { terms: { lodging: { capCents: 18000, rateBps: 8000 }, meals: { capCents: 7500, rateBps: 10000 } }, version: 'WL-2026.1' };
  assert.equal(scheduleDigest(core, publicOrder(core, reversed)), BASE_DIGEST, 'a reversed schedule is normalised to the public order');
  assert.deepEqual(Object.keys(publicOrder(core, reversed)), ['version', 'terms']);
  assert.deepEqual(Object.keys(publicOrder(core, reversed).terms.meals), ['rateBps', 'capCents']);
});

test('a link is built as documented, and an independent construction gives the same text', () => {
  const r = build();
  const baseline = JSON.parse(JSON.stringify(core.BASE_SCHEDULE));
  const issued = { version: 'WL-2026.9', terms: { meals: { capCents: 6000, rateBps: 9000 }, lodging: { capCents: 18000, rateBps: 8000 } } };
  const payloadText = JSON.stringify({ baseline: BASE_DIGEST, schedule: issued, expense: receipt });
  const compare = core.compareReimbursements(baseline, proposed, receipt);
  const expectedDigest = sha(JSON.stringify(['v1', 'expense', payloadText, compare]));
  assert.equal(r.payloadText, payloadText);
  assert.equal(r.digest, expectedDigest);
  assert.equal(r.url, `https://loom.example/expenses#loom-case/v1/expense/${encodeURIComponent(payloadText)}/${expectedDigest}`);
  assert.match(r.link, /^loom-case\/v1\/expense\/%7B%22baseline%22%3A%220febeee5042968b1a5fcd0a380295aea686d79e8b1df1b59d369996c49310e72%22%2C%22schedule%22%3A/);
  // the compare in the digest is the public four-line comparison, not the native eight-clause one
  assert.equal(compare.before.lines.length, 4);
  assert.deepEqual(compare.after.lines.map((l) => l.id), ['W1', 'W4', 'W6', 'W8']);
  assert.deepEqual(Object.keys(compare), ['before', 'after', 'deltaCents', 'amountChanged', 'eligibilityChanged', 'amountOnly', 'changedClauses']);
  assert.equal(compare.after.lines[1].source, 'Cover 90% of eligible meals expenses. Round half cents up to a whole cent.');
  assert.equal(compare.after.lines[2].source, 'Cap the meals reimbursement at $60.00 per receipt.');
});

test('verify: the same link passes every check and reproduces the comparison', () => {
  const r = build();
  const v = verifyPublicLink(core, r.url);
  assert.equal(v.ok, true, JSON.stringify(v.checks));
  assert.deepEqual(v.checks.map((c) => c.name), ['link', 'baseline', 'compare', 'digest']);
  assert.equal(v.baseline.version, 'WL-2026.1');
  assert.equal(v.compare.before.payableCents, 7000);
  assert.equal(v.compare.after.payableCents, 5500);
  assert.equal(v.digest, r.digest);
  // every way of writing the same link: a whole URL, the fragment, the bare route, around other text
  for (const form of [r.fragment, r.link, `see ${r.url}\n`, `https://loom.example/#/expenses${r.fragment}`]) {
    assert.equal(verifyPublicLink(core, form).ok, true, form.slice(0, 60));
  }
  // legacy percent-encoding that leaves safe characters alone decodes to the same compact text
  assert.equal(verifyPublicLink(core, r.url.replace(/%3A/g, ':').replace(/%2C/g, ',')).ok, true);
});

test('verify interoperates with the replay-compat expense reader in both directions', () => {
  const mine = build();
  assert.equal(X.rcVerifyExpenseLink(mine.url, { ledger: core }).ok, true);
  const theirs = X.rcExpenseLink({ schedule: { version: 'WL-2026.9', terms: { meals: { capCents: 6000, rateBps: 9000 }, lodging: { capCents: 18000, rateBps: 8000 } } }, expense: receipt }, { ledger: core, origin: 'https://loom.example' });
  assert.equal(theirs, mine.url, 'the two writers produce the same link when the schedule is written in issue order');
  assert.equal(verifyPublicLink(core, theirs).ok, true);
  const bundled = X.rcExpenseLink({ schedule: core.REVISED_SCHEDULE, expense: core.SAMPLE_RECEIPT }, { ledger: core });
  assert.equal(verifyPublicLink(core, bundled).ok, true);
  // the second released schedule is also a valid baseline
  const rev = buildPublicLink(core, { base: core.REVISED_SCHEDULE, proposed, receipt });
  assert.equal(verifyPublicLink(core, rev.url).baseline.version, 'WL-2026.2');
  assert.equal(X.rcVerifyExpenseLink(rev.url, { ledger: core }).ok, true);
});

test('verify refuses a changed payload, digest, baseline, shape or comparison', () => {
  const r = build();
  const { head, digest } = split(r.link);
  const refused = (link) => verifyPublicLink(core, link).refused;
  assert.deepEqual(refused(`${head}/${'0'.repeat(64)}`), ['digest']);
  assert.deepEqual(refused(`${head}/${digest.slice(0, -1)}${digest.endsWith('0') ? '1' : '0'}`), ['digest']);
  assert.deepEqual(refused(`${swap(head, '10000%2C%22voucherCents', '20000%2C%22voucherCents')}/${digest}`), ['digest']);
  assert.deepEqual(refused(`${swap(head, '6000', '5000')}/${digest}`), ['digest']);
  assert.deepEqual(refused(`${swap(head, '%22WL-2026.9%22', '%22WL-2026.8%22')}/${digest}`), ['digest']);
  // a digest over the old comparison does not vouch for an altered comparison
  const stale = sha(JSON.stringify(['v1', 'expense', r.payloadText, { ...r.compare, deltaCents: 0 }]));
  assert.deepEqual(refused(`${head}/${stale}`), ['digest']);
  // the native fingerprint of the base is not the public baseline digest
  const nativeBase = JSON.stringify({ baseline: sha(core.canonicalJson(core.BASE_SCHEDULE)), schedule: proposed, expense: receipt });
  assert.deepEqual(refused(`#${PUBLIC_LINK_ROUTE}${encodeURIComponent(nativeBase)}/${digest}`), ['baseline']);
  // shape: spaced JSON, reordered keys, extra key, uppercase digest, missing or extra parts
  const shapes = [
    JSON.stringify({ baseline: BASE_DIGEST, schedule: proposed, expense: receipt }, null, 1),
    JSON.stringify({ schedule: proposed, baseline: BASE_DIGEST, expense: receipt }),
    JSON.stringify({ baseline: BASE_DIGEST, schedule: proposed, expense: receipt, note: 'x' }),
    JSON.stringify([BASE_DIGEST, proposed, receipt]),
  ];
  for (const s of shapes) assert.deepEqual(refused(`#${PUBLIC_LINK_ROUTE}${encodeURIComponent(s)}/${digest}`), ['link'], s.slice(0, 40));
  assert.deepEqual(refused(`${head}/${digest.toUpperCase()}`), ['link']);
  assert.deepEqual(refused(`${head}`), ['link']);
  assert.deepEqual(refused(`${head}/${digest}/extra`), ['link']);
  assert.deepEqual(refused(`#${PUBLIC_LINK_ROUTE}%E0%A4%A/${digest}`), ['link']);
  assert.deepEqual(refused(`#${PUBLIC_LINK_ROUTE}${encodeURIComponent('not json')}/${digest}`), ['link']);
  assert.deepEqual(refused(`#${PUBLIC_LINK_ROUTE}/${digest}`), ['link']);
  assert.deepEqual(refused(`#${PUBLIC_LINK_ROUTE}${'a'.repeat(70000)}/${digest}`), ['link']);
  assert.deepEqual(refused('nothing here'), ['link']);
  assert.deepEqual(refused(''), ['link']);
});

test('verify refuses input the library rejects, even when the digest is self-consistent', () => {
  const link = (schedule, expense) => `#${PUBLIC_LINK_ROUTE}${encodeURIComponent(JSON.stringify({ baseline: BASE_DIGEST, schedule, expense }))}/${'a'.repeat(64)}`;
  const bad = verifyPublicLink(core, link(proposed, { ...receipt, claimedCents: 12.5 }));
  assert.deepEqual(bad.refused, ['compare']);
  assert.match(bad.checks.at(-1).detail, /INVALID_RECEIPT.*claimedCents/);
  assert.deepEqual(verifyPublicLink(core, link({ version: 'X', terms: {} }, receipt)).refused, ['compare']);
  // WL-2026.1 with different terms is the same version changed
  const clash = verifyPublicLink(core, link({ ...proposed, version: 'WL-2026.1' }, receipt));
  assert.deepEqual(clash.refused, ['compare']);
  assert.match(clash.checks.at(-1).detail, /SAME_VERSION_CHANGED/);
});

test('actual input key order is part of the digest: a reordered packet verifies only with its own digest', () => {
  const scheduleReordered = { terms: proposed.terms, version: proposed.version };
  const payloadText = JSON.stringify({ baseline: BASE_DIGEST, schedule: scheduleReordered, expense: receipt });
  const compare = core.compareReimbursements(core.BASE_SCHEDULE, scheduleReordered, receipt);
  const own = sha(JSON.stringify(['v1', 'expense', payloadText, compare]));
  const asWritten = `#${PUBLIC_LINK_ROUTE}${encodeURIComponent(payloadText)}/${own}`;
  assert.equal(verifyPublicLink(core, asWritten).ok, true, 'a packet written in another order verifies against its own text');
  const normalised = build();
  assert.notEqual(own, normalised.digest, 'the order is part of what the digest covers');
  assert.deepEqual(verifyPublicLink(core, `#${PUBLIC_LINK_ROUTE}${encodeURIComponent(payloadText)}/${normalised.digest}`).refused, ['digest']);
  // what this tool writes is always normalised
  assert.ok(build({ proposed: scheduleReordered }).payloadText.includes('"schedule":{"version":"WL-2026.9","terms":{"meals":{"capCents":6000,"rateBps":9000},"lodging":{"capCents":18000,"rateBps":8000}}}'));
});

test('building: only a released schedule is a baseline, and invalid input throws the library error', () => {
  assert.throws(() => build({ base: { ...core.BASE_SCHEDULE, version: 'WL-2026.1', terms: { ...core.BASE_SCHEDULE.terms, meals: { rateBps: 10000, capCents: 7000 } } } }), (e) => e.code === 'PUBLIC_BASE' && /released schedule/.test(e.message));
  assert.throws(() => build({ receipt: { ...receipt, claimedCents: -1 } }), (e) => e.code === 'INVALID_RECEIPT');
  assert.throws(() => build({ proposed: { ...proposed, version: 'WL-2026.1' } }), (e) => e.code === 'SAME_VERSION_CHANGED');
  assert.equal(releasedMatch(core, { terms: core.BASE_SCHEDULE.terms, version: 'WL-2026.1' }).version, 'WL-2026.1', 'matched by value, not key order');
  assert.equal(releasedMatch(core, proposed), null);
  // the same schedule on both sides is a valid, unchanged comparison
  const same = buildPublicLink(core, { base: core.BASE_SCHEDULE, proposed: core.BASE_SCHEDULE, receipt });
  assert.equal(verifyPublicLink(core, same.url).compare.deltaCents, 0);
});

test('link detection', () => {
  const r = build();
  assert.equal(findPublicLink(`#/expenses${r.fragment}`), r.link);
  assert.equal(findPublicLink('#/expenses?review=exp1.abc.def'), null);
  assert.equal(isPublicLink(r.fragment), true);
  assert.equal(isPublicLink('{"loom-case/v1/expense/":1}'), false);
  assert.equal(isPackageLink('#loom-case/v1/e30'), true);
  assert.equal(isPackageLink(r.fragment), false);
  assert.equal(isPackageLink('#loom-case/v1/interview/abc'), false);
  assert.equal(isPackageLink('#/expenses?review=exp1.abc.def'), false);
  assert.throws(() => parsePublicLink('#nope'), (e) => e.check === 'link');
  assert.equal(linkDigest(core, 'x', { a: 1 }), sha('["v1","expense","x",{"a":1}]'));
});

test('pricer: receipt edits reuse the schedule facts and the portfolio; a schedule change recomputes both once', () => {
  const pricer = createPricer(core);
  const a = pricer.schedules(core.BASE_SCHEDULE, core.REVISED_SCHEDULE);
  const pf = pricer.portfolio(a);
  assert.equal(pf.public.total, 180);
  assert.equal(pf.public.amountOnly, 24);
  assert.equal(pf.public.eligibilityChanges, 0);
  assert.equal(pf.native.summary.amountChanged, 24);
  for (const claimedCents of [1, 4999, 5000, 5001, 22501]) {
    const again = pricer.schedules(JSON.parse(JSON.stringify(core.BASE_SCHEDULE)), JSON.parse(JSON.stringify(core.REVISED_SCHEDULE)));
    assert.equal(again, a, 'equal content reuses the same schedule object');
    assert.equal(pricer.portfolio(again), pf);
    const m = pricer.receipt(again, { ...core.SAMPLE_RECEIPT, claimedCents });
    assert.deepEqual(m.public, core.compareReimbursements(core.BASE_SCHEDULE, core.REVISED_SCHEDULE, { ...core.SAMPLE_RECEIPT, claimedCents }));
    assert.equal(m.native.compare.base.payableCents, m.public.before.payableCents, 'public and native amounts agree');
  }
  assert.deepEqual(pricer.stats(), { schedules: 1, scheduleReuse: 5, receipts: 5, portfolios: 1 });
  // a changed schedule is priced from its current content, once
  const next = pricer.schedules(core.BASE_SCHEDULE, { ...core.REVISED_SCHEDULE, version: 'WL-2026.3', terms: { ...core.REVISED_SCHEDULE.terms, meals: { rateBps: 10000, capCents: 6000 } } });
  assert.notEqual(next, a);
  assert.equal(pricer.portfolio(next), pricer.portfolio(next));
  assert.deepEqual(pricer.portfolio(next).public, core.compareReimbursementPortfolio(core.BASE_SCHEDULE, next.proposed));
  assert.equal(pricer.stats().portfolios, 2);
  // a mutated schedule object is not served from a stale entry
  const mutable = JSON.parse(JSON.stringify(core.REVISED_SCHEDULE));
  const before = pricer.schedules(core.BASE_SCHEDULE, mutable);
  mutable.version = 'WL-2026.4';
  mutable.terms.meals.capCents = 4000;
  const after = pricer.schedules(core.BASE_SCHEDULE, mutable);
  assert.notEqual(before, after);
  assert.equal(after.proposed.terms.meals.capCents, 4000);
  // the library's same-version rule still applies and nothing is cached for it
  assert.throws(() => pricer.schedules(core.BASE_SCHEDULE, { ...core.REVISED_SCHEDULE, version: 'WL-2026.1' }), (e) => e.code === 'SAME_VERSION_CHANGED');
});
