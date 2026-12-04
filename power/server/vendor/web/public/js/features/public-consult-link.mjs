// Public consult share links: pure, browser-safe, no DOM (also imported by Node tests).
//
//   <origin>/consult#loom-case/v1/interview/<encoded payload>/<digest>
//
// payload  = { book, revision, detail, facts }, written as compact JSON with the keys in that order and
//            the fact keys sorted. `revision` is the catalog SHA-256 of the book. The payload text is
//            carried in one of two encodings, and a receiver accepts both:
//            - percent (what buildFragment writes): encodeURIComponent of the payload text, so every byte that is
//              not an unreserved character is %XX. Links look like %7B%22book%22%3A%22airline-refunds%22...
//            - base64url (legacy, read only): the unpadded base64url of the UTF-8 bytes. Earlier screens wrote it.
//            Each encoding is accepted only in its canonical form: re-encoding the decoded text must give
//            back exactly the text in the link. The whole fragment, prefix and digest included, is at most
//            4096 characters.
// digest   = lowercase hex SHA-256 of the UTF-8 compact JSON array
//            ["v1", "interview", <payload text as a JSON string>, <evidence>]
//            where <evidence> is the exact `result` object the consult returns for the payload. Both
//            encodings give the same digest for the same payload.
// A receiver never trusts the digest: it re-evaluates the payload itself and recomputes the digest.
import { sha256Hex } from '../lib/sha256.mjs';

export const LINK_PREFIX = 'loom-case/v1/interview/';
export const DETAILS = Object.freeze(['outcome', 'winners', 'trace']);
/** Limit on the whole fragment: the prefix, the encoded payload, the separator and the digest. */
export const MAX_FRAGMENT_CHARS = 4096;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
// Characters that encodeURIComponent leaves alone, and %XX escapes in its upper-case form.
const PERCENT_SHAPE = /^(?:%[0-9A-F]{2}|[A-Za-z0-9\-_.!~*'()])+$/;

export class LinkError extends Error {
  constructor(code, message) { super(message); this.name = 'LinkError'; this.code = code; }
}
const bad = (code, message) => { throw new LinkError(code, message); };

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function b64urlEncode(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlDecode(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) bad('bad_encoding', 'The payload is not unpadded base64url.');
  let bin;
  try { bin = atob(text.replace(/-/g, '+').replace(/_/g, '/')); } catch { bad('bad_encoding', 'The payload is not valid base64url.'); }
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  let out;
  try { out = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { bad('bad_encoding', 'The payload is not valid UTF-8.'); }
  if (b64urlEncode(out) !== text) bad('bad_encoding', 'The payload is not canonical base64url.');
  return out;
}

/** Percent-escaped payload text (the historic form). Only the canonical encodeURIComponent form is accepted. */
export function percentDecode(text) {
  if (typeof text !== 'string' || !PERCENT_SHAPE.test(text)) bad('bad_encoding', 'The payload is not percent-escaped text.');
  let out;
  try { out = decodeURIComponent(text); } catch { bad('bad_encoding', 'The payload has a broken percent escape.'); }
  if (encodeURIComponent(out) !== text) bad('bad_encoding', 'The payload is not canonically percent-escaped.');
  return out;
}

/** Payload text from either encoding: percent escapes mean the historic form, anything else base64url. */
export function decodePayload(encoded) {
  return encoded.includes('%') ? percentDecode(encoded) : b64urlDecode(encoded);
}

/** The payload in canonical key order. Does not validate values. */
export function canonicalPayload({ book, revision, detail, facts }) {
  const sorted = {};
  for (const k of Object.keys(facts ?? {}).sort()) sorted[k] = facts[k];
  return { book, revision, detail, facts: sorted };
}

export const payloadText = (payload) => JSON.stringify(canonicalPayload(payload));

/** Digest of a payload and the exact evidence (the consult `result`). */
export function interviewDigest(payload, evidence) {
  return sha256Hex(JSON.stringify(['v1', 'interview', payloadText(payload), evidence]));
}

export function buildFragment(payload, evidence) {
  const fragment = `${LINK_PREFIX}${encodeURIComponent(payloadText(payload))}/${interviewDigest(payload, evidence)}`;
  if (fragment.length > MAX_FRAGMENT_CHARS) bad('too_large', `The share link would be longer than ${MAX_FRAGMENT_CHARS} characters.`);
  return fragment;
}

export function buildLink(origin, payload, evidence) {
  return `${String(origin).replace(/\/+$/, '')}/consult#${buildFragment(payload, evidence)}`;
}

/** True when a location hash is an interview link (valid or not). */
export const isInterviewHash = (hash) => String(hash ?? '').replace(/^#/, '').startsWith(LINK_PREFIX);

/**
 * Strictly parse a location hash. Throws LinkError for anything but one canonical interview link.
 * Checks the shape only; use checkRegistered() to bind it to registered content.
 * @returns {{ payload:{book,revision,detail,facts}, text:string, digest:string }}
 */
export function parseLink(hash) {
  const raw = String(hash ?? '').replace(/^#/, '');
  if (!raw.startsWith(LINK_PREFIX)) bad('not_interview_link', 'This is not a public consult link.');
  if (raw.length > MAX_FRAGMENT_CHARS) bad('too_large', `The consult link is longer than ${MAX_FRAGMENT_CHARS} characters.`);
  const parts = raw.slice(LINK_PREFIX.length).split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) bad('bad_shape', 'A consult link has exactly a payload and a digest.');
  const [encoded, digest] = parts;
  if (!/^[0-9a-f]{64}$/.test(digest)) bad('bad_digest', 'The digest must be 64 lowercase hex characters.');
  const text = decodePayload(encoded);
  let payload;
  try { payload = JSON.parse(text); } catch { bad('bad_payload', 'The payload is not valid JSON.'); }
  if (!isPlain(payload) || Array.isArray(payload)) bad('bad_payload', 'The payload must be an object.');
  const keys = Object.keys(payload).join(',');
  if (keys !== 'book,revision,detail,facts') bad('bad_payload', 'The payload must be exactly book, revision, detail, facts.');
  if (typeof payload.book !== 'string' || !SLUG.test(payload.book)) bad('bad_payload', 'book must be a catalog slug.');
  if (typeof payload.revision !== 'string' || !/^[0-9a-f]{64}$/.test(payload.revision)) bad('bad_payload', 'revision must be a 64-character SHA-256.');
  if (!DETAILS.includes(payload.detail)) bad('bad_payload', `detail must be one of ${DETAILS.join(', ')}.`);
  if (!isPlain(payload.facts) || Array.isArray(payload.facts)) bad('bad_payload', 'facts must be an object.');
  for (const v of Object.values(payload.facts)) if (typeof v !== 'string' && typeof v !== 'boolean') bad('bad_payload', 'Every fact must be text or true/false.');
  if (JSON.stringify(payload) !== text || payloadText(payload) !== text) bad('not_canonical', 'The payload is not in canonical form.');
  return { payload, text, digest };
}

/**
 * Bind a parsed payload to registered content: the book must be listed, the revision must be its current
 * revision, and every fact must be a known input with one of its exact values.
 * @param {object} payload
 * @param {{slug:string, revision:string, inputs:Object<string,Array>}[]} books the registered books
 * @returns the registered book entry
 */
export function checkRegistered(payload, books) {
  const book = books.find((b) => b.slug === payload.book);
  if (!book) bad('unknown_book', `"${payload.book}" is not a registered rule book.`);
  if (book.revision !== payload.revision) bad('stale_revision', `The link names a different revision of ${book.slug} than the one registered here.`);
  for (const [k, v] of Object.entries(payload.facts)) {
    if (!Object.hasOwn(book.inputs, k)) bad('unknown_field', `"${k}" is not an input of ${book.slug}.`);
    if (!book.inputs[k].includes(v)) bad('value_out_of_domain', `${k} does not accept ${JSON.stringify(v)}.`);
  }
  return book;
}

/**
 * Verify a link by re-evaluating it. `evaluate(payload)` must ask the real consult API without any cache and
 * resolve to the verify reply ({ book, revision, detail, facts, result, check? }). The verdict is returned only
 * when the reply echoes the payload, an independent engine agrees (`check.ok`), and the digest recomputed from
 * the fresh evidence equals the link's digest. Anything else throws LinkError: no verdict.
 */
export async function verifyLink(hash, books, evaluate) {
  const link = parseLink(hash);
  checkRegistered(link.payload, books);
  let reply;
  try { reply = await evaluate(link.payload); } catch (e) {
    if (e instanceof LinkError) throw e;
    bad('evaluation_failed', `The consult could not be re-evaluated: ${e?.message ?? e}`);
  }
  if (!reply || !reply.result || reply.book !== link.payload.book || reply.revision !== link.payload.revision || reply.detail !== link.payload.detail || payloadText({ ...link.payload, facts: reply.facts ?? {} }) !== link.text) {
    bad('evaluation_mismatch', 'The re-evaluation does not answer the link’s payload.');
  }
  if (!reply.check || reply.check.ok !== true) bad('crosscheck_failed', 'The independent engine disagrees with the consult result.');
  const digest = interviewDigest(link.payload, reply.result);
  if (digest !== link.digest) bad('digest_mismatch', 'The link’s digest does not match the re-evaluated evidence.');
  return { payload: link.payload, digest, result: reply.result, check: reply.check };
}
