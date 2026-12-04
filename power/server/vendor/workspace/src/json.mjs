// JSON helpers: hashing, canonical text, and raw-text scanning so a checked
// envelope's hash can be verified against the book exactly as written.
import { createHash } from 'node:crypto';

export const sha256Hex = (data) => createHash('sha256').update(data).digest('hex');

const sortValue = (v) => {
  if (Array.isArray(v)) return v.map(sortValue);
  if (v !== null && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) if (v[k] !== undefined) out[k] = sortValue(v[k]);
    return out;
  }
  return v;
};
/** JSON with sorted keys: equal data, equal text. Used for digests only. */
export const canonical = (v) => JSON.stringify(sortValue(v));

export function deepFreeze(v) {
  if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
}

export const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
export const stripBom = (t) => (t.charCodeAt(0) === 0xfeff ? t.slice(1) : t);

/** Remove whitespace outside string literals. Keeps property order and escapes. */
export function compactJsonText(raw) {
  let out = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') {
      inStr = true;
      out += ch;
    } else if (ch !== ' ' && ch !== '\t' && ch !== '\n' && ch !== '\r') out += ch;
  }
  return out;
}

/** Raw text of the last top-level member `key` of a JSON object text, or undefined. */
export function extractTopLevelMember(text, key) {
  let i = 0;
  const n = text.length;
  const ws = () => { while (i < n && ' \t\n\r'.includes(text[i])) i++; };
  const readString = () => {
    const start = i;
    i++;
    while (i < n) {
      if (text[i] === '\\') i += 2;
      else if (text[i] === '"') { i++; return text.slice(start, i); }
      else i++;
    }
    return undefined;
  };
  const skipValue = () => {
    const start = i;
    if (text[i] === '"') { readString(); return text.slice(start, i); }
    if (text[i] === '{' || text[i] === '[') {
      let depth = 0;
      while (i < n) {
        const ch = text[i];
        if (ch === '"') { readString(); continue; }
        if (ch === '{' || ch === '[') depth++;
        else if (ch === '}' || ch === ']') { depth--; if (depth === 0) { i++; break; } }
        i++;
      }
      return text.slice(start, i);
    }
    while (i < n && !',} \t\n\r'.includes(text[i])) i++;
    return text.slice(start, i);
  };
  ws();
  if (text[i] !== '{') return undefined;
  i++;
  let found;
  for (;;) {
    ws();
    if (text[i] === '}' || i >= n) return found;
    if (text[i] !== '"') return undefined;
    const k = readString();
    if (k === undefined) return undefined;
    ws();
    if (text[i] !== ':') return undefined;
    i++;
    ws();
    const raw = skipValue();
    try { if (JSON.parse(k) === key) found = raw; } catch { return undefined; }
    ws();
    if (text[i] === ',') i++;
  }
}
