// Frozen copy of the original validateBook (before the allocation-free rewrite in src/book.mjs). Test oracle only:
// test/validate-differential.test.mjs requires the production validator to return exactly what this returns.
import { derivedDomains, effectOf } from '../src/book.mjs';
import { isObj, has } from '../src/json.mjs';

const isDomainValue = (v) => typeof v === 'string' || typeof v === 'boolean';

/**
 * Structural validation. Returns diagnostics [{severity, code, message, rule?, path?}].
 * Only `error` diagnostics make a book unusable.
 */
export function validateBookReference(book) {
  const diags = [];
  const err = (code, message, extra = {}) => diags.push({ severity: 'error', code, message, ...extra });
  const warn = (code, message, extra = {}) => diags.push({ severity: 'warning', code, message, ...extra });
  if (!isObj(book)) { err('not-a-book', 'A book must be an object.'); return diags; }
  if (typeof book.name !== 'string' || book.name.trim() === '') err('bad-name', '`name` must be a non-empty string.', { path: 'name' });
  if (!isObj(book.inputs)) { err('bad-inputs', '`inputs` must be an object of value lists.', { path: 'inputs' }); return diags; }
  const checkDomain = (kind, name, vals) => {
    if (!Array.isArray(vals) || vals.length === 0 || !vals.every(isDomainValue)) {
      err('bad-domain', `${kind} "${name}" needs a non-empty array of strings or booleans.`, { path: `${kind}s.${name}`, field: name });
      return;
    }
    if (new Set(vals).size !== vals.length) err('duplicate-value', `${kind} "${name}" lists a value twice.`, { path: `${kind}s.${name}`, field: name });
  };
  for (const [n, v] of Object.entries(book.inputs)) checkDomain('input', n, v);
  if (book.derived !== undefined && !Array.isArray(book.derived) && !isObj(book.derived)) err('bad-derived', '`derived` must be an object or an array of names.', { path: 'derived' });
  const derived = derivedDomains(book);
  for (const [n, vals] of derived) {
    if (has(book.inputs, n)) err('name-clash', `"${n}" is both an input and a derived fact.`, { field: n });
    if (vals !== null) checkDomain('derived', n, vals); // a derived fact without a declared domain is allowed
  }
  if (book.fieldLabels !== undefined) {
    if (!isObj(book.fieldLabels)) err('bad-labels', '`fieldLabels` must be an object of strings.', { path: 'fieldLabels' });
    else for (const [k, v] of Object.entries(book.fieldLabels)) {
      if (typeof v !== 'string' || v.trim() === '') err('bad-labels', `fieldLabels.${k} must be a non-empty string.`, { path: `fieldLabels.${k}` });
      else if (!has(book.inputs, k) && !derived.has(k)) err('bad-labels', `fieldLabels names unknown field "${k}".`, { path: `fieldLabels.${k}`, field: k });
    }
  }
  if (!Array.isArray(book.rules)) { err('bad-rules', '`rules` must be an array.', { path: 'rules' }); return diags; }
  const domainOf = (n) => (has(book.inputs, n) ? book.inputs[n] : derived.get(n) ?? null);
  const known = (n) => has(book.inputs, n) || derived.has(n);
  const ids = new Set();
  for (const r of book.rules) if (isObj(r) && typeof r.id === 'string') ids.add(r.id);
  const seen = new Set();
  const edges = new Map();
  const setDeps = new Map([...derived.keys()].map((d) => [d, new Set()]));
  book.rules.forEach((r, i) => {
    const path = `rules[${i}]`;
    if (!isObj(r)) return err('bad-rule', `Rule #${i + 1} must be an object.`, { path });
    if (typeof r.id !== 'string' || r.id === '') return err('missing-id', `Rule #${i + 1} needs a string id.`, { path });
    if (/\s/.test(r.id)) err('bad-id', `Rule id "${r.id}" must not contain whitespace (source labels end at the first space).`, { rule: r.id, path });
    if (seen.has(r.id)) err('duplicate-rule', `Rule id "${r.id}" is used more than once.`, { rule: r.id, path });
    seen.add(r.id);
    const ctx = { rule: r.id, path };
    if (r.status !== 'approved' && r.status !== 'draft') err('bad-status', `Rule "${r.id}" status must be "approved" or "draft".`, ctx);
    if (typeof r.source !== 'string' || (r.status === 'approved' && r.source.trim() === '')) err('missing-source', `Rule "${r.id}" needs a source sentence.`, ctx);
    const when = r.when === undefined ? {} : r.when;
    if (!isObj(when)) err('bad-when', `Rule "${r.id}" has a \`when\` that is not an object.`, ctx);
    else for (const [k, v] of Object.entries(when)) {
      if (!known(k)) err('unknown-field', `Rule "${r.id}" tests unknown field "${k}".`, { ...ctx, field: k });
      else if (!isDomainValue(v)) err('bad-condition', `Rule "${r.id}" condition "${k}" must be a string or boolean.`, { ...ctx, field: k });
      else { const dom = domainOf(k); if (dom && !dom.includes(v)) err('value-out-of-domain', `Rule "${r.id}" tests ${k} = ${JSON.stringify(v)}, outside ${JSON.stringify(dom)}.`, { ...ctx, field: k, value: v }); }
    }
    const eff = effectOf(r);
    if (!eff) err('bad-effect', `Rule "${r.id}" \`then\` needs exactly one of decide or set.`, ctx);
    else if ('decide' in eff) {
      if (typeof eff.decide !== 'string' || eff.decide === '') err('bad-effect', `Rule "${r.id}" decide must be a non-empty string.`, ctx);
    } else if (!isObj(eff.set) || Object.keys(eff.set).length === 0) err('bad-effect', `Rule "${r.id}" set must be a non-empty object.`, ctx);
    else for (const [k, v] of Object.entries(eff.set)) {
      if (has(book.inputs, k)) err('set-input-field', `Rule "${r.id}" sets input "${k}". Only derived facts can be set.`, { ...ctx, field: k });
      else if (!isDomainValue(v)) err('bad-effect', `Rule "${r.id}" sets "${k}" to a value that is not a string or boolean.`, { ...ctx, field: k });
      else { const dom = derived.get(k); if (dom && !dom.includes(v)) err('value-out-of-domain', `Rule "${r.id}" sets ${k} = ${JSON.stringify(v)}, outside ${JSON.stringify(dom)}.`, { ...ctx, field: k, value: v }); }
      if (derived.has(k) && isObj(when)) for (const w of Object.keys(when)) if (derived.has(w)) setDeps.get(k)?.add(w);
    }
    const ov = r.overrides === undefined ? [] : r.overrides;
    if (!Array.isArray(ov) || ov.some((o) => typeof o !== 'string')) err('bad-overrides', `Rule "${r.id}" overrides must be an array of rule ids.`, ctx);
    else {
      for (const t of ov) {
        if (t === r.id) err('self-override', `Rule "${r.id}" overrides itself.`, ctx);
        else if (!ids.has(t)) err('unknown-override', `Rule "${r.id}" overrides unknown rule "${t}".`, { ...ctx, value: t });
      }
      edges.set(r.id, ov.filter((t) => ids.has(t) && t !== r.id));
    }
  });
  const cycle = (graph, label, code) => {
    const state = new Map();
    const visit = (n, trail) => {
      if (state.get(n) === 2) return;
      if (state.get(n) === 1) { err(code, `${label} cycle: ${[...trail.slice(trail.indexOf(n)), n].join(' -> ')}.`); return; }
      state.set(n, 1);
      for (const t of graph.get(n) ?? []) visit(t, [...trail, n]);
      state.set(n, 2);
    };
    for (const n of graph.keys()) visit(n, []);
  };
  cycle(edges, 'Priority', 'override-cycle');
  cycle(setDeps, 'Derived fact', 'derived-cycle');

  if (book.precedents !== undefined && !Array.isArray(book.precedents)) err('bad-precedents', '`precedents` must be an array.', { path: 'precedents' });
  else {
    const pids = new Set();
    (book.precedents ?? []).forEach((p, i) => {
      const path = `precedents[${i}]`;
      if (!isObj(p) || typeof p.id !== 'string' || p.id === '' || !isObj(p.facts) || !has(p, 'expected') || typeof p.expected !== 'string') {
        return err('bad-precedent', `Precedent #${i + 1} needs a string id, a facts object and a string expected outcome.`, { path });
      }
      if (pids.has(p.id)) err('duplicate-precedent', `Precedent id "${p.id}" is used more than once.`, { path });
      pids.add(p.id);
    });
  }
  const decided = new Set(book.rules.filter((r) => isObj(r) && isObj(r.then) && typeof r.then.decide === 'string').map((r) => r.then.decide));
  for (const p of Array.isArray(book.precedents) ? book.precedents : []) {
    if (isObj(p) && typeof p.expected === 'string' && decided.size && !decided.has(p.expected)) {
      warn('unproduced-expectation', `Precedent "${p.id}" expects "${p.expected}", which no rule decides.`, { path: 'precedents' });
    }
  }
  return diags;
}
