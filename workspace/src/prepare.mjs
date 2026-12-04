// Check a policy and compile it in one step.
//
// This is the preparation every normal entry point does for a book it has not seen: validate it (all
// diagnostics, exactly as validateBook reports them) and, when there are no errors, compile it for
// decisions. Doing both here lets them share the derived-fact table instead of building it twice.
//
// There is deliberately no cache keyed by the caller's object. A book can be edited after it was checked,
// so the result is only ever valid for the book as it was passed in. A caller that edits a book checks it
// again; the check is cheap enough that this is correct and fast. The compiled book does not alias the
// input (see compileBook), so later edits to the input cannot change a compiled book or its decisions.
import { validateBookInto, errorsOf } from './book.mjs';
import { compileChecked } from './engine.mjs';

/**
 * @param {object} book raw book (inputs, derived, rules, precedents)
 * @returns {{diagnostics: object[], errors: object[], valid: boolean, compiled: object|null}}
 *   diagnostics are what validateBook returns; compiled is what compileBook returns, or null when any
 *   diagnostic is an error.
 */
export function prepareBook(book) {
  const sink = { derived: null };
  const diagnostics = validateBookInto(book, sink);
  const errors = errorsOf(diagnostics);
  const valid = errors.length === 0;
  return { diagnostics, errors, valid, compiled: valid ? compileChecked(book, sink.derived) : null };
}
