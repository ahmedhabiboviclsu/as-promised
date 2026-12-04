// Exact rational arithmetic, explicit rounding and signed proleptic Gregorian dates.
// Pure BigInt; no Node-only APIs, so it runs in browsers.

export class CalcError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = 'CalcError';
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}
export const fail = (code, message, detail) => { throw new CalcError(code, message, detail); };

const babs = (x) => (x < 0n ? -x : x);
const gcd = (a, b) => { a = babs(a); b = babs(b); while (b) [a, b] = [b, a % b]; return a; };
export const fdiv = (a, b) => { const q = a / b; return (a % b !== 0n && (a < 0n) !== (b < 0n)) ? q - 1n : q; };

// ---- rationals: {n, d} with d > 0, lowest terms ----
export function R(n, d = 1n) {
  if (d === 0n) fail('DIVIDE_BY_ZERO', 'division by zero');
  if (d < 0n) { n = -n; d = -d; }
  const g = gcd(n, d) || 1n;
  return { n: n / g, d: d / g };
}
export const radd = (a, b) => R(a.n * b.d + b.n * a.d, a.d * b.d);
export const rsub = (a, b) => R(a.n * b.d - b.n * a.d, a.d * b.d);
export const rmul = (a, b) => R(a.n * b.n, a.d * b.d);
export const rdiv = (a, b) => R(a.n * b.d, a.d * b.n);
export const rcmp = (a, b) => { const x = a.n * b.d - b.n * a.d; return x < 0n ? -1 : x > 0n ? 1 : 0; };
export const isInt = (r) => r.d === 1n;
export const rfloor = (r) => fdiv(r.n, r.d);

export function parseNumber(text) {
  const s = String(text).trim();
  let m = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(s);
  if (m) {
    const frac = m[3] || '';
    let n = BigInt(m[2] + frac);
    let e = (m[4] ? parseInt(m[4], 10) : 0) - frac.length;
    if (Math.abs(e) > 400) fail('BAD_NUMBER', `exponent out of range: ${s}`);
    if (m[1] === '-') n = -n;
    return e >= 0 ? R(n * 10n ** BigInt(e)) : R(n, 10n ** BigInt(-e));
  }
  m = /^([+-]?\d+)\s*\/\s*(\d+)$/.exec(s);
  if (m) return R(BigInt(m[1]), BigInt(m[2]));
  return fail('BAD_NUMBER', `not an exact number: ${JSON.stringify(text)}`);
}

// Terminating decimal with at least minDigits places, else "n/d".
export function formatRat(r, minDigits = 0) {
  let a = 0, b = 0, t = r.d;
  while (t % 2n === 0n) { t /= 2n; a++; }
  while (t % 5n === 0n) { t /= 5n; b++; }
  if (t !== 1n) return `${r.n}/${r.d}`;
  const places = Math.max(a, b, minDigits);
  const scaled = r.n * 10n ** BigInt(places) / r.d;
  const neg = scaled < 0n;
  let s = babs(scaled).toString().padStart(places + 1, '0');
  if (places) s = s.slice(0, -places) + '.' + s.slice(-places);
  return (neg ? '-' : '') + s;
}

export const ROUNDING_MODES = ['floor', 'ceil', 'down', 'up', 'half_up', 'half_down', 'half_even'];

// Round r to `places` decimal places (may be negative). half_* ties: up/down = away from/toward zero.
export function roundRat(r, places, mode) {
  if (!ROUNDING_MODES.includes(mode)) fail('BAD_ROUNDING_MODE', `unknown rounding mode ${JSON.stringify(mode)}; use one of ${ROUNDING_MODES.join(', ')}`);
  if (!Number.isInteger(places) || places < -30 || places > 60) fail('BAD_PLACES', `places must be an integer in -30..60, got ${places}`);
  const scale = places >= 0 ? R(10n ** BigInt(places)) : R(1n, 10n ** BigInt(-places));
  const q = rmul(r, scale);
  const q0 = fdiv(q.n, q.d);
  const rem = q.n - q0 * q.d; // 0 <= rem < q.d
  let out = q0, tie = false;
  if (rem !== 0n) {
    const twice = 2n * rem;
    const pos = q.n > 0n;
    switch (mode) {
      case 'floor': break;
      case 'ceil': out = q0 + 1n; break;
      case 'down': out = pos ? q0 : q0 + 1n; break;
      case 'up': out = pos ? q0 + 1n : q0; break;
      default:
        if (twice > q.d) out = q0 + 1n;
        else if (twice === q.d) {
          tie = true;
          if (mode === 'half_up') out = pos ? q0 + 1n : q0;
          else if (mode === 'half_down') out = pos ? q0 : q0 + 1n;
          else out = q0 % 2n === 0n ? q0 : q0 + 1n;
        }
    }
  }
  return { value: rmul(R(out), R(scale.d, scale.n)), tie, exact: rem === 0n };
}

// ---- signed proleptic Gregorian calendar (astronomical year numbering: year 0 exists) ----
export const isLeap = (y) => (y % 4n === 0n && y % 100n !== 0n) || y % 400n === 0n;
export const daysInMonth = (y, m) => [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][Number(m) - 1];

export function validateYMD(y, m, d) {
  y = BigInt(y); m = BigInt(m); d = BigInt(d);
  if (babs(y) > 999999999n) fail('BAD_DATE', `year out of supported range: ${y}`);
  if (m < 1n || m > 12n) fail('BAD_DATE', `invalid month ${m}`);
  if (d < 1n || d > BigInt(daysInMonth(y, m))) fail('BAD_DATE', `invalid day ${d} for ${fmtDate(y, m, 1n).slice(0, -3)}`);
  return [y, m, d];
}
export function daysFromCivil(y, m, d) {
  [y, m, d] = validateYMD(y, m, d);
  if (m <= 2n) y -= 1n;
  const era = fdiv(y, 400n), yoe = y - era * 400n;
  const doy = (153n * (m > 2n ? m - 3n : m + 9n) + 2n) / 5n + d - 1n;
  const doe = yoe * 365n + yoe / 4n - yoe / 100n + doy;
  return era * 146097n + doe - 719468n;
}
export function civilFromDays(z) {
  z += 719468n;
  const era = fdiv(z, 146097n), doe = z - era * 146097n;
  const yoe = (doe - doe / 1460n + doe / 36524n - doe / 146096n) / 365n;
  const doy = doe - (365n * yoe + yoe / 4n - yoe / 100n);
  const mp = (5n * doy + 2n) / 153n;
  const d = doy - (153n * mp + 2n) / 5n + 1n;
  const m = mp < 10n ? mp + 3n : mp - 9n;
  return [yoe + era * 400n + (m <= 2n ? 1n : 0n), m, d];
}
export const weekday = (day) => Number((((day + 3n) % 7n) + 7n) % 7n) + 1; // ISO: 1=Monday..7=Sunday
export function fmtDate(y, m, d) {
  const ys = babs(y).toString().padStart(4, '0');
  return `${y < 0n ? '-' : ''}${ys}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
export const formatDay = (day) => fmtDate(...civilFromDays(day));
export function parseDate(text) {
  const m = /^([+-]?)(\d{4,9})-(\d{2})-(\d{2})$/.exec(String(text).trim());
  if (!m) fail('BAD_DATE', `dates are YYYY-MM-DD, got ${JSON.stringify(text)}`);
  const y = BigInt(m[2]) * (m[1] === '-' ? -1n : 1n);
  return daysFromCivil(y, BigInt(m[3]), BigInt(m[4]));
}
// Add months; overflow 'clamp' moves to month end, 'error' rejects a missing day.
export function addMonths(day, n, overflow) {
  if (overflow !== 'clamp' && overflow !== 'error') fail('BAD_ARGUMENT', "addMonths requires overflow 'clamp' or 'error'");
  const [y, m, d] = civilFromDays(day);
  const total = y * 12n + (m - 1n) + n;
  const ny = fdiv(total, 12n), nm = total - ny * 12n + 1n;
  const dim = BigInt(daysInMonth(ny, nm));
  if (d > dim) {
    if (overflow === 'error') fail('BAD_DATE', `${fmtDate(ny, nm, 1n).slice(0, -3)} has no day ${d}`);
    return daysFromCivil(ny, nm, dim);
  }
  return daysFromCivil(ny, nm, d);
}
