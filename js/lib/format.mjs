// Display helpers. Dates are always shown in UTC with the zone named; money is
// always shown with its currency code. Neither guesses a missing unit.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatUtc(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'unknown date';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
}

const EXPONENTS = { JPY: 0, KRW: 0, VND: 0, CLP: 0, BHD: 3, KWD: 3, JOD: 3, OMR: 3, TND: 3 };

// `minor` is an integer count of the smallest currency unit (bigint, integer
// number or integer string). Returns e.g. "USD 1,234.50". Exact, no floats.
export function formatMoney(minor, currency, exponent) {
  if (!/^[A-Z]{3}$/.test(currency || '')) throw new TypeError('A three-letter currency code is required');
  const exp = exponent ?? EXPONENTS[currency] ?? 2;
  let n;
  try {
    n = BigInt(minor);
  } catch {
    throw new TypeError('Money must be an integer count of minor units');
  }
  const neg = n < 0n;
  const digits = (neg ? -n : n).toString().padStart(exp + 1, '0');
  const whole = exp === 0 ? digits : digits.slice(0, -exp);
  const fraction = exp === 0 ? '' : `.${digits.slice(-exp)}`;
  return `${currency} ${neg ? '-' : ''}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${fraction}`;
}

// "service_credit" -> "service credit". The raw code stays available to callers.
export const humanize = (code) => String(code).replace(/[_-]+/g, ' ');
