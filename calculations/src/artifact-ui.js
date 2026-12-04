// Source of the small UI embedded in offline artifacts. Plain DOM, no dependencies, no network.
// Avoid backticks and dollar-brace here: this file is a template literal.
export const UI_CSS = `
body{font:16px/1.45 system-ui,sans-serif;margin:0;color:#1b1b1b;background:#fafafa}
main{max-width:52rem;margin:0 auto;padding:1rem}
section{background:#fff;border:1px solid #ccc;border-radius:6px;padding:.8rem 1rem;margin:1rem 0}
h1{font-size:1.4rem}h2{font-size:1.1rem;margin-top:0}
label{display:block;font-weight:600;margin:.5rem 0 .2rem}
input,select,textarea,button{font:inherit;padding:.4rem .5rem;max-width:100%;box-sizing:border-box}
textarea{width:100%;min-height:6rem;font-family:ui-monospace,monospace;font-size:.85rem}
button{cursor:pointer;margin:.3rem .3rem .3rem 0}
:focus-visible{outline:3px solid #0b57d0;outline-offset:2px}
.err{color:#b00020;font-weight:600}.ok{color:#116611}.muted{color:#555;font-size:.9rem}
code,pre{background:#f0f0f0;padding:.1rem .3rem;overflow-x:auto}
@media(max-width:36rem){main{padding:.5rem}}
`;

export const UI_SOURCE = `
(function () {
  var policy = JSON.parse(document.getElementById('calc-policy').textContent);
  var saved = JSON.parse(document.getElementById('calc-state').textContent);
  var p = Calc.prepare(policy), fp = Calc.policyFingerprint(policy);
  var known = saved.known || {}, history = saved.history || [], message = null, receiptText = '', linkText = '', verifyOut = null, current = null;
  var app = document.getElementById('app');
  function h(tag, attrs) {
    var e = document.createElement(tag), kids = Array.prototype.slice.call(arguments, 2);
    Object.keys(attrs || {}).forEach(function (k) { if (k === 'text') e.textContent = attrs[k]; else if (k === 'onclick') e.onclick = attrs[k]; else e.setAttribute(k, attrs[k]); });
    kids.forEach(function (c) { e.append(c); });
    return e;
  }
  function raw(decl, text) {
    if (decl.type === 'bool') return text === 'true';
    if (decl.type === 'list') return JSON.parse(text);
    return text;
  }
  function show(v) { return typeof v === 'string' ? v : JSON.stringify(v); }
  function input(decl, id, value) {
    var el;
    if (decl.type === 'bool' || decl.type === 'enum') {
      el = h('select', { id: id }, h('option', { value: '', text: '(unknown)' }));
      (decl.type === 'bool' ? [true, false] : decl.values).forEach(function (c) { el.append(h('option', { value: String(c), text: String(c) })); });
      el.value = value === undefined ? '' : String(value);
    } else if (decl.type === 'list') {
      el = h('textarea', { id: id }); el.value = value === undefined ? '' : JSON.stringify(value);
    } else { el = h('input', { id: id, type: 'text' }); el.value = value === undefined ? '' : show(value); }
    return el;
  }
  function fail(e) { message = e && e.message ? (e.code ? e.code + ': ' : '') + e.message : String(e); render(); }
  function download(name, type, text) {
    var a = h('a', { href: URL.createObjectURL(new Blob([text], { type: type })), download: name });
    document.body.append(a); a.click(); a.remove();
  }
  function stateObj() { return { schema: 'calc-state/1', policyFingerprint: fp, known: known, history: history }; }
  function selfHtml() {
    var doc = document.documentElement.cloneNode(true);
    doc.querySelector('#app').textContent = '';
    doc.querySelector('#calc-state').textContent = JSON.stringify(stateObj()).replace(/</g, '\\\\u003c');
    return '<!doctype html>\\n' + doc.outerHTML;
  }
  function list(items, fmt) { var ul = h('ul'); items.forEach(function (i) { ul.append(h('li', { text: fmt(i) })); }); return ul; }
  function render() {
    app.textContent = '';
    app.append(h('h1', { text: policy.name || 'Calculator' }),
      h('p', { class: 'muted', text: 'Works offline. Policy fingerprint ' + fp.slice(0, 16) + ' (a corruption check, not proof of who wrote it).' }));
    if (message) app.append(h('p', { class: 'err', role: 'alert', text: message }));
    try { current = Calc.consult(p, known); } catch (e) { current = null; app.append(h('p', { class: 'err', role: 'alert', text: String(e.message) })); }
    var s1 = h('section', { 'aria-labelledby': 'h-consult' }, h('h2', { id: 'h-consult', text: 'Consultation' }));
    if (current && current.status === 'question') {
      var q = current.question, decl = p.describeFacts().filter(function (f) { return f.name === q.fact; })[0];
      s1.append(h('label', { for: 'q-input', text: q.prompt }), input(decl, 'q-input', undefined),
        h('p', { class: 'muted', text: 'Why we ask: ' + q.reason + (q.source ? ' (Source: ' + q.source + ')' : '') }),
        h('button', { type: 'button', text: 'Answer', onclick: function () {
          try { var v = document.getElementById('q-input').value; if (v === '') throw new Error('Enter a value first.'); var r = Calc.answer(p, known, q.fact, raw(decl, v)); known = r.known; history.push({ fact: q.fact, value: known[q.fact] }); message = null; render(); } catch (e) { fail(e); }
        } }));
    } else if (current && current.status === 'answered') {
      s1.append(h('p', { class: 'ok', text: 'Result: ' + current.outcome }), h('p', { text: 'This ' + current.basis + '.' }));
      var rep = current.report;
      s1.append(h('h3', { text: 'Deciding terms' }), list(rep.deciding, function (e) { return e.id + ' - ' + e.source + (e.text ? ': ' + e.text : ''); }));
      if (rep.executed.length) s1.append(h('h3', { text: 'Evaluated, not deciding' }), list(rep.executed, function (e) { return e.id + ' - ' + e.source; }));
      if (rep.references.length) s1.append(h('h3', { text: 'Reference only (skipped branches)' }), list(rep.references, function (e) { return e.id + ' - ' + e.source; }));
      s1.append(h('h3', { text: 'Exact arithmetic' }), list(rep.arithmetic, function (a) { return a.step; }));
    } else if (current) s1.append(h('p', { text: 'Status: ' + current.status }));
    app.append(s1);

    var s2 = h('section', { 'aria-labelledby': 'h-facts' }, h('h2', { id: 'h-facts', text: 'Facts (edit any time)' }));
    p.describeFacts().forEach(function (d) {
      s2.append(h('label', { for: 'f-' + d.name, text: d.name + ' (' + d.type + (d.unit ? ', ' + d.unit : '') + (d.cur ? ', ' + d.cur : '') + ')' }), input(d, 'f-' + d.name, known[d.name]));
    });
    s2.append(h('button', { type: 'button', text: 'Apply facts', onclick: function () {
      try {
        var k = {};
        p.describeFacts().forEach(function (d) { var v = document.getElementById('f-' + d.name).value; if (v !== '') k[d.name] = raw(d, v); });
        p.checkFacts(k); known = k; message = null; render();
      } catch (e) { fail(e); }
    } }));
    app.append(s2);

    var s3 = h('section', { 'aria-labelledby': 'h-share' }, h('h2', { id: 'h-share', text: 'Receipt, link and progress' }));
    var canAnswer = current && current.status === 'answered';
    s3.append(h('button', { type: 'button', text: 'Make receipt', onclick: function () {
      try { if (!canAnswer) throw new Error('Finish the consultation first.'); receiptText = JSON.stringify(Calc.makeReceipt(policy, known), null, 2); message = null; render(); } catch (e) { fail(e); }
    } }), h('button', { type: 'button', text: 'Make case link', onclick: function () {
      try { linkText = Calc.caseLink(policy, known); message = null; render(); } catch (e) { fail(e); }
    } }));
    var rt = h('textarea', { id: 'receipt', 'aria-label': 'Receipt JSON' }); rt.value = receiptText; s3.append(rt);
    s3.append(h('button', { type: 'button', text: 'Verify receipt above', onclick: function () {
      try { verifyOut = Calc.verifyReceipt(JSON.parse(document.getElementById('receipt').value), policy); receiptText = document.getElementById('receipt').value; message = null; render(); } catch (e) { fail(e); }
    } }));
    if (verifyOut) {
      s3.append(h('p', { class: verifyOut.ok ? 'ok' : 'err', role: 'status', text: verifyOut.ok ? 'Receipt is consistent with this policy.' : 'Receipt failed verification.' }),
        list(Object.keys(verifyOut.checks), function (k) { var c = verifyOut.checks[k]; return k + ': ' + (c.ok ? 'ok' : 'FAILED ' + (c.detail || '')); }),
        h('p', { class: 'muted', text: verifyOut.note || '' }));
    }
    var lt = h('input', { id: 'link', type: 'text', 'aria-label': 'Case link' }); lt.value = linkText; s3.append(h('label', { for: 'link', text: 'Case link' }), lt,
      h('button', { type: 'button', text: 'Open link', onclick: function () {
        try { var r = Calc.openCaseLink(document.getElementById('link').value, policy); known = r.facts; linkText = document.getElementById('link').value; message = null; render(); } catch (e) { fail(e); }
      } }));
    s3.append(h('div', null, h('button', { type: 'button', text: 'Download progress as HTML', onclick: function () { download('calculator-progress.html', 'text/html', selfHtml()); } }),
      h('button', { type: 'button', text: 'Download state JSON', onclick: function () { download('calculator-state.json', 'application/json', JSON.stringify(stateObj(), null, 2)); } })));
    app.append(s3);
  }
  render();
})();
`;
