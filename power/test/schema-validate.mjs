// A small, strict JSON Schema validator for tests: what an MCP SDK client does with a tool's advertised
// outputSchema. It checks `structuredContent` of every successful call against the schema exactly as exported by
// tools/list, so a green raw JSON-RPC reply is not mistaken for a result a real host would accept.
//
// Strict means a keyword this validator does not implement throws, so a schema can never "pass" because part
// of it was ignored. Supported: type, enum, const, properties, required, additionalProperties, items, minItems,
// maxItems, minLength, maxLength, minimum, maximum, pattern, anyOf, oneOf, allOf, and the annotations
// description, title, default, $schema, examples.
const ANNOTATIONS = new Set(['description', 'title', 'default', '$schema', 'examples', '$id']);
const KNOWN = new Set([...ANNOTATIONS, 'type', 'enum', 'const', 'properties', 'required', 'additionalProperties', 'items', 'minItems', 'maxItems', 'minLength', 'maxLength', 'minimum', 'maximum', 'pattern', 'anyOf', 'oneOf', 'allOf']);

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
const isType = (v, t) => (t === 'number' ? typeof v === 'number' && Number.isFinite(v) : t === 'integer' ? Number.isInteger(v) : typeOf(v) === t);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Returns a list of "path: problem" strings; empty means the value satisfies the schema. */
export function validate(schema, value, path = 'data') {
  if (schema === true || (schema && typeof schema === 'object' && Object.keys(schema).length === 0)) return [];
  if (schema === false) return [`${path}: not allowed`];
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) throw new Error(`${path}: schema is not an object`);
  for (const k of Object.keys(schema)) if (!KNOWN.has(k)) throw new Error(`schema keyword "${k}" is not supported by the strict test validator`);
  const out = [];
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => isType(value, t))) out.push(`${path}: must be ${types.join(' or ')}, got ${typeOf(value)}`);
  }
  if (schema.enum !== undefined && !schema.enum.some((e) => same(e, value))) out.push(`${path}: must be equal to one of the allowed values (${JSON.stringify(schema.enum)}), got ${JSON.stringify(value)}`);
  if (schema.const !== undefined && !same(schema.const, value)) out.push(`${path}: must be equal to the constant ${JSON.stringify(schema.const)}`);
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && [...value].length < schema.minLength) out.push(`${path}: shorter than ${schema.minLength}`);
    if (schema.maxLength !== undefined && [...value].length > schema.maxLength) out.push(`${path}: longer than ${schema.maxLength}`);
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(value)) out.push(`${path}: does not match ${schema.pattern}`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) out.push(`${path}: below ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) out.push(`${path}: above ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) out.push(`${path}: fewer than ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) out.push(`${path}: more than ${schema.maxItems} items`);
    if (schema.items !== undefined) value.forEach((v, i) => out.push(...validate(schema.items, v, `${path}/${i}`)));
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    for (const r of schema.required ?? []) if (!Object.hasOwn(value, r)) out.push(`${path}: must have required property '${r}'`);
    const props = schema.properties ?? {};
    for (const [k, v] of Object.entries(value)) {
      if (Object.hasOwn(props, k)) out.push(...validate(props[k], v, `${path}/${k}`));
      else if (schema.additionalProperties === false) out.push(`${path}: must NOT have additional property '${k}'`);
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') out.push(...validate(schema.additionalProperties, v, `${path}/${k}`));
    }
  }
  if (schema.anyOf && !schema.anyOf.some((s) => validate(s, value, path).length === 0)) out.push(`${path}: must match a schema in anyOf`);
  if (schema.oneOf && schema.oneOf.filter((s) => validate(s, value, path).length === 0).length !== 1) out.push(`${path}: must match exactly one schema in oneOf`);
  for (const s of schema.allOf ?? []) out.push(...validate(s, value, path));
  return out;
}

/**
 * What an SDK client enforces on a tools/call result: a result that is not an error and has an outputSchema must
 * carry structuredContent that validates. Returns the problems (empty: accepted).
 */
export function sdkAccepts(tool, result) {
  if (result.isError === true) return [];
  if (!tool.outputSchema) return [];
  if (result.structuredContent === undefined) return ['data: tool has an outputSchema but returned no structuredContent'];
  const problems = validate(tool.outputSchema, result.structuredContent);
  return problems.map((p) => `Structured content does not match the tool's output schema: ${p}`);
}
