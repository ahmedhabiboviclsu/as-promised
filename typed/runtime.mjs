// Closure compiler and evaluator. Steps compile lazily (first time a step is needed) and evaluate
// lazily with per-evaluation memoisation. Evidence (trace / deciding) is only built when asked for.
import { fail, TypedError } from './errors.mjs';
import { ratioRound } from './numeric.mjs';
import { addWorkingDays, checkDay, formatDate, isWorkingDay, versionFor, workingDaysBetween } from './dates.mjs';
import { serializer } from './types.mjs';

const ovf = (what) => fail('OVERFLOW', `integer overflow in ${what}`);
const safe = Number.isSafeInteger;

export function compileNode(rt, n) {
  switch (n.k) {
    case 'lit': { const v = n.v; return () => v; }
    case 'input': { const i = n.idx; return (c) => c.in[i]; }
    case 'item': { const i = n.idx; return i === null ? (c) => c.item : (c) => c.item[i]; }
    case 'step': return stepRef(rt, n.idx);
    case 'nary': return nary(rt, n);
    case 'cmp': {
      const a = compileNode(rt, n.a), b = compileNode(rt, n.b);
      switch (n.op) {
        case 'eq': return (c) => a(c) === b(c);
        case 'ne': return (c) => a(c) !== b(c);
        case 'lt': return (c) => a(c) < b(c);
        case 'le': return (c) => a(c) <= b(c);
        case 'gt': return (c) => a(c) > b(c);
        default: return (c) => a(c) >= b(c);
      }
    }
    case 'and': { const f = n.args.map((x) => compileNode(rt, x)); return (c) => { for (let i = 0; i < f.length; i++) if (!f[i](c)) return false; return true; }; }
    case 'or': { const f = n.args.map((x) => compileNode(rt, x)); return (c) => { for (let i = 0; i < f.length; i++) if (f[i](c)) return true; return false; }; }
    case 'not': { const a = compileNode(rt, n.a); return (c) => !a(c); }
    case 'if': {
      const k = compileNode(rt, n.cond), t = compileNode(rt, n.t), f = compileNode(rt, n.f);
      return (c) => (k(c) ? t(c) : f(c));
    }
    case 'choose': {
      const cases = n.cases.map((x) => ({ when: compileNode(rt, x.when), then: compileNode(rt, x.then), clause: x.clause }));
      const fb = compileNode(rt, n.fb.then), fbClause = n.fb.clause;
      return (c) => {
        for (let i = 0; i < cases.length; i++) {
          const k = cases[i];
          if (k.when(c)) {
            const v = k.then(c);
            if (c.dec !== null && !c.dec.includes(k.clause)) c.dec.push(k.clause);
            return v;
          }
        }
        const v = fb(c);
        if (c.dec !== null && fbClause !== null && !c.dec.includes(fbClause)) c.dec.push(fbClause);
        return v;
      };
    }
    case 'ratio': return ratioFn(rt, n);
    case 'convert': return convertFn(rt, n);
    case 'tier': return tierFn(rt, n);
    case 'agg': return aggFn(rt, n);
    case 'daysBetween': { const a = compileNode(rt, n.from), b = compileNode(rt, n.to); return (c) => b(c) - a(c); }
    case 'addDays': {
      const d = compileNode(rt, n.date), k = compileNode(rt, n.days);
      return (c) => { const r = d(c) + k(c); if (!safe(r)) ovf('addDays'); return checkDay(r, 'addDays result'); };
    }
    case 'cal': return calFn(rt, n);
    case 'lookup': return lookupFn(rt, n);
    default: throw new TypedError('INTERNAL', `unknown node kind ${n.k}`);
  }
}

function stepRef(rt, i) {
  return (c) => {
    let v = c.memo[i];
    if (v === undefined) v = runStep(rt, c, i);
    if (c.dec !== null) { const d = c.sdec[i]; for (let j = 0; j < d.length; j++) if (!c.dec.includes(d[j])) c.dec.push(d[j]); }
    return v;
  };
}

export function runStep(rt, c, i) {
  const st = rt.steps[i];
  let fn = st.fn;
  if (fn === null) { fn = st.fn = compileNode(rt, st.node); rt.stats.compiled++; }
  const pEv = c.ev, pDec = c.dec;
  c.ev = c.wantTrace ? [] : null;
  c.dec = c.wantDec ? [] : null;
  let v;
  try { v = fn(c); } catch (err) {
    if (err instanceof TypedError && err.step === undefined) err.step = st.id;
    throw err;
  }
  const ev = c.ev, dec = c.dec;
  c.ev = pEv; c.dec = pDec;
  c.memo[i] = v;
  rt.stats.stepEvals++;
  if (c.wantDec) c.sdec[i] = dec;
  if (c.wantTrace) {
    const entry = { id: st.id, source: st.source, value: st.ser(v) };
    if (ev.length) entry.evidence = ev;
    c.trace.push(entry);
  }
  return v;
}

function nary(rt, n) {
  const f = n.args.map((x) => compileNode(rt, x));
  const name = n.op;
  if (name === 'add' || name === 'sub') {
    const sign = name === 'add';
    if (f.length === 2) {
      const [a, b] = f;
      return sign ? (c) => { const r = a(c) + b(c); if (!safe(r)) ovf('add'); return r; }
        : (c) => { const r = a(c) - b(c); if (!safe(r)) ovf('sub'); return r; };
    }
    return (c) => {
      let r = f[0](c);
      for (let i = 1; i < f.length; i++) { r = sign ? r + f[i](c) : r - f[i](c); if (!safe(r)) ovf(name); }
      return r;
    };
  }
  if (name === 'mul') {
    return (c) => {
      let r = f[0](c);
      for (let i = 1; i < f.length; i++) { r *= f[i](c); if (!safe(r)) ovf('mul'); }
      return r;
    };
  }
  const isMin = name === 'min';
  return (c) => {
    let r = f[0](c);
    for (let i = 1; i < f.length; i++) { const x = f[i](c); if (isMin ? x < r : x > r) r = x; }
    return r;
  };
}

function ratioFn(rt, n) {
  const amount = n.amount ? compileNode(rt, n.amount) : null;
  const num = compileNode(rt, n.num), den = n.den ? compileNode(rt, n.den) : null;
  const denConst = n.denConst, mode = n.mode, inc = n.inc, op = n.op;
  const ser = serializer(n.ty);
  return (c) => {
    let nn = BigInt(num(c));
    if (amount) nn *= BigInt(amount(c));
    const dd = denConst ?? BigInt(den(c));
    const r = ratioRound(nn, dd, mode, inc, c.ev !== null);
    if (c.ev !== null) {
      c.ev.push({ kind: 'arithmetic', op, exact: r.exact, rounding: mode, increment: Number(inc), result: ser(r.value) });
    }
    return r.value;
  };
}

function convertFn(rt, n) {
  const q = compileNode(rt, n.q), num = compileNode(rt, n.num), den = compileNode(rt, n.den);
  const { shift, mode, inc } = n;
  const up = shift > 0 ? 10n ** BigInt(shift) : 1n, down = shift < 0 ? 10n ** BigInt(-shift) : 1n;
  const ser = serializer(n.ty);
  return (c) => {
    const r = ratioRound(BigInt(q(c)) * BigInt(num(c)) * up, BigInt(den(c)) * down, mode, inc, c.ev !== null);
    if (c.ev !== null) c.ev.push({ kind: 'arithmetic', op: 'convertQuantity', exact: r.exact, rounding: mode, increment: Number(inc), result: ser(r.value) });
    return r.value;
  };
}

function tierFn(rt, n) {
  const q = compileNode(rt, n.q);
  const { tiers, mode, inc } = n;
  const ser = serializer(n.ty);
  return (c) => {
    const total = BigInt(q(c));
    if (total < 0n) fail('BAD_QUANTITY', 'tierPrice quantity must not be negative');
    let num = 0n, den = 1n;
    const bands = c.ev !== null ? [] : null;
    for (const t of tiers) {
      if (total <= t.from) break;
      const top = t.upTo === null || total < t.upTo ? total : t.upTo;
      const units = top - t.from;
      num = num * t.per + t.price * units * den;
      den *= t.per;
      if (bands) bands.push({ from: Number(t.from), to: Number(top), units: Number(units), price: Number(t.price), per: Number(t.per) });
      if (top === total) break;
    }
    const last = tiers[tiers.length - 1];
    if (last.upTo !== null && total > last.upTo) fail('TIER_EXCEEDED', `quantity ${total} exceeds the last tier bound ${last.upTo}`);
    const r = ratioRound(num, den, mode, inc, c.ev !== null);
    if (bands) c.ev.push({ kind: 'arithmetic', op: 'tierPrice', bands, exact: r.exact, rounding: mode, increment: Number(inc), result: ser(r.value) });
    return r.value;
  };
}

function aggFn(rt, n) {
  const list = compileNode(rt, n.list);
  const where = n.where ? compileNode(rt, n.where) : null;
  const value = n.value ? compileNode(rt, n.value) : null;
  const op = n.op, listName = n.listName;
  const ser = serializer(n.ty);
  const iser = n.value ? serializer(n.value.ty) : null;
  return (c) => {
    const L = list(c);
    const rows = c.ev !== null ? [] : null;
    const saved = c.item;
    let acc = op === 'any' ? false : 0;
    for (let i = 0; i < L.length; i++) {
      c.item = L[i];
      const hit = where === null || where(c);
      if (hit) {
        if (op === 'sum') { const x = value(c); acc += x; if (!safe(acc)) ovf('sum'); if (rows) rows.push({ index: i, matched: true, value: iser(x) }); }
        else if (op === 'count') { acc++; if (rows) rows.push({ index: i, matched: true }); }
        else { acc = true; if (rows) rows.push({ index: i, matched: true }); break; }
      } else if (rows) rows.push({ index: i, matched: false });
    }
    c.item = saved;
    if (rows) c.ev.push({ kind: 'items', op, list: listName, itemCount: L.length, items: rows, result: ser(acc) });
    return acc;
  };
}

function calFn(rt, n) {
  const a = compileNode(rt, n.a), b = n.b ? compileNode(rt, n.b) : null;
  const cal = n.cal, op = n.op;
  const labelAt = (d) => versionFor(cal, d).label;
  return (c) => {
    const x = a(c);
    let r;
    if (op === 'isWorkingDay') r = isWorkingDay(cal, x);
    else if (op === 'addWorkingDays') { const k = b(c); if (!safe(k)) ovf(op); r = addWorkingDays(cal, x, k); }
    else r = workingDaysBetween(cal, x, b(c));
    if (c.ev !== null) {
      const e = { kind: 'calendar', op, calendar: cal.name, version: labelAt(x) };
      if (op === 'addWorkingDays') { e.resultVersion = labelAt(r); e.result = formatDate(r); } else e.result = r;
      c.ev.push(e);
    }
    return r;
  };
}

function lookupFn(rt, n) {
  const key = compileNode(rt, n.key), date = compileNode(rt, n.date);
  const dflt = n.dflt ? compileNode(rt, n.dflt) : null;
  const { table } = n;
  return (c) => {
    const k = key(c), d = date(c);
    const rows = table.byKey.get(k);
    let hit = null;
    if (rows) for (let i = 0; i < rows.length; i++) if (rows[i].from <= d && d <= rows[i].to) { hit = rows[i]; break; }
    if (hit === null) {
      if (dflt === null) fail('NO_TABLE_ROW', `table ${table.name} has no row for ${JSON.stringify(k)} on ${formatDate(d)}`);
      const v = dflt(c);
      if (c.ev !== null) c.ev.push({ kind: 'table', table: table.name, version: table.version, key: k, date: formatDate(d), row: null, usedDefault: true, value: table.ser(v) });
      return v;
    }
    if (c.ev !== null) {
      c.ev.push({
        kind: 'table', table: table.name, version: hit.version, key: k, date: formatDate(d),
        row: { from: Number.isFinite(hit.from) ? formatDate(hit.from) : null, to: Number.isFinite(hit.to) ? formatDate(hit.to) : null },
        value: table.ser(hit.value),
      });
    }
    return hit.value;
  };
}

