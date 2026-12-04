// Review model for the promise-check workflow. It prepares what the screen
// shows. All verdicts come from the engine (src/audit.mjs); nothing here
// decides an outcome.

export const STATUS_INFO = {
  upheld: { label: 'Promise kept', icon: '✔', side: 'protect' },
  reversed: { label: 'Promise broken', icon: '✖', side: 'fix' },
  conflict: { label: 'Rules conflict', icon: '⚠', side: 'fix' },
  undecided: { label: 'No rule decides', icon: '?', side: 'fix' },
  'missing-input': { label: 'Input missing', icon: '∅', side: 'fix' },
};

export const statusInfo = (status) =>
  STATUS_INFO[status] ?? { label: `Unrecognised status "${status}"`, icon: '!', side: 'fix' };

export class ReviewInputError extends Error {}

const stripBom = (t) => (t.charCodeAt(0) === 0xfeff ? t.slice(1) : t);

export function parseJsonText(text, label) {
  try {
    return JSON.parse(stripBom(text));
  } catch (e) {
    throw new ReviewInputError(`${label} is not valid JSON: ${e.message}`);
  }
}

const sortedEntries = (o) => Object.entries(o ?? {}).sort(([a], [b]) => (a < b ? -1 : 1));
const clauseShape = (r) => JSON.stringify([sortedEntries(r.when), r.then, r.status]);
const clauseFull = (r) => JSON.stringify([clauseShape(r), r.source]);

// Compare the clauses of the earlier approved candidate with the later policy.
// A clause with a new id but identical conditions, outcome and wording is a
// rename, not a change.
export function compareClauses(earlierRules, laterRules) {
  const before = new Map(earlierRules.map((r) => [r.id, r]));
  const after = new Map(laterRules.map((r) => [r.id, r]));
  const out = [];
  const unmatchedBefore = [];
  for (const r of earlierRules) {
    const l = after.get(r.id);
    if (!l) unmatchedBefore.push(r);
    else if (clauseFull(r) === clauseFull(l)) out.push({ kind: 'unchanged', id: r.id, before: r, after: l });
    else out.push({ kind: 'changed', id: r.id, before: r, after: l });
  }
  const added = laterRules.filter((r) => !before.has(r.id));
  for (const r of unmatchedBefore) {
    const idx = added.findIndex((l) => clauseFull(l) === clauseFull(r));
    if (idx >= 0) {
      const [l] = added.splice(idx, 1);
      out.push({ kind: 'renamed', id: l.id, before: r, after: l });
    } else out.push({ kind: 'removed', id: r.id, before: r, after: null });
  }
  for (const l of added) out.push({ kind: 'added', id: l.id, before: null, after: l });
  return out;
}

// engine = { preparePolicy }. Throws ReviewInputError with a readable message
// for unreadable input, passing along the engine's own diagnostics.
export function runReview({ previousText, laterText }, engine) {
  const previous = parseJsonText(previousText, 'The earlier review');
  const later = parseJsonText(laterText, 'The later policy');
  let report;
  try {
    report = engine.preparePolicy(later).audit(previous);
  } catch (e) {
    if (e && e.name === 'AuditInputError') throw new ReviewInputError(e.message);
    throw e;
  }

  // Where each earlier promise came from: ask the engine to evaluate the
  // earlier approved candidate itself.
  const earlier = {};
  try {
    const own = engine.preparePolicy({ book: previous.candidate.book }).audit(previous);
    for (const c of own.cases) earlier[c.id] = c.deciding;
  } catch {
    // Earlier clauses stay unavailable; the screen says so.
  }

  const clauses = compareClauses(previous.candidate?.book?.rules ?? [], later.book?.rules ?? []);
  const rows = report.cases.map((c) => ({ ...c, info: statusInfo(c.status), earlier: earlier[c.id] ?? null }));
  const counts = {};
  for (const r of rows) counts[r.status] = (counts[r.status] ?? 0) + 1;
  return {
    previous,
    later,
    report,
    rows,
    fix: rows.filter((r) => r.info.side === 'fix'),
    protect: rows.filter((r) => r.info.side === 'protect'),
    clauses,
    earlier,
    counts,
  };
}

// Plain-language notes on how the clauses behind one case differ between the
// earlier approved candidate and the later policy.
export function changeNotes(row, review) {
  const byId = new Map(review.clauses.map((c) => [c.id, c]));
  const renamedFrom = new Map(review.clauses.filter((c) => c.kind === 'renamed').map((c) => [c.before.id, c]));
  const notes = [];
  for (const x of row.earlier ?? []) {
    const c = byId.get(x.id);
    const moved = renamedFrom.get(x.id);
    if (moved) notes.push({ text: `Earlier clause ${x.id} is now ${moved.id}, with the same wording and effect.` });
    else if (c?.kind === 'changed') notes.push({ text: `Earlier clause ${x.id} was edited.`, before: c.before.source, after: c.after.source });
    else if (!c || c.kind === 'removed') notes.push({ text: `Earlier clause ${x.id} no longer exists in the later policy.`, before: x.source });
  }
  for (const x of row.deciding) {
    const c = byId.get(x.id);
    if (c?.kind === 'added') notes.push({ text: `Later clause ${x.id} is new since the earlier review.`, after: x.source });
    else if (c?.kind === 'changed') notes.push({ text: `Later clause ${x.id} was edited.`, before: c.before.source, after: c.after.source });
    else if (c?.kind === 'renamed') notes.push({ text: `Later clause ${x.id} was renamed from ${c.before.id}. Wording and effect are unchanged.` });
  }
  return notes;
}

export const needsConfirmation = (review, decisions) =>
  review.fix.filter((r) => !decisions[r.id]?.confirmedAt);
