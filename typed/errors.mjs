// Error type for the typed module. Every failure carries a stable `code`.
export class TypedError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = 'TypedError';
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}
export const fail = (code, message, detail) => { throw new TypedError(code, message, detail); };

// JSON text -> value. Rejects integers beyond the safe range (JSON.parse would silently round them).
export function parseJsonText(text, label = 'JSON') {
  try {
    return JSON.parse(text, function reviver(key, value, context) {
      if (typeof value === 'number' && context && typeof context.source === 'string'
        && /^-?\d+$/.test(context.source) && !Number.isSafeInteger(value)) {
        throw new TypedError('UNSAFE_NUMBER', `integer ${context.source} is outside the safe integer range; ${label} must stay within +/-9007199254740991`);
      }
      return value;
    });
  } catch (e) {
    if (e instanceof TypedError) throw e;
    return fail('BAD_JSON', `${label} is not valid JSON: ${e.message}`);
  }
}

export function deepFreeze(o) {
  if (o !== null && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}

export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

// structuredClone + deepFreeze in one pass for the plain JSON a policy is made of. Anything else (undefined, functions,
// bigint, class instances, sparse arrays, "__proto__" keys, very deep nesting or cycles) falls back to the generic
// structuredClone path, so unusual input behaves exactly as before. The result is deep-frozen and shares nothing with the source.
function plainCopy(v, depth) {
  if (v === null) return v;
  const t = typeof v;
  if (t === 'string' || t === 'boolean') return v;
  if (t === 'number') return Object.is(v, -0) || !Number.isFinite(v) ? NOPE : v;
  if (t !== 'object' || depth > 60) return NOPE;
  if (Array.isArray(v)) {
    const n = v.length;
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      if (!(i in v)) return NOPE;
      const c = plainCopy(v[i], depth + 1);
      if (c === NOPE) return NOPE;
      out[i] = c;
    }
    return Object.freeze(out);
  }
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return NOPE;
  const out = {};
  const keys = Object.keys(v);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k === '__proto__') return NOPE;
    const c = plainCopy(v[k], depth + 1);
    if (c === NOPE) return NOPE;
    out[k] = c;
  }
  // Symbol-keyed properties are not copied, exactly as structuredClone leaves them out, so they need no separate scan.
  return Object.freeze(out);
}
const NOPE = Symbol('not-plain');
export function frozenCopy(v) {
  const c = plainCopy(v, 0);
  return c === NOPE ? deepFreeze(structuredClone(v)) : c;
}
