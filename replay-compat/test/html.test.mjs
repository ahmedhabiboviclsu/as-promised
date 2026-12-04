import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import * as C from '../../web/public/js/features/replay-compat-codec.mjs';
import { buildConsultHtml, consultScript, inlineModule, safeJson } from '../src/html.mjs';
import { shippingPolicy, expensePolicy, expenseFacts, clone } from './synthetic.mjs';
import { Node_ } from './fakedom.mjs';

function openPage(html, { clipboard } = {}) {
  const data = /<script id="loom-case-data" type="application\/json">([\s\S]*?)<\/script>/.exec(html)[1];
  const script = /<script>([\s\S]*)<\/script>\s*<\/body>/.exec(html)[1];
  const byId = new Map();
  const app = new Node_('main');
  const dataEl = Object.assign(new Node_('script'), { textContent: data });
  const doc = {
    getElementById: (id) => (id === 'app' ? app : id === 'loom-case-data' ? dataEl : byId.get(id) ?? null),
    createElement: (tag) => {
      const n = new Node_(tag);
      const set = n.setAttribute.bind(n);
      n.setAttribute = (k, v) => { set(k, v); if (k === 'id') byId.set(v, n); };
      return n;
    },
    body: new Node_('body'),
  };
  const ctx = { document: doc, navigator: clipboard ? { clipboard } : {}, location: { origin: 'https://loom.example' }, URL, Blob, TextEncoder, TextDecoder, structuredClone, globalThis: null };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(script, ctx);
  const all = (pred) => { const out = []; app.walk((n) => { if (pred(n)) out.push(n); }); return out; };
  return { ctx, app, byId, all, status: () => byId.get('status').textContent, statusClass: () => byId.get('status').className, link: () => byId.get('link').value };
}

test('the page is one offline file: no external references, a restrictive CSP, escaped data', () => {
  const pkg = C.rcMakePackage('finite-v1', shippingPolicy(), { facts: { service: 'standard' } });
  const html = buildConsultHtml(pkg, { title: 'Ship <it> & "go"' });
  assert.match(html, /Content-Security-Policy" content="default-src 'none'/);
  assert.doesNotMatch(html, /(src|href)=["']?https?:/i);
  assert.doesNotMatch(html, /\bfetch\(|XMLHttpRequest|WebSocket|import\(/);
  assert.match(html, /<title>Ship it  go<\/title>/);
  assert.equal((html.match(/<\/script>/g) ?? []).length, 2);
  // data that tries to close the script element stays inert
  const nasty = clone(shippingPolicy());
  nasty.book.rules[0].source = 'Say </script><script>alert(1)</script> & <!-- stop';
  nasty.source = nasty.source.replace(shippingPolicy().book.rules[0].source, nasty.book.rules[0].source);
  const page = buildConsultHtml(C.rcMakePackage('finite-v1', nasty, {}));
  assert.equal((page.match(/<\/script>/g) ?? []).length, 2);
  assert.ok(!safeJson({ x: '</script>' }).includes('<'));
  assert.equal(openPage(page).statusClass(), 'status good');
});

test('inlineModule drops imports and export keywords only', () => {
  assert.equal(inlineModule("import { a } from './x.mjs';\nexport const b = 1;\nexport function c() {}\nexport class D {}\n"), 'const b = 1;\nfunction c() {}\nclass D {}\n');
  const script = consultScript();
  assert.doesNotMatch(script, /^\s*(import|export)\s/m);
  assert.doesNotThrow(() => new vm.Script(script));
});

test('finite page: verifies on load and exposes the five buttons', () => {
  const pkg = C.rcMakePackage('finite-v1', shippingPolicy(), { facts: { service: 'standard', arrival: 'late', zone: 'local' } });
  const page = openPage(buildConsultHtml(pkg));
  assert.match(page.status(), /^Verified/);
  const buttons = page.all((n) => n.tag === 'button').map((b) => b.text());
  assert.deepEqual(buttons, ['Verify reference', 'Consult', 'Copy share link', 'Copy reference', 'Download package']);
  assert.equal(page.all((n) => n.tag === 'select').length, 3);
  assert.equal(page.byId.get('in-service').value, '0', 'the recorded answer is preselected');
});

test('finite page: Consult decides with the deciding clause, and consults with partial answers', () => {
  const pkg = C.rcMakePackage('finite-v1', shippingPolicy(), { facts: { service: 'standard', arrival: 'late', zone: 'local' } });
  const page = openPage(buildConsultHtml(pkg));
  page.byId.get('btn-consult').click();
  assert.match(page.status(), /^Decided: service_credit/);
  assert.match(page.byId.get('result').text(), /Exception\. Late shipments earn a service credit in both delivery zones\./);
  // clear arrival: both outcomes are possible, so the page asks for it
  page.byId.get('in-arrival').value = '';
  page.byId.get('btn-consult').click();
  assert.match(page.status(), /Answer arrival next/);
  // on_time standard in any zone: decided without asking for the zone
  page.byId.get('in-arrival').value = '0';
  page.byId.get('in-zone').value = '';
  page.byId.get('btn-consult').click();
  assert.match(page.status(), /^Decided: no_credit/);
});

test('finite page: share link and reference are made from the current answers and verify', () => {
  const pkg = C.rcMakePackage('finite-v1', shippingPolicy(), {});
  const copied = [];
  const page = openPage(buildConsultHtml(pkg, { route: 'expenses' }), { clipboard: { writeText: (t) => { copied.push(t); return Promise.resolve(); } } });
  page.byId.get('in-service').value = '1';
  page.byId.get('in-arrival').value = '1';
  page.byId.get('btn-link').click();
  assert.equal(copied.length, 1);
  assert.match(copied[0], /^https:\/\/loom\.example\/expenses#loom-case\/v1\//);
  assert.equal(page.link(), copied[0]);
  const parsed = C.rcParseShareLink(copied[0]);
  const opened = C.rcOpenPackage(parsed.package);
  assert.deepEqual(opened.facts, { service: 'priority', arrival: 'late' });
  page.byId.get('btn-code').click();
  assert.equal(copied[1], parsed.package.code);
  // without a clipboard the text is left in the box
  const bare = openPage(buildConsultHtml(pkg));
  bare.byId.get('btn-link').click();
  assert.match(bare.link(), /#loom-case\/v1\//);
  assert.match(bare.status(), /Copy it from the box/);
});

test('a page whose embedded reference was edited refuses and disables nothing silently', () => {
  const pkg = C.rcMakePackage('finite-v1', shippingPolicy(), { facts: { service: 'standard' } });
  const html = buildConsultHtml(pkg);
  const edited = clone(pkg);
  edited.policy[1].book.rules[1][1][0].then.decide = 'service_credit';
  const tampered = html.replace(safeJson({ package: pkg, route: 'consult' }), safeJson({ package: edited, route: 'consult' }));
  assert.notEqual(tampered, html);
  const page = openPage(tampered);
  assert.match(page.status(), /^Refused: tag-mismatch/);
  assert.equal(page.statusClass(), 'status bad');
  page.byId.get('btn-consult').click();
  assert.match(page.status(), /^Refused/);
  page.byId.get('btn-link').click();
  assert.match(page.status(), /^Refused/);
  // Verify re-runs the check and still refuses
  page.byId.get('btn-verify').click();
  assert.match(page.status(), /^Refused/);
  // a package that does not verify is never wrapped
  assert.throws(() => buildConsultHtml(edited), (e) => e.code === 'tag-mismatch');
  assert.throws(() => buildConsultHtml({ format: 'x' }), TypeError);
});

test('typed page: reference verified, answers shown, evaluation left to the CLI', () => {
  const pkg = C.rcMakePackage('typed-v1', expensePolicy(), { facts: expenseFacts(), goal: 'reimbursable' });
  const page = openPage(buildConsultHtml(pkg));
  assert.match(page.status(), /^Verified/);
  assert.match(page.byId.get('answers').text(), /"amount": 7000/);
  page.byId.get('btn-consult').click();
  assert.match(page.status(), /evaluated by the replay-compat CLI/);
  page.byId.get('btn-link').click();
  assert.deepEqual(C.rcOpenPackage(C.rcParseShareLink(page.link()).package).facts, expenseFacts());
});
