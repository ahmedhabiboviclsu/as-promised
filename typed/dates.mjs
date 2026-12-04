// Proleptic Gregorian dates as day numbers (1970-01-01 = 0), plus versioned working-day calendars.
import { fail } from './errors.mjs';

export function daysFromCivil(y, m, d) {
  y -= m <= 2 ? 1 : 0;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}
export function civilFromDays(z) {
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
export const MIN_DAY = daysFromCivil(1, 1, 1);
export const MAX_DAY = daysFromCivil(9999, 12, 31);

const leap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const DIM = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

// 'YYYY-MM-DD' -> day number, or null when malformed or not a real calendar date. The text is read by character code: the
// accepted spellings are exactly those of /^\d{4}-\d{2}-\d{2}$/ (ASCII digits only, ten characters), without a match object.
export function parseDate(s) {
  if (typeof s !== 'string' || s.length !== 10 || s.charCodeAt(4) !== 45 || s.charCodeAt(7) !== 45) return null;
  const a = s.charCodeAt(0) - 48, b = s.charCodeAt(1) - 48, c = s.charCodeAt(2) - 48, e = s.charCodeAt(3) - 48;
  const f = s.charCodeAt(5) - 48, g = s.charCodeAt(6) - 48, h = s.charCodeAt(8) - 48, i = s.charCodeAt(9) - 48;
  if (!(a >= 0 && a <= 9 && b >= 0 && b <= 9 && c >= 0 && c <= 9 && e >= 0 && e <= 9 && f >= 0 && f <= 9 && g >= 0 && g <= 9 && h >= 0 && h <= 9 && i >= 0 && i <= 9)) return null;
  const y = a * 1000 + b * 100 + c * 10 + e, mo = f * 10 + g, d = h * 10 + i;
  if (y < 1 || mo < 1 || mo > 12 || d < 1 || d > (mo === 2 && leap(y) ? 29 : DIM[mo - 1])) return null;
  return daysFromCivil(y, mo, d);
}
export function formatDate(n) {
  const [y, m, d] = civilFromDays(n);
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
export function checkDay(n, what = 'date') {
  if (!(n >= MIN_DAY && n <= MAX_DAY)) fail('OVERFLOW', `${what} is outside 0001-01-01..9999-12-31`);
  return n;
}
export const weekday = (n) => (((n % 7) + 7 + 4) % 7); // 0 = Sunday

const DAY_NAMES = { sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tuesday: 2, wed: 3, wednesday: 3, thu: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6 };
export const MAX_SCAN_DAYS = 200000;

// calendars: { name: { versions: [{ from, version?, weekend, holidays }] } } or one flat version.
export function parseCalendars(raw, path = 'calendars') {
  const out = new Map();
  if (raw === undefined || raw === null) return out;
  if (typeof raw !== 'object' || Array.isArray(raw)) fail('BAD_POLICY', `${path} must be an object keyed by calendar name`);
  for (const [name, cal] of Object.entries(raw)) {
    const p = `${path}.${name}`;
    if (cal === null || typeof cal !== 'object' || Array.isArray(cal)) fail('BAD_POLICY', `${p} must be an object`);
    const list = Array.isArray(cal.versions) ? cal.versions : [cal];
    if (list.length === 0) fail('BAD_POLICY', `${p}.versions must not be empty`);
    const versions = list.map((v, i) => {
      const vp = Array.isArray(cal.versions) ? `${p}.versions[${i}]` : p;
      if (v === null || typeof v !== 'object') fail('BAD_POLICY', `${vp} must be an object`);
      let from = -Infinity;
      const f = v.from ?? v.effective ?? v.effectiveFrom;
      if (f !== undefined) { from = parseDate(f); if (from === null) fail('BAD_POLICY', `${vp}.from must be YYYY-MM-DD`); }
      else if (list.length > 1) fail('BAD_POLICY', `${vp}.from is required when a calendar has several versions`);
      let mask = 0;
      for (const w of v.weekend ?? ['sat', 'sun']) {
        const idx = typeof w === 'number' ? w : DAY_NAMES[String(w).toLowerCase()];
        if (!Number.isInteger(idx) || idx < 0 || idx > 6) fail('BAD_POLICY', `${vp}.weekend has unknown day ${JSON.stringify(w)}`);
        mask |= 1 << idx;
      }
      const holidays = new Set();
      for (const h of v.holidays ?? []) {
        const d = parseDate(typeof h === 'object' && h !== null ? h.date : h);
        if (d === null) fail('BAD_POLICY', `${vp}.holidays has an invalid date ${JSON.stringify(h)}`);
        holidays.add(d);
      }
      return { from, label: v.version ?? (f ?? 'default'), weekend: mask, holidays };
    }).sort((a, b) => a.from - b.from);
    for (let i = 1; i < versions.length; i++) if (versions[i].from === versions[i - 1].from) fail('BAD_POLICY', `${p} has two versions starting on the same date`);
    out.set(name, { name, versions });
  }
  return out;
}

export function versionFor(cal, day) {
  const v = cal.versions;
  for (let i = v.length - 1; i >= 0; i--) if (v[i].from <= day) return v[i];
  return fail('NO_CALENDAR_VERSION', `calendar ${cal.name} has no version in force on ${formatDate(day)}`);
}
export function isWorkingDay(cal, day) {
  const v = versionFor(cal, day);
  return ((v.weekend >> weekday(day)) & 1) === 0 && !v.holidays.has(day);
}
// n = 0 returns the date unchanged (even if it is not a working day).
export function addWorkingDays(cal, day, n) {
  if (n === 0) return day;
  if (Math.abs(n) > MAX_SCAN_DAYS) fail('LIMIT', `addWorkingDays is limited to ${MAX_SCAN_DAYS} days`);
  const step = n > 0 ? 1 : -1;
  let left = Math.abs(n), scanned = 0;
  while (left > 0) {
    day += step;
    if (++scanned > MAX_SCAN_DAYS) fail('LIMIT', `addWorkingDays scanned more than ${MAX_SCAN_DAYS} days`);
    checkDay(day, 'addWorkingDays result');
    if (isWorkingDay(cal, day)) left--;
  }
  return day;
}
// Working days d with from < d <= to; negative when to < from.
export function workingDaysBetween(cal, from, to) {
  if (from === to) return 0;
  const lo = Math.min(from, to), hi = Math.max(from, to);
  if (hi - lo > MAX_SCAN_DAYS) fail('LIMIT', `workingDaysBetween is limited to ${MAX_SCAN_DAYS} days`);
  let n = 0;
  for (let d = lo + 1; d <= hi; d++) if (isWorkingDay(cal, d)) n++;
  return to > from ? n : -n;
}
