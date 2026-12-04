// Portable finite rule-book engine for replay-compat. No imports, no Node built-ins, no I/O.
// It has the semantics of workspace/src/engine.mjs and src/audit.mjs (approved rules only, a matching rule
// suppresses the rules it overrides, `set` rules derive facts until stable, disagreeing survivors are a
// conflict, no surviving decision is a gap). The Node CLI runs this engine and workspace/src side by side and
// refuses on any difference; the browser and the standalone HTML use this one alone.
//
// Embedding note: replay-compat/src/html.mjs inlines this file into a standalone page by removing `export `.
// Keep single-line, top-level `export function|const` declarations and no imports.

const rcIsObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const rcHas = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const rcIsDomainValue = (v) => typeof v === 'string' || typeof v === 'boolean';
const rcById = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const rcByStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export const RC_ENGINE_LIMIT = 50000;

export class ReplayError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'ReplayError';
    this.code = code;
    this.details = details;
  }
}

export function rcEffectOf(rule) {
  const t = rcIsObj(rule) ? rule.then : undefined;
  if (!rcIsObj(t)) return null;
  const keys = ['decide', 'set', 'derive'].filter((k) => rcHas(t, k));
  if (keys.length !== 1) return null;
  if (keys[0] === 'decide') return { decide: t.decide };
  return { set: t[keys[0]] };
}

export function rcDerivedDomains(book) {
  const out = new Map();
  const d = book.derived;
  if (Array.isArray(d)) for (const n of d) out.set(String(n), null);
  else if (rcIsObj(d)) {
    for (const [n, decl] of Object.entries(d)) {
      let vals = null;
      if (Array.isArray(decl)) vals = decl;
      else if (decl === 'boolean' || (rcIsObj(decl) && decl.type === 'boolean')) vals = [true, false];
      else if (rcIsObj(decl)) vals = [decl.values, decl.enum, decl.domain].find(Array.isArray) ?? null;
      out.set(n, vals);
    }
  }
  for (const r of Array.isArray(book.rules) ? book.rules : []) {
    const m = rcIsObj(r) && rcIsObj(r.then) ? (rcIsObj(r.then.set) ? r.then.set : rcIsObj(r.then.derive) ? r.then.derive : null) : null;
    if (m) for (const k of Object.keys(m)) if (!out.has(k)) out.set(k, null);
  }
  return out;
}

/** Structural validation. Returns [{severity, code, message, rule?}]. Only `error` makes a book unusable. */
export function rcValidateBook(book) {
  const diags = [];
  const err = (code, message, extra = {}) => diags.push({ severity: 'error', code, message, ...extra });
  const warn = (code, message, extra = {}) => diags.push({ severity: 'warning', code, message, ...extra });
  if (!rcIsObj(book)) { err('not-a-book', 'A book must be an object.'); return diags; }
  if (typeof book.name !== 'string' || book.name.trim() === '') err('bad-name', '`name` must be a non-empty string.');
  if (!rcIsObj(book.inputs)) { err('bad-inputs', '`inputs` must be an object of value lists.'); return diags; }
  const checkDomain = (kind, name, vals) => {
    if (!Array.isArray(vals) || vals.length === 0 || !vals.every(rcIsDomainValue)) {
      err('bad-domain', `${kind} "${name}" needs a non-empty array of strings or booleans.`, { field: name });
      return;
    }
    if (new Set(vals).size !== vals.length) err('duplicate-value', `${kind} "${name}" lists a value twice.`, { field: name });
  };
  for (const [n, v] of Object.entries(book.inputs)) checkDomain('input', n, v);
  if (book.derived !== undefined && !Array.isArray(book.derived) && !rcIsObj(book.derived)) err('bad-derived', '`derived` must be an object or an array of names.');
  const derived = rcDerivedDomains(book);
  for (const [n, vals] of derived) {
    if (rcHas(book.inputs, n)) err('name-clash', `"${n}" is both an input and a derived fact.`, { field: n });
    if (vals !== null) checkDomain('derived', n, vals);
  }
  if (book.fieldLabels !== undefined) {
    if (!rcIsObj(book.fieldLabels)) err('bad-labels', '`fieldLabels` must be an object of strings.');
    else {
      for (const [k, v] of Object.entries(book.fieldLabels)) {
        if (typeof v !== 'string' || v.trim() === '') err('bad-labels', `fieldLabels.${k} must be a non-empty string.`);
        else if (!rcHas(book.inputs, k) && !derived.has(k)) err('bad-labels', `fieldLabels names unknown field "${k}".`, { field: k });
      }
    }
  }
  if (!Array.isArray(book.rules)) { err('bad-rules', '`rules` must be an array.'); return diags; }
  const domainOf = (n) => (rcHas(book.inputs, n) ? book.inputs[n] : derived.get(n) ?? null);
  const known = (n) => rcHas(book.inputs, n) || derived.has(n);
  const ids = new Set();
  for (const r of book.rules) if (rcIsObj(r) && typeof r.id === 'string') ids.add(r.id);
  const seen = new Set();
  const edges = new Map();
  const setDeps = new Map([...derived.keys()].map((d) => [d, new Set()]));
  book.rules.forEach((r, i) => {
    if (!rcIsObj(r)) return err('bad-rule', `Rule #${i + 1} must be an object.`);
    if (typeof r.id !== 'string' || r.id === '') return err('missing-id', `Rule #${i + 1} needs a string id.`);
    if (/\s/.test(r.id)) err('bad-id', `Rule id "${r.id}" must not contain whitespace (source labels end at the first space).`, { rule: r.id });
    if (seen.has(r.id)) err('duplicate-rule', `Rule id "${r.id}" is used more than once.`, { rule: r.id });
    seen.add(r.id);
    const ctx = { rule: r.id };
    if (r.status !== 'approved' && r.status !== 'draft') err('bad-status', `Rule "${r.id}" status must be "approved" or "draft".`, ctx);
    if (typeof r.source !== 'string' || (r.status === 'approved' && r.source.trim() === '')) err('missing-source', `Rule "${r.id}" needs a source sentence.`, ctx);
    const when = r.when === undefined ? {} : r.when;
    if (!rcIsObj(when)) err('bad-when', `Rule "${r.id}" has a \`when\` that is not an object.`, ctx);
    else {
      for (const [k, v] of Object.entries(when)) {
        if (!known(k)) err('unknown-field', `Rule "${r.id}" tests unknown field "${k}".`, { ...ctx, field: k });
        else if (!rcIsDomainValue(v)) err('bad-condition', `Rule "${r.id}" condition "${k}" must be a string or boolean.`, { ...ctx, field: k });
        else {
          const dom = domainOf(k);
          if (dom && !dom.includes(v)) err('value-out-of-domain', `Rule "${r.id}" tests ${k} = ${JSON.stringify(v)}, outside ${JSON.stringify(dom)}.`, { ...ctx, field: k });
        }
      }
    }
    const eff = rcEffectOf(r);
    if (!eff) err('bad-effect', `Rule "${r.id}" \`then\` needs exactly one of decide or set.`, ctx);
    else if ('decide' in eff) {
      if (typeof eff.decide !== 'string' || eff.decide === '') err('bad-effect', `Rule "${r.id}" decide must be a non-empty string.`, ctx);
    } else if (!rcIsObj(eff.set) || Object.keys(eff.set).length === 0) err('bad-effect', `Rule "${r.id}" set must be a non-empty object.`, ctx);
    else {
      for (const [k, v] of Object.entries(eff.set)) {
        if (rcHas(book.inputs, k)) err('set-input-field', `Rule "${r.id}" sets input "${k}". Only derived facts can be set.`, { ...ctx, field: k });
        else if (!rcIsDomainValue(v)) err('bad-effect', `Rule "${r.id}" sets "${k}" to a value that is not a string or boolean.`, { ...ctx, field: k });
        else {
          const dom = derived.get(k);
          if (dom && !dom.includes(v)) err('value-out-of-domain', `Rule "${r.id}" sets ${k} = ${JSON.stringify(v)}, outside ${JSON.stringify(dom)}.`, { ...ctx, field: k });
        }
        if (derived.has(k) && rcIsObj(when)) for (const w of Object.keys(when)) if (derived.has(w)) setDeps.get(k)?.add(w);
      }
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
  if (book.precedents !== undefined && !Array.isArray(book.precedents)) err('bad-precedents', '`precedents` must be an array.');
  else {
    const pids = new Set();
    (book.precedents ?? []).forEach((p, i) => {
      if (!rcIsObj(p) || typeof p.id !== 'string' || p.id === '' || !rcIsObj(p.facts) || !rcHas(p, 'expected') || typeof p.expected !== 'string') {
        return err('bad-precedent', `Precedent #${i + 1} needs a string id, a facts object and a string expected outcome.`);
      }
      if (pids.has(p.id)) err('duplicate-precedent', `Precedent id "${p.id}" is used more than once.`);
      pids.add(p.id);
    });
  }
  const decided = new Set(book.rules.filter((r) => rcIsObj(r) && rcIsObj(r.then) && typeof r.then.decide === 'string').map((r) => r.then.decide));
  for (const p of Array.isArray(book.precedents) ? book.precedents : []) {
    if (rcIsObj(p) && typeof p.expected === 'string' && decided.size && !decided.has(p.expected)) {
      warn('unproduced-expectation', `Precedent "${p.id}" expects "${p.expected}", which no rule decides.`);
    }
  }
  return diags;
}

export const rcErrorsOf = (diags) => diags.filter((d) => d.severity === 'error');

export function rcCompileBook(book) {
  const errors = rcErrorsOf(rcValidateBook(book));
  if (errors.length) throw new ReplayError('invalid-book', `The book has ${errors.length} error(s). First: ${errors[0].message}`, { diagnostics: errors });
  const derived = rcDerivedDomains(book);
  const rules = book.rules.map((r) => {
    const eff = rcEffectOf(r);
    return {
      id: r.id,
      source: r.source,
      status: r.status,
      when: Object.entries(r.when ?? {}),
      isDecision: 'decide' in eff,
      decide: eff.decide,
      set: 'set' in eff ? Object.entries(eff.set) : [],
      overrides: [...(r.overrides ?? [])],
    };
  });
  const approved = rules.filter((r) => r.status === 'approved').sort(rcById);
  for (const r of rules) r.setMap = new Map(r.set);
  const inputNames = Object.keys(book.inputs);
  return {
    name: book.name,
    inputNames,
    domains: new Map(inputNames.map((n) => [n, book.inputs[n]])),
    derivedNames: [...derived.keys()].sort(rcByStr),
    rules,
    approved,
    ruleById: new Map(rules.map((r) => [r.id, r])),
  };
}

function rcRun(c, facts) {
  const known = {};
  for (const n of c.inputNames) if (facts[n] !== undefined && facts[n] !== null) known[n] = facts[n];
  const firstRound = new Map();
  const maxRounds = c.derivedNames.length + 2;
  for (let round = 0; round <= maxRounds; round++) {
    const matching = c.approved.filter((r) => r.when.every(([k, v]) => rcHas(known, k) && known[k] === v));
    for (const r of matching) if (!firstRound.has(r.id)) firstRound.set(r.id, round);
    const suppressedBy = new Map();
    for (const r of matching) for (const t of r.overrides) suppressedBy.set(t, [...(suppressedBy.get(t) ?? []), r.id]);
    const survivors = matching.filter((r) => !suppressedBy.has(r.id));
    const conflicts = [];
    let changed = false;
    for (const d of c.derivedNames) {
      const producers = survivors.filter((r) => r.setMap.has(d));
      const values = new Set(producers.map((r) => r.setMap.get(d)));
      let value;
      if (values.size === 1) value = [...values][0];
      else if (values.size > 1) conflicts.push(...producers);
      if (known[d] !== value) {
        changed = true;
        if (value === undefined) delete known[d];
        else known[d] = value;
      }
    }
    if (changed) continue;
    const decisions = survivors.filter((r) => r.isDecision);
    if (new Set(decisions.map((r) => r.decide)).size > 1) conflicts.push(...decisions);
    const base = { known, matching, survivors, suppressedBy, firstRound };
    if (conflicts.length) return { ...base, kind: 'conflict', deciding: [...new Set(conflicts.map((r) => r.id))].sort(rcByStr) };
    if (!decisions.length) return { ...base, kind: 'gap', deciding: [] };
    return { ...base, kind: 'decision', outcome: decisions[0].decide, deciding: decisions.map((r) => r.id).sort(rcByStr) };
  }
  return { known, matching: [], survivors: [], suppressedBy: new Map(), firstRound, kind: 'gap', deciding: [], unstable: true };
}

export function rcRequireFacts(c, facts, partial = false) {
  if (!rcIsObj(facts)) throw new ReplayError('bad-facts', 'Facts must be an object of field: value.');
  for (const [k, v] of Object.entries(facts)) {
    if (!c.domains.has(k)) throw new ReplayError('unknown-field', `Unknown input "${k}". Inputs: ${c.inputNames.join(', ')}.`, { field: k });
    if (v === undefined || v === null) continue;
    if (!c.domains.get(k).includes(v)) throw new ReplayError('value-out-of-domain', `${k} = ${JSON.stringify(v)} is not one of ${JSON.stringify(c.domains.get(k))}.`, { field: k });
  }
  if (!partial) {
    const missing = c.inputNames.filter((n) => facts[n] === undefined || facts[n] === null);
    if (missing.length) throw new ReplayError('missing-facts', `Missing facts: ${missing.join(', ')}.`, { missing });
  }
}

/** Decide one complete set of facts: {kind:'decision'|'conflict'|'gap', outcome|null, deciding, facts, derived, trace}. */
export function rcDecide(c, facts) {
  rcRequireFacts(c, facts);
  const res = rcRun(c, facts);
  const matching = res.matching.map((r) => r).sort((a, b) => res.firstRound.get(a.id) - res.firstRound.get(b.id) || rcById(a, b));
  const survivors = new Set(res.survivors.map((r) => r.id));
  const deciding = new Set(res.deciding);
  const trace = matching.map((r) => ({
    id: r.id,
    source: r.source,
    round: res.firstRound.get(r.id),
    matchedFacts: Object.fromEntries(r.when.map(([k]) => [k, res.known[k]])),
    effect: r.isDecision ? { decide: r.decide } : { set: Object.fromEntries(r.set) },
    overriddenBy: [...(res.suppressedBy.get(r.id) ?? [])].sort(rcByStr),
    survives: survivors.has(r.id),
    deciding: deciding.has(r.id),
  }));
  const derived = {};
  for (const d of c.derivedNames) if (rcHas(res.known, d)) derived[d] = res.known[d];
  const out = { kind: res.kind, outcome: res.kind === 'decision' ? res.outcome : null, deciding: res.deciding, facts: { ...facts }, derived, trace };
  if (res.unstable) out.unstable = true;
  return out;
}

/** upheld | reversed | gap | conflict | missing-input for one precedent. */
export function rcEvalPrecedent(c, p) {
  const row = { id: p.id, facts: structuredClone(p.facts), expected: p.expected, status: undefined, actual: null, deciding: [], missing: [] };
  for (const n of c.inputNames) {
    const v = p.facts[n];
    if (v === undefined || v === null || !c.domains.get(n).includes(v)) row.missing.push(n);
  }
  if (row.missing.length) { row.status = 'missing-input'; return row; }
  const res = rcRun(c, p.facts);
  if (res.kind === 'decision') { row.actual = res.outcome; row.status = res.outcome === p.expected ? 'upheld' : 'reversed'; } else row.status = res.kind;
  return row;
}

export function rcCombinationCount(c) {
  return c.inputNames.reduce((n, k) => n * c.domains.get(k).length, 1);
}

/** Facts for the combination at `index`; the last input varies fastest. */
export function rcFactsAt(c, index) {
  const facts = {};
  let rest = index;
  for (let j = c.inputNames.length - 1; j >= 0; j--) {
    const dom = c.domains.get(c.inputNames[j]);
    facts[c.inputNames[j]] = dom[rest % dom.length];
    rest = Math.floor(rest / dom.length);
  }
  return Object.fromEntries(c.inputNames.map((n) => [n, facts[n]]));
}

/** Rules that never survive any combination: [{rule, reason:'never-matches'|'always-overridden'}], sorted by rule id order of the book. */
export function rcUnreachable(c, limit = RC_ENGINE_LIMIT) {
  const total = rcCombinationCount(c);
  if (total > limit) throw new ReplayError('bound-exceeded', `${total} combinations exceed the limit of ${limit}.`, { count: total, limit });
  const matchedN = new Map(c.approved.map((r) => [r.id, 0]));
  const survivedN = new Map(c.approved.map((r) => [r.id, 0]));
  for (let i = 0; i < total; i++) {
    const res = rcRun(c, rcFactsAt(c, i));
    for (const r of res.matching) matchedN.set(r.id, matchedN.get(r.id) + 1);
    for (const r of res.survivors) survivedN.set(r.id, survivedN.get(r.id) + 1);
  }
  const out = [];
  for (const r of c.approved) {
    if (survivedN.get(r.id) > 0) continue;
    out.push({ rule: r.id, reason: matchedN.get(r.id) === 0 ? 'never-matches' : 'always-overridden' });
  }
  return out;
}

export function rcParseSource(text) {
  const paras = String(text).replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/).map((p) => p.trim()).filter(Boolean);
  const paragraphs = [];
  for (const p of paras) {
    if (p.startsWith('#') && !p.includes('\n')) continue;
    const m = /^(\S+?)\.[ \t]+([\s\S]*)$/.exec(p);
    paragraphs.push(m ? { label: m[1], text: m[2].trim() } : { label: null, text: p });
  }
  return paragraphs;
}

/** Compare every rule's source sentence with its labeled paragraph: [{code, severity, rule}]. */
export function rcCheckSource(book, sourceText) {
  const findings = [];
  const byLabel = new Map();
  for (const p of rcParseSource(sourceText)) {
    if (p.label === null) continue;
    byLabel.set(p.label, [...(byLabel.get(p.label) ?? []), p.text]);
  }
  const ids = new Set(book.rules.map((r) => r.id));
  for (const r of book.rules) {
    const texts = byLabel.get(r.id);
    if (!texts) findings.push({ code: 'source-missing', severity: 'error', rule: r.id });
    else {
      if (texts.length > 1) findings.push({ code: 'source-duplicate-label', severity: 'error', rule: r.id });
      if (texts[0] !== r.source) findings.push({ code: 'source-drift', severity: 'error', rule: r.id });
    }
  }
  for (const label of byLabel.keys()) if (!ids.has(label)) findings.push({ code: 'source-orphan', severity: 'warning', rule: label });
  return findings;
}

/** Labeled Markdown that matches a book's rules exactly. */
export const rcRenderSource = (book) => `# ${book.name}\n\n${book.rules.map((r) => `${r.id}. ${r.source}`).join('\n\n')}\n`;

/** Consult with partial facts (workspace consult semantics): decided/undecided when every completion agrees, else the next question. */
export function rcConsult(c, facts, limit = RC_ENGINE_LIMIT) {
  rcRequireFacts(c, facts, true);
  const fixed = Object.fromEntries(Object.entries(facts).filter(([, v]) => v !== undefined && v !== null));
  const free = c.inputNames.filter((n) => fixed[n] === undefined);
  const count = free.reduce((n, k) => n * c.domains.get(k).length, 1);
  if (count > limit) throw new ReplayError('bound-exceeded', `${count} completions exceed the limit of ${limit}. Supply more facts.`, { count, limit });
  const completions = [];
  const idx = free.map(() => 0);
  for (let i = 0; i < count; i++) {
    const f = { ...fixed };
    free.forEach((n, j) => { f[n] = c.domains.get(n)[idx[j]]; });
    const res = rcRun(c, f);
    completions.push({ facts: f, kind: res.kind, outcome: res.outcome ?? null, deciding: res.deciding, key: res.kind === 'decision' ? `decision:${res.outcome}` : res.kind });
    for (let j = free.length - 1; j >= 0; j--) { if (++idx[j] < c.domains.get(free[j]).length) break; idx[j] = 0; }
  }
  const keys = [...new Set(completions.map((e) => e.key))].sort(rcByStr);
  const tally = Object.fromEntries(keys.map((k) => [k, completions.filter((e) => e.key === k).length]));
  const known = Object.keys(fixed);
  if (keys.length === 1) {
    const only = completions[0];
    return { status: only.kind === 'decision' ? 'decided' : 'undecided', kind: only.kind, outcome: only.outcome, deciding: [...new Set(completions.flatMap((e) => e.deciding))].sort(rcByStr), completions: count, known };
  }
  for (const f of free) {
    const groups = new Map();
    for (const e of completions) {
      const k = free.filter((n) => n !== f).map((n) => JSON.stringify(e.facts[n])).join('|');
      const s = groups.get(k) ?? new Set();
      s.add(e.key);
      groups.set(k, s);
    }
    if ([...groups.values()].some((s) => s.size > 1)) return { status: 'needs-fact', question: { field: f, values: [...c.domains.get(f)] }, possibleOutcomes: tally, completions: count, known };
  }
  return { status: 'needs-fact', question: { field: free[0], values: [...c.domains.get(free[0])] }, possibleOutcomes: tally, completions: count, known };
}
/** The engine object the verifier expects. */
export const portableEngine = Object.freeze({
  id: 'replay-compat/portable',
  validate: rcValidateBook,
  compile: rcCompileBook,
  decide: rcDecide,
  evalPrecedent: rcEvalPrecedent,
  unreachable: rcUnreachable,
  checkSource: rcCheckSource,
  combinations: rcCombinationCount,
  factsAt: rcFactsAt,
  consult: rcConsult,
});
