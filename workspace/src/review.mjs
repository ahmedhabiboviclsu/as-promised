// Review and approval of a candidate book (and its labeled source).
//
//   impact    compare a candidate with the current book: every original promise is re-checked
//             by its facts, and decision changes are listed.
//   preview   impact + blockers + a digest that names the exact base, candidate and source.
//   approve   needs that digest and a named reviewer (or an explicit reviewed flag). Replaces
//             the book, its source and an approval record together, under a lock, or not at all.
//
// Expectations are never edited here. The current book's `expected` values win over any edit.
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync, writeSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { WorkspaceError } from './errors.mjs';
import { canonical, sha256Hex, isObj } from './json.mjs';
import { readBookText, sealBook, parseJson, MAX_FILE_BYTES } from './book.mjs';
import { evalPrecedent, factsAt, decide as decideFacts } from './engine.mjs';
import { selectBook, prepareCandidate, checkPrepared, getEnumeration } from './workspace.mjs';

export const REVIEW_SCHEMA = 'loom.workspace-review/1';
export const APPROVAL_SCHEMA = 'loom.workspace-approval/1';
export const DRAFT_SCHEMA = 'loom.workspace-draft/1';
const INTEGRATION_DRAFT_SCHEMA = 'loom.policy-draft/1';
const OUTSIDE_PREVIOUS_DOMAIN = 'outside previous domain';

const sha = (s) => sha256Hex(Buffer.from(s, 'utf8'));
const readText = (file, label) => {
  let st;
  try { st = lstatSync(file); } catch (e) { throw new WorkspaceError('file-not-found', `Cannot read ${label}: ${e.code === 'ENOENT' ? 'no such file' : e.message} (${file}).`, { file }); }
  if (!st.isFile()) throw new WorkspaceError('not-a-file', `${label} is not a regular file.`, { file });
  if (st.size > MAX_FILE_BYTES) throw new WorkspaceError('file-too-large', `${label} is ${st.size} bytes; the limit is ${MAX_FILE_BYTES}.`, { file });
  return readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
};

/**
 * Read a candidate from a file. Accepts a checked book, {book, source}, a raw book, a workspace
 * draft (loom.workspace-draft/1) or an integration draft (loom.policy-draft/1).
 * @param {{file:string, sourceFile?:string}} spec
 */
export function loadCandidate(ws, spec) {
  if (!spec || typeof spec.file !== 'string' || spec.file === '') throw new WorkspaceError('needs-candidate', 'A candidate file is required.');
  const file = path.resolve(ws.cwd, spec.file);
  const text = readText(file, 'candidate');
  const doc = parseJson(text, 'candidate');
  let parsed;
  let sourceText = null;
  let kind = 'book';
  if (isObj(doc) && doc.schema === DRAFT_SCHEMA) {
    kind = 'workspace-draft';
    if (!isObj(doc.candidate) || !isObj(doc.candidate.book)) throw new WorkspaceError('bad-draft', 'The draft has no candidate book.');
    parsed = { format: 'raw', book: doc.candidate.book, sha256: sha256Hex(Buffer.from(JSON.stringify(doc.candidate.book), 'utf8')) };
    sourceText = typeof doc.candidate.source === 'string' ? doc.candidate.source : null;
  } else if (isObj(doc) && doc.schema === INTEGRATION_DRAFT_SCHEMA) {
    kind = 'integration-draft';
    if (!isObj(doc.document) || !isObj(doc.document.book)) throw new WorkspaceError('bad-draft', 'The integration draft has no document.');
    parsed = { format: 'book-source', book: doc.document.book, sha256: sha256Hex(Buffer.from(JSON.stringify(doc.document.book), 'utf8')) };
    sourceText = typeof doc.document.source === 'string' ? doc.document.source : null;
  } else {
    const r = readBookText(text, 'candidate');
    parsed = r;
    sourceText = r.embeddedSource;
  }
  if (spec.sourceFile) sourceText = readText(path.resolve(ws.cwd, spec.sourceFile), 'candidate source');
  return { parsed, sourceText, kind, file };
}

const factKey = (facts) => canonical(facts);
/** True when some protected case of the candidate names exactly these facts and every such case gives `result` (an enumeration label such as `decision:express`). */
const namedWithResult = (precedents, facts, result) => {
  const named = (Array.isArray(precedents) ? precedents : []).filter((p) => isObj(p) && factKey(p.facts) === factKey(facts));
  return named.length > 0 && named.every((p) => `decision:${p.expected}` === result);
};
const sameDomains = (a, b) => a.inputNames.length === b.inputNames.length && a.inputNames.every((n, i) => n === b.inputNames[i] && canonical(a.domains.get(n)) === canonical(b.domains.get(n)));
/** The candidate has the same inputs as the baseline, and every baseline value is still there (values may be added). */
const isDomainExtension = (base, cand) => {
  const names = (c) => [...c.inputNames].sort();
  if (canonical(names(base)) !== canonical(names(cand))) return false;
  return base.inputNames.every((n) => { const have = new Set(cand.domains.get(n).map((v) => canonical(v))); return base.domains.get(n).every((v) => have.has(canonical(v))); });
};
const withinDomains = (c, facts) => c.inputNames.every((n) => c.domains.get(n).some((v) => canonical(v) === canonical(facts[n])));
/** The enumeration label of one decision, as enumerateBook writes it: `decision:<outcome>`, or the kind (conflict, gap). */
const labelOf = (r) => (r.kind === 'decision' ? `decision:${r.outcome}` : r.kind);

/** Review a loaded candidate against a prepared base. Internal; returns {report, cand, sourceText}. */
export function reviewAgainst(ws, base, loaded, { limit } = {}) {
  const sourceFrom = loaded.sourceText != null ? 'candidate' : base.source.text != null ? 'base' : 'none';
  const sourceText = loaded.sourceText ?? base.source.text ?? null;
  const cand = prepareCandidate(ws, { parsed: loaded.parsed, sourceText, label: 'candidate' });
  const blockers = [];
  const warnings = [];
  const header = {
    schema: REVIEW_SCHEMA,
    base: { id: base.id, name: base.name, sha256: base.sha256, source: base.source.kind, sourceSha256: base.source.sha256 },
    candidate: { name: cand.name, sha256: cand.sha256, format: cand.format ?? loaded.parsed.format, kind: loaded.kind, source: { from: sourceFrom, sha256: cand.source.sha256 } },
  };
  const digest = sha(canonical({ schema: REVIEW_SCHEMA, base: { id: base.id, sha256: base.sha256, sourceSha256: base.source.sha256 }, candidate: { sha256: cand.sha256, sourceSha256: cand.source.sha256 } }));
  if (!cand.valid) {
    const errs = cand.diagnostics.filter((d) => d.severity === 'error');
    for (const d of errs) blockers.push({ code: 'invalid-candidate', message: d.message, ...(d.rule ? { rule: d.rule } : {}) });
    return { report: { ...header, promotable: false, blockers, warnings, promises: null, decisionChanges: null, candidateCheck: null, digest, next: 'Fix the candidate. Nothing was written.' }, cand, sourceText };
  }
  if (cand.name !== base.name) blockers.push({ code: 'name-changed', message: `The candidate is named "${cand.name}" but the book is "${base.name}". Approval replaces a book; it does not rename one.` });

  // Promises: original expectations win. Matched by facts, never by case id.
  const promises = new Map();
  for (const p of base.book.precedents ?? []) promises.set(factKey(p.facts), { id: p.id, facts: p.facts, expected: p.expected, from: 'baseline' });
  const candFacts = new Set();
  for (const p of cand.book.precedents ?? []) {
    const k = factKey(p.facts);
    candFacts.add(k);
    const orig = promises.get(k);
    if (!orig) promises.set(k, { id: p.id, facts: p.facts, expected: p.expected, from: 'candidate' });
    else if (orig.expected !== p.expected) {
      blockers.push({ code: 'expectation-edited', message: `Precedent "${orig.id}" promises ${JSON.stringify(orig.expected)} for these facts but the candidate's "${p.id}" says ${JSON.stringify(p.expected)}. The earlier expectation is kept; ask the policy owner.`, precedent: orig.id, facts: p.facts, baselineExpected: orig.expected, candidateExpected: p.expected });
    }
  }
  for (const [k, p] of promises) if (p.from === 'baseline' && !candFacts.has(k)) warnings.push({ code: 'precedent-removed', message: `The candidate no longer lists precedent "${p.id}". It is still checked.`, precedent: p.id });
  const results = [...promises.values()].map((p) => {
    const now = evalPrecedent(cand.compiled, p);
    const was = base.compiled ? evalPrecedent(base.compiled, p) : null;
    return { id: p.id, from: p.from, facts: p.facts, expected: p.expected, status: now.status, actual: now.actual, deciding: now.deciding, missing: now.missing, baselineStatus: was?.status ?? null };
  });
  const counts = {};
  for (const r of results) counts[r.status] = (counts[r.status] ?? 0) + 1;
  for (const r of results) if (r.status !== 'upheld') blockers.push({ code: 'promise-not-upheld', message: `Promise "${r.id}" expects ${JSON.stringify(r.expected)} but the candidate gives ${r.status}${r.actual ? ` (${r.actual})` : ''}.`, precedent: r.id, status: r.status, actual: r.actual, deciding: r.deciding });

  const check = checkPrepared(ws, cand, { limit });
  for (const f of check.findings) {
    if (f.code.startsWith('precedent-')) continue; // covered by the promises above
    if (f.severity === 'error') blockers.push({ code: f.code, message: f.message, ...(f.rule ? { rule: f.rule } : {}) });
    else warnings.push({ code: f.code, message: f.message, ...(f.rule ? { rule: f.rule } : {}) });
  }

  // Decision changes, when the inputs are unchanged and both books fit the limit.
  let decisionChanges = null;
  let changeNote = null;
  const unadjudicated = [];
  const extended = !sameDomains(base.compiled, cand.compiled);
  if (extended && !isDomainExtension(base.compiled, cand.compiled)) changeNote = 'inputs-changed';
  else {
    try {
      // Same inputs: both books are enumerated in the same order and compared index by index. Extended inputs (new values only):
      // the candidate's fact sets are walked, and any fact set outside the baseline's values is a change with no previous decision.
      const a = extended ? null : getEnumeration(ws, base, limit ?? ws.defaultLimit);
      const b = getEnumeration(ws, cand, limit ?? ws.defaultLimit);
      const changedRows = [];
      if (!extended) {
        for (let i = 0; i < a.total; i++) {
          const before = a.labels[a.codes[i]];
          const after = b.labels[b.codes[i]];
          if (before !== after) changedRows.push({ facts: factsAt(base.compiled, i), before, after });
        }
      } else {
        for (let i = 0; i < b.total; i++) {
          const facts = factsAt(cand.compiled, i);
          const after = b.labels[b.codes[i]];
          const before = withinDomains(base.compiled, facts) ? labelOf(decideFacts(base.compiled, facts)) : OUTSIDE_PREVIOUS_DOMAIN;
          if (before !== after) changedRows.push({ facts, before, after });
        }
      }
      const examples = changedRows.slice(0, 10);
      // A changed decision is promoted only when a protected case of the candidate names exactly these facts with the new result.
      for (const row of changedRows) if (!namedWithResult(cand.book.precedents, row.facts, row.after)) unadjudicated.push(row);
      decisionChanges = { total: extended ? b.total : a.total, changed: changedRows.length, examples };
    } catch (e) {
      if (e.code !== 'bound-exceeded') throw e;
      changeNote = 'bound-exceeded';
    }
  }
  if (unadjudicated.length) {
    const show = (l) => String(l).replace(/^decision:/, '');
    const first = unadjudicated.slice(0, 3).map((u) => `${Object.entries(u.facts).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ')} (${show(u.before)} to ${show(u.after)})`);
    blockers.push({
      code: 'unadjudicated-change',
      message: `${unadjudicated.length} fact set(s) change their decision and no protected case of the candidate names them with the new result. First: ${first.join('; ')}${unadjudicated.length > 3 ? ` and ${unadjudicated.length - 3} more` : ''}. Add a named case for each with the result the candidate gives, or keep the earlier decision.`,
      changes: unadjudicated.slice(0, 10),
    });
  }
  // A changed book whose decisions could not be compared (inputs differ, or too many fact sets for the limit) cannot be checked
  // against its protected cases, so it is not promoted. An unchanged book has no decision change to check.
  if (changeNote && cand.sha256 !== base.sha256) {
    blockers.push({ code: 'changes-unverified', message: changeNote === 'inputs-changed' ? 'The candidate changes the inputs or their values, so its decisions cannot be compared with the current book here. Nothing was promoted.' : 'The candidate has more fact sets than the comparison limit, so its decision changes cannot be checked. Nothing was promoted.' });
  }
  const promotable = blockers.length === 0;
  return {
    report: {
      ...header,
      promotable,
      blockers,
      warnings,
      promises: { total: results.length, counts, results },
      decisionChanges: decisionChanges ?? { skipped: changeNote },
      candidateCheck: { ok: check.ok, complete: check.complete, total: check.total, counts: check.counts, source: check.source.status },
      digest,
      next: promotable
        ? 'A person reviews this output, then runs approve with this digest and --reviewed-by NAME. Nothing was written.'
        : 'Not promotable. Fix the candidate; original expectations are not edited here. Nothing was written.',
    },
    cand,
    sourceText,
  };
}

/** Preview a candidate against the selected book. Read-only. */
export function previewChange(ws, selector, spec, opts = {}) {
  const base = selectBook(ws, selector);
  return reviewAgainst(ws, base, loadCandidate(ws, spec), opts).report;
}

// ---- Atomic write -----------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** Exclusive lock on a directory by creating `.loom-lock` with wx. Stale locks (dead owner or old) are taken over. */
export async function withLock(dir, fn, { timeoutMs = 5000, staleMs = 30_000 } = {}) {
  const lock = path.join(dir, '.loom-lock');
  const token = randomBytes(8).toString('hex');
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const fd = openSync(lock, 'wx');
      writeSync(fd, JSON.stringify({ pid: process.pid, token }));
      closeSync(fd);
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let info = null;
      let age = 0;
      try { info = JSON.parse(readFileSync(lock, 'utf8')); age = Date.now() - lstatSync(lock).mtimeMs; } catch { /* being written or removed: retry */ }
      if (info && (!alive(info.pid) || age > staleMs)) {
        const aside = `${lock}.stale-${token}`;
        try {
          renameSync(lock, aside);
          const taken = JSON.parse(readFileSync(aside, 'utf8'));
          if (taken.token === info.token) unlinkSync(aside);
          else renameSync(aside, lock); // we grabbed a fresh lock by mistake: put it back
        } catch { /* lost the race: retry */ }
        continue;
      }
      if (Date.now() > deadline) throw new WorkspaceError('locked', `Another approval holds ${lock}. Retry shortly.`, { lock });
      await sleep(25 + Math.floor(Math.random() * 25));
    }
  }
  try {
    return await fn();
  } finally {
    try { if (JSON.parse(readFileSync(lock, 'utf8')).token === token) unlinkSync(lock); } catch { /* already gone */ }
  }
}

/**
 * Replace several files together: stage all, rename in order, and on any failure restore the
 * earlier contents. `ops.rename` is injectable for fault tests.
 */
export function commitFiles(files, ops = {}) {
  const rename = ops.rename ?? renameSync;
  const staged = [];
  const previous = files.map((f) => (existsSync(f.path) ? readFileSync(f.path, 'utf8') : null));
  const applied = [];
  const madeDirs = [];
  let failure = null;
  const tmpName = (p) => `${p}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    for (const f of files) {
      for (let d = path.dirname(f.path); !existsSync(d) && !madeDirs.includes(d); d = path.dirname(d)) madeDirs.push(d);
      mkdirSync(path.dirname(f.path), { recursive: true });
      const tmp = tmpName(f.path);
      const fd = openSync(tmp, 'wx');
      staged.push(tmp);
      try { writeSync(fd, f.text); fsyncSync(fd); } finally { closeSync(fd); }
    }
    files.forEach((f, i) => { rename(staged[i], f.path); applied.push(i); });
  } catch (e) {
    for (const i of applied.reverse()) {
      try {
        if (previous[i] === null) unlinkSync(files[i].path);
        else { const t = tmpName(files[i].path); writeFileSync(t, previous[i], { flag: 'wx' }); renameSync(t, files[i].path); }
      } catch { /* best effort; the original text is in `previous` */ }
    }
    failure = e;
    throw new WorkspaceError('commit-failed', `Could not replace the files; the earlier versions were restored. ${e.message}`, { cause: e.message });
  } finally {
    for (const t of staged) { try { unlinkSync(t); } catch { /* renamed or never created */ } }
    if (failure) for (const d of madeDirs) { try { rmdirSync(d); } catch { /* not empty or gone */ } }
  }
}

/**
 * The cases a book already protects must all reach the replacement: each by its id, with the same facts (key order does not
 * matter) and the same expected outcome. A dropped case, or one whose facts or expected value was rewritten, is a blocker
 * even when today's decisions still match, because approving would erase or edit an owner-approved promise.
 */
export function protectedCaseBlockers(previousBook, nextBook) {
  const blockers = [];
  const next = Array.isArray(nextBook?.precedents) ? nextBook.precedents : [];
  for (const p of Array.isArray(previousBook?.precedents) ? previousBook.precedents : []) {
    const same = next.filter((q) => isObj(q) && q.id === p.id);
    const wrongFacts = same.some((q) => canonical(q.facts) !== canonical(p.facts));
    const wrong = same.find((q) => canonical(q.expected) !== canonical(p.expected));
    const base = { precedent: p.id, facts: p.facts, baselineExpected: p.expected };
    if (same.length === 0) blockers.push({ code: 'protected-case-removed', message: `The replacement no longer carries protected case "${p.id}". Every earlier case stays, by id.`, ...base });
    else if (wrongFacts) blockers.push({ code: 'protected-case-facts-changed', message: `Protected case "${p.id}" has different facts in the replacement. The earlier facts are kept; ask the policy owner.`, ...base });
    else if (wrong) blockers.push({ code: 'protected-case-expectation-changed', message: `Protected case "${p.id}" promises ${JSON.stringify(p.expected)} but the replacement says ${JSON.stringify(wrong.expected)}. The earlier expectation is kept; ask the policy owner.`, ...base, candidateExpected: wrong.expected });
  }
  return blockers;
}

const ISO_NAME = (s) => (typeof s === 'string' ? s.trim() : '');

/**
 * Approve a candidate: replace the book, its labeled source and an approval record together.
 * Safe to retry: if the book already equals the candidate nothing is rewritten.
 * @param {{book?:string, candidate:{file:string,sourceFile?:string}, digest:string, reviewedBy?:string, explicitReviewed?:boolean, limit?:number, fsOps?:object, lockTimeoutMs?:number}} args
 */
export async function approveChange(ws, args) {
  const reviewer = ISO_NAME(args.reviewedBy);
  if (!reviewer && args.explicitReviewed !== true) throw new WorkspaceError('needs-approval', 'Approval needs --reviewed-by NAME, or --explicit-reviewed to state that someone reviewed the preview. Nothing was written.');
  if (typeof args.digest !== 'string' || !/^[0-9a-f]{64}$/.test(args.digest)) throw new WorkspaceError('needs-digest', '--digest must be the 64-character digest printed by preview.');
  const first = selectBook(ws, args.book);
  if (first.origin === 'default') throw new WorkspaceError('read-only-origin', `Book "${first.id}" comes from the package's default catalog. Copy it into ./rulebooks (or ${'AS_PROMISED_RULEBOOKS'}) to change it.`);
  const loaded = loadCandidate(ws, args.candidate);
  const dir = first.rootInfo.rulebooksDir;
  return withLock(dir, async () => {
    const base = selectBook(ws, first.id);
    const { report, cand, sourceText } = reviewAgainst(ws, base, loaded, { limit: args.limit });
    const sourceSame = (sourceText ?? null) === (base.source.text ?? null);
    if (cand.sha256 === base.sha256 && sourceSame && cand.valid) {
      return { status: 'already-applied', name: base.name, sha256: base.sha256, book: { id: base.id, sha256: base.sha256 }, message: 'The book already equals the candidate; nothing was written.' };
    }
    if (report.digest !== args.digest) throw new WorkspaceError('digest-mismatch', 'The digest does not match the current preview (the book, its source or the candidate changed). Run preview again and review that output.', { expected: report.digest });
    // The protected cases are read from the book as it is now, inside the lock that also guards the replacement.
    const blockers = [...report.blockers, ...protectedCaseBlockers(base.book, cand.book)];
    if (blockers.length > 0) return { status: 'refused', blockers, preview: report };
    const book = cand.book;
    const bookText = base.format === 'checked' ? `${JSON.stringify(sealBook(book), null, 2)}\n`
      : base.format === 'book-source' ? `${JSON.stringify({ book, ...(sourceText != null ? { source: sourceText } : {}) }, null, 2)}\n`
        : `${JSON.stringify(book, null, 2)}\n`;
    const files = [];
    if (base.format !== 'book-source' && sourceText != null && !sourceSame) files.push({ path: base.source.path ?? path.join(base.rootInfo.policiesDir, `${base.id}.md`), text: sourceText });
    files.push({ path: base.path, text: bookText });
    const record = {
      schema: APPROVAL_SCHEMA,
      book: base.id,
      name: base.name,
      baseSha256: base.sha256,
      candidateSha256: cand.sha256,
      sourceSha256: cand.source.sha256,
      digest: report.digest,
      reviewedBy: reviewer || null,
      explicitReviewed: !reviewer,
      attestation: { source: 'invoker', verified: false },
      preservedExpectations: (base.book.precedents ?? []).map((p) => ({ id: p.id, facts: p.facts, expected: p.expected })),
    };
    const recordPath = path.join(dir, '.approvals', `${base.id}-${cand.sha256.slice(0, 12)}.json`);
    files.push({ path: recordPath, text: `${JSON.stringify(record, null, 2)}\n` });
    commitFiles(files, args.fsOps);
    const sha256 = sealBook(book).sha256; // the digest in the checked file just written
    return { status: 'applied', name: base.name, sha256, book: { id: base.id, sha256 }, written: files.map((f) => f.path), approval: record, preview: report };
  }, { timeoutMs: args.lockTimeoutMs });
}
