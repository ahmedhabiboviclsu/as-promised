// Binds a prepared public policy to the explore internals. Browser-safe: no node imports.
//
//   const program = prepareExploreTyped(policy);     // = compilePublicTyped(policy), frozen, built once
//   consultPreparedTyped(program, facts, ...)        // every explore function takes it (or a policy object / JSON text)
//
// The generic compiler is typed/public-runtime.mjs (compilePublicTyped). The explore layer needs a few facts the
// compiler does not expose (input specs, step dependencies, the step that asked for a missing fact), so it builds its
// own private copy through public-explore-core.mjs from the compiled `book`. The copy is cached per frozen program.
// A program is never mutated, and nothing returned to callers shares mutable state with it.
import { compilePublicTyped, exploreProgramOf } from './public-runtime.mjs';
import { fail, internalsOf, PROGRAM_FORMAT, prepareExplore } from './public-explore-core.mjs';
import { isObj } from './public-schema.mjs';

const BOUND = new WeakMap(); // frozen program object -> { compiled, P }

function build(source) {
  const compiled = compilePublicTyped(source);
  return { compiled, P: internalsOf(exploreProgramOf(compiled)) };
}

export function prepareExploreTyped(source) {
  const entry = build(source);
  BOUND.set(entry.compiled, entry);
  return entry.compiled;
}

const isCompiled = (x) => isObj(x) && x.format === 'loom-typed-1' && isObj(x.book) && typeof x.evaluatePartial === 'function';

// program: a compilePublicTyped / prepareExploreTyped result, a prepareExplore program, a policy object or JSON text.
// Returns { compiled, P }: the generic compiled policy and the explore internals of the same book.
export function bind(program) {
  if (program !== null && typeof program === 'object') {
    const hit = BOUND.get(program);
    if (hit) return hit;
    if (isCompiled(program)) {
      const shared = exploreProgramOf(program); // ours: reuse the program built with it
      const entry = shared ? { compiled: program, P: internalsOf(shared) } : build(program.book);
      if (Object.isFrozen(program)) BOUND.set(program, entry);
      return entry;
    }
    if (isObj(program) && program.format === PROGRAM_FORMAT && isObj(program.policy)) {
      const entry = build(program.policy);
      if (Object.isFrozen(program)) BOUND.set(program, entry);
      return entry;
    }
  }
  if (typeof program === 'string' || isObj(program)) return build(program);
  return fail('BAD_ARGUMENT', 'program must be a prepared policy (prepareExploreTyped / compilePublicTyped), a loom-typed-1 policy object or JSON text');
}
