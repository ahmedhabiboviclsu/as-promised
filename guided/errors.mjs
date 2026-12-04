export class RulebookError extends Error {
  constructor(message, code = 'rulebook_invalid') { super(message); this.code = code; }
}

export const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Same facts, regardless of key order. */
export const sameFacts = (a, b) => {
  const ka = Object.keys(a ?? {});
  const kb = Object.keys(b ?? {});
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && Object.is(a[k], b[k]));
};
