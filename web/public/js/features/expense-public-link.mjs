// Public expense links for the expense desk:
//
//   <origin>/expenses#loom-case/v1/expense/<percent-encoded payload>/<digest>
//
// payload  compact JSON {baseline, schedule, expense}, keys in that order.
//          baseline = lowercase hex SHA-256 of the compact JSON of a released schedule in its public key order
//          (version, terms, terms.meals then terms.lodging, each rateBps then capCents). For the bundled WL-2026.1 this
//          is 0febeee5042968b1a5fcd0a380295aea686d79e8b1df1b59d369996c49310e72.
//          schedule = the proposed schedule. A new link writes it in issue order (version, terms, terms.meals then
//          terms.lodging, each capCents then rateBps). A verified link may carry the fields in either order.
//          expense = the receipt, in the key order it was written.
// digest   lowercase hex SHA-256 of the compact JSON array ["v1","expense",<payload text>,<compare>]. <payload text> is
//          the payload as one JSON string; <compare> is the public four-line comparison object that
//          compareReimbursements(baseline, schedule, expense) returns, in the order it returns its keys.
//
// Nothing here is trusted from the link. Verifying decodes the payload, finds the baseline among the released schedules
// by digest, recomputes the comparison and the digest, and refuses any difference. A digest is not a signature: anyone
// can write a new, consistent link. It detects accidental change and edits.
//
// Browser safe and DOM free. `core` is the loaded expense library (expenses/src/index.mjs). Nothing is fetched.

export const PUBLIC_LINK_ROUTE = 'loom-case/v1/expense/';
export const PUBLIC_LINK_MAX_CHARS = 64 * 1024;
export const PUBLIC_LINK_VERSION = 'v1';
const PAYLOAD_KEYS = ['baseline', 'schedule', 'expense'];
const HEX = /^[0-9a-f]{64}$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The link starting at `loom-case/v1/expense/` inside a hash, URL or pasted text, or null. */
export function findPublicLink(text) {
  const s = String(text ?? '');
  const at = s.indexOf(PUBLIC_LINK_ROUTE);
  return at < 0 ? null : s.slice(at).trim();
}

/** True when the text carries a `#loom-case/v1/expense/...` link (and not a review file). */
export const isPublicLink = (text) => !String(text ?? '').trimStart().startsWith('{') && findPublicLink(text) !== null;

/** True when the text is a `#loom-case/v1/<package>` link: a case package, not an expense or an interview link. */
export function isPackageLink(text) {
  const s = String(text ?? '');
  return !s.trimStart().startsWith('{') && s.includes('loom-case/v1/') && !s.includes(PUBLIC_LINK_ROUTE) && !s.includes('loom-case/v1/interview/');
}

/** A validated schedule in the public key order, whatever order the input was written in. */
export function publicOrder(core, schedule) {
  const s = core.validateSchedule(schedule);
  return {
    version: s.version,
    terms: {
      meals: { rateBps: s.terms.meals.rateBps, capCents: s.terms.meals.capCents },
      lodging: { rateBps: s.terms.lodging.rateBps, capCents: s.terms.lodging.capCents },
    },
  };
}

/** A validated schedule in the order new links are issued: capCents then rateBps for meals and lodging. */
export function issueOrder(core, schedule) {
  const s = core.validateSchedule(schedule);
  return {
    version: s.version,
    terms: {
      meals: { capCents: s.terms.meals.capCents, rateBps: s.terms.meals.rateBps },
      lodging: { capCents: s.terms.lodging.capCents, rateBps: s.terms.lodging.rateBps },
    },
  };
}

/** A validated receipt in the public key order. */
export function publicExpense(core, receipt) {
  const e = core.validateReceipt(receipt);
  return { disruption: e.disruption, expenseType: e.expenseType, claimedCents: e.claimedCents, voucherCents: e.voucherCents };
}

/** SHA-256 of a schedule's compact JSON exactly as the object is ordered. Pass publicOrder() output for a baseline. */
export const scheduleDigest = (core, schedule) => core.sha256Hex(JSON.stringify(schedule));

/** The digest of a link: SHA-256 of compact ["v1","expense",payloadText,compare]. */
export const linkDigest = (core, payloadText, compare) => core.sha256Hex(JSON.stringify([PUBLIC_LINK_VERSION, 'expense', payloadText, compare]));

/** The released schedule with the same content as `schedule`, or null. Compared by value, not by key order. */
export function releasedMatch(core, schedule) {
  const want = core.canonicalJson(core.validateSchedule(schedule));
  return core.BUNDLED_SCHEDULES.find((s) => core.canonicalJson(s) === want) ?? null;
}

/**
 * Write a public link for a receipt priced under a proposed schedule against a released baseline.
 * `base` must have the content of a released schedule. Throws ExpenseError PUBLIC_BASE otherwise, or the library's
 * INVALID_* / SAME_VERSION_CHANGED errors.
 * @returns {{ link, fragment, url, digest, payloadText, baseline, compare }}
 */
export function buildPublicLink(core, { base, proposed, receipt }, { origin = '', path = '/expenses' } = {}) {
  const released = releasedMatch(core, base);
  if (!released) {
    throw new core.ExpenseError('PUBLIC_BASE',
      `A public link needs a released schedule as its base (${core.BUNDLED_SCHEDULES.map((s) => s.version).join(' or ')}). Reset the base schedule, or share a review link or file instead.`);
  }
  const baseline = publicOrder(core, released);
  const schedule = issueOrder(core, proposed);
  const expense = publicExpense(core, receipt);
  const compare = core.compareReimbursements(baseline, schedule, expense);
  const payloadText = JSON.stringify({ baseline: scheduleDigest(core, baseline), schedule, expense });
  const digest = linkDigest(core, payloadText, compare);
  const link = `${PUBLIC_LINK_ROUTE}${encodeURIComponent(payloadText)}/${digest}`;
  return { link, fragment: `#${link}`, url: `${origin}${path}#${link}`, digest, payloadText, baseline: released, compare };
}

const refusal = (name, detail) => { const e = new Error(detail); e.check = name; return e; };

/** Strict shape parse of a link, URL or fragment. Throws an Error with `.check === 'link'`. */
export function parsePublicLink(text) {
  const raw = String(text ?? '').trim();
  if (raw.length > PUBLIC_LINK_MAX_CHARS) throw refusal('link', 'The expense link is longer than the allowed size.');
  const link = findPublicLink(raw);
  if (!link) throw refusal('link', `Not a #${PUBLIC_LINK_ROUTE} link.`);
  const parts = link.slice(PUBLIC_LINK_ROUTE.length).split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) throw refusal('link', 'An expense link has exactly a payload and a digest.');
  const [encoded, digest] = parts;
  if (!HEX.test(digest)) throw refusal('link', 'The digest of an expense link is 64 lowercase hex characters.');
  let payloadText;
  try { payloadText = decodeURIComponent(encoded); } catch { throw refusal('link', 'The expense payload is not valid percent-encoding.'); }
  let payload;
  try { payload = JSON.parse(payloadText); } catch { throw refusal('link', 'The expense payload is not JSON.'); }
  if (!isObj(payload)) throw refusal('link', 'The expense payload must be an object.');
  const keys = Object.keys(payload);
  if (keys.length !== PAYLOAD_KEYS.length || !PAYLOAD_KEYS.every((k, i) => keys[i] === k)) throw refusal('link', `The expense payload has exactly ${PAYLOAD_KEYS.join(', ')}, in that order.`);
  if (JSON.stringify(payload) !== payloadText) throw refusal('link', 'The expense payload is not compact JSON.');
  if (typeof payload.baseline !== 'string' || !HEX.test(payload.baseline)) throw refusal('link', 'baseline is the 64-character SHA-256 of a released schedule.');
  if (!isObj(payload.schedule) || !isObj(payload.expense)) throw refusal('link', 'schedule and expense must be objects.');
  return { payload, payloadText, digest };
}

/**
 * Verify a public link from scratch. Never throws for a bad link.
 * @returns {{ ok, refused: string[], checks: {name, ok, detail}[], payload?, baseline?, compare?, digest? }}
 *   `baseline` is the released schedule the link names. `refused` lists the failed checks: link, baseline, compare, digest.
 */
export function verifyPublicLink(core, text) {
  const checks = [];
  const refused = [];
  const add = (name, ok, detail) => { checks.push({ name, ok, detail }); if (!ok) refused.push(name); return ok; };
  const done = (extra = {}) => ({ ok: refused.length === 0 && checks.length > 0, refused, checks, ...extra });
  let parsed;
  try { parsed = parsePublicLink(text); } catch (e) {
    if (!e.check) throw e;
    add('link', false, e.message);
    return done();
  }
  const { payload, payloadText, digest: claimed } = parsed;
  add('link', true, 'A well-formed expense link with a compact payload.');
  const baseline = core.BUNDLED_SCHEDULES.find((s) => scheduleDigest(core, publicOrder(core, s)) === payload.baseline) ?? null;
  if (!add('baseline', baseline !== null, baseline ? `The baseline is the released schedule ${baseline.version}.` : 'The baseline digest names no released schedule.')) return done({ payload });
  let compare;
  try { compare = core.compareReimbursements(publicOrder(core, baseline), payload.schedule, payload.expense); } catch (e) {
    if (!core.isExpenseError(e)) throw e;
    add('compare', false, `The comparison cannot be recomputed: ${e.code}: ${e.message}`);
    return done({ payload, baseline });
  }
  add('compare', true, `Recomputed the four public lines: ${compare.before.payableCents} to ${compare.after.payableCents} cents.`);
  const digest = linkDigest(core, payloadText, compare);
  add('digest', digest === claimed, digest === claimed
    ? 'The link digest equals the digest of the recomputed comparison.'
    : `The link says ${claimed.slice(0, 12)}, the recomputed comparison hashes to ${digest.slice(0, 12)}. The link or its evidence was changed after it was made.`);
  return done({ payload, baseline, compare, digest });
}
