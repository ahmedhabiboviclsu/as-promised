// UI of the standalone offline HTML file. Plain ES5-style script text (no template literals inside), run next to
// the bundled engine (global `Calc`). It uses textContent only, so document text is never parsed as markup.
export const UI_CSS = [
  ':root{color-scheme:light;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#12262e;background:#f3f5f4}',
  '*{box-sizing:border-box}body{margin:0}main{max-width:62rem;margin:0 auto;padding:1rem}',
  'h1{font-size:1.45rem;margin:.2rem 0}h2{font-size:1.15rem;margin:1.2rem 0 .4rem}',
  '.panel{background:#fff;border:1px solid #c3cdd0;border-radius:8px;padding:1rem;margin:.9rem 0;overflow-x:auto}',
  '.ok{color:#14532d;font-weight:700}.bad{color:#9b1c0c;font-weight:700}.muted{color:#44545c}',
  'table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #d7dfe1;text-align:left;padding:.35rem .5rem;vertical-align:top}',
  'code{font:.9em ui-monospace,Consolas,monospace;overflow-wrap:anywhere}',
  'button,input{font:inherit;padding:.45rem .8rem;border-radius:6px;border:2px solid #0b6b63;background:#fff;color:#084d47;min-height:2.5rem}',
  'button{background:#0b6b63;color:#fff;cursor:pointer}:focus-visible{outline:3px solid #b45309;outline-offset:2px}',
  '.tag{display:inline-block;padding:0 .5rem;border-radius:99px;border:1px solid #44545c;font-size:.85rem}',
  '.v-reversed,.v-unevaluable{color:#9b1c0c;font-weight:700}.v-changed,.v-same-outcome-different-source{color:#7c4400;font-weight:700}.v-unchanged{color:#14532d}',
].join('\n');

export const UI_SOURCE = String.raw`(function () {
  var C = globalThis.Calc;
  var doc = JSON.parse(document.getElementById('typed-doc').textContent);
  var root = document.getElementById('app');
  function el(tag, text, cls) { var n = document.createElement(tag); if (text !== undefined && text !== null) n.textContent = String(text); if (cls) n.className = cls; return n; }
  function add(parent) { for (var i = 1; i < arguments.length; i++) if (arguments[i]) parent.appendChild(arguments[i]); return parent; }
  function table(head, rows) {
    var t = el('table'), tr = el('tr'); head.forEach(function (h) { add(tr, el('th', h)); }); add(t, add(el('thead'), tr));
    var tb = el('tbody'); rows.forEach(function (r) { var x = el('tr'); r.forEach(function (c) { var td = el('td'); if (c && c.nodeType) td.appendChild(c); else td.textContent = c === null || c === undefined ? '' : String(c); x.appendChild(td); }); tb.appendChild(x); });
    return add(t, tb);
  }
  function traceList(trace) {
    if (!trace) return el('span', 'not bound (value holds across completions)', 'muted');
    if (!trace.length) return el('span', 'no cited source', 'muted');
    var ul = el('ul'); trace.forEach(function (e) { add(ul, el('li', e.role + ': ' + e.id + ' \u2013 ' + e.source + (e.text ? ' \u2013 ' + e.text : ''))); }); return ul;
  }
  function checks(res) {
    var rows = Object.keys(res.checks).map(function (k) { var c = res.checks[k]; return [k, el('span', c.ok ? 'passed' : 'FAILED', c.ok ? 'ok' : 'bad'), c.ok ? '' : c.detail]; });
    return table(['Check', 'Result', 'Detail'], rows);
  }
  function status(msg) { var s = document.getElementById('status'); s.textContent = msg; }
  function pol(d) { return d.policy || d.policyRef || d.laterPolicy || d.laterPolicyRef; }

  function showCase(host) {
    var res = C.verifyCase(doc);
    add(host, el('h2', res.ok ? 'Verification passed' : 'Verification FAILED', res.ok ? 'ok' : 'bad'), checks(res));
    add(host, el('p', 'Hashes detect edits and corruption. They do not prove who sealed this case. Everything above was recomputed on this device from the embedded policy and facts.', 'muted'));
    var cov = doc.coverage;
    var p = el('p'); add(p, el('span', cov.mode, 'tag')); p.appendChild(document.createTextNode(' ' + (cov.mode === 'exhaustive' ? 'every output of the policy is bound.' : cov.mode === 'named' ? 'only the named outputs are bound: ' + cov.bound.join(', ') + '.' : 'not every requested output is settled. Open: ' + cov.open.join(', ') + '.')));
    add(host, el('h2', 'What this case binds'), p);
    add(host, el('h2', 'Facts'), table(['Fact', 'Value'], Object.keys(doc.facts).map(function (k) { return [k, typeof doc.facts[k] === 'object' ? JSON.stringify(doc.facts[k]) : doc.facts[k]]; })));
    var rows = Object.keys(doc.outputs).map(function (id) {
      var o = doc.outputs[id], ex = doc.expected && doc.expected[id];
      return [id, o.display || (o.outcomes ? 'open: ' + o.outcomes.map(function (x) { return x.display; }).join(' / ') : o.status), o.basis ? o.basis.kind + (o.basis.completions ? ' (' + o.basis.completions + ')' : '') : '', ex === undefined ? 'no promise recorded' : ex, traceList(o.trace)];
    });
    add(host, el('h2', 'Outputs'), table(['Output', 'Sealed value', 'Basis', 'Expected', 'Deciding sources'], rows));
    if (doc.approvedBy) add(host, el('p', 'Expected outcome approved by ' + doc.approvedBy + ' (as recorded in the file).'));
    return host;
  }
  function showReplay(host, r) {
    add(host, el('h3', 'Replay of ' + r.id + ': ', null));
    add(host, el('p', r.verdict, 'v-' + r.verdict));
    var rows = Object.keys(r.outputs).map(function (id) { var o = r.outputs[id]; return [id, el('span', o.verdict, 'v-' + o.verdict), o.expected === null ? '(none)' : o.expected, o.sealed, o.actual === null ? (o.reason || '') : o.actual, traceList(o.actualTrace)]; });
    add(host, table(['Output', 'Verdict', 'Expected', 'Sealed', 'Now', 'Sources now'], rows));
  }
  function showReview(host) {
    var res = C.replayReview(doc);
    add(host, el('h2', res.ok ? 'Review verified' : 'Review verification FAILED', res.ok ? 'ok' : 'bad'), checks(res));
    var s = doc.results.summary;
    add(host, el('h2', 'Result'), table(['Cases', 'Reversed', 'Unevaluable', 'Changed', 'Same outcome, different source', 'Unchanged'], [[s.cases, s.reversed, s.unevaluable, s.changed, s['same-outcome-different-source'], s.unchanged]]));
    add(host, el('p', 'A reversed promise is a finding. This file never edits an expected outcome.', 'muted'));
    if (res.result) { res.result.cases.forEach(function (c) { showReplay(host, c); }); }
    if (doc.approvals) add(host, el('p', 'Approvals recorded: ' + doc.approvals.map(function (a) { return a.by; }).join(', ')));
  }
  function render() {
    root.textContent = '';
    var h = el('h1', doc.title || doc.id || 'Typed workflow evidence'); h.tabIndex = -1;
    add(root, h, el('p', (doc.format === C.CASE_FORMAT ? 'Sealed case' : 'Sealed review') + ' - runs offline, no network.', 'muted'));
    var host = el('section', null, 'panel');
    try { if (doc.format === C.CASE_FORMAT) showCase(host); else showReview(host); } catch (e) { add(host, el('p', 'Could not verify: ' + (e && e.message), 'bad')); }
    add(root, host);
    var rp = el('section', null, 'panel'), out = el('div'), lab = el('label', 'Replay against another policy (loom-typed-1 JSON file): ');
    var inp = el('input'); inp.type = 'file'; inp.accept = '.json,application/json'; lab.appendChild(inp);
    inp.addEventListener('change', function () {
      var f = inp.files && inp.files[0]; if (!f) return;
      if (f.size > 1000000) { out.textContent = 'That file is larger than 1 MB.'; return; }
      var fr = new FileReader();
      fr.onload = function () {
        out.textContent = '';
        try {
          var later = JSON.parse(fr.result);
          if (doc.format === C.CASE_FORMAT) showReplay(out, C.replayCase(doc, later));
          else { var rv = C.reviewTyped(doc.cases, later); add(out, el('p', 'Reversed: ' + rv.summary.reversed + ', unevaluable: ' + rv.summary.unevaluable + ', changed: ' + rv.summary.changed + ', same outcome with different source: ' + rv.summary['same-outcome-different-source'] + ', unchanged: ' + rv.summary.unchanged)); rv.cases.forEach(function (c) { showReplay(out, c); }); }
          status('Replay finished');
        } catch (e) { out.textContent = 'Replay failed: ' + (e && e.message); }
      };
      fr.readAsText(f);
    });
    add(rp, el('h2', 'Replay'), lab, out);
    var again = el('button', 'Verify again'); again.type = 'button'; again.addEventListener('click', function () { render(); status('Verified again'); });
    add(root, rp, again);
    h.focus();
  }
  render();
})();`;
