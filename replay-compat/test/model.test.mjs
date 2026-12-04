import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as C from '../../web/public/js/features/replay-compat-codec.mjs';
import * as M from '../../web/public/js/features/replay-compat-model.mjs';
import * as V from '../../web/public/js/features/replay-compat-verify.mjs';
import { shippingPolicy, expensePolicy, expenseFacts, clone } from './synthetic.mjs';
import { Node_ } from './fakedom.mjs';

const HISTORIC = JSON.parse(readFileSync(new URL('../../samples/previous.review.json', import.meta.url), 'utf8'));

test('route helpers find the #loom-case/v1 fragment and the public page', () => {
  assert.equal(M.rcRouteLink('#loom-case/v1/abc'), 'loom-case/v1/abc');
  assert.equal(M.rcRouteLink('#/consult/loom-case/v1/abc'), 'loom-case/v1/abc');
  assert.equal(M.rcRouteLink('#/tables'), null);
  assert.equal(M.rcPageKind('/expenses', '#loom-case/v1/x'), 'expenses');
  assert.equal(M.rcPageKind('/', '#/expenses'), 'expenses');
  assert.equal(M.rcPageKind('/consult', ''), 'consult');
  assert.equal(M.rcPageKind('/expenses-report', ''), 'consult');
});

test('analyze: a share link, a package and a historic receipt verify in the page', () => {
  const pkg = C.rcMakePackage('finite-v1', shippingPolicy(), { facts: { service: 'standard', arrival: 'late', zone: 'local' } });
  const link = C.rcShareLink(pkg, { origin: 'https://loom.example' });
  for (const text of [link, JSON.stringify(pkg), `  ${link.slice(link.indexOf('#'))}  `]) {
    const r = M.rcAnalyze(text, { origin: 'https://loom.example' });
    assert.equal(r.ok, true, r.headline);
    assert.equal(r.status, 'verified');
    assert.equal(r.decision.status, 'decided');
    assert.equal(r.decision.outcome, 'service_credit');
    assert.deepEqual(r.decision.clauses.map((c) => c.id), ['Exception']);
    assert.match(r.link, /^https:\/\/loom\.example\/consult#loom-case\/v1\//);
    assert.deepEqual(r.inputs.zone, ['local', 'remote']);
  }
  const rec = M.rcAnalyze(JSON.stringify(HISTORIC));
  assert.equal(rec.ok, true);
  assert.deepEqual(rec.evidence, HISTORIC.evidence);
});

test('analyze: tampered or unreadable input is refused, never half-trusted', () => {
  const pkg = C.rcMakePackage('finite-v1', shippingPolicy(), { facts: { service: 'standard' } });
  const bad = clone(pkg);
  bad.policy[1].book.rules[1][1][2].then.decide = 'no_credit';
  const r = M.rcAnalyze(JSON.stringify(bad));
  assert.equal(r.ok, false);
  assert.match(r.headline, /tag-mismatch/);
  assert.equal(r.case, undefined, 'no case is shown for a refused package');
  const forged = clone(HISTORIC);
  forged.evidence.after.outcome = 'no_credit';
  const { fingerprint, ...rest } = forged;
  const f = M.rcAnalyze(JSON.stringify(V.rcSealReview(rest)));
  assert.equal(f.ok, false);
  assert.match(f.headline, /evidence/);
  assert.equal(M.rcAnalyze('').status, 'unreadable');
  assert.equal(M.rcAnalyze('{nope').status, 'unreadable');
  assert.equal(M.rcAnalyze('{"hello":1}').status, 'unreadable');
  assert.equal(M.rcAnalyze('#loom-case/v1/@@').ok, false);
  const typed = M.rcAnalyze(JSON.stringify({ format: 'loom-typed-case-1' }));
  assert.equal(typed.status, 'cli-required');
  assert.equal(typed.ok, false, 'a typed file is never reported as verified by the page');
});

test('typed packages verify the reference in the page and defer evaluation to the CLI', () => {
  const pkg = C.rcMakePackage('typed-v1', expensePolicy(), { facts: expenseFacts(), goal: 'reimbursable' });
  const r = M.rcAnalyze(JSON.stringify(pkg));
  assert.equal(r.ok, true);
  assert.equal(r.decision.status, 'cli-required');
  assert.equal(r.case.goal, 'reimbursable');
  assert.equal(r.inputs, null);
});

test('rcWithAnswers makes a new verified package and decision', () => {
  const pkg = C.rcMakePackage('finite-v1', shippingPolicy(), {});
  const next = M.rcWithAnswers(pkg, { service: 'standard', arrival: 'on_time', zone: 'local' }, { origin: 'https://loom.example', route: 'expenses' });
  assert.equal(next.decision.outcome, 'no_credit');
  assert.match(next.link, /expenses#loom-case/);
  assert.deepEqual(C.rcOpenPackage(next.package).facts, { service: 'standard', arrival: 'on_time', zone: 'local' });
  assert.throws(() => M.rcWithAnswers(C.rcMakePackage('typed-v1', expensePolicy(), {}), {}), (e) => e.code === 'cli-required');
  assert.equal(M.rcDecideFinite(shippingPolicy(), { service: 'standard' }).status, 'needs-fact');
});

// ---- the panel, against a small fake document ----------------------------------------------------

async function withPanel(hash, pathname, fn) {
  const byId = new Map();
  const head = new Node_('head');
  const mk = (tag) => {
    const n = new Node_(tag);
    const set = n.setAttribute.bind(n);
    n.setAttribute = (k, v) => { set(k, v); if (k === 'id') byId.set(v, n); };
    return n;
  };
  const announce = mk('p');
  byId.set('announce', announce);
  const copied = [];
  const saved = Object.fromEntries(['document', 'location', 'navigator'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  Object.defineProperty(globalThis, 'document', { value: { createElement: mk, getElementById: (id) => byId.get(id) ?? null, head, body: mk('body') }, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'location', { value: { hash, pathname, origin: 'https://loom.example' }, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async (t) => { copied.push(t); } } }, configurable: true, writable: true });
  try {
    const panel = await import('../../web/public/js/features/replay-compat.mjs');
    const main = mk('main');
    await panel.render(main);
    await fn({ main, byId, copied, head, panel });
  } finally {
    for (const [k, d] of Object.entries(saved)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
  }
}

test('panel: opens a #loom-case/v1 link from the location, shows one h1, and works the buttons', async () => {
  const pkg = C.rcMakePackage('finite-v1', shippingPolicy(), { facts: { service: 'standard', arrival: 'late', zone: 'local' } });
  const frag = C.rcShareLink(pkg).slice(C.rcShareLink(pkg).indexOf('#'));
  await withPanel(frag, '/expenses', async ({ main, byId, copied, head }) => {
    const h1s = []; main.walk((n) => { if (n.tag === 'h1') h1s.push(n); });
    assert.equal(h1s.length, 1);
    assert.equal(h1s[0].text(), 'Check an expenses case');
    assert.equal(h1s[0].attrs.tabindex, '-1');
    assert.equal(head.children[0].attrs.rel, 'stylesheet');
    assert.match(main.text(), /Verified: the case reference belongs to this policy/);
    assert.match(main.text(), /Decision: service credit/);
    byId.get('rc-in-arrival').value = '0';
    byId.get('rc-consult').click();
    assert.match(main.text(), /Decision: no credit/);
    byId.get('rc-copy').click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(copied.length, 1);
    assert.match(copied[0], /^https:\/\/loom\.example\/expenses#loom-case\/v1\//);
    assert.deepEqual(C.rcOpenPackage(C.rcParseShareLink(copied[0]).package).facts, { service: 'standard', arrival: 'on_time', zone: 'local' });
    byId.get('rc-copy-ref').click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(copied[1], C.rcParseShareLink(copied[0]).package.code);
  });
});

test('panel: pasted tampered text is refused and shows no case', async () => {
  const pkg = C.rcMakePackage('finite-v1', shippingPolicy(), { facts: { service: 'standard' } });
  const bad = clone(pkg);
  bad.policy[1].source = bad.policy[1].source.replace('# shipping-credit', '# other');
  await withPanel('', '/consult', async ({ main, byId }) => {
    byId.get('rc-input').value = JSON.stringify(bad);
    byId.get('rc-verify').click();
    assert.match(main.text(), /Refused: tag-mismatch/);
    assert.doesNotMatch(main.text(), /Decision/);
    byId.get('rc-input').value = JSON.stringify(pkg);
    byId.get('rc-verify').click();
    assert.match(main.text(), /Verified/);
    byId.get('rc-clear').click();
    assert.equal(byId.get('rc-out').children.length, 0);
  });
});
