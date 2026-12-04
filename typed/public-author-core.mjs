// Shared pieces of the public rate authoring: error type, limits, money text and the CSV reader and writer.
// Browser-safe: no node imports, no file access.

export class AuthorError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = 'AuthorError';
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}
export const fail = (code, message, detail) => { throw new AuthorError(code, message, detail); };
export const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Bounds. Byte limits count UTF-8 bytes. The policy and profile limits are the review engine's own.
export const LIMITS = Object.freeze({
  maxCsvBytes: 1_500_000,   // one rates CSV
  maxRows: 5000,            // data rows of one CSV, all types together
  maxCases: 1000,           // protected + expected cases
  maxCategories: 1000,      // distinct categories
  maxCellChars: 2000,       // one CSV cell
  maxTitleChars: 200,
  maxNameChars: 200,        // a case name or a category
  maxPolicyBytes: 1_000_000, // the review engine's limit for one policy
  maxProfileBytes: 2_000_000, // the review engine's limit for a profile
  maxReceiptBytes: 8 * 1024 * 1024,
});

const encoder = new TextEncoder();
export const utf8Length = (text) => encoder.encode(text).length;

// ---- money ---------------------------------------------------------------------------------------------------

const ZERO_DECIMAL = new Set(['JPY', 'KRW', 'VND', 'CLP', 'ISK', 'UGX', 'XAF', 'XOF', 'PYG', 'RWF']);
const THREE_DECIMAL = new Set(['BHD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND']);
export const currencyExponent = (cur) => (ZERO_DECIMAL.has(cur) ? 0 : THREE_DECIMAL.has(cur) ? 3 : 2);

const AMOUNT = /^([+-]?)([$€£¥]?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?$/;

// "6", "6.00", "$7.25", "-1.50", "+2", "1,234.50" -> { minor } (a safe integer of minor units), or { error }. Signed. Never
// rounds: more decimals than the currency has are accepted only when the extra digits are zeros.
export function parseAmount(text, currency) {
  const s = String(text).trim().replace(/\u2212/g, '-');
  const m = AMOUNT.exec(s);
  if (!m) return { error: `${JSON.stringify(String(text).trim())} is not an amount such as 6, 6.00, $7.25 or -1.50` };
  const e = currencyExponent(currency);
  const frac = m[4] ?? '';
  const extra = frac.slice(e);
  if (/[^0]/.test(extra)) return { error: `${JSON.stringify(s)} has more than ${e} decimal places, which ${currency} does not have` };
  const n = Number(`${m[3].replace(/,/g, '')}${frac.slice(0, e).padEnd(e, '0')}`);
  if (!Number.isSafeInteger(n)) return { error: `${JSON.stringify(s)} is too large` };
  return { minor: m[1] === '-' && n !== 0 ? -n : n };
}

// 600 USD -> "6.00", -150 -> "-1.50", 500 JPY -> "500". Plain text, exact.
export function formatAmount(minor, currency) {
  const e = currencyExponent(currency);
  const digits = String(Math.abs(minor)).padStart(e + 1, '0');
  const body = e === 0 ? digits : `${digits.slice(0, -e)}.${digits.slice(-e)}`;
  return `${minor < 0 ? '-' : ''}${body}`;
}

const SYMBOL = { USD: '$', EUR: '€', GBP: '£', JPY: '¥' };
// For people: "$6.00", "-$1.50", "CHF 7.25".
export function displayMoney(minor, currency) {
  const body = formatAmount(Math.abs(minor), currency);
  const sym = SYMBOL[currency] ?? `${currency} `;
  return `${minor < 0 ? '-' : ''}${sym}${body}`;
}

// ---- CSV -----------------------------------------------------------------------------------------------------

const hex4 = (ch) => `U+${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
const isControl = (ch) => { const k = ch.charCodeAt(0); return (k < 0x20 && k !== 0x09 && k !== 0x0a && k !== 0x0d) || k === 0x7f; };

// RFC 4180 reader: quoted cells hold commas, doubled quotes and line breaks; CRLF, LF or CR end a row; a leading byte order
// mark is dropped; Unicode passes through untouched. A quote inside an unquoted cell is kept as text. Text after a closing
// quote, a quote that never closes and control characters are CSV_MALFORMED with the line. Rows whose cells are all blank
// are skipped. Returns [{ line, cells }] with the physical line each row starts on. Cells are not trimmed.
export function parseCsv(text) {
  if (typeof text !== 'string') fail('CSV_MALFORMED', 'the CSV must be text');
  const t = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows = [];
  let row = [], cell = '', line = 1, start = 1, i = 0;
  const n = t.length;
  const endCell = () => { row.push(cell); cell = ''; };
  const endRow = () => {
    endCell();
    if (row.some((c) => c.trim() !== '')) rows.push({ line: start, cells: row });
    row = [];
  };
  const atCellStart = (k) => k === 0 || t[k - 1] === ',' || t[k - 1] === '\n' || t[k - 1] === '\r';
  while (i < n) {
    const c = t[i];
    if (c === '"' && cell === '' && atCellStart(i)) {
      const openLine = line;
      let j = i + 1, out = '', closed = false;
      while (j < n) {
        const d = t[j];
        if (d === '"') {
          if (t[j + 1] === '"') { out += '"'; j += 2; continue; }
          closed = true; j++; break;
        }
        if (d === '\n') line++;
        else if (isControl(d)) fail('CSV_MALFORMED', `line ${line}: a control character (${hex4(d)}) is not allowed`, { line });
        out += d; j++;
      }
      if (!closed) fail('CSV_MALFORMED', `line ${openLine}: a quoted cell is never closed`, { line: openLine });
      const next = t[j];
      if (next !== undefined && next !== ',' && next !== '\n' && next !== '\r') fail('CSV_MALFORMED', `line ${line}: text after the closing quote of a quoted cell`, { line });
      cell = out; i = j;
      continue;
    }
    if (c === ',') { endCell(); i++; continue; }
    if (c === '\r') { endRow(); i += t[i + 1] === '\n' ? 2 : 1; line++; start = line; continue; }
    if (c === '\n') { endRow(); i++; line++; start = line; continue; }
    if (isControl(c)) fail('CSV_MALFORMED', `line ${line}: a control character (${hex4(c)}) is not allowed`, { line });
    cell += c; i++;
  }
  if (cell !== '' || row.length) endRow();
  return rows;
}

// One CSV cell: quoted when it holds a comma, a quote, a line break or edge whitespace. Everything else is verbatim.
export function csvCell(value) {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const csvLine = (cells) => `${cells.map(csvCell).join(',')}\n`;
