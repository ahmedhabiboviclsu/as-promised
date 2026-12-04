// Validation and static typing of a loom-typed-1 policy. Runs once at prepare time and produces
// typed expression nodes; nothing here runs per evaluation.
import { fail } from './errors.mjs';
import { MODES } from './numeric.mjs';
import { parseCalendars, parseDate } from './dates.mjs';
import { buildSpec, describe, same, serializer, T_BOOL, T_DATE, T_INT, tMoney, tQty, tStr, unify, validName } from './types.mjs';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const bp = (path, msg) => fail('BAD_POLICY', `${path}: ${msg}`);
const NUMERIC = new Set(['int', 'money', 'qty']);
const ORDERED = new Set(['int', 'money', 'qty', 'date']);
const NARY = new Set(['add', 'sub', 'mul', 'min', 'max']);
const CMP = new Set(['eq', 'ne', 'lt', 'le', 'gt', 'ge']);

export function analyzePolicy(policy) {
  if (!isObj(policy)) bp('policy', 'must be a JSON object');
  if (policy.format !== 'loom-typed-1') bp('format', `expected "loom-typed-1", got ${JSON.stringify(policy.format)}`);
  if (typeof policy.name !== 'string' || !policy.name) bp('name', 'must be a non-empty string');
  for (const k of ['questions', 'fieldLabels', 'precedents']) {
    if (policy[k] !== undefined && policy[k] !== null && typeof policy[k] !== 'object') bp(k, 'must be an object or array when present');
  }

  // ---- inputs ----
  const rawInputs = policy.inputs;
  const entries = Array.isArray(rawInputs)
    ? rawInputs.map((s, i) => { if (!isObj(s)) bp(`inputs[${i}]`, 'must be an object'); return [s.name ?? s.id, s]; })
    : isObj(rawInputs) ? Object.entries(rawInputs) : bp('inputs', 'must be an object keyed by name (or an array of {name,...})');
  const inputs = new Map();
  const inputList = [];
  for (const [name, spec] of entries) {
    if (!validName(name)) bp('inputs', `bad input name ${JSON.stringify(name)}`);
    if (inputs.has(name)) bp(`inputs.${name}`, 'duplicate input');
    const b = buildSpec(spec, `inputs.${name}`);
    const rec = { name, idx: inputList.length, ty: b.ty, validate: b.validate };
    inputs.set(name, rec);
    inputList.push(rec);
  }

  // ---- steps ----
  if (!Array.isArray(policy.steps) || policy.steps.length === 0) bp('steps', 'must be a non-empty array');
  const steps = new Map();
  const stepList = [];
  policy.steps.forEach((s, i) => {
    const p = `steps[${i}]`;
    if (!isObj(s)) bp(p, 'must be an object');
    if (!validName(s.id)) bp(p, `bad step id ${JSON.stringify(s.id)}`);
    if (typeof s.source !== 'string') bp(`${p}(${s.id})`, 'source must be a string');
    if (s.expr === undefined) bp(`${p}(${s.id})`, 'expr is required');
    if (steps.has(s.id) || inputs.has(s.id)) bp(p, `id ${s.id} is already used by a step or an input`);
    const rec = { id: s.id, idx: stepList.length, source: s.source, expr: s.expr, state: 0, node: null, ty: null, ser: null, fn: null };
    steps.set(s.id, rec);
    stepList.push(rec);
  });

  // ---- outputs ----
  if (!isObj(policy.outputs) || Object.keys(policy.outputs).length === 0) bp('outputs', 'must be a non-empty object mapping output name to step id');
  const outputs = new Map();
  for (const [name, id] of Object.entries(policy.outputs)) {
    if (typeof id !== 'string' || !steps.has(id)) bp(`outputs.${name}`, `refers to unknown step ${JSON.stringify(id)}`);
    outputs.set(name, steps.get(id).idx);
  }

  const calendars = parseCalendars(policy.calendars);
  const tables = buildTables(policy.tables);
  const stack = [];

  function stepNode(rec, path) {
    if (rec.state === 1) bp(path, `circular reference: ${[...stack.slice(stack.indexOf(rec.id)), rec.id].join(' -> ')}`);
    if (rec.state === 0) {
      rec.state = 1;
      stack.push(rec.id);
      rec.node = ex(rec.expr, null, `step ${rec.id}`);
      stack.pop();
      rec.ty = rec.node.ty;
      if (rec.ty.t === 'list' || rec.ty.t === 'record') bp(`step ${rec.id}`, 'a step must produce a scalar value');
      rec.ser = serializer(rec.ty);
      rec.state = 2;
    }
    return { k: 'step', ty: rec.ty, idx: rec.idx };
  }

  function exprChild(e, key, item, path, optional = false) {
    if (e[key] === undefined) { if (optional) return null; bp(path, `${key} is required`); }
    return ex(e[key], item, `${path}.${key}`);
  }
  function want(node, pred, label, path) {
    if (!pred(node.ty)) bp(path, `${label}, got ${describe(node.ty)}`);
    return node;
  }
  function argList(e, item, path, min, max = Infinity) {
    if (!Array.isArray(e.args) || e.args.length < min || e.args.length > max) bp(path, `args must be an array of ${min}${max === Infinity ? '+' : max === min ? '' : `..${max}`} expressions`);
    return e.args.map((a, i) => ex(a, item, `${path}.args[${i}]`));
  }
  function modeOf(e, path) {
    if (!MODES.includes(e.rounding)) bp(path, `rounding is required and must be one of ${MODES.join(', ')}`);
    return e.rounding;
  }
  function incOf(e, path) {
    if (e.increment === undefined) return 1n;
    if (!Number.isSafeInteger(e.increment) || e.increment <= 0) bp(path, 'increment must be a positive safe integer');
    return BigInt(e.increment);
  }

  function ex(e, item, path) {
    if (typeof e === 'string') return { k: 'lit', ty: tStr([e]), v: e, str: true };
    if (typeof e === 'boolean') return { k: 'lit', ty: T_BOOL, v: e };
    if (typeof e === 'number') {
      if (!Number.isSafeInteger(e)) bp(path, `number literal ${e} must be a safe integer (decimals are not allowed; use minor units)`);
      return { k: 'lit', ty: T_INT, v: e };
    }
    if (!isObj(e)) bp(path, 'expression must be a string, boolean, safe integer or object');
    const op = e.op ?? (e.ref !== undefined ? 'ref' : undefined);
    if (typeof op !== 'string') bp(path, 'expression object needs "op" (or "ref")');
    const here = `${path}<${op}>`;
    switch (op) {
      case 'ref': {
        const name = e.name ?? e.ref;
        if (inputs.has(name)) { const r = inputs.get(name); return { k: 'input', ty: r.ty, idx: r.idx, name }; }
        if (steps.has(name)) return stepNode(steps.get(name), here);
        return bp(here, `unknown reference ${JSON.stringify(name)}`);
      }
      case 'item': {
        if (!item) bp(here, 'item is only valid inside sum/count/any');
        if (item.t === 'record') {
          const idx = item.fields.findIndex((f) => f.name === e.field);
          if (idx < 0) bp(here, `unknown item field ${JSON.stringify(e.field)}; have ${item.fields.map((f) => f.name).join(', ')}`);
          return { k: 'item', ty: item.fields[idx].type, idx };
        }
        if (e.field !== undefined) bp(here, 'list items are not records, omit field');
        return { k: 'item', ty: item, idx: null };
      }
      case 'money': {
        for (const k of Object.keys(e)) if (!['op', 'minor', 'currency'].includes(k)) bp(here, `unknown field "${k}"; money is {"op":"money","minor":<integer>,"currency":"XXX"}`);
        if (!Number.isSafeInteger(e.minor)) bp(here, 'minor must be a safe integer of minor units (decimal dollars are not accepted)');
        if (typeof e.currency !== 'string' || !e.currency) bp(here, 'currency is required');
        return { k: 'lit', ty: tMoney(e.currency), v: e.minor };
      }
      case 'date': {
        const d = parseDate(e.value);
        if (d === null) bp(here, 'value must be a real date YYYY-MM-DD');
        return { k: 'lit', ty: T_DATE, v: d };
      }
      case 'quantity': {
        const b = buildSpec({ type: 'quantity', dimension: e.dimension, unit: e.unit, scale: e.scale }, here);
        const raw = { unit: e.unit };
        if (e.scaled !== undefined) raw.scaled = e.scaled; if (e.value !== undefined) raw.value = e.value;
        let v;
        try { v = b.validate(raw, here); } catch (err) { bp(here, err.message); }
        return { k: 'lit', ty: b.ty, v };
      }
      case 'add': case 'sub': case 'mul': case 'min': case 'max': {
        const args = argList(e, item, here, 2);
        if (op === 'mul') {
          const nonInt = args.filter((a) => a.ty.t !== 'int');
          args.forEach((a, i) => want(a, (t) => NUMERIC.has(t.t), 'mul needs numeric operands', `${here}.args[${i}]`));
          if (nonInt.length > 1) bp(here, 'mul accepts at most one money/quantity operand; the rest must be integers');
          return { k: 'nary', op, ty: nonInt[0]?.ty ?? T_INT, args };
        }
        let ty = args[0].ty;
        const allowed = op === 'min' || op === 'max' ? ORDERED : NUMERIC;
        if (!allowed.has(ty.t)) bp(here, `${op} does not accept ${describe(ty)}`);
        for (let i = 1; i < args.length; i++) ty = unify(ty, args[i].ty, `${here}.args[${i}]`);
        return { k: 'nary', op, ty, args };
      }
      case 'eq': case 'ne': case 'lt': case 'le': case 'gt': case 'ge': {
        const [a, b] = argList(e, item, here, 2, 2);
        if (!same(a.ty, b.ty)) bp(here, `cannot compare ${describe(a.ty)} with ${describe(b.ty)}`);
        if (a.ty.t === 'str') {
          for (const [x, y] of [[a, b], [b, a]]) if (x.str && y.ty.values && !y.ty.values.includes(x.v)) bp(here, `${JSON.stringify(x.v)} is not a possible value (${y.ty.values.join(', ')})`);
        }
        if (op !== 'eq' && op !== 'ne' && !ORDERED.has(a.ty.t)) bp(here, `${op} does not accept ${describe(a.ty)}`);
        return { k: 'cmp', op, ty: T_BOOL, a, b };
      }
      case 'and': case 'or': {
        const args = argList(e, item, here, 2);
        args.forEach((a, i) => want(a, (t) => t.t === 'bool', `${op} needs booleans`, `${here}.args[${i}]`));
        return { k: op, ty: T_BOOL, args };
      }
      case 'not': {
        const [a] = argList(e, item, here, 1, 1);
        want(a, (t) => t.t === 'bool', 'not needs a boolean', here);
        return { k: 'not', ty: T_BOOL, a };
      }
      case 'if': {
        const cond = want(ex(e.cond ?? e.if, item, `${here}.cond`), (t) => t.t === 'bool', 'cond must be boolean', here);
        const t = exprChild(e, 'then', item, here), f = exprChild(e, 'else', item, here);
        return { k: 'if', ty: unify(t.ty, f.ty, here), cond, t, f };
      }
      case 'choose': {
        if (!Array.isArray(e.cases) || e.cases.length === 0) bp(here, 'cases must be a non-empty array');
        const cases = e.cases.map((c, i) => {
          const cp = `${here}.cases[${i}]`;
          if (!isObj(c)) bp(cp, 'must be an object');
          if (typeof c.clause !== 'string' || !c.clause) bp(cp, 'clause (clause ID) is required');
          return {
            clause: c.clause,
            when: want(exprChild(c, 'when', item, cp), (t) => t.t === 'bool', 'when must be boolean', cp),
            then: exprChild(c, 'then', item, cp),
          };
        });
        if (e.fallback === undefined) bp(here, 'fallback is required');
        let fb;
        if (isObj(e.fallback) && e.fallback.then !== undefined && e.fallback.op === undefined) {
          if (e.fallback.clause !== undefined && (typeof e.fallback.clause !== 'string' || !e.fallback.clause)) bp(`${here}.fallback`, 'clause must be a non-empty string');
          fb = { clause: e.fallback.clause ?? null, then: ex(e.fallback.then, item, `${here}.fallback.then`) };
        } else fb = { clause: typeof e.fallbackClause === 'string' ? e.fallbackClause : null, then: ex(e.fallback, item, `${here}.fallback`) };
        let ty = cases[0].then.ty;
        for (const c of cases.slice(1)) ty = unify(ty, c.then.ty, here);
        ty = unify(ty, fb.then.ty, `${here}.fallback`);
        return { k: 'choose', ty, cases, fb };
      }
      case 'divide': case 'scaleByRatio': case 'rateBps': return ratio(e, op, item, here);
      case 'convertQuantity': {
        const q = want(exprChild(e, 'quantity', item, here), (t) => t.t === 'qty', 'quantity must be a quantity', here);
        const num = want(exprChild(e, 'numerator', item, here), (t) => t.t === 'int', 'numerator must be an integer', here);
        const den = want(exprChild(e, 'denominator', item, here), (t) => t.t === 'int', 'denominator must be an integer', here);
        if (typeof e.unit !== 'string' || !e.unit) bp(here, 'target unit is required');
        const scale = e.scale ?? q.ty.scale;
        if (e.from !== undefined) { // optional source descriptor from the exchange adapter: must describe the argument's own type
          const f = e.from;
          if (!isObj(f) || (f.unit !== undefined && f.unit !== q.ty.unit) || (f.scale !== undefined && f.scale !== q.ty.scale) || (f.dimension !== undefined && f.dimension !== q.ty.dim)) {
            bp(here, `from ${JSON.stringify(f)} does not match the argument ${describe(q.ty)}`);
          }
        }
        const ty = buildSpec({ type: 'quantity', dimension: e.dimension ?? q.ty.dim, unit: e.unit, scale }, here).ty;
        return { k: 'convert', ty, q, num, den, shift: scale - q.ty.scale, mode: modeOf(e, here), inc: incOf(e, here) };
      }
      case 'tierPrice': {
        const q = want(exprChild(e, 'quantity', item, here), (t) => t.t === 'int' || t.t === 'qty', 'quantity must be an integer or quantity (tier bounds are in raw/scaled units)', here);
        if (typeof e.currency !== 'string' || !e.currency) bp(here, 'currency is required');
        if (e.basis !== undefined) { // optional dimensional basis from the exchange adapter: must describe the argument's own type
          const b = e.basis;
          if (q.ty.t !== 'qty' || !isObj(b) || b.unit !== q.ty.unit || b.scale !== q.ty.scale || b.dimension !== q.ty.dim) bp(here, `basis ${JSON.stringify(b)} does not match the argument ${describe(q.ty)}`);
        }
        if (!Array.isArray(e.tiers) || e.tiers.length === 0) bp(here, 'tiers must be a non-empty array');
        const tiers = [];
        let prev = 0, anyPer = false;
        e.tiers.forEach((t, i) => {
          const tp = `${here}.tiers[${i}]`;
          if (!isObj(t)) bp(tp, 'must be an object');
          const last = i === e.tiers.length - 1;
          if (t.upTo === null || t.upTo === undefined) { if (!last) bp(tp, 'only the last tier may omit upTo'); }
          else if (!Number.isSafeInteger(t.upTo) || t.upTo <= prev) bp(tp, `upTo must be a safe integer above ${prev}`);
          const price = typeof t.price === 'object' && t.price !== null ? t.price.minor : t.price;
          if (isObj(t.price) && t.price.currency !== e.currency) bp(tp, 'price currency mismatch');
          if (!Number.isSafeInteger(price) || price < 0) bp(tp, 'price must be a non-negative integer in minor units');
          const per = t.per ?? 1;
          if (!Number.isSafeInteger(per) || per <= 0) bp(tp, 'per must be a positive safe integer');
          if (per > 1) anyPer = true;
          tiers.push({ from: BigInt(prev), upTo: t.upTo == null ? null : BigInt(t.upTo), price: BigInt(price), per: BigInt(per) });
          prev = t.upTo ?? prev;
        });
        let mode = 'floor';
        if (anyPer || e.rounding !== undefined) mode = modeOf(e, here);
        return { k: 'tier', ty: tMoney(e.currency), q, tiers, mode, inc: incOf(e, here) };
      }
      case 'sum': case 'count': case 'any': {
        const listNode = typeof e.list === 'string' ? ex({ op: 'ref', name: e.list }, item, `${here}.list`) : exprChild(e, 'list', item, here);
        if (listNode.ty.t !== 'list') bp(here, `list must refer to a list input, got ${describe(listNode.ty)}`);
        const it = listNode.ty.item;
        const where = exprChild(e, 'where', it, here, op !== 'any');
        if (where) want(where, (t) => t.t === 'bool', 'where must be boolean', here);
        let value = null, ty = T_INT;
        if (op === 'sum') {
          value = exprChild(e, 'value', it, here);
          want(value, (t) => NUMERIC.has(t.t), 'value must be integer, money or quantity', here);
          ty = value.ty;
        } else if (op === 'any') ty = T_BOOL;
        return { k: 'agg', op, ty, list: listNode, listName: listNode.name ?? null, where, value };
      }
      case 'daysBetween': {
        const from = want(exprChild(e, 'from', item, here), (t) => t.t === 'date', 'from must be a date', here);
        const to = want(exprChild(e, 'to', item, here), (t) => t.t === 'date', 'to must be a date', here);
        return { k: 'daysBetween', ty: T_INT, from, to };
      }
      case 'addDays': {
        const date = want(exprChild(e, 'date', item, here), (t) => t.t === 'date', 'date must be a date', here);
        const days = want(exprChild(e, 'days', item, here), (t) => t.t === 'int', 'days must be an integer', here);
        return { k: 'addDays', ty: T_DATE, date, days };
      }
      case 'isWorkingDay': case 'addWorkingDays': case 'workingDaysBetween': {
        const cal = calendars.get(e.calendar);
        if (!cal) bp(here, `unknown calendar ${JSON.stringify(e.calendar)}`);
        if (op === 'workingDaysBetween') {
          const from = want(exprChild(e, 'from', item, here), (t) => t.t === 'date', 'from must be a date', here);
          const to = want(exprChild(e, 'to', item, here), (t) => t.t === 'date', 'to must be a date', here);
          return { k: 'cal', op, ty: T_INT, cal, a: from, b: to };
        }
        const date = want(exprChild(e, 'date', item, here), (t) => t.t === 'date', 'date must be a date', here);
        if (op === 'isWorkingDay') return { k: 'cal', op, ty: T_BOOL, cal, a: date, b: null };
        const days = want(exprChild(e, 'days', item, here), (t) => t.t === 'int', 'days must be an integer', here);
        return { k: 'cal', op, ty: T_DATE, cal, a: date, b: days };
      }
      case 'lookup': {
        const table = tables.get(e.table);
        if (!table) bp(here, `unknown table ${JSON.stringify(e.table)}`);
        const key = want(exprChild(e, 'key', item, here), (t) => t.t === 'str', 'key must be a string/enum', here);
        const date = want(exprChild(e, 'date', item, here), (t) => t.t === 'date', 'date must be a date', here);
        const dflt = exprChild(e, 'default', item, here, true);
        if (dflt) unify(table.ty, dflt.ty, `${here}.default`);
        return { k: 'lookup', ty: table.ty, table, key, date, dflt };
      }
      default:
        return bp(here, `unknown op ${JSON.stringify(op)}`);
    }
  }

  function ratio(e, op, item, here) {
    const mode = modeOf(e, here), inc = incOf(e, here);
    let amount = null;
    if (e.amount !== undefined) amount = want(ex(e.amount, item, `${here}.amount`), (t) => NUMERIC.has(t.t), 'amount must be integer, money or quantity', here);
    if (op === 'rateBps') {
      if (!amount) bp(here, 'amount is required');
      const bps = want(exprChild(e, 'bps', item, here), (t) => t.t === 'int', 'bps must be an integer', here);
      return { k: 'ratio', op, ty: amount.ty, amount, num: bps, den: null, denConst: 10000n, mode, inc };
    }
    const num = exprChild(e, 'numerator', item, here), den = exprChild(e, 'denominator', item, here);
    want(num, (t) => NUMERIC.has(t.t), 'numerator must be numeric', here);
    want(den, (t) => NUMERIC.has(t.t), 'denominator must be numeric', here);
    let ty;
    if (amount) {
      if (num.ty.t !== 'int' || den.ty.t !== 'int') bp(here, 'with an amount, numerator and denominator must be integers');
      ty = amount.ty;
    } else if (den.ty.t === 'int') ty = num.ty;
    else if (same(num.ty, den.ty)) ty = T_INT;
    else bp(here, `cannot divide ${describe(num.ty)} by ${describe(den.ty)}`);
    return { k: 'ratio', op, ty, amount, num, den, denConst: null, mode, inc };
  }

  // Analyze every step once, in declaration order, so the whole policy is validated at prepare time.
  for (const s of stepList) stepNode(s, `step ${s.id}`);

  return { policy, name: policy.name, inputs: inputList, inputMap: inputs, steps: stepList, outputs, tables, calendars };
}

function buildTables(raw) {
  const out = new Map();
  if (raw === undefined || raw === null) return out;
  if (!isObj(raw)) bp('tables', 'must be an object keyed by table name');
  for (const [name, t] of Object.entries(raw)) {
    const p = `tables.${name}`;
    if (!isObj(t)) bp(p, 'must be an object');
    if (!Array.isArray(t.rows)) bp(p, 'rows must be an array');
    const vs = isObj(t.value) && t.value.type ? t.value
      : isObj(t.valueType) ? t.valueType
        : { type: typeof t.valueType === 'string' ? t.valueType : t.type, currency: t.currency, values: t.values, dimension: t.dimension, unit: t.unit, scale: t.scale };
    const b = buildSpec(vs, `${p}.value`, { bareMoney: true });
    if (b.ty.t === 'list') bp(p, 'table values must be scalar');
    const byKey = new Map();
    t.rows.forEach((r, i) => {
      const rp = `${p}.rows[${i}]`;
      if (!isObj(r)) bp(rp, 'must be an object');
      const key = r.key ?? r.category;
      if (typeof key !== 'string') bp(rp, 'key (category) must be a string');
      let from = -Infinity, to = Infinity;
      if (r.from !== undefined) { from = parseDate(r.from); if (from === null) bp(rp, 'from must be YYYY-MM-DD'); }
      if (r.to !== undefined) { to = parseDate(r.to); if (to === null) bp(rp, 'to must be YYYY-MM-DD'); }
      if (to < from) bp(rp, 'to is before from');
      let value;
      try { value = b.validate(r.value, `${rp}.value`); } catch (err) { bp(rp, err.message); }
      const list = byKey.get(key) ?? [];
      for (const o of list) if (from <= o.to && o.from <= to) bp(rp, `overlaps another row for key ${JSON.stringify(key)}`);
      list.push({ from, to, value, version: r.version ?? t.version ?? null });
      byKey.set(key, list);
    });
    for (const l of byKey.values()) l.sort((a, b2) => a.from - b2.from);
    out.set(name, { name, version: t.version ?? null, ty: b.ty, ser: serializer(b.ty), byKey });
  }
  return out;
}
