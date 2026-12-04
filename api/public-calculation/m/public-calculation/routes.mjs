// Fragment grammar of the public calculator, which lives behind the shell route /calculations.
//
//   #/calculations#consultation/                                  home: the consult view of the default example
//   #/calculations#consultation/<example>/<section>               consult a bundled policy (section: before | after | broad)
//   #/calculations#consultation/<example>/<section>/<code>        the same, reopened from a compact case code
//   #/calculations#consultation/native/<example>/<section>[/<code>]   the same on the native exhibit, with the native code (a deliberate choice)
//   #/calculations#consultation/draft/current                     consult the working policy from the author view
//   #/calculations#consultation/tools/<tool>                      a tool on the last subject: review author share probe desk
//   #/calculations#consultation/tools/<tool>/<example>/<section>  a tool on a named subject (.../tools/<tool>/native/<example>/<section> for the native exhibit)
//   #/calculations                                                the bare page: the same as consultation/
//
// Pure functions. Anything else is "not mine": the panel then shows the native calculation desk, so an old or
// foreign fragment never hides it.
export const PREFIX = 'consultation/';
export const SECTIONS = Object.freeze(['before', 'after', 'broad']);
export const TOOLS = Object.freeze(['review', 'author', 'share', 'probe', 'desk']);
export const EDITIONS = Object.freeze(['archived', 'native']);
export const NATIVE = 'native';
export const DEFAULT_SUBJECT = Object.freeze({ example: 'library', section: 'after', edition: 'archived' });
export const DRAFT = Object.freeze({ example: 'draft', section: 'current' });

const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const CODE = /^[A-Za-z0-9_-]{2,6000}$/;

export const isDraft = (s) => s?.example === DRAFT.example;
const validNative = (example, section) => example !== DRAFT.example && NAME.test(example) && SECTIONS.includes(section);
const validSubject = (example, section) => (example === DRAFT.example ? section === DRAFT.section : NAME.test(example) && SECTIONS.includes(section));

/** fragment text (without "#") -> { kind: 'consult'|'tool', edition, ... } or null when the fragment is not a public-calculator link. */
export function parseFragment(fragment) {
  let f = String(fragment ?? '');
  try { f = decodeURIComponent(f); } catch { return null; }
  if (!f.startsWith(PREFIX)) return null;
  const parts = f.slice(PREFIX.length).split('/');
  if (parts.length && parts[parts.length - 1] === '' ) parts.pop();
  if (parts.length === 0) return { kind: 'consult', ...DEFAULT_SUBJECT, code: null, home: true };
  if (parts[0] === 'tools') {
    const tool = parts[1];
    if (!TOOLS.includes(tool)) return null;
    if (parts.length === 2) return { kind: 'tool', tool, example: null, section: null, edition: 'archived' };
    if (parts.length === 4 && validSubject(parts[2], parts[3])) return { kind: 'tool', tool, example: parts[2], section: parts[3], edition: 'archived' };
    if (parts.length === 5 && parts[2] === NATIVE && validNative(parts[3], parts[4])) return { kind: 'tool', tool, example: parts[3], section: parts[4], edition: NATIVE };
    return null;
  }
  if (parts[0] === NATIVE) {
    const rest = parts.slice(1);
    if (rest.length === 2 && validNative(rest[0], rest[1])) return { kind: 'consult', example: rest[0], section: rest[1], edition: NATIVE, code: null, home: false };
    if (rest.length === 3 && validNative(rest[0], rest[1]) && CODE.test(rest[2])) return { kind: 'consult', example: rest[0], section: rest[1], edition: NATIVE, code: rest[2], home: false };
    return null;
  }
  if (parts.length === 2 && validSubject(parts[0], parts[1])) return { kind: 'consult', example: parts[0], section: parts[1], edition: 'archived', code: null, home: false };
  if (parts.length === 3 && validSubject(parts[0], parts[1]) && CODE.test(parts[2])) return { kind: 'consult', example: parts[0], section: parts[1], edition: 'archived', code: parts[2], home: false };
  return null;
}

/** route object -> fragment text without "#". */
export function formatFragment(route) {
  const native = route.edition === NATIVE && !isDraft(route) && route.example ? `${NATIVE}/` : '';
  if (route.kind === 'tool') {
    return `${PREFIX}tools/${route.tool}${route.example ? `/${native}${route.example}/${route.section}` : ''}`;
  }
  return `${PREFIX}${native}${route.example}/${route.section}${route.code ? `/${route.code}` : ''}`;
}

/** route object -> the hash the shell shows. */
export const hashFor = (route) => `#/calculations#${formatFragment(route)}`;
/** The route a pasted hash such as "#/calculations#consultation/..." carries, or null. */
export function parseHash(hash) {
  const raw = String(hash ?? '').replace(/^#/, '');
  const at = raw.indexOf('#');
  if (at < 0) return null;
  const head = raw.slice(0, at).split('?')[0];
  if (head !== '/calculations' && !head.startsWith('/calculations/')) return null;
  return parseFragment(raw.slice(at + 1));
}

/** True for the bare page, "#/calculations" with no fragment (or an empty one): it opens the same view as `consultation/`. */
export function isBareHash(hash) {
  const raw = String(hash ?? '').replace(/^#/, '');
  const at = raw.indexOf('#');
  const head = (at < 0 ? raw : raw.slice(0, at)).split('?')[0].replace(/\/+$/, '');
  return head === '/calculations' && (at < 0 || raw.slice(at + 1) === '');
}