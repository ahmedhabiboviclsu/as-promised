// POST /api/chat logic: {booking, message} -> {booking, decision, outcome, label, mode, note}.
//
// Public success body:
//   booking   the selected booking, never one named in the message
//   decision  the complete decision for that booking under the repaired policy, the same object the desk view carries:
//             {kind, outcome, label, explanation, deciding, winners (citations), trace (in public id order),
//              counterfactual (the nearest one-fact change that gives a different outcome)}
//   outcome   the scalar outcome (a convenience copy of decision.outcome, e.g. "no_refund")
//   label     the published name of the outcome, e.g. "No refund"
//   mode      "form" when no provider was used or it failed in any way; "live" only when a provider returned a valid intent
//   note      human text built from the desk (never from model output)
// Errors are text: {error: "<sentence>", diagnostic: {code}}. The handler sets the status.
// The model's validator and error results stay in `meta` and are exposed only as response headers.
import { buildDesk } from './desk.mjs';
import { classifyOffline, classifyWithProvider } from './intent.mjs';
import { outcomeLabel } from './public.mjs';

export const MAX_MESSAGE_CHARS = 1000;
export const CHAT_LIMIT_PER_MINUTE = 10;
/** The public sentence of the chat's 429 refusal. It points to the booking form, which always works. */
export const CHAT_BUSY = 'Chat is busy. Use the booking form or try again in a minute.';
/** The public sentence for every input error of the chat (a 400). */
export const INPUT_HELP = 'Select a known booking and enter 1–1000 characters.';

export class InputError extends Error {
  constructor(code, message = INPUT_HELP, status = 400) { super(message); this.code = code; this.status = status; }
}

export function validateChatBody(body, model) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new InputError('bad_request');
  if (typeof body.booking !== 'string') throw new InputError('invalid_booking');
  const booking = model.bookings.find((b) => b.id === body.booking);
  if (!booking) throw new InputError('invalid_booking');
  if (typeof body.message !== 'string') throw new InputError('invalid_message');
  if (body.message.trim().length < 1) throw new InputError('invalid_message');
  if (body.message.length > MAX_MESSAGE_CHARS) throw new InputError('invalid_message');
  return { booking, message: body.message.trim() };
}

export function composeNote(intent, desk, { ignoredBookings = [] } = {}) {
  const id = desk.booking;
  const win = desk.winners[0];
  const ex = desk.exceptions;
  const label = (outcome) => outcomeLabel(outcome);
  let text;
  if (intent === 'reason') {
    text = win ? `${id} is decided by rule ${desk.deciding.join(', ')}: "${win.source}"` : `${id}: no rule gives a single decision.`;
  } else if (intent === 'exception') {
    if (!ex.ruleId) text = 'There is no exception rule to compare.';
    else if (ex.scopedApplies) text = `The corrected rule ${ex.ruleId} applies to ${id}: "${ex.scoped.source}"`;
    else text = `The corrected rule ${ex.ruleId} does not decide ${id}, so its outcome is the same as under the original policy.`;
    const broad = desk.results.broad;
    if (ex.broad && broad.outcome !== desk.outcome) text += ` A broad exception ("${ex.broad.source}") would instead give ${label(broad.outcome)}.`;
  } else {
    text = `${id} gets: ${desk.label}.`;
    if (desk.results.original.outcome !== desk.outcome) text += ` The original policy gave ${label(desk.results.original.outcome)}.`;
  }
  if (ignoredBookings.length) text += ` You asked about ${ignoredBookings.join(', ')}; this answer is only for the selected booking ${id}.`;
  return text;
}

export function otherBookingsMentioned(message, model, selectedId) {
  const known = new Set(model.bookings.map((b) => b.id));
  const found = new Set(message.toUpperCase().match(/\b[A-Z]{2}-\d{3}\b/g) ?? []);
  return [...found].filter((x) => x !== selectedId && known.has(x));
}

/**
 * @param {object} args
 * @param {object} args.body        parsed JSON body
 * @param {object} args.model       data model (see source.mjs)
 * @param {object|null} args.provider  { classify({message},{signal}) } or null for the form
 * @returns {Promise<{public: {booking, decision, outcome, label, mode, note}, meta: {mode, intent, degraded}}>}
 */
export async function answerChat({ body, model, provider = null, timeoutMs = 4000 }) {
  const { booking, message } = validateChatBody(body, model);
  const desk = buildDesk(model, booking.id);
  let intent;
  let native = 'offline';
  let degraded = null;
  if (provider) {
    const r = await classifyWithProvider(provider, { message }, { timeoutMs });
    if (r.intent) { intent = r.intent; native = 'model'; } else { native = 'fallback'; degraded = r.error.kind; }
  }
  const used = intent ?? classifyOffline(message);
  const note = composeNote(used, desk, { ignoredBookings: otherBookingsMentioned(message, model, booking.id) });
  return {
    public: {
      booking: booking.id,
      decision: desk.decision,
      outcome: desk.outcome,
      label: desk.label,
      mode: native === 'model' ? 'live' : 'form',
      note,
    },
    meta: { mode: native, intent: used, degraded },
  };
}

/** Fixed-window limiter per key with a bounded number of tracked keys. */
export function createRateLimiter({ limit = CHAT_LIMIT_PER_MINUTE, windowMs = 60_000, maxKeys = 1000, now = Date.now } = {}) {
  const hits = new Map();
  return {
    check(key) {
      const t = now();
      if (hits.size >= maxKeys) {
        for (const [k, v] of hits) if (t - v.start >= windowMs) hits.delete(k);
        while (hits.size >= maxKeys) hits.delete(hits.keys().next().value);
      }
      let e = hits.get(key);
      if (!e || t - e.start >= windowMs) { e = { start: t, count: 0 }; hits.set(key, e); }
      e.count += 1;
      if (e.count > limit) return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((e.start + windowMs - t) / 1000)) };
      return { ok: true };
    },
    size: () => hits.size,
  };
}
