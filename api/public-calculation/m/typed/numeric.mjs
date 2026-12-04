// Exact integer arithmetic helpers. One rounding per result, always explicit.
import { fail } from './errors.mjs';

export const MODES = Object.freeze(['floor', 'ceil', 'towardZero', 'halfUp', 'halfEven']);
const MAXB = BigInt(Number.MAX_SAFE_INTEGER);

export const gcd = (a, b) => { if (a < 0n) a = -a; if (b < 0n) b = -b; while (b) [a, b] = [b, a % b]; return a; };

export function toSafe(b, what = 'result') {
  if (b > MAXB || b < -MAXB) fail('OVERFLOW', `${what} is outside the safe integer range`);
  return Number(b);
}

// round(n / d) for d > 0. halfUp and halfEven break ties away from zero / to even.
export function roundDiv(n, d, mode) {
  let q = n / d;
  const r = n % d;
  if (r === 0n) return q;
  const neg = n < 0n;
  const away = neg ? q - 1n : q + 1n;
  switch (mode) {
    case 'floor': return neg ? q - 1n : q;
    case 'ceil': return neg ? q : q + 1n;
    case 'towardZero': return q;
    default: {
      const twice = 2n * (r < 0n ? -r : r);
      if (twice > d) return away;
      if (twice < d) return q;
      if (mode === 'halfUp') return away;
      return q % 2n === 0n ? q : away; // halfEven
    }
  }
}

// round((n/d) / inc) * inc as a safe number, plus the reduced exact ratio for evidence.
export function ratioRound(n, d, mode, inc, wantExact) {
  if (d === 0n) fail('DIVIDE_BY_ZERO', 'division by zero');
  if (d < 0n) { n = -n; d = -d; }
  const value = toSafe(roundDiv(n, d * inc, mode) * inc);
  let exact;
  if (wantExact) { const g = gcd(n, d) || 1n; exact = (d / g === 1n) ? `${n / g}` : `${n / g}/${d / g}`; }
  return { value, exact };
}
