// Compact case code: partial facts and a goal packed into a few bytes, bound to one exact policy by a 128-bit tag.
// Browser-safe and pure.
//
//   encodeCase(policy, { facts, goal }, context) -> "<base64url>"        (24 characters for a library case)
//   decodeCase(policy, code, context)            -> { goal, facts, bytes }  or throws CalcError
//
// Layout (bits, most significant first), then the 16-byte tag, all as unpadded base64url:
//   version(3)=1  goal(4): 0 none, 1..14 = alphabetic output index + 1, 15 = escape followed by 8 bits of index + 1
//   per input in declared order: present(1), then the value when present
//     boolean 1 bit | enum ceil(log2 n) bits, the index in declared order
//     integer, money, quantity, date: the offset from `min` in ceil(log2 span) bits when both bounds are declared and the
//       span is at most 2^53; otherwise a 6-bit length and that many magnitude bits, for a one-sided bound the offset
//       from the bound, with no bound a sign bit first. A date without bounds is a day number.
//     list: item count in ceil(log2(maxItems + 1)) bits, then every field of every item in field order, no flags
//   zero padding up to a whole byte
// tag = first 16 bytes of SHA-256("loom-public-calculation-case/1|" + context + "|" + policy fingerprint + "|" + payload hex)
//
// The tag is not a secret and not a signature. It binds the facts and goal to the exact policy text, so a code opened
// against a changed policy, another variant or with a changed character is refused. It does not stop someone who
// makes a new code for the same policy; any code a person can type for a policy is a case they could have entered.
import { sha256Hex } from '../typed/public-review-hash.mjs';
import { parseDate, formatDate, MIN_DAY } from '../typed/dates.mjs';
import { CalcError, fail, fingerprintOf, inputSpecs, isObj, listShape, outputNames } from './policy-info.mjs';

export const CODE_VERSION = 1;
export const TAG_BYTES = 16;
export const MAX_CODE_BYTES = 4096;
const CONTEXT_RE = /^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/;

// ---- bits ------------------------------------------------------------------------------------------------------

class BitWriter {
  constructor() { this.bytes = []; this.cur = 0; this.n = 0; }
  bit(b) { this.cur = (this.cur << 1) | (b ? 1 : 0); if (++this.n === 8) { this.bytes.push(this.cur); this.cur = 0; this.n = 0; } }
  put(value, width) { // value: bigint or safe integer >= 0
    let v = BigInt(value);
    for (let i = width - 1; i >= 0; i--) this.bit(Number((v >> BigInt(i)) & 1n));
  }
  finish() { while (this.n !== 0) this.bit(0); return Uint8Array.from(this.bytes); }
}

class BitReader {
  constructor(bytes) { this.bytes = bytes; this.pos = 0; }
  get left() { return this.bytes.length * 8 - this.pos; }
  bit() {
    if (this.left < 1) fail('BAD_CODE', 'The code ends before every fact is read.');
    const b = (this.bytes[this.pos >> 3] >> (7 - (this.pos & 7))) & 1;
    this.pos++;
    return b;
  }
  get(width) { let v = 0n; for (let i = 0; i < width; i++) v = (v << 1n) | BigInt(this.bit()); return v; }
}

const widthFor = (span) => { let w = 0; let x = BigInt(span) - 1n; while (x > 0n) { w++; x >>= 1n; } return w; };

// ---- base64url ---------------------------------------------------------------------------------------------------

const ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
export function toBase64Url(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += ALPHA[(n >> 18) & 63] + ALPHA[(n >> 12) & 63];
    if (i + 1 < bytes.length) out += ALPHA[(n >> 6) & 63];
    if (i + 2 < bytes.length) out += ALPHA[n & 63];
  }
  return out;
}
export function fromBase64Url(text) {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) fail('BAD_CODE', 'The code has characters or a length no case code has.');
  const out = [];
  for (let i = 0; i < text.length; i += 4) {
    const chunk = text.slice(i, i + 4);
    let n = 0;
    for (let j = 0; j < 4; j++) n = (n << 6) | (j < chunk.length ? ALPHA.indexOf(chunk[j]) : 0);
    out.push((n >> 16) & 255);
    if (chunk.length > 2) out.push((n >> 8) & 255);
    if (chunk.length > 3) out.push(n & 255);
  }
  const bytes = Uint8Array.from(out);
  if (toBase64Url(bytes) !== text) fail('BAD_CODE', 'The code is not in its canonical form (its last character carries unused bits).');
  return bytes;
}
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

// ---- per-type value codecs ----------------------------------------------------------------------------------------

const MAX_SPAN = 2n ** 53n;

function numericBounds(kind, spec) {
  if (kind === 'date') {
    const lo = spec.min === undefined ? null : parseDate(spec.min);
    const hi = spec.max === undefined ? null : parseDate(spec.max);
    return { lo: lo === null ? null : BigInt(lo), hi: hi === null ? null : BigInt(hi) };
  }
  return { lo: Number.isSafeInteger(spec.min) ? BigInt(spec.min) : null, hi: Number.isSafeInteger(spec.max) ? BigInt(spec.max) : null };
}

function writeNumber(w, big, bounds, name, show) {
  const { lo, hi } = bounds;
  if ((lo !== null && big < lo) || (hi !== null && big > hi)) fail('OUT_OF_DOMAIN', `${name}: ${show} is outside the declared range.`);
  if (lo !== null && hi !== null && hi - lo + 1n <= MAX_SPAN) { w.put(big - lo, widthFor(hi - lo + 1n)); return; }
  const open = (m) => { const len = m === 0n ? 0 : m.toString(2).length; w.put(len, 6); w.put(m, len); };
  if (lo !== null) { open(big - lo); return; }
  if (hi !== null) { open(hi - big); return; }
  w.bit(big < 0n ? 1 : 0);
  open(big < 0n ? -big : big);
}

function readNumber(r, bounds) {
  const { lo, hi } = bounds;
  if (lo !== null && hi !== null && hi - lo + 1n <= MAX_SPAN) {
    const v = lo + r.get(widthFor(hi - lo + 1n));
    if (v > hi) fail('BAD_CODE', 'A value in the code is outside its declared range.');
    return v;
  }
  const open = () => { const len = Number(r.get(6)); if (len > 60) fail('BAD_CODE', 'A number in the code is too long.'); return r.get(len); };
  if (lo !== null) { const v = lo + open(); if (hi !== null && v > hi) fail('BAD_CODE', 'A value in the code is outside its declared range.'); return v; }
  if (hi !== null) return hi - open();
  const neg = r.bit() === 1;
  const m = open();
  return neg ? -m : m;
}

function scalarCodec(kind, spec, name) {
  switch (kind) {
    case 'boolean':
      return {
        write(w, v) { if (typeof v !== 'boolean') fail('BAD_FACT', `${name}: expected true or false.`); w.bit(v); },
        read(r) { return r.bit() === 1; },
      };
    case 'enum': {
      const values = [...new Set(spec.values ?? [])];
      const width = widthFor(values.length);
      return {
        write(w, v) { const i = values.indexOf(v); if (i < 0) fail('OUT_OF_DOMAIN', `${name}: ${JSON.stringify(v)} is not one of ${values.join(', ')}.`); w.put(i, width); },
        read(r) { const i = Number(r.get(width)); if (i >= values.length) fail('BAD_CODE', 'An enum index in the code is out of range.'); return values[i]; },
      };
    }
    case 'date': {
      const b = numericBounds('date', spec);
      const bounds = b.lo !== null && b.hi !== null ? b : { lo: b.lo ?? BigInt(MIN_DAY), hi: b.hi ?? BigInt(parseDate('9999-12-31')) };
      return {
        write(w, v) { const d = typeof v === 'string' ? parseDate(v) : null; if (d === null) fail('BAD_FACT', `${name}: expected a real YYYY-MM-DD date.`); writeNumber(w, BigInt(d), bounds, name, v); },
        read(r) { return formatDate(Number(readNumber(r, bounds))); },
      };
    }
    case 'integer': case 'money': case 'quantity': {
      const bounds = numericBounds(kind, spec);
      return {
        write(w, v) { if (!Number.isSafeInteger(v)) fail('BAD_FACT', `${name}: expected a safe integer.`); writeNumber(w, BigInt(v), bounds, name, String(v)); },
        read(r) { const n = Number(readNumber(r, bounds)); if (!Number.isSafeInteger(n)) fail('BAD_CODE', 'A number in the code is outside the safe integer range.'); return n; },
      };
    }
    default: return fail('UNSUPPORTED', `${name}: input type ${JSON.stringify(spec.type)} cannot be put in a compact code.`);
  }
}

function listCodec(spec, name) {
  const shape = listShape(spec);
  if (!shape) fail('UNSUPPORTED', `${name}: list shape not supported in a compact code.`);
  const { max } = shape;
  const fields = shape.fields.map((f) => ({ name: f.name, codec: scalarCodec(f.kind, f.spec, `${name}.${f.name}`) }));
  const width = widthFor(max + 1);
  return {
    write(w, v) {
      if (!Array.isArray(v) || v.length > max) fail('BAD_FACT', `${name}: expected a list of at most ${max} items.`);
      w.put(v.length, width);
      for (const item of v) {
        if (!isObj(item)) fail('BAD_FACT', `${name}: every item must be an object.`);
        for (const f of fields) f.codec.write(w, item[f.name]);
      }
    },
    read(r) {
      const n = Number(r.get(width));
      if (n > max) fail('BAD_CODE', 'A list length in the code is out of range.');
      return Array.from({ length: n }, () => Object.fromEntries(fields.map((f) => [f.name, f.codec.read(r)])));
    },
  };
}

function codecFor(input) {
  return input.kind === 'list' ? listCodec(input.spec, input.name) : scalarCodec(input.kind, input.spec, input.name);
}

// ---- tag -----------------------------------------------------------------------------------------------------------

const tagOf = (policy, context, payload) => {
  const full = sha256Hex(`loom-public-calculation-case/${CODE_VERSION}|${context}|${fingerprintOf(policy)}|${hex(payload)}`);
  return Uint8Array.from({ length: TAG_BYTES }, (_, i) => parseInt(full.slice(i * 2, i * 2 + 2), 16));
};

function checkContext(context) {
  if (typeof context !== 'string' || !CONTEXT_RE.test(context)) fail('BAD_ARGUMENT', 'context must look like "<example>/<section>".');
}

// ---- public API ----------------------------------------------------------------------------------------------------

/** { facts (partial, raw public values), goal (output name or null) } -> code text. */
export function encodeCase(policy, { facts = {}, goal = null } = {}, context) {
  checkContext(context);
  const inputs = inputSpecs(policy);
  const outs = outputNames(policy);
  if (!isObj(facts)) fail('BAD_FACT', 'facts must be an object.');
  for (const k of Object.keys(facts)) if (!inputs.some((i) => i.name === k)) fail('BAD_FACT', `${k} is not an input of this policy.`);
  const w = new BitWriter();
  w.put(CODE_VERSION, 3);
  if (goal === null || goal === undefined) w.put(0, 4);
  else {
    const g = outs.indexOf(goal);
    if (g < 0) fail('BAD_ARGUMENT', `${goal} is not an output of this policy.`);
    if (g + 1 < 15) w.put(g + 1, 4);
    else { w.put(15, 4); if (g + 1 > 255) fail('UNSUPPORTED', 'A policy with more than 254 outputs cannot be coded.'); w.put(g + 1, 8); }
  }
  for (const input of inputs) {
    const given = Object.hasOwn(facts, input.name) && facts[input.name] !== undefined;
    w.bit(given);
    if (given) codecFor(input).write(w, facts[input.name]);
  }
  const payload = w.finish();
  if (payload.length + TAG_BYTES > MAX_CODE_BYTES) fail('TOO_LARGE_FOR_CODE', 'These facts are too large for a compact code; share a portable case file instead.');
  const all = new Uint8Array(payload.length + TAG_BYTES);
  all.set(payload);
  all.set(tagOf(policy, context, payload), payload.length);
  return toBase64Url(all);
}

/** Verifies the tag against `policy` and `context`, then reads the facts and goal. Throws CalcError otherwise. */
export function decodeCase(policy, code, context) {
  checkContext(context);
  if (typeof code !== 'string' || code.length < 2) fail('BAD_CODE', 'The case code is empty.');
  if (code.length > Math.ceil((MAX_CODE_BYTES * 4) / 3)) fail('BAD_CODE', 'The case code is longer than any case code.');
  const all = fromBase64Url(code);
  if (all.length < TAG_BYTES + 1) fail('BAD_CODE', 'The case code is too short.');
  const payload = all.slice(0, all.length - TAG_BYTES);
  const tag = all.slice(all.length - TAG_BYTES);
  const want = tagOf(policy, context, payload);
  if (tag.some((b, i) => b !== want[i])) {
    fail('NOT_AUTHENTIC', `The code does not match ${context}: it was changed, copied wrongly, or made for a different version of this policy.`);
  }
  const r = new BitReader(payload);
  if (Number(r.get(3)) !== CODE_VERSION) fail('BAD_CODE', 'This case code has a version this page does not read.');
  const outs = outputNames(policy);
  let g = Number(r.get(4));
  if (g === 15) g = Number(r.get(8));
  if (g > outs.length) fail('BAD_CODE', 'The goal in the code is not an output of this policy.');
  const goal = g === 0 ? null : outs[g - 1];
  const facts = {};
  for (const input of inputSpecs(policy)) {
    if (r.bit() === 1) facts[input.name] = codecFor(input).read(r);
  }
  if (r.left >= 8) fail('BAD_CODE', 'The code carries bytes after the last fact.');
  while (r.left > 0) if (r.bit() !== 0) fail('BAD_CODE', 'The code has non-zero padding.');
  return { goal, facts, bytes: all.length };
}

/** Like decodeCase, but returns { ok, ... } with the error code and message instead of throwing. */
export function tryDecodeCase(policy, code, context) {
  try { return { ok: true, ...decodeCase(policy, code, context) }; } catch (e) {
    if (e instanceof CalcError) return { ok: false, code: e.code, message: e.message };
    throw e;
  }
}
