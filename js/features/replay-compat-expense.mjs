// Historic expense comparison links. Browser and Node safe; the expense ledger is injected, nothing is fetched here.
//
//   <origin>/expenses#loom-case/v1/expense/<percent-encoded payload>/<digest>
//
// payload  compact JSON {baseline, schedule, expense}, keys in that order.
//          baseline = lowercase hex SHA-256 of the compact JSON of the baseline schedule in its original key order
//          (the released WL-2026.1 schedule: version, terms{meals{rateBps, capCents}, lodging{rateBps, capCents}}).
//          schedule = the proposed schedule, expense = the expense, both exactly as written in the payload.
// digest   lowercase hex SHA-256 of the compact JSON array ["v1", "expense", <payload text>, <compare>], where
//          <compare> is the public compare response of expenses/src/public-ledger.mjs compareReimbursements(baseline,
//          schedule, expense).
//
// The digest is never trusted: the receiver decodes the payload, finds the baseline among the known schedules by
// its digest, recomputes the comparison with the ledger and recomputes the digest. A base64url case package is a
// different route (#loom-case/v1/<package>) and never reaches this decoder; an interview link
// (#loom-case/v1/interview/...) belongs to the public consult API.
import { sha256Hex } from '../lib/sha256.mjs';
import { ReplayError } from './replay-compat-engine.mjs';

export const RC_EXPENSE_PREFIX = 'loom-case/v1/expense/';
export const RC_EXPENSE_FORMAT = 'loom-expense-link/v1';
export const RC_EXPENSE_MAX_CHARS = 64 * 1024;
const PAYLOAD_KEYS = ['baseline', 'schedule', 'expense'];
const HEX = /^[0-9a-f]{64}$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const fail = (code, message, details) => { throw new ReplayError(code, message, details); };

/** SHA-256 of a schedule's compact JSON in the order its properties were written. */
export const rcScheduleDigest = (schedule) => sha256Hex(JSON.stringify(schedule));

/** The digest of a link: ["v1", "expense", payloadText, compare]. */
export const rcExpenseDigest = (payloadText, compare) => sha256Hex(JSON.stringify(['v1', 'expense', payloadText, compare]));

function checkLedger(ledger) {
  if (!ledger || typeof ledger.compareReimbursements !== 'function' || !Array.isArray(ledger.BUNDLED_SCHEDULES)) {
    throw new TypeError('An expense ledger with compareReimbursements and BUNDLED_SCHEDULES (expenses/src/index.mjs) is required.');
  }
  return ledger;
}

/** Known baselines by digest: the released schedules exactly as the ledger publishes them. */
function baselines(ledger) {
  return new Map(ledger.BUNDLED_SCHEDULES.map((s) => [rcScheduleDigest(s), s]));
}

/** Strict shape parse. Accepts a whole URL, `#loom-case/v1/expense/...` or the bare route. */
export function rcParseExpenseLink(text) {
  const s = String(text ?? '').trim();
  if (s.length > RC_EXPENSE_MAX_CHARS) fail('link-too-large', 'The expense link is longer than the allowed size.');
  const at = s.indexOf(RC_EXPENSE_PREFIX);
  if (at < 0) fail('bad-link', `Not a #${RC_EXPENSE_PREFIX} link.`);
  const parts = s.slice(at + RC_EXPENSE_PREFIX.length).split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) fail('bad-link', 'An expense link has exactly a payload and a digest.');
  const [encoded, digest] = parts;
  if (!HEX.test(digest)) fail('bad-link', 'The digest of an expense link is 64 lowercase hex characters.');
  let payloadText;
  try { payloadText = decodeURIComponent(encoded); } catch { fail('bad-link', 'The expense payload is not valid percent-encoding.'); }
  let payload;
  try { payload = JSON.parse(payloadText); } catch { fail('bad-link', 'The expense payload is not JSON.'); }
  if (!isObj(payload)) fail('bad-link', 'The expense payload must be an object.');
  const keys = Object.keys(payload);
  if (keys.length !== PAYLOAD_KEYS.length || !PAYLOAD_KEYS.every((k, i) => keys[i] === k)) fail('bad-link', `The expense payload has exactly ${PAYLOAD_KEYS.join(', ')}, in that order.`);
  if (JSON.stringify(payload) !== payloadText) fail('bad-link', 'The expense payload is not compact JSON.');
  if (typeof payload.baseline !== 'string' || !HEX.test(payload.baseline)) fail('bad-link', 'baseline is the 64-character SHA-256 of the baseline schedule.');
  if (!isObj(payload.schedule) || !isObj(payload.expense)) fail('bad-link', 'schedule and expense must be objects.');
  const before = s.slice(0, at).replace(/#$/, '');
  const m = /\/(consult|expenses)\/?$/.exec(before);
  return { route: m ? m[1] : null, payload, payloadText, digest };
}

/**
 * Verify an expense link from scratch.
 * @returns {{ok, status, refused:string[], checks:{name,ok,detail}[], payload?, baseline?, compare?, digest?}}
 */
export function rcVerifyExpenseLink(text, { ledger } = {}) {
  checkLedger(ledger);
  const checks = [];
  const refused = [];
  const add = (name, ok, detail) => { checks.push({ name, ok, detail }); if (!ok) refused.push(name); return ok; };
  const done = (extra = {}) => ({ ok: checks.length > 0 && refused.length === 0, format: RC_EXPENSE_FORMAT, kind: 'expense', refused, checks, ...extra });
  let link;
  try { link = rcParseExpenseLink(text); } catch (e) {
    if (!(e instanceof ReplayError)) throw e;
    add('link', false, e.message);
    return done();
  }
  add('link', true, 'A well-formed expense comparison link with a compact payload.');
  const known = baselines(ledger);
  const baseline = known.get(link.payload.baseline);
  if (!add('baseline', Boolean(baseline), baseline ? `The baseline is the released schedule ${baseline.version}.` : 'The baseline digest names no released schedule.')) return done({ payload: link.payload });
  let compare;
  try { compare = JSON.parse(JSON.stringify(ledger.compareReimbursements(baseline, link.payload.schedule, link.payload.expense))); } catch (e) {
    add('compare', false, `The comparison cannot be recomputed: ${e.code ? `${e.code}: ` : ''}${e.message}`);
    return done({ payload: link.payload });
  }
  add('compare', true, `Recomputed with expenses/src/public-ledger.mjs: ${compare.before.payableCents} -> ${compare.after.payableCents} cents.`);
  const digest = rcExpenseDigest(link.payloadText, compare);
  add('digest', digest === link.digest, digest === link.digest ? 'The link digest equals the digest of the recomputed comparison.' : `The link says ${link.digest.slice(0, 12)}, the recomputed comparison hashes to ${digest.slice(0, 12)}. The link or its evidence was changed.`);
  return done({ payload: link.payload, baseline: baseline.version, compare, digest, route: link.route });
}

/** Write an expense link (for tests and outward handoff). The schedule and expense keep their property order. */
export function rcExpenseLink({ baseline, schedule, expense }, { ledger, origin = '' } = {}) {
  checkLedger(ledger);
  const base = baseline ?? ledger.BUNDLED_SCHEDULES[0];
  const payloadText = JSON.stringify({ baseline: rcScheduleDigest(base), schedule, expense });
  const compare = JSON.parse(JSON.stringify(ledger.compareReimbursements(base, schedule, expense)));
  return `${origin}/expenses#${RC_EXPENSE_PREFIX}${encodeURIComponent(payloadText)}/${rcExpenseDigest(payloadText, compare)}`;
}
