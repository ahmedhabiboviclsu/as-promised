// Registry of named bundled review workflows. Populated separately: another module calls
// registerPublicWorkflow(name, { title?, before, after, profile }) (or a function returning that object).
// Browser-safe.
import { ReviewError, clone, fail, isObj } from './public-review-model.mjs';

const NAME = /^[a-z][a-z0-9-]{0,63}$/;
const registry = new Map();

export function registerPublicWorkflow(name, entry, { replace = false } = {}) {
  if (typeof name !== 'string' || !NAME.test(name)) fail('BAD_WORKFLOW', `workflow name must match ${NAME}`);
  if (registry.has(name) && !replace) fail('DUPLICATE_WORKFLOW', `workflow ${name} is already registered`);
  if (typeof entry !== 'function' && !isObj(entry)) fail('BAD_WORKFLOW', `workflow ${name} must be an object or a function returning one`);
  registry.set(name, entry);
  return name;
}

export function listPublicWorkflows() {
  return [...registry.keys()].sort();
}

export function getPublicWorkflow(name) {
  if (!registry.has(name)) throw new ReviewError('UNKNOWN_WORKFLOW', `no workflow named ${JSON.stringify(name)}; have ${listPublicWorkflows().join(', ') || '(none)'}`);
  const entry = registry.get(name);
  const w = typeof entry === 'function' ? entry() : entry;
  if (!isObj(w) || !isObj(w.before) || !isObj(w.after) || !isObj(w.profile)) fail('BAD_WORKFLOW', `workflow ${name} needs before, after and profile objects`);
  return { name, title: typeof w.title === 'string' ? w.title : name, before: clone(w.before), after: clone(w.after), profile: clone(w.profile) };
}

export function unregisterPublicWorkflow(name) {
  return registry.delete(name);
}
