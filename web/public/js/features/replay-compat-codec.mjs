// Case reference, open reference and case package codecs for replay-compat. Browser and Node safe:
// the only import is the shared SHA-256 and the error class. No Node built-ins, no I/O.
//
// Embedding note: replay-compat/src/html.mjs inlines this file by dropping `import` lines and `export `.
import { sha256Hex } from '../lib/sha256.mjs';
import { ReplayError } from './replay-compat-engine.mjs';

export const RC_REFERENCE_TAG = 'loom-case-reference/1';
export const RC_PACKAGE_FORMAT = 'loom-case-package-1';
export const RC_KINDS = Object.freeze(['finite-v1', 'typed-v1']);
export const RC_LINK_ROUTE = 'loom-case/v1';
export const RC_LIMITS = Object.freeze({
  maxCount: 100000,         // packed list length
  maxDepth: 6,              // nesting of table columns
  maxExpandedChars: 8 * 1024 * 1024, // compact JSON size after expansion, and expanded source size
  maxCodeChars: 1024 * 1024,
  maxFragmentChars: 200000, // share-link fragment
  maxMaskBytes: 4096,
  maxListBytes: 1024 * 1024,
});

const rcObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const rcFail = (code, message, details) => { throw new ReplayError(code, message, details); };
export const rcCompact = (v) => JSON.stringify(v);

// ---- bytes, base64url, LEB128 ----------------------------------------------------------------

export const rcUtf8 = (s) => new TextEncoder().encode(s);
export function rcFromUtf8(bytes, what = 'text') {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return rcFail('bad-utf8', `${what} is not valid UTF-8.`); }
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
export function rcB64Encode(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
    if (i + 1 < bytes.length) out += B64[(n >> 6) & 63];
    if (i + 2 < bytes.length) out += B64[n & 63];
  }
  return out;
}
/** Strict: unpadded base64url only, canonical trailing bits. */
export function rcB64Decode(text, what = 'value') {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) rcFail('bad-base64url', `${what} is not unpadded base64url.`);
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < text.length; i += 4) {
    const a = B64.indexOf(text[i]), b = B64.indexOf(text[i + 1]);
    const c = i + 2 < text.length ? B64.indexOf(text[i + 2]) : -1;
    const d = i + 3 < text.length ? B64.indexOf(text[i + 3]) : -1;
    out[o++] = (a << 2) | (b >> 4);
    if (c >= 0) out[o++] = ((b & 15) << 4) | (c >> 2);
    if (d >= 0) out[o++] = ((c & 3) << 6) | d;
  }
  if (rcB64Encode(out) !== text) rcFail('bad-base64url', `${what} is not canonical base64url (stray trailing bits).`);
  return out;
}
const rcHexBytes = (hex) => Uint8Array.from(hex.match(/../g).map((h) => parseInt(h, 16)));
const rcBytesEqual = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

export function rcLebWrite(value, out) {
  let n = BigInt(value);
  if (n < 0n) rcFail('bad-number', 'LEB128 here is unsigned.');
  do {
    let byte = Number(n & 127n);
    n >>= 7n;
    if (n > 0n) byte |= 128;
    out.push(byte);
  } while (n > 0n);
}
/** Returns {value: bigint, pos}. Rejects truncation and overlong (non-minimal) encodings. */
export function rcLebRead(bytes, pos, maxBytes = 16) {
  let result = 0n;
  let shift = 0n;
  const start = pos;
  for (;;) {
    if (pos >= bytes.length) rcFail('bad-payload', 'The case payload ends inside a number.');
    if (pos - start >= maxBytes) rcFail('bad-payload', 'A number in the case payload is too long.');
    const b = bytes[pos++];
    result |= BigInt(b & 127) << shift;
    shift += 7n;
    if (!(b & 128)) {
      if (b === 0 && pos - start > 1) rcFail('bad-payload', 'A number in the case payload is not minimally encoded.');
      return { value: result, pos };
    }
  }
}
export const rcZigzag = (n) => { const b = BigInt(n); return b >= 0n ? b << 1n : ((-b) << 1n) - 1n; };
export const rcUnzigzag = (z) => (z & 1n ? -((z + 1n) >> 1n) : z >> 1n);

// ---- dates -----------------------------------------------------------------------------------

function rcDaysFromCivil(y, m, d) {
  y -= m <= 2 ? 1 : 0;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}
function rcCivilFromDays(z) {
  z += 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return [yoe + era * 400 + (m <= 2 ? 1 : 0), m, d];
}
const RC_DAY1 = rcDaysFromCivil(1, 1, 1);
const RC_MAX_ORDINAL = rcDaysFromCivil(9999, 12, 31) - RC_DAY1;
/** ISO date -> proleptic Gregorian ordinal (0001-01-01 is 0), or null. */
export function rcDateOrdinal(s) {
  const m = typeof s === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(s) : null;
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const dim = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (y < 1 || mo < 1 || mo > 12 || d < 1 || d > dim[mo - 1]) return null;
  return rcDaysFromCivil(y, mo, d) - RC_DAY1;
}
export function rcOrdinalDate(n) {
  if (!(n >= 0 && n <= RC_MAX_ORDINAL)) rcFail('bad-payload', 'A date ordinal is outside 0001-01-01..9999-12-31.');
  const [y, m, d] = rcCivilFromDays(n + RC_DAY1);
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// ---- policy documents and input schema --------------------------------------------------------

/** Labeled source that matches a book exactly. Used only when a finite document carries no source. */
const rcSourceFor = (book) => `# ${book.name}\n\n${book.rules.map((r) => `${r.id}. ${r.source}`).join('\n\n')}\n`;

/** Normalise a finite document to the etched shape {book, source}. */
export function rcFiniteDoc(raw) {
  if (!rcObj(raw) || !rcObj(raw.book)) rcFail('bad-policy', 'A finite policy needs a `book` object.');
  if (raw.source !== undefined && typeof raw.source !== 'string') rcFail('bad-policy', 'A finite policy `source` must be a string.');
  if (!Array.isArray(raw.book.rules)) rcFail('bad-policy', 'A finite policy book needs a `rules` array.');
  return { book: raw.book, source: raw.source ?? rcSourceFor(raw.book) };
}

export function rcEtched(kind, doc) {
  if (kind === 'finite-v1') return rcFiniteDoc(doc);
  if (kind === 'typed-v1') {
    if (!rcObj(doc)) rcFail('bad-policy', 'A typed policy must be a JSON object.');
    return doc;
  }
  return rcFail('bad-kind', `Unknown policy kind ${JSON.stringify(kind)}; use ${RC_KINDS.join(' or ')}.`);
}
export const rcPolicyHash = (kind, doc) => sha256Hex(rcCompact(rcEtched(kind, doc)));

/** Widest bounded integer or date range treated as a finite (categorical) domain; typed/public-explore-core DEFAULT_LIMITS.maxDomainSpan. */
export const RC_MAX_DOMAIN_SPAN = 64;

const rcSafe = (v) => Number.isSafeInteger(v);

/** Declared values of a typed input when it is categorical, else null. Order is the declared (or range) order. */
function rcDeclaredValues(spec, name) {
  if (spec.type === 'enum') {
    if (!Array.isArray(spec.values) || !spec.values.length || spec.values.some((x) => typeof x !== 'string')) rcFail('bad-policy', `Input "${name}" enum needs string values.`);
    return [...new Set(spec.values)];
  }
  if (spec.type === 'list') return null;
  if (Array.isArray(spec.values)) {
    if (!spec.values.length) rcFail('bad-policy', `Input "${name}" declares an empty values list.`);
    return [...spec.values];
  }
  if (spec.type === 'boolean' || spec.type === 'bool') return [false, true];
  if (spec.type === 'date') {
    const lo = rcDateOrdinal(spec.min), hi = rcDateOrdinal(spec.max);
    if (lo !== null && hi !== null && hi - lo + 1 <= RC_MAX_DOMAIN_SPAN && hi >= lo) return Array.from({ length: hi - lo + 1 }, (_, i) => rcOrdinalDate(lo + i));
    return null;
  }
  if (['integer', 'int', 'money', 'quantity'].includes(spec.type) && rcSafe(spec.min) && rcSafe(spec.max) && spec.max >= spec.min && spec.max - spec.min + 1 <= RC_MAX_DOMAIN_SPAN) {
    return Array.from({ length: spec.max - spec.min + 1 }, (_, i) => spec.min + i);
  }
  return null;
}

const RC_TYPES = { integer: 'integer', int: 'integer', money: 'money', quantity: 'quantity', boolean: 'bool', bool: 'bool', date: 'date', enum: 'enum', list: 'list' };

/**
 * The declared inputs, in order, and the sorted output names.
 * radix: categorical = values + 1 (0 = missing); open = 2 (0 = missing, 1 = present).
 * Categorical: finite books, boolean (declared values, else false,true), enum, any non-list input with explicit
 * `values`, a date with min and max, and an integer, money or quantity with min and max within RC_MAX_DOMAIN_SPAN.
 * Open: everything else, which is an integer, money, quantity or date without a finite domain, or a list.
 */
export function rcSchemaOf(kind, doc) {
  const inputs = [];
  let outputs = [];
  if (kind === 'finite-v1') {
    const book = rcFiniteDoc(doc).book;
    if (!rcObj(book.inputs)) rcFail('bad-policy', 'A finite book needs `inputs`.');
    for (const [name, values] of Object.entries(book.inputs)) {
      if (!Array.isArray(values) || !values.length) rcFail('bad-policy', `Input "${name}" needs a non-empty list of values.`);
      inputs.push({ name, type: 'enum', values: [...values], radix: values.length + 1 });
    }
  } else if (kind === 'typed-v1') {
    if (!rcObj(doc)) rcFail('bad-policy', 'A typed policy must be a JSON object.');
    const raw = doc.inputs;
    const entries = Array.isArray(raw)
      ? raw.map((s, i) => { if (!rcObj(s)) rcFail('bad-policy', `inputs[${i}] must be an object.`); return [s.name ?? s.id, s]; })
      : rcObj(raw) ? Object.entries(raw) : rcFail('bad-policy', 'A typed policy needs `inputs`.');
    const seen = new Set();
    for (const [name, spec] of entries) {
      if (typeof name !== 'string' || !name || seen.has(name)) rcFail('bad-policy', `Bad or duplicate input name ${JSON.stringify(name)}.`);
      seen.add(name);
      if (!rcObj(spec)) rcFail('bad-policy', `Input "${name}" needs a type object.`);
      const type = RC_TYPES[spec.type];
      if (!type) rcFail('unsupported-policy', `Input "${name}" has type ${JSON.stringify(spec.type)}, which the case reference does not cover.`);
      const values = rcDeclaredValues(spec, name);
      if (values) inputs.push({ name, type, spec, values, radix: values.length + 1 });
      else inputs.push({ name, type, spec, radix: 2 });
    }
    if (!rcObj(doc.outputs)) rcFail('bad-policy', 'A typed policy needs `outputs`.');
    outputs = Object.keys(doc.outputs).sort();
  } else rcFail('bad-kind', `Unknown policy kind ${JSON.stringify(kind)}.`);
  return { kind, inputs, outputs };
}

// ---- case payload -----------------------------------------------------------------------------

/** The raw public value of a fact. Money and quantity are plain integers; the object forms of typed/ are accepted and reduced. */
function rcRaw(inp, v) {
  const where = `fact "${inp.name}"`;
  if (inp.type === 'money' && rcObj(v)) {
    if (!rcSafe(v.minor) || (inp.spec.currency !== undefined && v.currency !== inp.spec.currency) || Object.keys(v).some((k) => k !== 'minor' && k !== 'currency')) rcFail('bad-fact', `${where} must be {"minor": <integer>, "currency": ${JSON.stringify(inp.spec.currency)}} or an integer.`);
    return v.minor;
  }
  if (inp.type === 'quantity' && rcObj(v)) {
    if (!rcSafe(v.scaled) || (inp.spec.unit !== undefined && v.unit !== inp.spec.unit) || Object.keys(v).some((k) => k !== 'scaled' && k !== 'unit')) rcFail('bad-fact', `${where} must be an integer of 1/scale units, or {"scaled": <integer>, "unit": ...}.`);
    return v.scaled;
  }
  return v;
}

function rcNormalizeOpen(inp, v) {
  const where = `fact "${inp.name}"`;
  const raw = rcRaw(inp, v);
  switch (inp.type) {
    case 'integer': case 'money': case 'quantity':
      if (!rcSafe(raw)) rcFail('bad-fact', `${where} must be a safe integer.`);
      return raw;
    case 'date':
      if (rcDateOrdinal(raw) === null) rcFail('bad-fact', `${where} must be a real date YYYY-MM-DD.`);
      return raw;
    case 'list':
      if (!Array.isArray(raw)) rcFail('bad-fact', `${where} must be an array.`);
      return raw;
    default:
      return rcFail('bad-fact', `${where} has an unsupported type.`);
  }
}

function rcWriteOpen(inp, v, out) {
  switch (inp.type) {
    case 'integer': case 'money': case 'quantity': rcLebWrite(rcZigzag(v), out); break;
    case 'date': rcLebWrite(BigInt(rcDateOrdinal(v)), out); break;
    case 'list': {
      const bytes = rcUtf8(rcCompact(v));
      if (bytes.length > RC_LIMITS.maxListBytes) rcFail('bad-fact', `fact "${inp.name}" is larger than ${RC_LIMITS.maxListBytes} bytes.`);
      rcLebWrite(BigInt(bytes.length), out);
      for (const b of bytes) out.push(b);
      break;
    }
    default: rcFail('bad-fact', 'unsupported open type');
  }
}

function rcReadOpen(inp, bytes, pos) {
  if (inp.type === 'list') {
    const len = rcLebRead(bytes, pos);
    if (len.value > BigInt(RC_LIMITS.maxListBytes) || len.pos + Number(len.value) > bytes.length) rcFail('bad-payload', `The list for "${inp.name}" runs past the payload.`);
    const slice = bytes.slice(len.pos, len.pos + Number(len.value));
    let v;
    try { v = JSON.parse(rcFromUtf8(slice, `list "${inp.name}"`)); } catch (e) { if (e instanceof ReplayError) throw e; rcFail('bad-payload', `The list for "${inp.name}" is not JSON.`); }
    if (!Array.isArray(v) || rcCompact(v) !== rcFromUtf8(slice)) rcFail('bad-payload', `The list for "${inp.name}" is not compact JSON of an array.`);
    return { value: v, pos: len.pos + Number(len.value) };
  }
  const r = rcLebRead(bytes, pos);
  if (inp.type === 'date') {
    if (r.value > BigInt(RC_MAX_ORDINAL)) rcFail('bad-payload', 'A date ordinal is out of range.');
    return { value: rcOrdinalDate(Number(r.value)), pos: r.pos };
  }
  const n = rcUnzigzag(r.value);
  if (n > 9007199254740991n || n < -9007199254740991n) rcFail('bad-payload', `The number for "${inp.name}" is outside the safe integer range.`);
  return { value: Number(n), pos: r.pos };
}

const rcIndexOf = (values, v) => values.findIndex((x) => x === v);

/** Facts in their canonical decoded form: categorical values as declared, open values as raw integers, dates and lists as given. */
export function rcNormalizeFacts(schema, facts) {
  const known = new Map(schema.inputs.map((i) => [i.name, i]));
  if (!rcObj(facts)) rcFail('bad-fact', 'Facts must be an object.');
  for (const k of Object.keys(facts)) if (!known.has(k)) rcFail('unknown-field', `Unknown input "${k}". Inputs: ${schema.inputs.map((i) => i.name).join(', ')}.`, { field: k });
  const out = {};
  for (const inp of schema.inputs) {
    const v = facts[inp.name];
    if (v === undefined || v === null) continue;
    if (inp.values) {
      const raw = rcRaw(inp, v);
      if (rcIndexOf(inp.values, raw) < 0) rcFail('value-out-of-domain', `${inp.name} = ${JSON.stringify(v)} is not one of ${JSON.stringify(inp.values)}.`, { field: inp.name });
      out[inp.name] = raw;
    } else out[inp.name] = rcNormalizeOpen(inp, v);
  }
  return out;
}

export function rcEncodePayload(schema, { facts = {}, goal = null } = {}) {
  const norm = rcNormalizeFacts(schema, facts);
  const out = [];
  if (goal === null || goal === undefined) out.push(0x10);
  else {
    const idx = schema.outputs.indexOf(goal);
    if (idx < 0) rcFail('unknown-goal', schema.outputs.length ? `Unknown goal ${JSON.stringify(goal)}; outputs are ${schema.outputs.join(', ')}.` : 'This policy has no named outputs, so a case cannot name a goal.');
    out.push(0x11);
    rcLebWrite(BigInt(idx), out);
  }
  let mask = 0n;
  let mult = 1n;
  for (const inp of schema.inputs) {
    const v = norm[inp.name];
    const digit = v === undefined ? 0n : inp.values ? BigInt(rcIndexOf(inp.values, v) + 1) : 1n;
    mask += digit * mult;
    mult *= BigInt(inp.radix);
  }
  if (mask !== 0n) {
    rcLebWrite(mask, out);
    for (const inp of schema.inputs) if (!inp.values && norm[inp.name] !== undefined) rcWriteOpen(inp, norm[inp.name], out);
  }
  return Uint8Array.from(out);
}

export function rcDecodePayload(schema, bytes) {
  if (!bytes.length) rcFail('bad-payload', 'The case payload is empty.');
  let pos = 1;
  let goal = null;
  if (bytes[0] === 0x11) {
    const g = rcLebRead(bytes, pos);
    pos = g.pos;
    if (g.value >= BigInt(schema.outputs.length)) rcFail('unknown-goal', 'The reference names an output this policy does not have.');
    goal = schema.outputs[Number(g.value)];
  } else if (bytes[0] !== 0x10) rcFail('bad-payload', `Unknown payload version byte 0x${bytes[0].toString(16)}.`);
  const facts = {};
  if (pos < bytes.length) {
    const m = rcLebRead(bytes, pos, RC_LIMITS.maxMaskBytes);
    pos = m.pos;
    let mask = m.value;
    if (mask === 0n) rcFail('bad-payload', 'An all-zero answer mask must be omitted.');
    const digits = [];
    for (const inp of schema.inputs) {
      const r = BigInt(inp.radix);
      digits.push(Number(mask % r));
      mask /= r;
    }
    if (mask !== 0n) rcFail('bad-payload', 'The answer mask has digits beyond the declared inputs.');
    const cat = new Map();
    schema.inputs.forEach((inp, i) => { if (inp.values && digits[i]) cat.set(inp.name, inp.values[digits[i] - 1]); });
    const open = new Map();
    for (let i = 0; i < schema.inputs.length; i++) {
      const inp = schema.inputs[i];
      if (inp.values || !digits[i]) continue;
      const r = rcReadOpen(inp, bytes, pos);
      open.set(inp.name, r.value);
      pos = r.pos;
    }
    for (const inp of schema.inputs) {
      if (cat.has(inp.name)) Object.defineProperty(facts, inp.name, { value: cat.get(inp.name), enumerable: true, writable: true, configurable: true });
      else if (open.has(inp.name)) Object.defineProperty(facts, inp.name, { value: open.get(inp.name), enumerable: true, writable: true, configurable: true });
    }
  }
  if (pos !== bytes.length) rcFail('bad-payload', 'The case payload has trailing bytes.');
  return { goal, facts };
}
// ---- reference --------------------------------------------------------------------------------

const rcTag16 = (policyHash, payloadB64) => rcHexBytes(sha256Hex(`${RC_REFERENCE_TAG} ${policyHash} ${payloadB64}`)).slice(0, 16);

/** Canonical case reference: unpadded base64url of (first 16 bytes of the tag digest) + payload. */
export function rcEncodeCase(kind, doc, { facts = {}, goal = null } = {}) {
  const schema = rcSchemaOf(kind, doc);
  const payload = rcEncodePayload(schema, { facts, goal });
  const tag = rcTag16(rcPolicyHash(kind, doc), rcB64Encode(payload));
  const all = new Uint8Array(16 + payload.length);
  all.set(tag);
  all.set(payload, 16);
  return rcB64Encode(all);
}

/** Verify the tag against the policy, then decode. Throws ReplayError('tag-mismatch') for a wrong policy or an edited code. */
export function rcDecodeCase(kind, doc, code) {
  if (typeof code !== 'string' || !code || code.length > RC_LIMITS.maxCodeChars) rcFail('bad-reference', 'A case reference is a non-empty base64url string.');
  const all = rcB64Decode(code.trim(), 'The case reference');
  if (all.length < 17) rcFail('bad-reference', 'The case reference is too short.');
  const payload = all.slice(16);
  const policyHash = rcPolicyHash(kind, doc);
  if (!rcBytesEqual(all.slice(0, 16), rcTag16(policyHash, rcB64Encode(payload)))) {
    rcFail('tag-mismatch', 'The reference does not belong to this policy, or it was edited.');
  }
  const schema = rcSchemaOf(kind, doc);
  const { goal, facts } = rcDecodePayload(schema, payload);
  return { kind, policyHash, goal, facts };
}

// ---- packed lists and case package ------------------------------------------------------------

const rcSame = (a, b) => rcCompact(a) === rcCompact(b);

/** One column for `cells`. Choice order: shared ('=') when 2+ equal cells, table ('t'), else plain ('v'). */
export function rcEncodeColumn(cells) {
  if (cells.length >= 2 && cells.every((c) => rcSame(c, cells[0]))) return ['=', cells[0]];
  if (cells.length && cells.every((c) => rcObj(c))) {
    const keys = Object.keys(cells[0]);
    if (keys.length && cells.every((c) => { const k = Object.keys(c); return k.length === keys.length && k.every((x, i) => x === keys[i]); })) {
      return ['t', keys, keys.map((k) => rcEncodeColumn(cells.map((c) => c[k])))];
    }
  }
  return ['v', cells];
}
export const rcPackList = (list) => [list.length, rcEncodeColumn(list)];

function rcDecodeColumn(col, count, depth, budget) {
  if (depth > RC_LIMITS.maxDepth) rcFail('bad-package', 'A packed column is nested too deeply.');
  if (!Array.isArray(col) || typeof col[0] !== 'string') rcFail('bad-package', 'A packed column must be [kind, ...].');
  const spend = (n) => { budget.left -= n; if (budget.left < 0) rcFail('bound-exceeded', 'The case package expands beyond the allowed size.'); };
  if (col[0] === 'v') {
    if (col.length !== 2 || !Array.isArray(col[1]) || col[1].length !== count) rcFail('bad-package', 'A plain column must be ["v", cells] with one cell per item.');
    spend(count);
    return col[1];
  }
  if (col[0] === '=') {
    if (col.length !== 2) rcFail('bad-package', 'A shared column must be ["=", cell].');
    spend(count * (1 + JSON.stringify(col[1]).length));
    return Array.from({ length: count }, () => structuredClone(col[1]));
  }
  if (col[0] === 't') {
    if (col.length !== 3 || !Array.isArray(col[1]) || !Array.isArray(col[2]) || col[1].length !== col[2].length) rcFail('bad-package', 'A table column must be ["t", keys, columns].');
    const keys = col[1];
    if (keys.some((k) => typeof k !== 'string') || new Set(keys).size !== keys.length) rcFail('bad-package', 'Table keys must be unique strings.');
    spend(count * keys.length);
    const cols = col[2].map((c) => rcDecodeColumn(c, count, depth + 1, budget));
    return Array.from({ length: count }, (_, i) => Object.fromEntries(keys.map((k, j) => [k, cols[j][i]])));
  }
  return rcFail('bad-package', `Unknown column kind ${JSON.stringify(col[0])}.`);
}

const rcIsPacked = (v) => Array.isArray(v) && v.length === 2 && Number.isInteger(v[0]) && Array.isArray(v[1]);

export function rcUnpackList(packed, budget) {
  if (!rcIsPacked(packed)) {
    if (Array.isArray(packed)) return packed;
    return rcFail('bad-package', 'A packed list must be [count, column].');
  }
  const [count, col] = packed;
  if (count < 0 || count > RC_LIMITS.maxCount) rcFail('bound-exceeded', `A packed list may hold at most ${RC_LIMITS.maxCount} items.`);
  return rcDecodeColumn(col, count, 0, budget);
}

/**
 * [prefix, separator, suffix] when `source` is exactly prefix + the rule lines joined by a single LF or a single
 * CRLF + suffix. Any other source (for example blank-line separated clauses) stays the literal authored string.
 */
export function rcPackSource(source, rules) {
  const lines = rules.map((r) => `${r.id}. ${r.source}`);
  if (!lines.length) return source;
  const first = source.indexOf(lines[0]);
  if (first < 0) return source;
  let at = first + lines[0].length;
  let sep = null;
  for (let i = 1; i < lines.length; i++) {
    const next = source.indexOf(lines[i], at);
    if (next < 0) return source;
    const s = source.slice(at, next);
    if (sep === null) sep = s; else if (s !== sep) return source;
    at = next + lines[i].length;
  }
  if (sep !== null && sep !== '\n' && sep !== '\r\n') return source; // only a single LF or CRLF may separate the lines
  const packed = [source.slice(0, first), sep ?? '\n', source.slice(at)];
  return rcExpandSource(packed, rules, { left: Infinity }) === source ? packed : source;
}
export function rcExpandSource(src, rules, budget) {
  if (typeof src === 'string') return src;
  if (!Array.isArray(src) || src.length !== 3 || src.some((x) => typeof x !== 'string')) rcFail('bad-package', 'A packed source must be a string or [prefix, separator, suffix].');
  if (src[1] !== '\n' && src[1] !== '\r\n') rcFail('bad-package', 'A packed source separator is a single LF or a single CRLF; any other source is carried as its literal string.');
  const lines = rules.map((r) => `${r.id}. ${r.source}`);
  const size = src[0].length + src[2].length + lines.reduce((n, l) => n + l.length, 0) + src[1].length * Math.max(0, lines.length - 1);
  if (size > RC_LIMITS.maxExpandedChars) rcFail('bound-exceeded', 'The packed source expands beyond the allowed size.');
  if (budget.left !== Infinity) budget.left -= size;
  return src[0] + lines.join(src[1]) + src[2];
}

function rcReplaceKey(obj, key, value) {
  return Object.fromEntries(Object.keys(obj).map((k) => [k, k === key ? value : obj[k]]));
}

export function rcPackPolicy(kind, doc) {
  const etched = rcEtched(kind, doc);
  if (kind === 'finite-v1') {
    const book = rcReplaceKey(etched.book, 'rules', rcPackList(etched.book.rules));
    return { book, source: rcPackSource(etched.source, etched.book.rules) };
  }
  if (!Array.isArray(etched.steps)) rcFail('bad-policy', 'A typed policy needs a `steps` array.');
  return rcReplaceKey(etched, 'steps', rcPackList(etched.steps));
}

export function rcUnpackPolicy(kind, packed) {
  const budget = { left: RC_LIMITS.maxExpandedChars };
  let doc;
  if (kind === 'finite-v1') {
    if (!rcObj(packed) || !rcObj(packed.book)) rcFail('bad-package', 'A finite package policy needs `book`.');
    const rules = rcUnpackList(packed.book.rules, budget);
    const book = rcReplaceKey(packed.book, 'rules', rules);
    doc = { book, source: rcExpandSource(packed.source, rules, budget) };
    if (typeof doc.source !== 'string') rcFail('bad-package', 'A finite package policy needs `source`.');
  } else if (kind === 'typed-v1') {
    if (!rcObj(packed)) rcFail('bad-package', 'A typed package policy must be an object.');
    doc = rcReplaceKey(packed, 'steps', rcUnpackList(packed.steps, budget));
  } else rcFail('bad-kind', `Unknown policy kind ${JSON.stringify(kind)}.`);
  if (JSON.stringify(doc).length > RC_LIMITS.maxExpandedChars) rcFail('bound-exceeded', 'The case package expands beyond the allowed size.');
  return doc;
}

export function rcMakePackage(kind, doc, { facts = {}, goal = null } = {}) {
  return { format: RC_PACKAGE_FORMAT, policy: [kind, rcPackPolicy(kind, doc)], code: rcEncodeCase(kind, doc, { facts, goal }) };
}

/** Expand a package and verify its code against the expanded policy. */
export function rcOpenPackage(pkg) {
  if (!rcObj(pkg) || pkg.format !== RC_PACKAGE_FORMAT) rcFail('bad-package', `Not a ${RC_PACKAGE_FORMAT} document.`);
  const keys = Object.keys(pkg);
  if (keys.length !== 3 || keys[0] !== 'format' || keys[1] !== 'policy' || keys[2] !== 'code') rcFail('bad-package', 'A case package has exactly format, policy and code, in that order.');
  if (!Array.isArray(pkg.policy) || pkg.policy.length !== 2 || !RC_KINDS.includes(pkg.policy[0])) rcFail('bad-package', 'policy must be [kind, document] with kind finite-v1 or typed-v1.');
  const kind = pkg.policy[0];
  const doc = rcUnpackPolicy(kind, pkg.policy[1]);
  const opened = rcDecodeCase(kind, doc, pkg.code);
  return { ...opened, doc, code: pkg.code };
}

// ---- share links ------------------------------------------------------------------------------

/** `<origin>/consult#loom-case/v1/<base64url of the compact package>`. The fragment never reaches a server. */
export function rcShareLink(pkg, { origin = '', route = 'consult' } = {}) {
  if (route !== 'consult' && route !== 'expenses') rcFail('bad-route', 'A share link goes to /consult or /expenses.');
  const frag = rcB64Encode(rcUtf8(rcCompact(pkg)));
  if (frag.length > RC_LIMITS.maxFragmentChars) rcFail('link-too-large', `The package is too large for a link (${frag.length} characters); share the package file instead.`);
  return `${origin}/${route}#${RC_LINK_ROUTE}/${frag}`;
}

export const RC_INTERVIEW_ROUTE = `${RC_LINK_ROUTE}/interview/`;
export const RC_EXPENSE_ROUTE = `${RC_LINK_ROUTE}/expense/`;

/**
 * Which route a link belongs to: 'interview' (public consult, handled by public-consult-api), 'expense' (historic
 * percent-encoded expense comparison), 'package' (base64url case package) or null. The three never share a decoder.
 */
export function rcLinkKind(text) {
  const s = String(text ?? '');
  const at = s.indexOf(`${RC_LINK_ROUTE}/`);
  if (at < 0) return null;
  const rest = s.slice(at);
  if (rest.startsWith(RC_INTERVIEW_ROUTE)) return 'interview';
  if (rest.startsWith(RC_EXPENSE_ROUTE)) return 'expense';
  return 'package';
}
/** Accepts a full URL, `#loom-case/v1/...` or `loom-case/v1/...`. Returns {route, package}. */
export function rcParseShareLink(text) {
  const s = String(text).trim();
  const at = s.indexOf(`${RC_LINK_ROUTE}/`);
  if (at < 0) rcFail('bad-link', `Not a ${RC_LINK_ROUTE} link.`);
  const kind = rcLinkKind(s);
  if (kind === 'interview') rcFail('wrong-route', 'This is a public consult interview link. Open it on /consult; the consult API verifies it, it is not decoded here.');
  if (kind === 'expense') rcFail('wrong-route', 'This is an expense comparison link. Verify it with rcVerifyExpenseLink.');
  const frag = s.slice(at + RC_LINK_ROUTE.length + 1);
  if (frag.length > RC_LIMITS.maxFragmentChars) rcFail('link-too-large', 'The link is longer than the allowed size.');
  const before = s.slice(0, at).replace(/#$/, '');
  const m = /\/(consult|expenses)\/?$/.exec(before);
  let pkg;
  try { pkg = JSON.parse(rcFromUtf8(rcB64Decode(frag, 'The link'), 'The link')); } catch (e) { if (e instanceof ReplayError) throw e; rcFail('bad-link', 'The link does not contain a case package.'); }
  return { route: m ? m[1] : null, package: pkg };
}
