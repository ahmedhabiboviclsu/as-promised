// Data-defined calculation engine. A policy is plain JSON; prepare() validates and compiles it once,
// run()/prove()/counterexamples() then evaluate it. No industry-specific rules live here.
import {
  CalcError, fail, R, radd, rsub, rmul, rdiv, rcmp, isInt, rfloor, parseNumber, formatRat, roundRat,
  ROUNDING_MODES, parseDate, formatDay, daysFromCivil, civilFromDays, addMonths, weekday, fdiv,
} from './exact.js';

export { CalcError };

const DEFAULT_CURRENCIES = { USD: 2, EUR: 2, GBP: 2, CAD: 2, AUD: 2, CHF: 2, JPY: 0, KRW: 0, KWD: 3 };
const DEFAULT_UNITS = {
  s: ['time', '1'], min: ['time', '60'], h: ['time', '3600'], day: ['time', '86400'], week: ['time', '604800'],
  mm: ['length', '1/1000'], cm: ['length', '1/100'], m: ['length', '1'], km: ['length', '1000'],
  g: ['mass', '1/1000'], kg: ['mass', '1'], ml: ['volume', '1/1000'], l: ['volume', '1'], kwh: ['energy', '1'],
};
const WD = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const NUM = '[+-]?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?';
const MAX_LOOP = 100000;

const rr = (v) => ({ n: v.n, d: v.d });
const isRatV = (v) => v.t === 'num' || v.t === 'money' || v.t === 'qty' || v.t === 'rate';
const withR = (v, r) => ({ ...v, n: r.n, d: r.d });
const num = (r) => ({ t: 'num', n: r.n, d: r.d });
const bool = (b) => ({ t: 'bool', b });
const ok = (v, ev = []) => ({ v, ev });
const nonSpine = (ev) => ev.map((e) => (e.spine ? { ...e, spine: false } : e));
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);

export function prepare(policy) {
  if (!isObj(policy)) fail('BAD_POLICY', 'policy must be a JSON object');
  if (policy.schema !== undefined && policy.schema !== 'calc-policy/1') fail('BAD_POLICY', `unsupported schema ${policy.schema}`);
  const name = policy.name || 'unnamed';
  const cx = {
    currencies: { ...DEFAULT_CURRENCIES, ...(policy.currencies || {}) },
    units: {}, clauses: policy.clauses || {}, defs: policy.defs || {}, facts: policy.facts || {},
    calendars: {}, schedules: {}, tiers: {},
  };
  for (const [u, [dim, f]] of Object.entries(DEFAULT_UNITS)) cx.units[u] = { dim, fr: parseNumber(f) };
  for (const [u, def] of Object.entries(policy.units || {})) {
    if (!isObj(def) || typeof def.dim !== 'string') fail('BAD_POLICY', `unit ${u} needs dim and factor`);
    cx.units[u] = { dim: def.dim, fr: parseNumber(def.factor) };
  }
  for (const [id, c] of Object.entries(cx.clauses)) {
    if (!isObj(c) || typeof c.source !== 'string' || !c.source) fail('BAD_POLICY', `clause ${id} needs a source`);
  }
  if (policy.result === undefined) fail('BAD_POLICY', 'policy needs a result expression');
  for (const [fq, q] of Object.entries(policy.questions || {})) {
    if (!cx.facts[fq]) fail('BAD_POLICY', `question for undeclared fact ${JSON.stringify(fq)}`);
    if (!isObj(q) || typeof q.prompt !== 'string' || !q.prompt) fail('BAD_POLICY', `question for ${fq} needs a prompt`);
    for (const k of ['reason', 'source']) if (q[k] !== undefined && typeof q[k] !== 'string') fail('BAD_POLICY', `question for ${fq}: ${k} must be text`);
  }

  // ---------- typed values ----------
  const unitOf = (u) => cx.units[u] || fail('UNKNOWN_UNIT', `unknown unit ${JSON.stringify(u)}`);
  const digits = (cur) => (cx.currencies[cur] !== undefined ? cx.currencies[cur] : fail('UNKNOWN_CURRENCY', `unknown currency ${JSON.stringify(cur)}`));
  function parseValue(text) {
    const s = String(text).trim();
    let m;
    if (/^[+-]?\d{4,9}-\d{2}-\d{2}$/.test(s)) return { t: 'date', day: parseDate(s) };
    if ((m = new RegExp(`^(${NUM})\\s+([A-Z]{3})\\s*/\\s*([A-Za-z]\\w*)$`).exec(s))) { digits(m[2]); unitOf(m[3]); return { t: 'rate', cur: m[2], per: m[3], ...parseNumber(m[1]) }; }
    if ((m = new RegExp(`^(${NUM})\\s+([A-Z]{3})$`).exec(s))) { digits(m[2]); return { t: 'money', cur: m[2], ...parseNumber(m[1]) }; }
    if ((m = new RegExp(`^(${NUM})\\s+([A-Za-z]\\w*)$`).exec(s))) { unitOf(m[2]); return { t: 'qty', unit: m[2], ...parseNumber(m[1]) }; }
    if (new RegExp(`^${NUM}$`).test(s) || /^[+-]?\d+\/\d+$/.test(s)) return num(parseNumber(s));
    return fail('BAD_VALUE', `cannot read value ${JSON.stringify(text)}`);
  }
  const jsNum = (x) => {
    if (typeof x !== 'number' || !Number.isFinite(x)) fail('BAD_VALUE', `not a finite number: ${String(x)}`);
    if (Number.isInteger(x) && !Number.isSafeInteger(x)) fail('IMPRECISE_NUMBER', `${x} exceeds JavaScript's exact integer range; supply it as a string`);
    return String(x);
  };

  function fmt(v) {
    switch (v.t) {
      case 'num': return formatRat(v);
      case 'money': return `${formatRat(v, digits(v.cur))} ${v.cur}`;
      case 'qty': return `${formatRat(v)} ${v.unit}`;
      case 'rate': return `${formatRat(v, digits(v.cur))} ${v.cur}/${v.per}`;
      case 'date': return formatDay(v.day);
      case 'bool': return String(v.b);
      case 'str': return JSON.stringify(v.s);
      case 'list': return `[${v.items.length} items]`;
      default: return `{${v.t}}`;
    }
  }
  const typeName = (v) => (v.t === 'money' ? `money(${v.cur})` : v.t === 'qty' ? `qty(${v.unit})` : v.t === 'rate' ? `rate(${v.cur}/${v.per})` : v.t);

  function conv(q, u) {
    const a = unitOf(q.unit), b = unitOf(u);
    if (a.dim !== b.dim) fail('INCOMPATIBLE_UNITS', `cannot convert ${q.unit} (${a.dim}) to ${u} (${b.dim})`);
    return rmul(rr(q), rdiv(a.fr, b.fr));
  }

  // ---------- facts ----------
  function parseScalar(decl, raw, label) {
    const t = decl.type;
    const bad = (why) => fail('BAD_FACT', `${label}: ${why}`, { fact: label });
    let v;
    switch (t) {
      case 'int': case 'num': {
        const s = typeof raw === 'number' ? jsNum(raw) : typeof raw === 'string' ? raw : bad(`expected ${t}`);
        if (t === 'int' && !/^[+-]?\d+$/.test(s.trim())) bad('expected an integer');
        v = num(parseNumber(s)); break;
      }
      case 'money': {
        if (typeof raw === 'string' && /[A-Z]{3}\s*$/.test(raw.trim())) v = parseValue(raw);
        else if (decl.cur && (typeof raw === 'number' || typeof raw === 'string')) v = { t: 'money', cur: decl.cur, ...parseNumber(typeof raw === 'number' ? jsNum(raw) : raw) };
        else bad('expected money like "30.00 USD"');
        if (v.t !== 'money') bad('expected money');
        if (decl.cur && v.cur !== decl.cur) fail('INCOMPATIBLE_CURRENCY', `${label}: expected ${decl.cur}, got ${v.cur}`);
        break;
      }
      case 'qty': {
        if (typeof raw === 'string' && /[A-Za-z]\w*\s*$/.test(raw.trim())) v = parseValue(raw);
        else if (decl.unit && (typeof raw === 'number' || typeof raw === 'string')) v = { t: 'qty', unit: decl.unit, ...parseNumber(typeof raw === 'number' ? jsNum(raw) : raw) };
        else bad('expected quantity like "3 h"');
        if (v.t !== 'qty') bad('expected quantity');
        if (decl.unit && unitOf(v.unit).dim !== unitOf(decl.unit).dim) fail('INCOMPATIBLE_UNITS', `${label}: expected ${unitOf(decl.unit).dim} (${decl.unit}), got ${v.unit}`);
        break;
      }
      case 'rate': v = typeof raw === 'string' ? parseValue(raw) : bad('expected rate like "0.50 USD/day"'); if (v.t !== 'rate') bad('expected rate'); break;
      case 'date': if (typeof raw !== 'string') bad('expected YYYY-MM-DD'); v = { t: 'date', day: parseDate(raw) }; break;
      case 'bool': if (typeof raw !== 'boolean') bad('expected true or false'); v = bool(raw); break;
      case 'str': if (typeof raw !== 'string') bad('expected string'); v = { t: 'str', s: raw }; break;
      case 'enum': if (!Array.isArray(decl.values) || !decl.values.includes(raw)) bad(`expected one of ${JSON.stringify(decl.values)}`); v = { t: 'str', s: raw }; break;
      default: fail('BAD_POLICY', `fact ${label} has unknown type ${JSON.stringify(t)}`);
    }
    if (v.t === 'num' || v.t === 'money' || v.t === 'qty') {
      const lim = (x) => parseNumber(String(x));
      if (decl.min !== undefined && rcmp(rr(v), lim(decl.min)) < 0) fail('FACT_OUT_OF_RANGE', `${label}: ${fmt(v)} is below minimum ${decl.min}`);
      if (decl.max !== undefined && rcmp(rr(v), lim(decl.max)) > 0) fail('FACT_OUT_OF_RANGE', `${label}: ${fmt(v)} is above maximum ${decl.max}`);
    }
    return v;
  }
  function parseFact(fname, decl, raw) {
    if (decl.type !== 'list') return parseScalar(decl, raw, fname);
    if (!Array.isArray(raw)) fail('BAD_FACT', `${fname}: expected a list`);
    if (raw.length > decl.max) fail('LIST_TOO_LONG', `${fname}: ${raw.length} items exceeds the declared maximum of ${decl.max}`);
    const items = raw.map((it, i) => {
      if (!isObj(it)) fail('BAD_FACT', `${fname}[${i}]: expected an object`);
      const f = {};
      for (const [k, d] of Object.entries(decl.item)) {
        if (!(k in it)) fail('BAD_FACT', `${fname}[${i}]: missing field ${k}`);
        f[k] = parseScalar(d, it[k], `${fname}[${i}].${k}`);
      }
      for (const k of Object.keys(it)) if (!(k in decl.item)) fail('BAD_FACT', `${fname}[${i}]: unknown field ${k}`);
      return { t: 'obj', f };
    });
    return { t: 'list', items };
  }
  for (const [fname, d] of Object.entries(cx.facts)) {
    if (!isObj(d) || !d.type) fail('BAD_POLICY', `fact ${fname} needs a type`);
    if (d.type === 'list' && (!Number.isInteger(d.max) || d.max < 0 || d.max > MAX_LOOP || !isObj(d.item))) fail('BAD_POLICY', `list fact ${fname} needs integer max (<= ${MAX_LOOP}) and item field types`);
  }
  function parseFacts(raw) {
    if (!isObj(raw)) fail('BAD_FACTS', 'facts must be a JSON object');
    const m = new Map();
    for (const [k, v] of Object.entries(raw)) {
      if (!cx.facts[k]) fail('UNKNOWN_FACT', `fact ${JSON.stringify(k)} is not declared by this policy`);
      m.set(k, parseFact(k, cx.facts[k], v));
    }
    return m;
  }

  // ---------- schedules, tiers, calendars ----------
  for (const [sn, s] of Object.entries(policy.schedules || {})) {
    if (!Array.isArray(s.entries) || !s.entries.length) fail('BAD_POLICY', `schedule ${sn} needs entries`);
    const es = s.entries.map((e, i) => {
      if (typeof e.source !== 'string') fail('BAD_POLICY', `schedule ${sn} entry ${i} needs a source`);
      const from = parseDate(e.from), to = e.to == null ? null : parseDate(e.to);
      if (to !== null && to < from) fail('BAD_POLICY', `schedule ${sn} entry ${i} ends before it starts`);
      return { from, to, value: parseValue(e.value), source: e.source };
    }).sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
    for (let i = 1; i < es.length; i++) {
      if (es[i - 1].to === null || es[i].from <= es[i - 1].to) fail('SCHEDULE_OVERLAP', `schedule ${sn} has overlapping effective ranges at ${formatDay(es[i].from)}`);
    }
    cx.schedules[sn] = es;
  }
  for (const [tn, t] of Object.entries(policy.tiers || {})) {
    if (!Array.isArray(t.tiers) || !t.tiers.length) fail('BAD_POLICY', `tiers ${tn} needs a tiers list`);
    let prev = null, kind = null;
    const ts = t.tiers.map((x, i) => {
      const rate = parseValue(x.rate);
      if (rate.t !== 'rate' && rate.t !== 'money') fail('BAD_POLICY', `tiers ${tn}[${i}] rate must be money or a rate`);
      const sig = rate.t + rate.cur + (rate.per || '');
      if (kind && kind !== sig) fail('BAD_POLICY', `tiers ${tn}[${i}] mixes rate types`);
      kind = sig;
      let upTo = null;
      if (x.upTo != null) {
        const u = parseValue(String(x.upTo));
        upTo = u.t === 'qty' ? (rate.t === 'rate' ? conv(u, rate.per) : fail('BAD_POLICY', `tiers ${tn}[${i}] has a unit bound but a unitless rate`)) : u.t === 'num' ? rr(u) : fail('BAD_POLICY', `tiers ${tn}[${i}] bad upTo`);
        if (prev && rcmp(upTo, prev) <= 0) fail('BAD_POLICY', `tiers ${tn} bounds must increase`);
        prev = upTo;
      } else if (i !== t.tiers.length - 1) fail('BAD_POLICY', `tiers ${tn}: only the last tier may be unbounded`);
      return { upTo, rate, source: x.source || t.source };
    });
    if (ts[ts.length - 1].upTo !== null) fail('BAD_POLICY', `tiers ${tn}: last tier must be unbounded (upTo null)`);
    if (ts.some((x) => !x.source)) fail('BAD_POLICY', `tiers ${tn} needs a source on the set or each tier`);
    cx.tiers[tn] = ts;
  }
  for (const [cn, c] of Object.entries(policy.calendars || {})) {
    const weekend = new Set(c.weekend || [6, 7]);
    for (const w of weekend) if (!Number.isInteger(w) || w < 1 || w > 7) fail('BAD_POLICY', `calendar ${cn} weekend days are 1 (Monday) to 7 (Sunday)`);
    const closed = new Map();
    for (const h of c.closed || []) closed.set(parseDate(h.date).toString(), { name: h.name || 'closed', source: h.source || c.source || `calendar ${cn}` });
    cx.calendars[cn] = { weekend, closed, source: c.source || `calendar ${cn}` };
  }

  // ---------- events ----------
  const clauseEv = (id, kind, spine) => ({ kind, id, source: cx.clauses[id].source, text: cx.clauses[id].text, spine });
  function ctxOf(node) {
    const out = [], seen = new Set();
    (function walk(n) {
      if (Array.isArray(n)) return n.forEach(walk);
      if (!isObj(n)) return undefined;
      if (typeof n.cite === 'string' && cx.clauses[n.cite]) out.push(clauseEv(n.cite, 'context', false));
      if (typeof n.ref === 'string' && !seen.has(n.ref) && cx.defs[n.ref] !== undefined) { seen.add(n.ref); walk(cx.defs[n.ref]); }
      if (n.op === 'lookup') out.push({ kind: 'context', id: n.schedule, source: `schedule ${n.schedule}`, text: 'rate schedule not consulted', spine: false });
      if (n.op === 'tiered') out.push({ kind: 'context', id: n.tiers, source: `tiers ${n.tiers}`, text: 'tier table not consulted', spine: false });
      Object.values(n).forEach(walk);
      return undefined;
    })(node);
    return out;
  }

  // ---------- arithmetic on typed values ----------
  const arith = (text, spine = true) => ({ kind: 'arith', text, spine });
  function lin(a, b, sign) {
    if (a.t !== b.t || !isRatV(a)) fail('TYPE_MISMATCH', `cannot ${sign > 0 ? 'add' : 'subtract'} ${typeName(a)} and ${typeName(b)}`);
    let br = rr(b);
    if (a.t === 'money' && a.cur !== b.cur) fail('INCOMPATIBLE_CURRENCY', `cannot combine ${a.cur} and ${b.cur}`);
    if (a.t === 'qty') br = conv(b, a.unit);
    if (a.t === 'rate' && (a.cur !== b.cur || a.per !== b.per)) fail('TYPE_MISMATCH', `cannot combine ${typeName(a)} and ${typeName(b)}`);
    return withR(a, sign > 0 ? radd(rr(a), br) : rsub(rr(a), br));
  }
  function mul(a, b) {
    if (a.t === 'num') { if (b.t === 'num') return num(rmul(a, b)); if (isRatV(b)) return withR(b, rmul(a, b)); }
    if (b.t === 'num' && isRatV(a)) return withR(a, rmul(a, b));
    if (a.t === 'qty' && b.t === 'rate') [a, b] = [b, a];
    if (a.t === 'rate' && b.t === 'qty') return { t: 'money', cur: a.cur, ...rmul(rr(a), conv(b, a.per)) };
    return fail('TYPE_MISMATCH', `cannot multiply ${typeName(a)} by ${typeName(b)}`);
  }
  function div(a, b) {
    if (!isRatV(a) || !isRatV(b)) fail('TYPE_MISMATCH', `cannot divide ${typeName(a)} by ${typeName(b)}`);
    if (b.n === 0n) fail('DIVIDE_BY_ZERO', `division by zero: ${fmt(a)} / ${fmt(b)}`);
    if (b.t === 'num' && a.t !== 'num') return withR(a, rdiv(a, b));
    if (a.t === 'num' && b.t === 'num') return num(rdiv(a, b));
    if (a.t === 'qty' && b.t === 'qty') return num(rdiv(rr(a), conv(b, a.unit)));
    if (a.t === 'money' && b.t === 'money') {
      if (a.cur !== b.cur) fail('INCOMPATIBLE_CURRENCY', `cannot divide ${a.cur} by ${b.cur}`);
      return num(rdiv(a, b));
    }
    if (a.t === 'money' && b.t === 'qty') return { t: 'rate', cur: a.cur, per: b.unit, ...rdiv(a, b) };
    return fail('TYPE_MISMATCH', `cannot divide ${typeName(a)} by ${typeName(b)}`);
  }
  function cmp(a, b) {
    if (a.t !== b.t) fail('TYPE_MISMATCH', `cannot compare ${typeName(a)} with ${typeName(b)}`);
    switch (a.t) {
      case 'num': return rcmp(a, b);
      case 'money': if (a.cur !== b.cur) fail('INCOMPATIBLE_CURRENCY', `cannot compare ${a.cur} with ${b.cur}`); return rcmp(a, b);
      case 'qty': return rcmp(rr(a), conv(b, a.unit));
      case 'rate': if (a.cur !== b.cur || a.per !== b.per) fail('TYPE_MISMATCH', 'rates differ in currency or unit'); return rcmp(a, b);
      case 'date': return a.day < b.day ? -1 : a.day > b.day ? 1 : 0;
      case 'bool': return a.b === b.b ? 0 : 2;
      case 'str': return a.s === b.s ? 0 : 2;
      default: return fail('TYPE_MISMATCH', `cannot compare ${a.t}`);
    }
  }
  const asBool = (v, what) => (v.t === 'bool' ? v.b : fail('TYPE_MISMATCH', `${what} must be true/false, got ${typeName(v)}`));
  const asInt = (v, what) => (v.t === 'num' && isInt(v) ? v.n : fail('TYPE_MISMATCH', `${what} must be an integer, got ${fmt(v)}`));
  const asDate = (v, what) => (v.t === 'date' ? v.day : fail('TYPE_MISMATCH', `${what} must be a date, got ${typeName(v)}`));

  // calendars
  const getCal = (n) => cx.calendars[n] || fail('UNKNOWN_CALENDAR', `unknown calendar ${JSON.stringify(n)}`);
  const isWork = (cal, day) => !cal.weekend.has(weekday(day)) && !cal.closed.has(day.toString());
  function closedEv(cn, cal, day, includeWeekend) {
    const c = cal.closed.get(day.toString());
    if (c) return { kind: 'calendar', id: cn, source: c.source, text: `${formatDay(day)} closed: ${c.name}`, spine: true };
    if (includeWeekend) return { kind: 'calendar', id: cn, source: cal.source, text: `${formatDay(day)} is a ${WD[weekday(day)]} (weekend)`, spine: true };
    return null;
  }

  // ---------- compiler ----------
  const defFns = new Map();
  const need = (node, key) => (node[key] === undefined ? fail('BAD_POLICY', `op ${node.op} needs "${key}"`, { node }) : node[key]);

  function comp(node) {
    const f = compNode(node);
    if (isObj(node) && node.cite !== undefined) {
      if (!cx.clauses[node.cite]) fail('BAD_POLICY', `unknown clause ${JSON.stringify(node.cite)}`);
      const id = node.cite;
      return (env) => { const r = f(env); return ok(r.v, [clauseEv(id, 'clause', true), ...r.ev]); };
    }
    return f;
  }
  function evalAll(fns, env) {
    const vs = [], ev = [];
    for (const f of fns) { const r = f(env); vs.push(r.v); ev.push(...r.ev); }
    return { vs, ev };
  }
  const fixed = (node, n) => {
    const a = node.args;
    if (!Array.isArray(a) || a.length !== n) fail('BAD_POLICY', `op ${node.op} needs exactly ${n} args`);
    return a.map(comp);
  };
  const variadic = (node) => {
    if (!Array.isArray(node.args) || node.args.length < 1) fail('BAD_POLICY', `op ${node.op} needs args`);
    return node.args.map(comp);
  };

  function compNode(node) {
    if (typeof node === 'number') { const v = num(parseNumber(jsNum(node))); return () => ok(v); }
    if (typeof node === 'boolean') { const v = bool(node); return () => ok(v); }
    if (typeof node === 'string') { const v = { t: 'str', s: node }; return () => ok(v); }
    if (!isObj(node)) return fail('BAD_POLICY', `bad expression: ${JSON.stringify(node)}`);
    if (node.op === undefined) {
      for (const k of ['money', 'qty', 'rate', 'date', 'num']) {
        if (node[k] !== undefined) {
          const v = k === 'num' ? num(parseNumber(typeof node[k] === 'number' ? jsNum(node[k]) : node[k])) : parseValue(node[k]);
          if (v.t !== k) fail('BAD_POLICY', `literal ${JSON.stringify(node[k])} is not a ${k}`);
          return () => ok(v);
        }
      }
      if (node.fact !== undefined) {
        const fname = node.fact;
        if (!cx.facts[fname]) fail('BAD_POLICY', `expression uses undeclared fact ${JSON.stringify(fname)}`);
        return (env) => {
          const v = env.facts.get(fname);
          if (v === undefined) throw new CalcError('MISSING_FACT', `fact ${fname} is not known`, { fact: fname });
          return ok(v);
        };
      }
      if (node.ref !== undefined) {
        const rn = node.ref;
        if (cx.defs[rn] === undefined) fail('BAD_POLICY', `reference to undefined def ${JSON.stringify(rn)}`);
        return (env) => {
          if (env.memo.has(rn)) return env.memo.get(rn);
          if (env.busy.has(rn)) fail('CYCLE', `def ${rn} depends on itself`);
          env.busy.add(rn);
          try {
            const r = defFns.get(rn)({ ...env, vars: new Map() });
            env.memo.set(rn, r);
            return r;
          } finally { env.busy.delete(rn); }
        };
      }
      if (node.var !== undefined) {
        const vn = node.var;
        return (env) => (env.vars.has(vn) ? ok(env.vars.get(vn)) : fail('UNBOUND_VAR', `variable ${vn} is not bound here`));
      }
      return fail('BAD_POLICY', `expression has no op or literal: ${JSON.stringify(node)}`);
    }
    const op = node.op;
    switch (op) {
      case 'add': case 'sub': {
        const fs = variadic(node);
        if (op === 'sub' && fs.length !== 2) fail('BAD_POLICY', 'sub needs exactly 2 args');
        return (env) => {
          const { vs, ev } = evalAll(fs, env);
          let acc = vs[0];
          for (let i = 1; i < vs.length; i++) {
            const nxt = lin(acc, vs[i], op === 'add' ? 1 : -1);
            ev.push(arith(`${fmt(acc)} ${op === 'add' ? '+' : '-'} ${fmt(vs[i])} = ${fmt(nxt)}`));
            acc = nxt;
          }
          return ok(acc, ev);
        };
      }
      case 'mul': {
        const fs = variadic(node);
        return (env) => {
          const { vs, ev } = evalAll(fs, env);
          let acc = vs[0];
          for (let i = 1; i < vs.length; i++) {
            const nxt = mul(acc, vs[i]);
            ev.push(arith(`${fmt(acc)} × ${fmt(vs[i])} = ${fmt(nxt)}`));
            acc = nxt;
          }
          return ok(acc, ev);
        };
      }
      case 'div': {
        const [fa, fb] = fixed(node, 2);
        return (env) => {
          const a = fa(env), b = fb(env), v = div(a.v, b.v);
          return ok(v, [...a.ev, ...b.ev, arith(`${fmt(a.v)} ÷ ${fmt(b.v)} = ${fmt(v)}`)]);
        };
      }
      case 'neg': case 'abs': {
        const [fa] = fixed(node, 1);
        return (env) => {
          const a = fa(env);
          if (!isRatV(a.v)) fail('TYPE_MISMATCH', `${op} needs a number-like value`);
          return ok(withR(a.v, op === 'neg' ? R(-a.v.n, a.v.d) : R(a.v.n < 0n ? -a.v.n : a.v.n, a.v.d)), a.ev);
        };
      }
      case 'min': case 'max': {
        const fs = variadic(node);
        return (env) => {
          const rs = fs.map((f) => f(env));
          let best = 0;
          for (let i = 1; i < rs.length; i++) {
            const c = cmp(rs[i].v, rs[best].v);
            if (c === 2) fail('TYPE_MISMATCH', `${op} needs ordered values`);
            if (op === 'min' ? c < 0 : c > 0) best = i;
          }
          const ev = rs.flatMap((r, i) => (i === best ? r.ev : nonSpine(r.ev)));
          ev.push(arith(`${op}(${rs.map((r) => fmt(r.v)).join(', ')}) = ${fmt(rs[best].v)}`));
          return ok(rs[best].v, ev);
        };
      }
      case 'intdiv': case 'mod': {
        const [fa, fb] = fixed(node, 2);
        return (env) => {
          const a = fa(env), b = fb(env);
          const x = asInt(a.v, `${op} left operand`), y = asInt(b.v, `${op} right operand`);
          if (y === 0n) fail('DIVIDE_BY_ZERO', `${op} by zero: ${x} / ${y}`);
          const q = fdiv(x, y), v = op === 'intdiv' ? q : x - q * y;
          return ok(num(R(v)), [...a.ev, ...b.ev, arith(`${op === 'intdiv' ? 'floor(' + x + ' ÷ ' + y + ')' : x + ' mod ' + y} = ${v}`)]);
        };
      }
      case 'pow': {
        const [fa, fb] = fixed(node, 2);
        return (env) => {
          const a = fa(env), b = fb(env);
          if (a.v.t !== 'num') fail('TYPE_MISMATCH', 'pow base must be a plain number');
          const e = asInt(b.v, 'pow exponent');
          if (e > 4096n || e < -4096n) fail('LIMIT', 'pow exponent must be within ±4096');
          const k = e < 0n ? -e : e;
          let r = R(a.v.n ** k, a.v.d ** k);
          if (e < 0n) r = rdiv(R(1n), r);
          return ok(num(r), [...a.ev, ...b.ev, arith(`${fmt(a.v)} ^ ${e} = ${formatRat(r)}`)]);
        };
      }
      case 'round': {
        const fa = comp(need(node, 'of'));
        const mode = node.mode;
        if (mode === undefined) fail('ROUNDING_MODE_REQUIRED', `round needs an explicit mode (${ROUNDING_MODES.join(', ')})`);
        if (!ROUNDING_MODES.includes(mode)) fail('BAD_ROUNDING_MODE', `unknown rounding mode ${JSON.stringify(mode)}`);
        return (env) => {
          const a = fa(env);
          if (!isRatV(a.v)) fail('TYPE_MISMATCH', 'round needs a number-like value');
          let places = node.places;
          if (places === undefined) places = a.v.t === 'money' || a.v.t === 'rate' ? digits(a.v.cur) : fail('BAD_POLICY', 'round needs places for non-money values');
          const rd = roundRat(rr(a.v), places, mode);
          const out = withR(a.v, rd.value);
          return ok(out, [...a.ev, { kind: 'round', text: `round(${formatRat(rr(a.v))}, ${places} places, ${mode}) = ${fmt(out)}${rd.tie ? ' (exact tie)' : rd.exact ? ' (already exact)' : ''}`, mode, places, tie: rd.tie, spine: true }]);
        };
      }
      case 'convert': {
        const fa = comp(need(node, 'of')), u = need(node, 'unit');
        return (env) => {
          const a = fa(env);
          if (a.v.t !== 'qty') fail('TYPE_MISMATCH', 'convert needs a quantity');
          const v = { t: 'qty', unit: u, ...conv(a.v, u) };
          return ok(v, [...a.ev, arith(`${fmt(a.v)} = ${fmt(v)}`)]);
        };
      }
      case 'qty': {
        const fa = comp(need(node, 'of')), u = need(node, 'unit');
        unitOf(u);
        return (env) => { const a = fa(env); if (a.v.t !== 'num') fail('TYPE_MISMATCH', 'qty needs a plain number'); return ok({ t: 'qty', unit: u, n: a.v.n, d: a.v.d }, a.ev); };
      }
      case 'money': {
        const fa = comp(need(node, 'of')), cur = need(node, 'cur');
        digits(cur);
        return (env) => { const a = fa(env); if (a.v.t !== 'num') fail('TYPE_MISMATCH', 'money needs a plain number'); return ok({ t: 'money', cur, n: a.v.n, d: a.v.d }, a.ev); };
      }
      case 'amount': {
        const fa = comp(need(node, 'of'));
        return (env) => {
          const a = fa(env);
          if (a.v.t === 'money') return ok(num(rr(a.v)), a.ev);
          if (a.v.t === 'qty') return ok(num(node.unit ? conv(a.v, node.unit) : rr(a.v)), a.ev);
          return fail('TYPE_MISMATCH', 'amount needs money or a quantity');
        };
      }
      case 'eq': case 'ne': case 'lt': case 'le': case 'gt': case 'ge': {
        const [fa, fb] = fixed(node, 2);
        return (env) => {
          const a = fa(env), b = fb(env), c = cmp(a.v, b.v);
          if (c === 2 && op !== 'eq' && op !== 'ne') fail('TYPE_MISMATCH', `${op} needs ordered values`);
          const r = op === 'eq' ? c === 0 : op === 'ne' ? c !== 0 : op === 'lt' ? c < 0 : op === 'le' ? c <= 0 : op === 'gt' ? c > 0 : c >= 0;
          return ok(bool(r), nonSpine([...a.ev, ...b.ev]));
        };
      }
      case 'not': {
        const [fa] = fixed(node, 1);
        return (env) => { const a = fa(env); return ok(bool(!asBool(a.v, 'not operand')), nonSpine(a.ev)); };
      }
      case 'and': case 'or': {
        const fs = variadic(node), ctxs = node.args.map(ctxOf);
        return (env) => {
          const ev = [];
          for (let i = 0; i < fs.length; i++) {
            const r = fs[i](env);
            ev.push(...nonSpine(r.ev));
            const b = asBool(r.v, `${op} operand`);
            if (op === 'and' ? !b : b) { for (let j = i + 1; j < fs.length; j++) ev.push(...ctxs[j]); return ok(bool(b), ev); }
          }
          return ok(bool(op === 'and'), ev);
        };
      }
      case 'if': {
        const fc = comp(need(node, 'cond')), ft = comp(need(node, 'then')), fe = comp(need(node, 'else'));
        const ct = ctxOf(node.then), ce = ctxOf(node.else);
        return (env) => {
          const c = fc(env);
          const b = asBool(c.v, 'if condition');
          const r = (b ? ft : fe)(env);
          return ok(r.v, [...nonSpine(c.ev), ...r.ev, ...(b ? ce : ct)]);
        };
      }
      case 'cases': {
        if (!Array.isArray(node.cases) || !node.cases.length) fail('BAD_POLICY', 'cases needs a non-empty cases list');
        const cs = node.cases.map((c) => {
          if (c.cite !== undefined && !cx.clauses[c.cite]) fail('BAD_POLICY', `unknown clause ${JSON.stringify(c.cite)}`);
          return { when: comp(need({ op: 'case', ...c }, 'when')), then: comp(need({ op: 'case', ...c }, 'then')), cite: c.cite, ctx: ctxOf(c) };
        });
        const hasElse = node.else !== undefined;
        const fe = hasElse ? comp(node.else) : null, ce = hasElse ? ctxOf(node.else) : [];
        return (env) => {
          const ev = [];
          for (let i = 0; i < cs.length; i++) {
            const w = cs[i].when(env);
            ev.push(...nonSpine(w.ev));
            if (asBool(w.v, 'case condition')) {
              const t = cs[i].then(env);
              if (cs[i].cite) ev.push(clauseEv(cs[i].cite, 'clause', true));
              ev.push(...t.ev);
              for (let j = i + 1; j < cs.length; j++) ev.push(...cs[j].ctx);
              ev.push(...ce);
              return ok(t.v, ev);
            }
            ev.push(...cs[i].ctx);
          }
          if (!fe) fail('NO_CASE_MATCHED', 'no case applied and the policy has no else');
          const r = fe(env);
          return ok(r.v, [...ev, ...r.ev]);
        };
      }
      // dates
      case 'makeDate': {
        const [fy, fm, fd] = ['y', 'm', 'd'].map((k) => comp(need(node, k)));
        return (env) => {
          const y = fy(env), m = fm(env), d = fd(env);
          return ok({ t: 'date', day: daysFromCivil(asInt(y.v, 'year'), asInt(m.v, 'month'), asInt(d.v, 'day')) }, [...y.ev, ...m.ev, ...d.ev]);
        };
      }
      case 'addDays': case 'addMonths': {
        const fd = comp(need(node, 'date')), fn = comp(need(node, 'n'));
        if (op === 'addMonths' && !['clamp', 'error'].includes(node.overflow)) fail('BAD_POLICY', "addMonths needs overflow 'clamp' or 'error'");
        return (env) => {
          const d = fd(env), n = fn(env);
          const day = asDate(d.v, 'date'), k = asInt(n.v, 'n');
          const out = op === 'addDays' ? day + k : addMonths(day, k, node.overflow);
          return ok({ t: 'date', day: out }, [...d.ev, ...n.ev, arith(`${formatDay(day)} + ${k} ${op === 'addDays' ? 'days' : 'months'} = ${formatDay(out)}`)]);
        };
      }
      case 'diffDays': {
        const [fa, fb] = fixed(node, 2);
        return (env) => {
          const a = fa(env), b = fb(env), v = asDate(a.v, 'first date') - asDate(b.v, 'second date');
          return ok(num(R(v)), [...a.ev, ...b.ev, arith(`${fmt(a.v)} - ${fmt(b.v)} = ${v} days`)]);
        };
      }
      case 'weekday': case 'year': case 'month': case 'day': {
        const fd = comp(need(node, 'date'));
        return (env) => {
          const d = fd(env), day = asDate(d.v, 'date');
          const [y, m, dd] = civilFromDays(day);
          const v = op === 'weekday' ? BigInt(weekday(day)) : op === 'year' ? y : op === 'month' ? m : dd;
          return ok(num(R(v)), d.ev);
        };
      }
      // working calendars
      case 'isWorkday': case 'addWorkdays': case 'roll': case 'workdaysBetween': {
        const cn = need(node, 'calendar');
        getCal(cn);
        const fd = op === 'workdaysBetween' ? comp(need(node, 'from')) : comp(need(node, 'date'));
        const fn = op === 'addWorkdays' ? comp(need(node, 'n')) : op === 'workdaysBetween' ? comp(need(node, 'to')) : null;
        if (op === 'roll' && !['forward', 'back'].includes(node.dir)) fail('BAD_POLICY', "roll needs dir 'forward' or 'back'");
        return (env) => {
          const cal = getCal(cn), d = fd(env), ev = [...d.ev];
          let day = asDate(d.v, 'date');
          if (op === 'isWorkday') return ok(bool(isWork(cal, day)), nonSpine(ev));
          if (op === 'roll') {
            const step = node.dir === 'forward' ? 1n : -1n, start = day;
            for (let i = 0; !isWork(cal, day); i++) {
              if (i > MAX_LOOP) fail('LIMIT', 'no working day found within the search limit');
              ev.push(closedEv(cn, cal, day, true));
              day += step;
            }
            if (day !== start) ev.push(arith(`${formatDay(start)} is not a working day; rolled ${node.dir} to ${formatDay(day)}`));
            return ok({ t: 'date', day }, ev);
          }
          const n = fn(env); ev.push(...n.ev);
          if (op === 'workdaysBetween') {
            const to = asDate(n.v, 'to date');
            let cnt = 0n;
            const lo = day < to ? day : to, hi = day < to ? to : day;
            if (hi - lo > BigInt(MAX_LOOP)) fail('LIMIT', 'date range too long');
            for (let x = lo + 1n; x <= hi; x++) if (isWork(cal, x)) cnt++;
            if (to < day) cnt = -cnt;
            return ok(num(R(cnt)), [...ev, arith(`working days in (${formatDay(day)}, ${formatDay(to)}] = ${cnt}`)]);
          }
          const k = asInt(n.v, 'n'), step = k < 0n ? -1n : 1n, start = day;
          let left = k < 0n ? -k : k, guard = 0;
          while (left > 0n) {
            day += step;
            if (++guard > MAX_LOOP) fail('LIMIT', 'working-day count too large');
            if (isWork(cal, day)) left--; else { const e = closedEv(cn, cal, day, false); if (e) ev.push(e); }
          }
          return ok({ t: 'date', day }, [...ev, arith(`${formatDay(start)} + ${k} working days (${cn}) = ${formatDay(day)}`)]);
        };
      }
      case 'lookup': {
        const sn = need(node, 'schedule');
        if (!cx.schedules[sn]) fail('BAD_POLICY', `unknown schedule ${JSON.stringify(sn)}`);
        const fa = comp(need(node, 'at'));
        return (env) => {
          const a = fa(env), day = asDate(a.v, 'lookup date');
          const e = cx.schedules[sn].find((x) => x.from <= day && (x.to === null || day <= x.to));
          if (!e) fail('NO_RATE_IN_EFFECT', `schedule ${sn} has no entry in effect on ${formatDay(day)}`);
          return ok(e.value, [...a.ev, { kind: 'rate', id: sn, source: e.source, text: `${sn} in effect ${formatDay(e.from)}..${e.to === null ? 'open' : formatDay(e.to)}: ${fmt(e.value)}`, spine: true }]);
        };
      }
      case 'tiered': {
        const tn = need(node, 'tiers');
        if (!cx.tiers[tn]) fail('BAD_POLICY', `unknown tiers ${JSON.stringify(tn)}`);
        const fa = comp(need(node, 'of'));
        return (env) => {
          const a = fa(env), tiers = cx.tiers[tn], r0 = tiers[0].rate;
          let q;
          if (r0.t === 'rate') { if (a.v.t !== 'qty') fail('TYPE_MISMATCH', `tiers ${tn} price a quantity`); q = conv(a.v, r0.per); }
          else { if (a.v.t !== 'num') fail('TYPE_MISMATCH', `tiers ${tn} price a plain number`); q = rr(a.v); }
          if (q.n < 0n) fail('BAD_VALUE', 'tiered quantity cannot be negative');
          const ev = [...a.ev];
          let total = R(0n), prev = R(0n);
          tiers.forEach((t, i) => {
            const hi = t.upTo;
            const top = hi === null || rcmp(q, hi) < 0 ? q : hi;
            const portion = rcmp(top, prev) > 0 ? rsub(top, prev) : R(0n);
            if (portion.n > 0n) {
              const amt = rmul(portion, rr(t.rate));
              total = radd(total, amt);
              const unit = r0.t === 'rate' ? ' ' + r0.per : '';
              ev.push({ kind: 'rate', id: `${tn}#${i + 1}`, source: t.source, text: `tier ${i + 1} (${formatRat(prev)}..${hi === null ? 'up' : formatRat(hi)}): ${formatRat(portion)}${unit} × ${fmt(t.rate)} = ${formatRat(amt, digits(t.rate.cur))} ${t.rate.cur}`, spine: true });
            }
            if (hi !== null) prev = hi;
          });
          const v = { t: 'money', cur: r0.cur, ...total };
          ev.push(arith(`graduated total for ${fmt(a.v)} = ${fmt(v)}`));
          return ok(v, ev);
        };
      }
      case 'sum': case 'count': {
        const fl = comp(need(node, 'list'));
        if (op === 'count') return (env) => { const l = fl(env); return ok(num(R(BigInt(l.v.items.length))), nonSpine(l.ev)); };
        const as = need(node, 'as'), fb = comp(need(node, 'body')), max = need(node, 'max');
        if (!Number.isInteger(max) || max < 0 || max > MAX_LOOP) fail('BAD_POLICY', `sum needs integer max <= ${MAX_LOOP}`);
        const fe = node.empty !== undefined ? comp(node.empty) : null;
        return (env) => {
          const l = fl(env);
          if (l.v.t !== 'list') fail('TYPE_MISMATCH', 'sum needs a list');
          if (l.v.items.length > max) fail('LIST_TOO_LONG', `list has ${l.v.items.length} items; this sum allows at most ${max}`);
          if (!l.v.items.length) { if (!fe) fail('EMPTY_SUM', 'sum over an empty list needs an "empty" value'); return fe(env); }
          const ev = nonSpine(l.ev);
          let acc = null;
          l.v.items.forEach((it, i) => {
            const vars = new Map(env.vars); vars.set(as, it);
            const r = fb({ ...env, vars });
            ev.push(...r.ev);
            if (acc === null) acc = r.v; else { const nx = lin(acc, r.v, 1); ev.push(arith(`line ${i + 1}: ${fmt(acc)} + ${fmt(r.v)} = ${fmt(nx)}`)); acc = nx; }
          });
          return ok(acc, ev);
        };
      }
      case 'get': {
        const fa = comp(need(node, 'from')), field = need(node, 'field');
        return (env) => { const a = fa(env); if (a.v.t !== 'obj' || !(field in a.v.f)) fail('BAD_FIELD', `no field ${field}`); return ok(a.v.f[field], a.ev); };
      }
      default: return fail('UNKNOWN_OP', `unknown op ${JSON.stringify(op)}`);
    }
  }

  for (const dn of Object.keys(cx.defs)) defFns.set(dn, null);
  for (const dn of Object.keys(cx.defs)) defFns.set(dn, comp(cx.defs[dn]));
  const resultFn = comp(policy.result);

  // ---------- running ----------
  const dedupe = (evs) => {
    const m = new Map();
    for (const e of evs) {
      const k = `${e.kind}|${e.id || ''}|${e.text || ''}|${e.source || ''}`;
      const o = m.get(k);
      if (!o) m.set(k, { ...e }); else if (e.spine) o.spine = true;
    }
    return [...m.values()];
  };
  const pub = (e) => { const { spine, ...rest } = e; return Object.fromEntries(Object.entries(rest).filter(([, x]) => x !== undefined)); };
  function valueJson(v) {
    switch (v.t) {
      case 'money': return { type: 'money', currency: v.cur, amount: formatRat(v, digits(v.cur)) };
      case 'qty': return { type: 'qty', unit: v.unit, amount: formatRat(v) };
      case 'rate': return { type: 'rate', currency: v.cur, per: v.per, amount: formatRat(v, digits(v.cur)) };
      case 'date': return { type: 'date', date: formatDay(v.day) };
      case 'num': return { type: 'num', amount: formatRat(v) };
      default: return { type: v.t, value: v.t === 'bool' ? v.b : v.s };
    }
  }
  function runParsed(facts) {
    const env = { facts, vars: new Map(), memo: new Map(), busy: new Set() };
    const r = resultFn(env);
    const v = r.v;
    if (v.t === 'list' || v.t === 'obj') fail('BAD_RESULT', 'the result must be a scalar value');
    if (v.t === 'money' || v.t === 'rate') {
      const scaled = rmul(rr(v), R(10n ** BigInt(digits(v.cur))));
      if (!isInt(scaled)) fail('UNROUNDED_RESULT', `result ${fmt(v)} is not a whole number of minor units; add an explicit round`);
    }
    const evs = dedupe(r.ev);
    const act = evs.filter((e) => ['clause', 'rate', 'calendar'].includes(e.kind));
    const deciding = act.filter((e) => e.spine), executed = act.filter((e) => !e.spine);
    const seen = new Set(act.map((e) => `${e.id}`));
    const references = evs.filter((e) => e.kind === 'context' && !seen.has(`${e.id}`));
    return {
      policy: name,
      display: fmt(v),
      value: valueJson(v),
      deciding: deciding.map(pub),
      executed: executed.map(pub),
      references: references.map(pub),
      arithmetic: evs.filter((e) => e.kind === 'arith' || e.kind === 'round').map((e) => ({ step: e.text, ...(e.kind === 'round' ? { rounding: { mode: e.mode, places: e.places, tie: e.tie } } : {}), onResultPath: e.spine })),
    };
  }
  const run = (raw) => runParsed(parseFacts(raw));

  // ---------- partial facts: bounded completion proof ----------
  function domainOf(fname) {
    const d = cx.facts[fname];
    let raws = null;
    if (Array.isArray(d.domain)) raws = d.domain;
    else if (isObj(d.domain) && d.type === 'int') {
      const { min, max, step = 1 } = d.domain;
      if (![min, max, step].every(Number.isInteger) || step < 1 || max < min) fail('BAD_POLICY', `fact ${fname} has a bad domain`);
      if ((max - min) / step + 1 > MAX_LOOP) return { tooBig: true };
      raws = []; for (let x = min; x <= max; x += step) raws.push(x);
    } else if (d.type === 'bool') raws = [true, false];
    else if (d.type === 'enum') raws = d.values;
    if (!raws) return null;
    return { raws, parsed: raws.map((r) => parseFact(fname, d, r)) };
  }
  const describeDomain = (f) => { const d = cx.facts[f]; return d.domain || (d.type === 'bool' ? [true, false] : d.values); };

  function explore(known, limit) {
    const base = parseFacts(known), leaves = [], needed = new Set();
    let blocked = null, truncated = false;
    const assign = new Map(), rawAssign = {};
    (function go() {
      if (blocked || truncated) return;
      if (leaves.length >= limit) { truncated = true; return; }
      try {
        const rep = runParsed(new Map([...base, ...assign]));
        leaves.push({ assignment: { ...rawAssign }, outcome: rep.display, report: rep });
      } catch (e) {
        if (!(e instanceof CalcError)) throw e;
        if (e.code === 'MISSING_FACT') {
          const f = e.detail.fact; needed.add(f);
          const dom = domainOf(f);
          if (!dom || dom.tooBig) { blocked = { fact: f, reason: dom ? 'declared domain exceeds the limit' : 'no declared domain' }; return; }
          dom.parsed.forEach((p, i) => { assign.set(f, p); rawAssign[f] = dom.raws[i]; go(); assign.delete(f); delete rawAssign[f]; });
        } else leaves.push({ assignment: { ...rawAssign }, outcome: `error:${e.code}`, error: { code: e.code, message: e.message } });
      }
    })();
    return { leaves, needed: [...needed], blocked, truncated };
  }
  function prove(known, { limit = 10000 } = {}) {
    const { leaves, needed, blocked, truncated } = explore(known, limit);
    const scope = { kind: needed.length ? 'bounded-completions' : 'known-facts', completions: leaves.length, domains: Object.fromEntries(needed.map((f) => [f, describeDomain(f)])) };
    if (blocked) return { status: 'undetermined', reason: `fact ${blocked.fact}: ${blocked.reason}`, blockedFact: blocked.fact, needed, scope };
    if (truncated) return { status: 'incomplete', reason: `more than ${limit} completions`, needed, scope };
    const groups = new Map();
    for (const l of leaves) { const g = groups.get(l.outcome) || { outcome: l.outcome, count: 0, example: l.assignment }; g.count++; groups.set(l.outcome, g); }
    const outcomes = [...groups.values()];
    if (outcomes.length === 1) return { status: 'determined', outcome: outcomes[0].outcome, scope, needed, outcomes, report: leaves[0].report, ...(leaves[0].error ? { error: leaves[0].error } : {}) };
    return { status: 'depends', needed, scope, outcomes };
  }
  // accept: expected display string or (outcome, leaf) => boolean
  function counterexamples(known, accept, { limit = 10000, max = 5 } = {}) {
    const ok_ = typeof accept === 'function' ? accept : (o) => o === accept;
    const { leaves, blocked, truncated, needed } = explore(known, limit);
    return {
      complete: !blocked && !truncated, checked: leaves.length, needed,
      ...(blocked ? { reason: `fact ${blocked.fact}: ${blocked.reason}` } : {}),
      found: leaves.filter((l) => !ok_(l.outcome, l)).slice(0, max).map((l) => ({ assignment: l.assignment, outcome: l.outcome })),
    };
  }
  const describeFacts = () => Object.entries(cx.facts).map(([k, d]) => ({ name: k, ...d }));

  const domainFor = (f) => { if (!cx.facts[f]) fail('UNKNOWN_FACT', `fact ${JSON.stringify(f)} is not declared`); const d = domainOf(f); return d && !d.tooBig ? d.raws : d; };
  return { name, run, prove, counterexamples, describeFacts, policy, questions: policy.questions || {}, domainFor, checkFacts: (raw) => { parseFacts(raw); return true; } };
}
