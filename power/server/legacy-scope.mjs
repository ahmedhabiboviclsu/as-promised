// The published teach_exception document and its question ids.
//
// finite/scope-fast.mjs (the project's deterministic scope engine) does the teaching; nothing here decides which
// scope fits. This module gives the engine's answer its published shape and binds each question to its place.
//
//   question   { status: 'question', baseline, modeled, viable, answered, fieldLabels,
//                question: { id, prompt, facts, keep, apply, keepScopes, applyScopes, before, after } }
//   agreed     { status: 'agreed', baseline, modeled, viable, answered, fieldLabels, when, changed, preserved, changes, offset, next_offset }
//   satisfied | impossible | unmodeled | ambiguous     the same header, a reason, and no question
//
// `viable` is the number of scopes still possible after the answers so far. `keep` is the outcome the case has today,
// `apply` the outcome the owner asked for; `keepScopes` and `applyScopes` are how many viable scopes remain after each answer.
//
// Public serialization (all SHA-256 are lowercase hex of the UTF-8 text; JSON is compact, in the order written):
//   baseline   the version of the checked book: SHA-256 of JSON [book, markdown], the book exactly as the owner wrote it
//              and its labeled Markdown with CRLF read as LF. This is the review's own version id.
//   facts key  the text of JSON [[field, value], ...] with the pairs sorted by field name (canonical field names)
//   context 0  SHA-256 of JSON ['loom-scope-interview-1', baseline, fix facts key, preserve facts key, expected, incumbent rule id]
//   question   SHA-256 of JSON [context, assignment index in the full Cartesian book (declared field order, last field
//              fastest), question facts key, outcome the case has today]
//   next ctx   the text of JSON [previous question id, boolean answer]. It is the plain text, with no further digest.
// A question id therefore binds the book and its Markdown, the scenario and every earlier answer. An answer names the
// question it answers ({ question_id, change }); an id that is not the open one is refused.
import { createHash } from 'node:crypto';
import { ToolError, isObject } from './errors.mjs';
import { declaredOrder, domainOf, indexOfFacts, factsAtIndex, sortedOrder } from './legacy-alias.mjs';

export const SCOPE_PAGE = 10;
export const PROTOCOL = 'loom-scope-interview-1';
const DIGEST = /^[0-9a-f]{64}$/;
export const isQuestionDigest = (v) => typeof v === 'string' && DIGEST.test(v);

const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const byCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const fieldsOf = (book) => Object.keys(book.inputs);

/** The version id of a checked book with its Markdown: the book as the owner wrote it, then the Markdown with CRLF as LF. */
export const versionId = (book, markdown) => sha(JSON.stringify([book, typeof markdown === 'string' ? markdown.replace(/\r\n/g, '\n') : '']));

/** The text of the [field, value] pairs of `facts`, sorted by field name. */
export const factsKey = (facts) => JSON.stringify(Object.entries(facts).sort(([a], [b]) => byCode(a, b)));

const incumbentId = (incumbent) => (Array.isArray(incumbent) ? (incumbent.length === 1 ? incumbent[0] : [...incumbent].sort(byCode)) : incumbent);

/** The context before the first question: the version of the book and the whole scenario. */
export const openingContext = ({ baseline, fix, preserve, expected, incumbent }) =>
  sha(JSON.stringify([PROTOCOL, baseline, factsKey(fix), factsKey(preserve), expected, incumbentId(incumbent)]));

export const questionId = (context, index, facts, before) => sha(JSON.stringify([context, index, factsKey(facts), before]));
export const nextContext = (id, change) => JSON.stringify([id, change]);

/**
 * Facts may name a field by its displayed label (book.fieldLabels). The canonical field name is used from here on.
 * A key that is both a field and another field's label, or a label two fields share, is ambiguous and refused.
 */
export function canonicalFacts(book, facts, what) {
  const fields = fieldsOf(book);
  const labels = isObject(book.fieldLabels) ? book.fieldLabels : {};
  const out = {};
  for (const [key, value] of Object.entries(facts)) {
    const hits = [...new Set([...fields.filter((f) => f === key), ...fields.filter((f) => typeof labels[f] === 'string' && labels[f] === key)])];
    if (hits.length > 1) {
      throw new ToolError('INVALID_INPUT', `\`${what}\`: "${key}" is ambiguous; it names ${hits.map((h) => `"${h}"`).join(' and ')}. Use the canonical field name.`, { code: 'ambiguous-field-label', key, fields: hits });
    }
    const field = hits[0] ?? key;
    if (Object.hasOwn(out, field)) {
      throw new ToolError('INVALID_INPUT', `\`${what}\` gives "${field}" twice (by its name and by its label)`, { code: 'duplicate-field', field });
    }
    out[field] = value;
  }
  return out;
}

/**
 * Answers that name their question by id: each must be the id of the question the engine asks after the answers before it.
 * `iv` is the interview in declared order (legacy-alias.mjs). Returns { history: [{ index, change }], context } where
 * `context` is the one the next question is asked in.
 */
export function replayAnswers(iv, opening, answers) {
  const history = [];
  let context = opening;
  answers.forEach((a, i) => {
    const open = iv.inspect(history).question;
    if (open === null) {
      throw new ToolError('INVALID_INPUT', `\`answers[${i}]\`: no question is open after ${i} answer(s). The interview has nothing left to ask, so this answer is out of order.`, { code: 'out-of-order', position: i });
    }
    const id = questionId(context, open.index, open.facts, open.before);
    if (a.question_id !== id) {
      throw new ToolError('INVALID_INPUT', `\`answers[${i}].question_id\` is not the id of the open question. An answer names the question it answers, in the order they were asked; ids are never reused across scenarios, books, sources or histories.`, { code: 'wrong-question', position: i });
    }
    history.push({ index: open.index, change: a.change });
    context = nextContext(id, a.change);
  });
  return { history, context };
}

/**
 * The context after answers given by assignment number rather than by question id. It exists only while every answer
 * was the one to the question that was open; once an answer claims another assignment there is no id to build on (null).
 */
export function contextOfHistory(iv, opening, history) {
  let context = opening;
  const seen = [];
  for (const h of history) {
    if (context === null) return null;
    const open = iv.inspect(seen).question;
    if (open === null || open.index !== h.index) return null;
    context = nextContext(questionId(context, open.index, open.facts, open.before), h.change);
    seen.push(h);
  }
  return context;
}

/** Convert answers between the engine's two numberings (sorted field names, declared field order), by their facts. */
export function convertHistory(book, history, from, to) {
  const order = { declared: declaredOrder(book), sorted: sortedOrder(book) };
  return history.map((h) => ({ index: indexOfFacts(book, order[to], factsAtIndex(book, order[from], h.index)), change: h.change }));
}

const rankOf = (book) => {
  const order = fieldsOf(book);
  const domains = order.map((f) => domainOf(book.inputs[f]));
  return (facts) => order.map((f, i) => domains[i].indexOf(facts[f]));
};
const compareRanks = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; };
const inDeclaredOrder = (book, facts) => Object.fromEntries(fieldsOf(book).filter((f) => Object.hasOwn(facts, f)).map((f) => [f, facts[f]]));

/** How many viable scopes each answer to the open question keeps. The engine counts behaviours; scopes that behave alike are one behaviour. */
function scopeSplit(now, q) {
  const groups = now.candidates ?? [];
  if (now.scopeCount === now.candidateCount || groups.length === 0 || groups.some((g) => g.impact.truncated)) return { applyScopes: q.change, keepScopes: q.keep };
  const applyScopes = groups.filter((g) => g.impact.indices.includes(q.index)).reduce((n, g) => n + 1 + g.equivalentScopes, 0);
  return { applyScopes, keepScopes: now.scopeCount - applyScopes };
}

/**
 * The published document of an interview at `history`. `iv` is the interview in declared order; `context` is the one the
 * open question is asked in (null when the answers were not each to the open question, which leaves the question without an id).
 */
export function scopeDocument({ book, iv, baseline, context, history, offset = 0 }) {
  const fields = fieldsOf(book);
  const labels = isObject(book.fieldLabels) ? book.fieldLabels : {};
  const fieldLabels = Object.fromEntries(fields.map((f) => [f, typeof labels[f] === 'string' ? labels[f] : f]));
  const first = iv.inspect([]);
  const modeled = first.modeled ? fields.reduce((n, f) => n * domainOf(book.inputs[f]).length, 1) : 0;
  const now = iv.inspect(history, { detail: true });
  const state = !first.modeled ? 'unmodeled' : first.reason === 'satisfied' ? 'satisfied' : !now.viable ? 'impossible' : now.resolved ? 'agreed' : now.question ? 'question' : 'ambiguous';
  const common = { status: state, baseline, modeled, viable: now.scopeCount ?? 0, answered: history.length, fieldLabels };
  if (state === 'question') {
    const q = now.question;
    const facts = inDeclaredOrder(book, q.facts);
    const where = Object.entries(facts).map(([f, v]) => `${fieldLabels[f]} = ${v}`).join(', ');
    return {
      ...common,
      question: {
        ...(context === null ? {} : { id: questionId(context, q.index, facts, q.before) }),
        prompt: `When ${where}, should the decision change from ${q.before} to ${q.after}?`,
        facts,
        keep: q.before,
        apply: q.after,
        ...scopeSplit(now, q),
        before: q.before,
        after: q.after,
      },
      nextStep: 'Ask the OWNER this question, then call teach_exception again with the same arguments and { question_id: <question.id>, change: true|false } added to `answers`. Never answer for the owner.',
    };
  }
  if (state === 'agreed') {
    const group = (now.candidates ?? [])[0];
    const rank = rankOf(book);
    const rows = (group?.impact.changes ?? [])
      .map((c) => ({ facts: inDeclaredOrder(book, c.facts), before: c.before, after: c.after }))
      .sort((a, b) => compareRanks(rank(a.facts), rank(b.facts)));
    const changed = group?.impact.count ?? rows.length;
    const at = Math.min(offset, rows.length);
    const page = rows.slice(at, at + SCOPE_PAGE);
    return {
      ...common,
      when: inDeclaredOrder(book, now.proposal.scope ?? group?.scope ?? {}),
      changed,
      preserved: Math.max(0, modeled - changed),
      changes: page,
      offset,
      next_offset: at + SCOPE_PAGE < rows.length ? at + SCOPE_PAGE : null,
      proposal: { ruleId: now.proposal.ruleId, expected: now.proposal.expected, overrides: now.proposal.overrides, incumbents: now.proposal.incumbents },
      nextStep: 'The owner agrees on one scope. Nothing was changed or approved: building and approving the rule is a separate, human step outside this read-only tool.',
    };
  }
  return { ...common, reason: now.reason ?? first.reason ?? null, message: now.message ?? first.message ?? null, ...(now.blockers ? { blockers: now.blockers } : {}) };
}
