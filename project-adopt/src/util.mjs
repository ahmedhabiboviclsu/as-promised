import { createHash } from 'node:crypto';

export const sha256 = (text) => createHash('sha256').update(text).digest('hex');
export const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export const isScalar = (v) => ['string', 'number', 'boolean'].includes(typeof v);

/** JSON with sorted object keys, so equal data gives equal text. */
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v === undefined ? null : v);
}
export const same = (a, b) => canonical(a) === canonical(b);

/** Paths from a revision are untrusted. Forward slashes only, relative, no dot segments. */
export function safePath(p) {
  return typeof p === 'string' && p !== '' && p.length <= 400 && !p.startsWith('/') && !p.includes('\\') && !/[\0\r\n]/.test(p) && !p.split('/').some((s) => s === '' || s === '.' || s === '..');
}

/** Parse JSON text from a revision. Data only: nothing in it is ever evaluated as code. */
export function parseJson(text) {
  try {
    const value = JSON.parse(String(text).replace(/^\uFEFF/, ''));
    return { ok: true, value };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

const MAX_TEXT = 240;
/**
 * Make untrusted text safe inside one Markdown table cell or line: no markup, links, mentions,
 * issue references, auto-linked URLs or line breaks, and a length cap.
 */
export function esc(value, max = MAX_TEXT) {
  const s = String(value ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]+/g, ' ').replace(/\s+/g, ' ').trim();
  const cut = s.length > max ? `${s.slice(0, max)}...` : s;
  return cut
    .replace(/[&<>`|\\[\]*~@#$]/g, (c) => `&#${c.charCodeAt(0)};`)
    .replace(/:\/\//g, '&#58;//');
}

/** An identifier or value as an inline code span: readable as written, and inert (no mentions, links or emphasis). */
export function code(value, max = MAX_TEXT) {
  const s = String(value ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]+/g, ' ').replace(/\s+/g, ' ').trim();
  const cut = s.length > max ? `${s.slice(0, max)}...` : s;
  return `\`${cut.replace(/`/g, "'").replace(/\|/g, '\\|').replace(/</g, '\u2039').replace(/>/g, '\u203a')}\``;
}
export const short = (id) => String(id ?? '').replace(/^sha256:/, '').slice(0, 12);
