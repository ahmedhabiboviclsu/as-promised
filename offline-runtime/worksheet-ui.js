// The worksheet page script: the calculator UI that runs after the trusted runtime (offline-runtime/worksheet-ui.js).
// Build time minifies it into typed/generated/worksheet-ui.js (offline-runtime/build.mjs). Edit this file, then run that build.
(function () {
  'use strict';
  var data = JSON.parse(document.getElementById('loom-data').textContent);
  var G = window.LoomPublicTyped;
  var api = null, S = null;
  var $ = function (id) { return document.getElementById(id); };
  function add(n, kid) {
    if (kid == null) return;
    if (Array.isArray(kid)) { kid.forEach(function (k) { add(n, k); }); return; }
    n.appendChild(typeof kid === 'string' ? document.createTextNode(kid) : kid);
  }
  function el(tag, attrs) {
    var n = document.createElement(tag), i;
    if (attrs) for (var k in attrs) { if (k === 'text') n.textContent = attrs[k]; else if (attrs[k] !== false && attrs[k] != null) n.setAttribute(k, attrs[k] === true ? '' : String(attrs[k])); }
    for (i = 2; i < arguments.length; i++) add(n, arguments[i]);
    return n;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); return n; }
  function say(node, kind, msg) { clear(node); if (msg) node.appendChild(el('p', { class: kind, role: kind === 'alert' ? 'alert' : 'status', text: msg })); }

  function fatal(e) {
    var m = String(e && e.message || e);
    $('app-status').textContent = 'This file could not start: ' + m;
    $('app-status').className = 'alert';
    $('app-status').setAttribute('role', 'alert');
    document.body.setAttribute('data-error', m);
  }

  function money(v, ty) { return ty && ty.type === 'money' ? api.displayMoney(v, ty.currency) : String(v); }
  function signed(d, ty) { return (d > 0 ? '+' : d < 0 ? '-' : '') + (ty && ty.type === 'money' ? api.displayMoney(Math.abs(d), ty.currency) : String(Math.abs(d))); }
  function windowText(row) { return row ? (row.from ? 'from ' + row.from : 'from the start') + (row.through ? ' through ' + row.through : ' with no end date') : ''; }
  function run(compiled, facts) {
    try { return { ok: true, r: compiled.evaluate(facts) }; } catch (e) { return { ok: false, code: e && e.code || 'ERROR', message: String(e && e.message || e) }; }
  }
  function explain(x) {
    if (x.code === 'NO_TABLE_ROW') return 'No rate applies: ' + x.message.replace(/^table \S+ /, '');
    return x.message;
  }
  function citation(x, out) {
    if (!x.ok) return '';
    var id = x.r.deciding[out], i, t, rows = [];
    for (i = 0; i < x.r.trace.length; i++) {
      t = x.r.trace[i];
      if (t.id !== id) continue;
      (t.resources || []).forEach(function (res) { if (res.row) rows.push(res.row.source + ' (' + windowText(res.row) + ')'); });
      if (!rows.length && t.source) rows.push(t.source);
    }
    return rows.join('; ');
  }

  // ---- form built from the policy's inputs ----------------------------------------------------------------
  var controls = {};
  function buildForm() {
    var box = clear($('fields'));
    controls = {};
    var types = S.cb.inputTypes, labels = S.ws.before.fieldLabels || {};
    Object.keys(types).forEach(function (name) {
      var ty = types[name], id = 'f-' + name, ctl, hint = '', field = el('div', { class: 'field' });
      if (ty.type === 'enum' || (ty.values && ty.values.length)) {
        var dl = el('datalist', { id: id + '-list' });
        (ty.values || []).forEach(function (v) { dl.appendChild(el('option', { value: String(v) })); });
        ctl = el('input', { id: id, type: 'text', list: id + '-list', autocomplete: 'off', spellcheck: 'false' });
        field.appendChild(dl);
        hint = 'Known: ' + (ty.values || []).slice(0, 12).join(', ') + ((ty.values || []).length > 12 ? ', ...' : '');
      } else if (ty.type === 'date') {
        ctl = el('input', { id: id, type: 'text', placeholder: 'YYYY-MM-DD', inputmode: 'numeric', autocomplete: 'off', spellcheck: 'false' });
        hint = 'A date as YYYY-MM-DD';
      } else if (ty.type === 'boolean') {
        ctl = el('select', { id: id }, el('option', { value: 'true', text: 'yes' }), el('option', { value: 'false', text: 'no' }));
      } else if (ty.type === 'integer' || ty.type === 'money' || ty.type === 'quantity') {
        ctl = el('input', { id: id, type: 'text', inputmode: 'numeric', autocomplete: 'off' });
        hint = ty.type === 'money' ? 'A whole number of minor units (cents)' : 'A whole number';
      } else {
        ctl = el('input', { id: id, type: 'text', disabled: true });
        hint = 'This input type (' + ty.type + ') is not supported in this page';
      }
      ctl.setAttribute('data-testid', 'field-' + name);
      ctl.setAttribute('aria-describedby', id + '-help');
      controls[name] = { el: ctl, type: ty };
      var v = S.ws.facts[name];
      if (v !== undefined) ctl.value = String(v);
      field.appendChild(el('label', { for: id, text: labels[name] && labels[name] !== name ? labels[name] + ' (' + name + ')' : name }));
      field.appendChild(ctl);
      field.appendChild(el('span', { id: id + '-help', class: 'help', text: hint }));
      box.appendChild(field);
    });
  }
  function readFacts() {
    var facts = {}, problems = [];
    Object.keys(controls).forEach(function (name) {
      var c = controls[name], raw = c.el.value.trim(), ty = c.type;
      if (raw === '') { problems.push('Enter a value for ' + name + '.'); return; }
      if (ty.type === 'boolean') facts[name] = raw === 'true';
      else if (ty.type === 'integer' || ty.type === 'money' || ty.type === 'quantity') {
        if (!/^-?\d+$/.test(raw)) { problems.push(name + ' must be a whole number.'); return; }
        facts[name] = Number(raw);
      } else facts[name] = ty.type === 'enum' ? raw.normalize('NFC') : raw;
    });
    return { facts: facts, problems: problems };
  }

  // ---- calculate --------------------------------------------------------------------------------------------
  function calculate() {
    var box = clear($('result')), got = readFacts();
    if (got.problems.length) { box.appendChild(el('p', { class: 'alert', role: 'alert', 'data-testid': 'calc-error', text: got.problems.join(' ') })); return; }
    var b = run(S.cb, got.facts), a = run(S.ca, got.facts);
    var outs = Object.keys(S.ca.outputTypes);
    var bad = [b, a].filter(function (x) { return !x.ok; });
    if (bad.length === 2 && bad[0].message === bad[1].message) {
      box.appendChild(el('p', { class: 'alert', role: 'alert', 'data-testid': 'calc-error', text: explain(bad[0]) }));
      return;
    }
    var rows = outs.map(function (out) {
      var ty = S.ca.outputTypes[out], bv = b.ok ? b.r.outputs[out] : null, av = a.ok ? a.r.outputs[out] : null;
      var change = '';
      if (b.ok && a.ok) change = bv === av ? 'no change' : (typeof bv === 'number' && typeof av === 'number' ? signed(av - bv, ty) : 'changed');
      return el('tr', { 'data-output': out },
        el('th', { scope: 'row', text: (S.ws.after.fieldLabels && S.ws.after.fieldLabels[out]) || out }),
        el('td', { class: 'num', 'data-testid': 'current-' + out }, b.ok ? el('span', { class: 'big', text: money(bv, ty) }) : el('span', { class: 'bad', text: explain(b) }), el('div', { class: 'cite', 'data-testid': 'current-source-' + out, text: citation(b, out) })),
        el('td', { class: 'num', 'data-testid': 'proposed-' + out }, a.ok ? el('span', { class: 'big', text: money(av, ty) }) : el('span', { class: 'bad', text: explain(a) }), el('div', { class: 'cite', 'data-testid': 'proposed-source-' + out, text: citation(a, out) })),
        el('td', { class: 'num', 'data-testid': 'change-' + out, text: change }));
    });
    box.appendChild(el('div', { class: 'table-wrap' }, el('table', null,
      el('thead', null, el('tr', null, el('th', { text: 'Output' }), el('th', { text: 'Current policy' }), el('th', { text: 'Proposed policy' }), el('th', { text: 'Change' }))),
      el('tbody', null, rows))));
  }

  // ---- review of the named cases -----------------------------------------------------------------------------
  function factsText(f) { return Object.keys(f).map(function (k) { return k + '=' + f[k]; }).join(', '); }
  function renderReview() {
    var box = clear($('review')), rep;
    try { rep = api.reviewPublicTyped(S.ws.before, S.ws.after, S.ws.profile); } catch (e) { box.appendChild(el('p', { class: 'alert', role: 'alert', text: 'The review cannot run: ' + e.message })); return; }
    box.appendChild(el('p', { class: rep.passed ? 'notice' : 'alert', role: 'status', 'data-testid': 'review-verdict', text: (rep.passed ? 'Passed. ' : 'Failed. ') + rep.total + ' cases checked: ' + rep.changed + ' changed, ' + (rep.unchanged + rep.explanationOnly) + ' unchanged' + (rep.failures.length ? ', ' + rep.failures.length + ' problem' + (rep.failures.length === 1 ? '' : 's') : '') + '.' + (rep.explanationOnly ? ' Of the unchanged, ' + rep.explanationOnly + (rep.explanationOnly === 1 ? ' is' : ' are') + ' evidence only: the same amount with a different explanation.' : '') }));
    if (rep.failures.length) box.appendChild(el('ul', { 'data-testid': 'review-failures' }, rep.failures.slice(0, 50).map(function (f) { return el('li', { text: f.message }); })));
    var rows = (S.ws.profile.cases || []).map(function (c) {
      var b = run(S.cb, c.facts), a = run(S.ca, c.facts), out = Object.keys(c.expected || {})[0] || Object.keys(S.ca.outputTypes)[0], ty = S.ca.outputTypes[out];
      var want = c.expected ? c.expected[out] : undefined, status, cls = 'ok';
      if (!a.ok) { status = 'cannot be evaluated: ' + explain(a); cls = 'bad'; }
      else if (want !== undefined && a.r.outputs[out] !== want) { status = 'does not give the expected amount'; cls = 'bad'; }
      else if (b.ok && b.r.outputs[out] === a.r.outputs[out]) status = 'unchanged, as expected';
      else status = b.ok ? 'changes, as expected' : 'new rate';
      return el('tr', { 'data-testid': 'case-row' },
        el('th', { scope: 'row', text: c.id }), el('td', { text: factsText(c.facts) }),
        el('td', { class: 'num', text: want === undefined ? '' : money(want, ty) }),
        el('td', { class: 'num', text: b.ok ? money(b.r.outputs[out], ty) : 'none' }),
        el('td', { class: 'num', text: a.ok ? money(a.r.outputs[out], ty) : 'none' }),
        el('td', { class: cls, text: status }));
    });
    box.appendChild(el('div', { class: 'table-wrap' }, el('table', { 'data-testid': 'case-table' },
      el('thead', null, el('tr', null, ['Case', 'Facts', 'Expected', 'Current', 'Proposed', 'Result'].map(function (h) { return el('th', { text: h }); }))),
      el('tbody', null, rows))));
  }

  // ---- receipt ---------------------------------------------------------------------------------------------
  function renderReceipt(how) {
    var box = $('receipt');
    try {
      var c = api.checkWorkspaceReceipt(S.receipt, S.ws);
      if (c.ok && c.matchesWorkspace) {
        box.className = 'notice';
        box.textContent = 'Receipt verified' + (how ? ' (' + how + ')' : '') + ': replaying the review in this page gives the recorded report. Fingerprint ' + S.receipt.fingerprint.slice(0, 16) + '.';
      } else {
        box.className = 'alert';
        box.textContent = 'Receipt does NOT match: ' + (c.matchesWorkspace === false ? 'it is about different policies. ' : '') + c.mismatches.map(function (m) { return m.field + ': ' + m.message; }).join('; ');
      }
    } catch (e) { box.className = 'alert'; box.textContent = 'The receipt cannot be checked: ' + e.message; }
    box.setAttribute('data-testid', 'receipt-status');
    box.setAttribute('role', 'status');
  }

  // ---- loading ----------------------------------------------------------------------------------------------
  function load(ws, receipt, csv, how) {
    S = { ws: ws, cb: api.compilePublicTyped(ws.before), ca: api.compilePublicTyped(ws.after), receipt: receipt, csv: csv || '' };
    $('title').textContent = ws.title;
    document.title = ws.title;
    $('paste').value = S.csv;
    buildForm();
    renderReview();
    renderReceipt(how);
    calculate();
  }
  function showLoadError(e) {
    var box = clear($('load-status'));
    var issues = e && e.detail && e.detail.issues;
    box.appendChild(el('p', { class: 'alert', role: 'alert', 'data-testid': 'load-error', text: (e && e.code ? e.code + ': ' : '') + String(e && e.message || e) }));
    if (issues && issues.length) {
      box.appendChild(el('ul', { 'data-testid': 'load-issues' }, issues.slice(0, 60).map(function (i) {
        return el('li', { text: (i.severity === 'warning' ? 'warning ' : '') + i.code + (i.line ? ' (line ' + i.line + ')' : '') + ': ' + i.message });
      })));
    }
  }
  function applyText(text, name) {
    var r, receipt;
    try { r = api.authorInput(text); receipt = api.sealWorkspace(r.workspace); } catch (e) { showLoadError(e); return; }
    load(r.workspace, receipt, r.kind === 'csv' ? text : '', 'sealed in this page');
    var warn = r.analysis ? r.analysis.warnings.length : 0;
    say($('load-status'), 'notice', 'Loaded ' + name + ' (' + (r.kind === 'csv' ? 'rates CSV' : 'workspace') + '): ' + r.report.total + ' named cases' + (warn ? ', ' + warn + ' warning' + (warn === 1 ? '' : 's') : '') + '.');
    $('load-status').setAttribute('data-testid', 'load-status');
  }
  function download(name, text) {
    var url = URL.createObjectURL(new Blob([text], { type: 'application/json' })), a = el('a', { href: url, download: name });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function wire() {
    $('calc-form').addEventListener('submit', function (e) { e.preventDefault(); calculate(); });
    $('file').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      if (!f) return;
      if (f.size > api.LIMITS.maxCsvBytes) { showLoadError({ code: 'TOO_LARGE', message: f.name + ' is ' + f.size + ' bytes; the limit is ' + api.LIMITS.maxCsvBytes }); return; }
      f.text().then(function (t) { applyText(t, f.name); }, function (err) { showLoadError(err); });
    });
    $('apply').addEventListener('click', function () { applyText($('paste').value, 'the pasted text'); });
    $('sample').addEventListener('click', function () { $('paste').value = api.ratesTemplate(); say($('load-status'), 'notice', 'The conservation sample is in the box. Press "Use the text" to load it.'); });
    $('dl-workspace').addEventListener('click', function () { download('workspace.json', JSON.stringify(S.ws, null, 2) + String.fromCharCode(10)); });
    $('dl-receipt').addEventListener('click', function () { download('review.receipt.json', JSON.stringify(S.receipt, null, 2) + String.fromCharCode(10)); });
  }

  wire();
  G.ready.then(function (a) {
    api = a;
    load(data.workspace, data.receipt, data.ratesCsv || '', 'recorded in this file');
    $('app-status').textContent = '';
    $('app-status').className = 'meta';
    document.body.setAttribute('data-ready', 'true');
  }, fatal);
})();
