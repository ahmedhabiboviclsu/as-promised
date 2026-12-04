// Review one changed finite rulebook from base and head TEXT.
// Pure: takes strings, returns data. Decisions come from the canonical audit through interchange.
// Everything read from a revision is parsed as JSON and evaluated as data by the audit. Nothing in it is executed.
//
// Accepted file shapes (the same ones the workspace reads):
//   checked      { sha256, book }            sha256 = SHA-256 of the compact JSON of `book`
//   book+source  { book, source? }
//   raw          { name, inputs, derived, rules, precedents }
// The rulebook's source lives in the companion Markdown (policies/<name>.md). An embedded `source` is used only
// when there is no companion file.
import { prepare, validate, AuditInputError } from '../../interchange/src/engine.js';
import { reviewDocuments } from '../../interchange/src/review.js';
import { DEFAULT_MAX_COMBINATIONS } from '../../interchange/src/kernel.js';
import { readBookText } from '../../workspace/src/book.mjs';
import { isObj, same, canonical } from './util.mjs';
import { validateRulebookPromises, compareBasePromises, RULEBOOK_CORE } from './promises.mjs';

const finding = (level, code, message, extra = {}) => ({ level, code, message, ...extra });
const lf = (text) => String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

/**
 * Parse and check one side. Never throws. Returns {state, format, doc, bare, promises, findings}.
 * `sourceText` is the companion Markdown, or null when the file is absent.
 */
export function readRulebook(text, sourceText, side, path, sourcePath = null) {
  const findings = [];
  // Problems already present in the base are not this change's fault: they are warnings.
  const add = (level, code, message, extra) => findings.push(finding(side === 'base' && level === 'error' ? 'warning' : level, code, message, { path, side, ...extra }));
  let rules = [];
  const invalid = (format = null) => ({ state: 'invalid', format, doc: null, bare: null, promises: null, findings, rules });
  if (text === null) return { state: 'absent', format: null, doc: null, promises: null, findings, rules: [] };

  let read;
  try { read = readBookText(text, path); } catch (e) {
    if (e && typeof e.code === 'string' && e.name === 'WorkspaceError') { add('error', `${side}-${e.code}`, e.message); return invalid(); }
    throw e;
  }
  const book = read.book;
  rules = Array.isArray(book.rules) ? book.rules.filter(isObj) : [];
  const source = sourceText !== null ? lf(sourceText) : read.embeddedSource !== null ? lf(read.embeddedSource) : null;
  if (source === null) {
    add('error', `${side}-source-missing`, `${sourcePath ?? 'the companion Markdown'} is missing, so the quotes of ${path} cannot be checked`);
    return invalid(read.format);
  }

  const promises = validateRulebookPromises(book.precedents);
  for (const p of promises.problems) add('error', side === 'head' ? `candidate-${p.code}` : `base-${p.code}`, p.message, p.id === undefined ? {} : { promiseId: p.id });

  // Check the rest of the document without the promises, which were checked above. Guard against odd shapes.
  const bare = { book: { ...book, precedents: [] }, source };
  let diagnostics;
  try { diagnostics = validate(bare); } catch (e) { diagnostics = [{ level: 'error', code: 'unreadable_structure', message: `structure could not be read: ${e.message}` }]; }
  for (const d of diagnostics.filter((x) => x.level === 'error')) {
    const drift = d.code.startsWith('source_') || d.code === 'title_mismatch';
    add('error', `${side}-${drift ? 'source-drift' : `document-${d.code}`}`, drift ? `${d.message} (${sourcePath ?? 'source'})` : d.message);
  }

  // Promises must also use declared input values.
  const inputs = isObj(book.inputs) ? book.inputs : {};
  for (const p of promises.promises) {
    for (const [k, vals] of Object.entries(inputs)) {
      if (Array.isArray(vals) && !vals.includes(p.facts[k])) add('error', `${side}-promise-facts-undeclared`, `precedent ${p.id} needs a declared value for ${k}`, { promiseId: p.id });
    }
  }

  let evaluable = false;
  try { prepare(bare); evaluable = true; } catch (e) {
    if (!(e instanceof AuditInputError)) add('error', `${side}-unreadable`, `rulebook could not be evaluated: ${e.message}`);
    else if (!findings.some((f) => f.code.startsWith(`${side}-document-`) || f.code === `${side}-source-drift`)) add('error', `${side}-document-audit_rejected`, e.message);
  }
  // A base with only promise problems is still a usable reference. A head with any error is not.
  const structuralErrors = findings.filter((f) => f.code.startsWith(side + '-document-') || f.code === side + '-source-drift' || f.code === side + '-unreadable').length;
  const promiseErrors = side === 'head' ? findings.filter((f) => f.level === 'error').length - structuralErrors : 0;
  const usable = evaluable && structuralErrors === 0 && promiseErrors === 0;
  return { state: usable ? 'ok' : 'invalid', format: read.format, doc: usable ? bare : null, bare: usable ? bare : null, promises, findings, rules };
}

/**
 * A rule with status "draft" has no authority: it decides nothing, so a head full of drafts can "pass" every promise
 * while changing what the book means once someone approves it. The review refuses a draft the base did not already
 * hold, and tells the author how to get it reviewed instead of letting CI activate it silently.
 */
export function draftFindings(baseRules, headRules, path) {
  const out = [];
  const baseById = new Map(baseRules.map((r) => [r.id, r]));
  for (const r of headRules) {
    const was = baseById.get(r.id);
    if (r.status === 'draft') {
      if (was?.status === 'draft' && same(was, r)) {
        out.push(finding('warning', 'draft-rule-pending', `rule ${r.id} is still an unreviewed draft, as in the base. It decides nothing until the owner approves it`, { path, ruleId: r.id, side: 'head' }));
      } else {
        const how = was === undefined ? 'is a new draft' : was.status === 'approved' ? 'turns an approved rule back into a draft' : 'changes a draft';
        out.push(finding('error', 'draft-rule-open', `rule ${r.id} ${how}. CI does not activate a draft silently: review it with as-promised preview, then the owner approves it in a follow-up change`, { path, ruleId: r.id, side: 'head' }));
      }
    } else if (r.status === 'approved' && was?.status === 'draft') {
      out.push(finding('warning', 'draft-rule-activated', `rule ${r.id} was a draft in the base and is approved in the head. No owner approval is recorded here; the owner should confirm that this change was reviewed`, { path, ruleId: r.id, side: 'head' }));
    }
  }
  return out;
}

function side(r) {
  return { status: r.status ?? r.outcome, decision: r.actual ?? r.decision ?? null, citations: (r.citations ?? []).map((c) => ({ id: c.id, source: c.source })) };
}

/**
 * @param {{path:string, sourcePath?:string, baseText:string|null, headText:string|null, baseSource?:string|null, headSource?:string|null, maxCombinations?:number}} o
 * @returns subject review
 */
export function reviewRulebook({ path, sourcePath = null, baseText, headText, baseSource = null, headSource = null, maxCombinations = DEFAULT_MAX_COMBINATIONS }) {
  const base = readRulebook(baseText, baseSource, 'base', path, sourcePath);
  const head = readRulebook(headText, headSource, 'head', path, sourcePath);
  const findings = [...base.findings, ...head.findings, ...(headText === null ? [] : draftFindings(base.rules, head.rules, path))];
  const add = (level, code, message, extra = {}) => findings.push(finding(level, code, message, { path, ...extra }));
  const out = {
    kind: 'rulebook', path, sourcePath, format: head.format ?? base.format,
    change: baseText === null ? 'added' : headText === null ? 'removed' : 'modified',
    scope: { kind: 'unknown', reason: '' },
    promises: [], candidatePromises: [], rules: null, decisionChanges: null, unprotectedChanges: null, findings,
  };

  // Base promises that can be enforced: well-formed, from a base that could be read.
  const baseValid = base.promises ? base.promises.promises : [];
  if (base.state === 'invalid' && baseText !== null) add('warning', 'base-unusable', 'the base rulebook could not be used, so no earlier promise is protected by this review', { side: 'base' });

  if (headText === null) {
    out.scope = { kind: 'unknown', reason: 'the head has no rulebook at this path' };
    if (base.state === 'ok') add('error', 'rulebook-removed', `the rulebook was removed${baseValid.length ? ` while it holds ${baseValid.length} approved promise(s); they can no longer be checked` : ''}; only the owner removes an approved rulebook`, { side: 'head' });
    else add('warning', 'rulebook-removed', 'the rulebook was removed; the base was not usable', { side: 'head' });
    out.promises = baseValid.map((bp) => ({ id: bp.id, facts: bp.facts, expected: bp.expected, state: 'removed', base: null, head: null, change: 'unevaluable', holds: false }));
    return out;
  }
  if (head.state !== 'ok') {
    out.scope = { kind: 'unknown', reason: 'the head rulebook is invalid, so nothing could be evaluated against it' };
    out.promises = baseValid.map((bp) => ({ id: bp.id, facts: bp.facts, expected: bp.expected, state: 'unknown', base: null, head: null, change: 'unevaluable', holds: false }));
    if (baseValid.length) add('error', 'promises-unevaluable', `${baseValid.length} base promise(s) could not be checked because the head rulebook is invalid`, { side: 'head' });
    if (!findings.some((f) => f.level === 'error')) add('error', 'head-invalid', 'the head rulebook is invalid', { side: 'head' });
    return out;
  }

  const headEngine = prepare(head.bare);
  const baseEngine = base.state === 'ok' ? prepare(base.bare) : null;
  const headRows = baseValid.length ? headEngine.checkPromises(baseValid) : [];
  const baseRows = baseEngine && baseValid.length ? baseEngine.checkPromises(baseValid) : [];
  const cmp = compareBasePromises(baseValid, head.promises ?? { promises: [], rawById: new Map() }, RULEBOOK_CORE);

  out.promises = baseValid.map((bp, i) => {
    const c = cmp.rows[i];
    const h = headRows[i];
    const b = baseRows[i] ?? null;
    const headSide = side(h);
    const baseSide = b ? side(b) : null;
    let change;
    if (!b) change = 'base-unavailable';
    else if (h.status !== 'upheld' && h.status !== 'reversed') change = 'unevaluable';
    else if (b.actual !== h.actual) change = 'output-changed';
    else if (!same(baseSide.citations, headSide.citations)) change = 'trace-only';
    else change = 'unchanged';
    const row = { id: bp.id, facts: bp.facts, expected: bp.expected, state: c.state, ...(c.changed ? { changedFields: c.changed } : {}), ...(c.renamedTo ? { renamedTo: c.renamedTo } : {}), base: baseSide, head: headSide, change, holds: h.pass };
    if (!h.pass) add('error', 'promise-not-honored', `promise ${bp.id} expects ${bp.expected} but the head gives ${h.actual ?? h.status}`, { promiseId: bp.id, side: 'head' });
    if (c.state === 'edited') add('error', 'base-promise-edited', `the head edited base promise ${bp.id} (${c.changed.join(', ')}); the base expectation is still enforced`, { promiseId: bp.id, side: 'head' });
    else if (c.state === 'evidence-changed') add('warning', 'base-promise-evidence-changed', `the head changed recorded evidence on base promise ${bp.id} (${c.changed.join(', ')}) without changing its facts or expected outcome; the owner should confirm`, { promiseId: bp.id, side: 'head' });
    else if (c.state === 'removed') add('error', 'base-promise-removed', `the head removed protected promise ${bp.id}; it is still enforced from the base, and only the owner removes a promise`, { promiseId: bp.id, side: 'head' });
    else if (c.state === 'renamed') add('warning', 'base-promise-renamed', `base promise ${bp.id} appears in the head as ${c.renamedTo} with the same facts and expected outcome`, { promiseId: bp.id, side: 'head' });
    return row;
  });

  // Promises that are new in the head are checked against the head only.
  const addedRows = cmp.added.length ? headEngine.checkPromises(cmp.added) : [];
  out.candidatePromises = addedRows.map((r) => ({ id: r.id, facts: cmp.added.find((p) => p.id === r.id).facts, expected: r.expected, head: side(r), holds: r.pass }));
  for (const r of out.candidatePromises) if (!r.holds) add('error', 'candidate-promise-unmet', `new promise ${r.id} expects ${r.expected} but the head gives ${r.head.decision ?? r.head.status}`, { promiseId: r.id, side: 'head' });

  // Whole-space comparison, only when both sides are readable and the space is small enough to enumerate.
  if (base.state !== 'ok') {
    out.scope = { kind: 'named', reason: baseText === null ? 'new rulebook; there is no base to compare, only its own promises were checked' : 'the base rulebook was unusable; only named promises were checked' };
    return out;
  }
  let rev;
  try { rev = reviewDocuments(base.bare, head.bare, { maxCombinations }); } catch (e) {
    if (!(e instanceof AuditInputError)) throw e;
    out.scope = { kind: 'unknown', reason: e.message };
    return out;
  }
  out.rules = rev.rules;
  if (rev.decisionChanges === null) {
    const f = rev.findings.find((x) => x.code === 'inputs_changed' || x.code === 'expansion_skipped');
    out.scope = { kind: 'named', reason: f ? f.message : 'full decision comparison was not run' };
    return out;
  }
  const covered = new Map(baseValid.map((p) => [canonical(p.facts), p.id]));
  out.decisionChanges = rev.decisionChanges.map((d) => ({
    facts: d.facts, before: d.before, after: d.after,
    beforeCitations: d.beforeCitations, afterCitations: d.afterCitations,
    protectedBy: covered.get(canonical(d.facts)) ?? null,
  }));
  out.unprotectedChanges = out.decisionChanges.filter((d) => d.protectedBy === null).length;
  out.scope = { kind: 'exhaustive', reason: `all ${rev.expansion.combinations} input combinations were decided under both revisions` };
  if (out.unprotectedChanges > 0) add('warning', 'decision-change-unprotected', `${out.unprotectedChanges} input combination(s) now decide differently and no base promise covers them`, { side: 'head' });
  return out;
}
