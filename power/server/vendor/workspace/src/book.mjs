// Book formats, structural validation and labeled-source checking.
//
// Accepted file shapes:
//   checked      { sha256, book }      sha256 = SHA-256 of the compact UTF-8 JSON of `book`, in property order
//   book+source  { book, source? }     the shape used by the rest of this project
//   raw          { name, inputs, derived, rules, precedents, fieldLabels? }
// Labeled source is Markdown: `# name`, then one paragraph per rule, `ID. exact sentence`.
import { WorkspaceError } from './errors.mjs';
import { sha256Hex, compactJsonText, extractTopLevelMember, stripBom, isObj, has } from './json.mjs';

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
const SHA = /^[0-9a-fA-F]{64}$/;
const EMPTY = Object.freeze({});

/** SHA-256 of the compact UTF-8 JSON of a book, in its property order. */
export const bookSha256 = (book) => sha256Hex(Buffer.from(JSON.stringify(book), 'utf8'));

/** Wrap a book in the legacy checked envelope. */
export const sealBook = (book) => ({ sha256: bookSha256(book), book });

export function parseJson(text, label) {
  try {
    return JSON.parse(stripBom(text));
  } catch (e) {
    throw new WorkspaceError('malformed-json', `${label} is not valid JSON: ${e.message}`, { label });
  }
}

/**
 * Parse book text of any accepted shape.
 * @returns {{format:'checked'|'book-source'|'raw', book:object, sha256:string, embeddedSource:string|null}}
 */
export function readBookText(text, label = 'book file') {
  const doc = parseJson(text, label);
  if (!isObj(doc)) throw new WorkspaceError('not-a-book', `${label} must contain a JSON object.`, { label });
  if (has(doc, 'sha256')) {
    if (!isObj(doc.book)) throw new WorkspaceError('not-a-book', `${label} has sha256 but no \`book\` object.`, { label });
    if (typeof doc.sha256 !== 'string' || !SHA.test(doc.sha256)) throw new WorkspaceError('bad-checksum', `${label}: sha256 must be 64 hex characters.`, { label });
    const claimed = doc.sha256.toLowerCase();
    const computed = bookSha256(doc.book);
    if (computed !== claimed) {
      const raw = extractTopLevelMember(stripBom(text), 'book');
      const matchesWrittenForm = raw !== undefined
        && sha256Hex(Buffer.from(compactJsonText(raw), 'utf8')) === claimed;
      if (!matchesWrittenForm) {
        throw new WorkspaceError('checksum-mismatch', `${label}: the book does not match its sha256. It was edited after it was checked, or the checksum is wrong.`, { label, claimed, computed });
      }
    }
    return { format: 'checked', book: doc.book, sha256: claimed, embeddedSource: null };
  }
  if (isObj(doc.book)) {
    if (doc.source !== undefined && typeof doc.source !== 'string') throw new WorkspaceError('not-a-book', `${label}: \`source\` must be a string.`, { label });
    return { format: 'book-source', book: doc.book, sha256: bookSha256(doc.book), embeddedSource: doc.source ?? null };
  }
  if (isObj(doc.inputs) && Array.isArray(doc.rules)) {
    return { format: 'raw', book: doc, sha256: bookSha256(doc), embeddedSource: null };
  }
  throw new WorkspaceError('not-a-book', `${label} is not a checked book, a {book, source} document or a raw book (needs \`inputs\` and \`rules\`).`, { label });
}

/** Normalized derived declarations: Map name -> values|null (domain unknown). */
export function derivedDomains(book) {
  const out = new Map();
  const d = book.derived;
  if (Array.isArray(d)) for (const n of d) out.set(String(n), null);
  else if (isObj(d)) {
    for (const [n, decl] of Object.entries(d)) {
      let vals = null;
      if (Array.isArray(decl)) vals = decl;
      else if (decl === 'boolean' || (isObj(decl) && decl.type === 'boolean')) vals = [true, false];
      else if (isObj(decl)) vals = [decl.values, decl.enum, decl.domain].find(Array.isArray) ?? null;
      out.set(n, vals);
    }
  }
  for (const r of Array.isArray(book.rules) ? book.rules : []) {
    const m = isObj(r) && isObj(r.then) ? (isObj(r.then.set) ? r.then.set : isObj(r.then.derive) ? r.then.derive : null) : null;
    if (m) for (const k of Object.keys(m)) if (!out.has(k)) out.set(k, null);
  }
  return out;
}

/** Effect of a rule: {decide} or {set:{field:value}}; null when malformed. */
export function effectOf(rule) {
  const t = isObj(rule) ? rule.then : undefined;
  if (!isObj(t)) return null;
  const keys = ['decide', 'set', 'derive'].filter((k) => has(t, k));
  if (keys.length !== 1) return null;
  if (keys[0] === 'decide') return { decide: t.decide };
  return { set: t[keys[0]] };
}

/**
 * Structural validation. Returns diagnostics [{severity, code, message, rule?, path?}].
 * Only `error` diagnostics make a book unusable.
 *
 * Diagnostics are the contract: fields, values and order are fixed (test/validate-differential.test.mjs
 * compares every result with the original implementation). The correct case is the fast case, so nothing
 * is allocated for a rule that has no finding: paths and contexts are built only when a diagnostic is
 * emitted, graphs only for rules that have edges, and the cycle searches share one stack instead of
 * copying a trail per visit.
 */
export function validateBook(book) {
  return validateBookInto(book, null);
}

/**
 * validateBook that also hands its derived-fact table to sink.derived (a Map, names in declaration order)
 * so a caller that compiles the same book next does not derive the names a second time (see prepare.mjs).
 * The sink is set only when the book got far enough to have one.
 */
export function validateBookInto(book, sink) {
  const diags = [];
  const err = (code, message, extra) => diags.push({ severity: 'error', code, message, ...extra });
  const warn = (code, message, extra) => diags.push({ severity: 'warning', code, message, ...extra });
  if (!isObj(book)) { err('not-a-book', 'A book must be an object.'); return diags; }
  if (typeof book.name !== 'string' || book.name.trim() === '') err('bad-name', '`name` must be a non-empty string.', { path: 'name' });
  if (!isObj(book.inputs)) { err('bad-inputs', '`inputs` must be an object of value lists.', { path: 'inputs' }); return diags; }
  const checkDomain = (kind, name, vals) => {
    if (!Array.isArray(vals) || vals.length === 0) {
      err('bad-domain', `${kind} "${name}" needs a non-empty array of strings or booleans.`, { path: `${kind}s.${name}`, field: name });
      return;
    }
    const len = vals.length;
    for (let i = 0; i < len; i++) {
      const v = vals[i];
      if (typeof v !== 'string' && typeof v !== 'boolean') {
        err('bad-domain', `${kind} "${name}" needs a non-empty array of strings or booleans.`, { path: `${kind}s.${name}`, field: name });
        return;
      }
    }
    let dup = false;
    if (len <= 16) {
      for (let i = 1; i < len && !dup; i++) for (let j = 0; j < i; j++) if (vals[i] === vals[j]) { dup = true; break; }
    } else dup = new Set(vals).size !== len;
    if (dup) err('duplicate-value', `${kind} "${name}" lists a value twice.`, { path: `${kind}s.${name}`, field: name });
  };
  const inputs = book.inputs;
  for (const n of Object.keys(inputs)) checkDomain('input', n, inputs[n]);
  if (book.derived !== undefined && !Array.isArray(book.derived) && !isObj(book.derived)) err('bad-derived', '`derived` must be an object or an array of names.', { path: 'derived' });
  const derived = derivedDomains(book);
  if (sink !== null) sink.derived = derived;
  for (const [n, vals] of derived) {
    if (has(inputs, n)) err('name-clash', `"${n}" is both an input and a derived fact.`, { field: n });
    if (vals !== null) checkDomain('derived', n, vals); // a derived fact without a declared domain is allowed
  }
  if (book.fieldLabels !== undefined) {
    if (!isObj(book.fieldLabels)) err('bad-labels', '`fieldLabels` must be an object of strings.', { path: 'fieldLabels' });
    else for (const [k, v] of Object.entries(book.fieldLabels)) {
      if (typeof v !== 'string' || v.trim() === '') err('bad-labels', `fieldLabels.${k} must be a non-empty string.`, { path: `fieldLabels.${k}` });
      else if (!has(inputs, k) && !derived.has(k)) err('bad-labels', `fieldLabels names unknown field "${k}".`, { path: `fieldLabels.${k}`, field: k });
    }
  }
  const rules = book.rules;
  if (!Array.isArray(rules)) { err('bad-rules', '`rules` must be an array.', { path: 'rules' }); return diags; }
  const domainOf = (n) => (has(inputs, n) ? inputs[n] : derived.get(n) ?? null);
  const known = (n) => has(inputs, n) || derived.has(n);
  const ids = new Map(); // rule id -> index of its last occurrence
  let idCount = 0;
  for (let i = 0; i < rules.length; i++) { const r = rules[i]; if (isObj(r) && typeof r.id === 'string') { ids.set(r.id, i); idCount++; } }
  const seen = ids.size === idCount ? null : new Set(); // with no repeated id, no per-rule bookkeeping is needed
  let edges = null; // rule id -> its (valid) overrides list as written; only rules that have any
  let forward = false; // some rule overrides a rule defined at or after it, so a priority cycle is possible
  let setDeps = null; // derived fact -> derived facts its rules test; only facts that have any
  for (let i = 0; i < rules.length; i++) {
    const r = rules[i];
    if (!isObj(r)) { err('bad-rule', `Rule #${i + 1} must be an object.`, { path: `rules[${i}]` }); continue; }
    if (typeof r.id !== 'string' || r.id === '') { err('missing-id', `Rule #${i + 1} needs a string id.`, { path: `rules[${i}]` }); continue; }
    const id = r.id;
    if (/\s/.test(id)) err('bad-id', `Rule id "${id}" must not contain whitespace (source labels end at the first space).`, { rule: id, path: `rules[${i}]` });
    if (seen !== null) {
      if (seen.has(id)) err('duplicate-rule', `Rule id "${id}" is used more than once.`, { rule: id, path: `rules[${i}]` });
      seen.add(id);
    }
    const status = r.status;
    if (status !== 'approved' && status !== 'draft') err('bad-status', `Rule "${id}" status must be "approved" or "draft".`, { rule: id, path: `rules[${i}]` });
    if (typeof r.source !== 'string' || (status === 'approved' && r.source.trim() === '')) err('missing-source', `Rule "${id}" needs a source sentence.`, { rule: id, path: `rules[${i}]` });
    const when = r.when === undefined ? EMPTY : r.when;
    const whenOk = isObj(when);
    if (!whenOk) err('bad-when', `Rule "${id}" has a \`when\` that is not an object.`, { rule: id, path: `rules[${i}]` });
    else {
      for (const k of Object.keys(when)) {
        const v = when[k];
        if (!known(k)) err('unknown-field', `Rule "${id}" tests unknown field "${k}".`, { rule: id, path: `rules[${i}]`, field: k });
        else if (typeof v !== 'string' && typeof v !== 'boolean') err('bad-condition', `Rule "${id}" condition "${k}" must be a string or boolean.`, { rule: id, path: `rules[${i}]`, field: k });
        else { const dom = domainOf(k); if (dom && !dom.includes(v)) err('value-out-of-domain', `Rule "${id}" tests ${k} = ${JSON.stringify(v)}, outside ${JSON.stringify(dom)}.`, { rule: id, path: `rules[${i}]`, field: k, value: v }); }
      }
    }
    // effectOf, without the intermediate arrays: exactly one of decide | set | derive.
    const t = r.then;
    let effKey = null;
    if (isObj(t)) {
      const hd = has(t, 'decide');
      const hs = has(t, 'set');
      const hv = has(t, 'derive');
      if (hd + hs + hv === 1) effKey = hd ? 'decide' : hs ? 'set' : 'derive';
    }
    if (effKey === null) err('bad-effect', `Rule "${id}" \`then\` needs exactly one of decide or set.`, { rule: id, path: `rules[${i}]` });
    else if (effKey === 'decide') {
      if (typeof t.decide !== 'string' || t.decide === '') err('bad-effect', `Rule "${id}" decide must be a non-empty string.`, { rule: id, path: `rules[${i}]` });
    } else {
      const set = t[effKey];
      if (!isObj(set)) err('bad-effect', `Rule "${id}" set must be a non-empty object.`, { rule: id, path: `rules[${i}]` });
      else {
        let any = false;
        for (const k of Object.keys(set)) {
          any = true;
          const v = set[k];
          if (has(inputs, k)) err('set-input-field', `Rule "${id}" sets input "${k}". Only derived facts can be set.`, { rule: id, path: `rules[${i}]`, field: k });
          else if (typeof v !== 'string' && typeof v !== 'boolean') err('bad-effect', `Rule "${id}" sets "${k}" to a value that is not a string or boolean.`, { rule: id, path: `rules[${i}]`, field: k });
          else { const dom = derived.get(k); if (dom && !dom.includes(v)) err('value-out-of-domain', `Rule "${id}" sets ${k} = ${JSON.stringify(v)}, outside ${JSON.stringify(dom)}.`, { rule: id, path: `rules[${i}]`, field: k, value: v }); }
          if (whenOk && derived.has(k)) {
            for (const w of Object.keys(when)) {
              if (derived.has(w)) {
                setDeps ??= new Map();
                let s = setDeps.get(k);
                if (s === undefined) setDeps.set(k, s = new Set());
                s.add(w);
              }
            }
          }
        }
        if (!any) err('bad-effect', `Rule "${id}" set must be a non-empty object.`, { rule: id, path: `rules[${i}]` });
      }
    }
    const ov = r.overrides;
    if (ov !== undefined) {
      let ovOk = Array.isArray(ov);
      if (ovOk) for (let j = 0; j < ov.length; j++) if (typeof ov[j] !== 'string') { ovOk = false; break; }
      if (!ovOk) err('bad-overrides', `Rule "${id}" overrides must be an array of rule ids.`, { rule: id, path: `rules[${i}]` });
      else {
        for (let j = 0; j < ov.length; j++) {
          const o = ov[j];
          if (o === id) err('self-override', `Rule "${id}" overrides itself.`, { rule: id, path: `rules[${i}]` });
          else if (!ids.has(o)) err('unknown-override', `Rule "${id}" overrides unknown rule "${o}".`, { rule: id, path: `rules[${i}]`, value: o });
          else if (ids.get(o) >= i) forward = true;
        }
        // Without repeated ids only rules with edges enter the graph. With repeats the graph is built exactly as before (every rule, a repeat replaces its earlier edges, first-seen key order).
        if (ov.length > 0 || seen !== null) (edges ??= new Map()).set(id, ov);
      }
    } else if (seen !== null) (edges ??= new Map()).set(id, []);
  }
  // A cycle report names the nodes on the shared stack from the first repeat; one stack replaces a copied trail per visit.
  const cycle = (keys, edgesOf, filter, label, code) => {
    const state = new Map();
    const stack = [];
    const visit = (n) => {
      const st = state.get(n);
      if (st === 2) return;
      if (st === 1) { err(code, `${label} cycle: ${[...stack.slice(stack.indexOf(n)), n].join(' -> ')}.`); return; }
      state.set(n, 1);
      const next = edgesOf.get(n);
      if (next !== undefined) {
        stack.push(n);
        for (const t of next) if (filter(n, t)) visit(t);
        stack.pop();
      }
      state.set(n, 2);
    };
    for (const n of keys) visit(n);
  };
  // An edge counts when its target is a rule other than the source. If every edge points to a rule defined
  // earlier and no id repeats, rank falls strictly along any path, so no cycle exists and the search is skipped.
  if (edges !== null && (forward || seen !== null)) cycle(edges.keys(), edges, (n, t) => t !== n && ids.has(t), 'Priority', 'override-cycle');
  if (setDeps !== null) cycle(derived.keys(), setDeps, () => true, 'Derived fact', 'derived-cycle');

  const precedents = book.precedents;
  if (precedents !== undefined && !Array.isArray(precedents)) err('bad-precedents', '`precedents` must be an array.', { path: 'precedents' });
  else if (precedents !== undefined && precedents.length > 0) {
    const pids = new Set();
    precedents.forEach((p, i) => {
      const path = `precedents[${i}]`;
      if (!isObj(p) || typeof p.id !== 'string' || p.id === '' || !isObj(p.facts) || !has(p, 'expected') || typeof p.expected !== 'string') {
        return err('bad-precedent', `Precedent #${i + 1} needs a string id, a facts object and a string expected outcome.`, { path });
      }
      if (pids.has(p.id)) err('duplicate-precedent', `Precedent id "${p.id}" is used more than once.`, { path });
      pids.add(p.id);
    });
    let decided = null;
    for (const p of precedents) {
      if (isObj(p) && typeof p.expected === 'string') {
        if (decided === null) {
          decided = new Set();
          for (const r of rules) if (isObj(r) && isObj(r.then) && typeof r.then.decide === 'string') decided.add(r.then.decide);
        }
        if (decided.size && !decided.has(p.expected)) warn('unproduced-expectation', `Precedent "${p.id}" expects "${p.expected}", which no rule decides.`, { path: 'precedents' });
      }
    }
  }
  return diags;
}
export const errorsOf = (diags) => diags.filter((d) => d.severity === 'error');

// ---- Labeled source ---------------------------------------------------------

/** Parse labeled Markdown. Returns {title, paragraphs:[{label, text}]} (label null when unlabeled). */
export function parseSource(text) {
  const paras = String(text).replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/).map((p) => p.trim()).filter(Boolean);
  let title = null;
  const paragraphs = [];
  for (const p of paras) {
    if (p.startsWith('#') && !p.includes('\n')) { title ??= p.replace(/^#+\s*/, ''); continue; }
    const m = /^(\S+?)\.[ \t]+([\s\S]*)$/.exec(p);
    paragraphs.push(m ? { label: m[1], text: m[2].trim() } : { label: null, text: p });
  }
  return { title, paragraphs };
}

/** The labeled Markdown that exactly matches a book's rules. */
export const renderSource = (book) => `# ${book.name}\n\n${book.rules.map((r) => `${r.id}. ${r.source}`).join('\n\n')}\n`;

/**
 * Compare each rule's `source` with its labeled paragraph.
 * Findings: source-missing, source-drift (exact text differs), source-orphan, source-duplicate-label.
 */
export function checkSource(book, sourceText) {
  const findings = [];
  const { paragraphs } = parseSource(sourceText);
  const byLabel = new Map();
  for (const p of paragraphs) {
    if (p.label === null) continue;
    byLabel.set(p.label, [...(byLabel.get(p.label) ?? []), p.text]);
  }
  const ids = new Set(book.rules.map((r) => r.id));
  for (const r of book.rules) {
    const texts = byLabel.get(r.id);
    if (!texts) findings.push({ code: 'source-missing', severity: 'error', rule: r.id, message: `No paragraph labeled "${r.id}." in the source.`, expected: r.source });
    else {
      if (texts.length > 1) findings.push({ code: 'source-duplicate-label', severity: 'error', rule: r.id, message: `Label "${r.id}." appears ${texts.length} times in the source.` });
      if (texts[0] !== r.source) findings.push({ code: 'source-drift', severity: 'error', rule: r.id, message: `The source sentence for "${r.id}" differs from the rule's source.`, rulesSource: r.source, documentSource: texts[0] });
    }
  }
  for (const label of byLabel.keys()) {
    if (!ids.has(label)) findings.push({ code: 'source-orphan', severity: 'warning', rule: label, message: `The source has a paragraph labeled "${label}." but no rule has that id.` });
  }
  return findings;
}
