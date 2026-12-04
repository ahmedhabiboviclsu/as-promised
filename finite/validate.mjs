// Structural validation of a finite table. Every diagnostic names the row,
// the field or value involved, a path into the document and the row's source text.

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isScalar = (v) => ['string', 'number', 'boolean'].includes(typeof v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

export const overrideTarget = (o) => (typeof o === 'string' ? o : o && o.target);

/** @returns {Array<{severity:'error'|'warning'|'info',code:string,message:string,path?:string,row?:string,field?:string,value?:any,source?:string}>} */
export function validateTable(table) {
  const diags = [];
  const add = (severity, code, message, extra = {}) => diags.push({ severity, code, message, ...extra });
  if (!isObj(table)) {
    add('error', 'not-table', 'A table must be an object.');
    return diags;
  }
  const fields = isObj(table.fields) ? table.fields : {};
  const derived = isObj(table.derived) ? table.derived : {};
  if (!isObj(table.fields)) add('error', 'bad-fields', '`fields` must be an object.', { path: 'fields' });
  if (table.derived !== undefined && !isObj(table.derived)) add('error', 'bad-derived', '`derived` must be an object.', { path: 'derived' });
  if (!Array.isArray(table.rows)) add('error', 'bad-rows', '`rows` must be an array.', { path: 'rows' });
  if (!Array.isArray(table.outcomes)) add('error', 'bad-outcomes', '`outcomes` must be an array.', { path: 'outcomes' });
  if (diags.some((d) => d.severity === 'error')) return diags;

  const checkDomain = (kind, name, spec) => {
    const path = `${kind}.${name}`;
    if (!name) add('error', 'empty-name', `A ${kind === 'fields' ? 'field' : 'derived fact'} needs a name.`, { path });
    if (!isObj(spec) || !Array.isArray(spec.values) || spec.values.length === 0 || !spec.values.every(isScalar)) {
      add('error', 'bad-domain', `"${name}" needs a non-empty list of string, number or yes/no values.`, { path: `${path}.values`, field: name });
      return;
    }
    const seen = new Set();
    for (const v of spec.values) {
      const k = JSON.stringify(v);
      if (seen.has(k)) add('error', 'duplicate-value', `"${name}" lists the value ${k} twice.`, { path: `${path}.values`, field: name, value: v });
      seen.add(k);
    }
  };
  for (const [n, s] of Object.entries(fields)) checkDomain('fields', n, s);
  for (const [n, s] of Object.entries(derived)) {
    checkDomain('derived', n, s);
    if (has(fields, n)) add('error', 'name-clash', `"${n}" is both an input field and a derived fact.`, { path: `derived.${n}`, field: n });
  }
  const domainOf = (name) => (has(fields, name) ? fields[name] : has(derived, name) ? derived[name] : undefined);
  const inDomain = (name, v) => {
    const d = domainOf(name);
    return !d || !Array.isArray(d.values) || d.values.some((x) => x === v);
  };

  const outcomes = table.outcomes;
  const outcomeSet = new Set();
  outcomes.forEach((o, i) => {
    if (typeof o !== 'string' || o === '') add('error', 'bad-outcome', `Outcome #${i + 1} must be a non-empty string.`, { path: `outcomes[${i}]` });
    else if (outcomeSet.has(o)) add('error', 'duplicate-outcome', `Outcome "${o}" is listed twice.`, { path: `outcomes[${i}]`, value: o });
    outcomeSet.add(o);
  });

  const ids = new Set();
  const rowById = new Map();
  table.rows.forEach((r, i) => {
    const path = `rows[${i}]`;
    if (!isObj(r)) return add('error', 'bad-row', `Row #${i + 1} must be an object.`, { path });
    if (typeof r.id !== 'string' || r.id === '') return add('error', 'missing-id', `Row #${i + 1} needs an id.`, { path });
    if (ids.has(r.id)) add('error', 'duplicate-row', `Row id "${r.id}" is used more than once.`, { path, row: r.id });
    ids.add(r.id);
    rowById.set(r.id, r);
  });

  const setDeps = new Map(Object.keys(derived).map((d) => [d, new Set()]));
  table.rows.forEach((r, i) => {
    if (!isObj(r) || typeof r.id !== 'string') return;
    const path = `rows[${i}]`;
    const ctx = { row: r.id, source: typeof r.source === 'string' ? r.source : undefined };
    if (r.status !== 'approved' && r.status !== 'draft') {
      add('error', 'bad-status', `Row "${r.id}" has status ${JSON.stringify(r.status)}; expected "approved" or "draft".`, { ...ctx, path: `${path}.status` });
    }
    if (typeof r.source !== 'string') {
      add('error', 'missing-source', `Row "${r.id}" needs a source statement (a string).`, { ...ctx, path: `${path}.source` });
    } else if (r.source.trim() === '') {
      add(r.status === 'approved' ? 'error' : 'warning', 'missing-source', `Row "${r.id}" has an empty source statement.`, { ...ctx, path: `${path}.source` });
    }
    if (r.status === 'approved' && !r.approvedBy) {
      add('info', 'no-approval-record', `Row "${r.id}" is approved but records no approver.`, { ...ctx, path: `${path}.approvedBy` });
    }
    const when = r.when === undefined ? {} : r.when;
    if (!isObj(when)) add('error', 'bad-when', `Row "${r.id}" has a \`when\` that is not an object.`, { ...ctx, path: `${path}.when` });
    else {
      for (const [k, v] of Object.entries(when)) {
        const p = `${path}.when.${k}`;
        if (!domainOf(k)) add('error', 'unknown-field', `Row "${r.id}" tests unknown field "${k}".`, { ...ctx, path: p, field: k });
        else if (!isScalar(v)) add('error', 'bad-condition', `Row "${r.id}" condition "${k}" must be a string, number or yes/no value.`, { ...ctx, path: p, field: k });
        else if (!inDomain(k, v)) add('error', 'value-out-of-domain', `Row "${r.id}" tests ${k} = ${JSON.stringify(v)}, which is not one of ${JSON.stringify(domainOf(k).values)}.`, { ...ctx, path: p, field: k, value: v });
      }
    }
    const e = r.effect;
    if (!isObj(e)) add('error', 'bad-effect', `Row "${r.id}" needs an \`effect\`: {decide} or {set, value}.`, { ...ctx, path: `${path}.effect` });
    else {
      const hasDecide = has(e, 'decide');
      const hasSet = has(e, 'set');
      if (hasDecide === hasSet) add('error', 'bad-effect', `Row "${r.id}" effect needs exactly one of \`decide\` or \`set\`.`, { ...ctx, path: `${path}.effect` });
      else if (hasDecide) {
        if (typeof e.decide !== 'string' || !outcomeSet.has(e.decide)) {
          add('error', 'unknown-outcome', `Row "${r.id}" decides ${JSON.stringify(e.decide)}, which is not a declared outcome.`, { ...ctx, path: `${path}.effect.decide`, value: e.decide });
        }
      } else {
        if (has(fields, e.set)) add('error', 'set-input-field', `Row "${r.id}" sets input field "${e.set}". Only derived facts can be set.`, { ...ctx, path: `${path}.effect.set`, field: e.set });
        else if (!has(derived, e.set)) add('error', 'unknown-derived', `Row "${r.id}" sets "${e.set}", which is not a declared derived fact.`, { ...ctx, path: `${path}.effect.set`, field: e.set });
        else if (!isScalar(e.value) || !inDomain(e.set, e.value)) {
          add('error', 'value-out-of-domain', `Row "${r.id}" sets ${e.set} = ${JSON.stringify(e.value)}, which is not one of ${JSON.stringify(derived[e.set].values)}.`, { ...ctx, path: `${path}.effect.value`, field: e.set, value: e.value });
        }
        if (has(derived, e.set) && isObj(when)) for (const k of Object.keys(when)) if (has(derived, k)) setDeps.get(e.set).add(k);
      }
    }
    const ov = r.overrides === undefined ? [] : r.overrides;
    if (!Array.isArray(ov)) add('error', 'bad-overrides', `Row "${r.id}" \`overrides\` must be an array.`, { ...ctx, path: `${path}.overrides` });
    else {
      ov.forEach((o, j) => {
        const t = overrideTarget(o);
        const p = `${path}.overrides[${j}]`;
        if (typeof t !== 'string' || !ids.has(t)) add('error', 'unknown-override', `Row "${r.id}" overrides unknown row ${JSON.stringify(t)}.`, { ...ctx, path: p, value: t });
        else if (t === r.id) add('error', 'self-override', `Row "${r.id}" overrides itself.`, { ...ctx, path: p });
        else if (typeof o === 'string' || !o.approvedBy) {
          add('info', 'unapproved-priority', `Row "${r.id}" overrides "${t}" with no recorded human approval.`, { ...ctx, path: p, value: t });
        }
      });
    }
  });

  // Override cycles, over every row so a draft cannot hide one.
  const state = new Map();
  const visit = (id, trail) => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) {
      const cyc = [...trail.slice(trail.indexOf(id)), id];
      add('error', 'override-cycle', `Priority cycle: ${cyc.join(' -> ')}.`, { row: id, source: rowById.get(id)?.source, path: 'rows' });
      return;
    }
    state.set(id, 1);
    const r = rowById.get(id);
    for (const o of Array.isArray(r.overrides) ? r.overrides : []) {
      const t = overrideTarget(o);
      if (rowById.has(t) && t !== id) visit(t, [...trail, id]);
    }
    state.set(id, 2);
  };
  for (const id of [...rowById.keys()].sort()) visit(id, []);

  const mark = new Map();
  const walk = (d, trail) => {
    if (mark.get(d) === 2) return;
    if (mark.get(d) === 1) {
      add('error', 'derived-cycle', `Derived fact cycle: ${[...trail.slice(trail.indexOf(d)), d].join(' -> ')}.`, { field: d, path: `derived.${d}` });
      return;
    }
    mark.set(d, 1);
    for (const n of setDeps.get(d)) walk(n, [...trail, d]);
    mark.set(d, 2);
  };
  for (const d of Object.keys(derived).sort()) walk(d, []);

  const pids = new Set();
  (Array.isArray(table.precedents) ? table.precedents : []).forEach((p, i) => {
    const path = `precedents[${i}]`;
    if (!isObj(p) || typeof p.id !== 'string' || !isObj(p.facts) || !has(p, 'expected')) {
      return add('error', 'bad-precedent', `Precedent #${i + 1} needs \`id\`, \`facts\` and \`expected\`.`, { path });
    }
    if (pids.has(p.id)) add('error', 'duplicate-precedent', `Precedent id "${p.id}" is used more than once.`, { path });
    pids.add(p.id);
    for (const n of Object.keys(fields)) {
      if (!has(p.facts, n)) add('error', 'incomplete-precedent', `Precedent "${p.id}" lacks a value for "${n}".`, { path: `${path}.facts`, field: n });
    }
    for (const [k, v] of Object.entries(p.facts)) {
      if (!has(fields, k)) add('error', 'unknown-field', `Precedent "${p.id}" names unknown field "${k}".`, { path: `${path}.facts.${k}`, field: k });
      else if (!inDomain(k, v)) add('error', 'value-out-of-domain', `Precedent "${p.id}" has ${k} = ${JSON.stringify(v)}, outside ${JSON.stringify(fields[k].values)}.`, { path: `${path}.facts.${k}`, field: k, value: v });
    }
    if (!outcomeSet.has(p.expected)) add('error', 'unknown-outcome', `Precedent "${p.id}" expects ${JSON.stringify(p.expected)}, which is not a declared outcome.`, { path: `${path}.expected`, value: p.expected });
    if (!p.approvedBy) add('warning', 'unapproved-precedent', `Precedent "${p.id}" records no human approver.`, { path });
  });

  if (Object.keys(fields).length === 0) add('info', 'blank', 'The table has no fields yet.', { path: 'fields' });
  else if (table.rows.length === 0) add('info', 'blank', 'The table has no rows yet.', { path: 'rows' });
  return diags;
}

export const errorsOf = (diags) => diags.filter((d) => d.severity === 'error');
