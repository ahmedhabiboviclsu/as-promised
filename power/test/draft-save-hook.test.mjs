// Direct tests of the save hook command, power/scripts/check-on-save.mjs, run as Kiro runs it: the saved path
// arrives as JSON on stdin. Each test uses its own scratch workspace. Exit 0 accepts a save, exit 1 refuses it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import {
  CHECK_HOOK, R1, R2, checked, makeWorkspace, pretty, runHook, shippingBook, snapshot, sourceOf, writeFiles,
} from './draft-hook-fixtures.mjs';

const GOOD_SOURCE = sourceOf([R1]);
const BOOK_REVERSED = shippingBook([R1, R2]);

/** A fresh workspace holding rulebooks/shipping.json (checked) and policies/shipping.md, both as given. */
function workspaceWith({ book, source }) {
  const w = makeWorkspace();
  writeFiles(w.ws, {
    'rulebooks/shipping.json': pretty(checked(book)),
    'policies/shipping.md': source,
  });
  return w;
}

test('a good source save is accepted: exit 0, promise upheld, nothing written', () => {
  const w = workspaceWith({ book: shippingBook(), source: GOOD_SOURCE });
  try {
    const before = snapshot(w.ws);
    const r = runHook(CHECK_HOOK, w, { tool_input: { path: 'policies/shipping.md' } });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.match(r.stdout, /0 error\(s\)/);
    assert.match(r.stdout, /promises 1\/1 upheld/);
    assert.match(r.stdout, /source policies\/shipping\.md/);
    assert.deepEqual(snapshot(w.ws), before, 'the hook writes nothing');
  } finally {
    w.cleanup();
  }
});

test('the saved rule book is checked against its policies/<name>.md companion', () => {
  const w = workspaceWith({ book: shippingBook(), source: GOOD_SOURCE });
  try {
    const r = runHook(CHECK_HOOK, w, { tool_input: { path: 'rulebooks/shipping.json' } });
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /source policies\/shipping\.md/);
  } finally {
    w.cleanup();
  }
});

test('an edited source sentence for an approved rule is refused with the rule, both sentences and exit 1', () => {
  const edited = sourceOf([{ ...R1, source: 'Late deliveries receive a credit of five dollars.' }]);
  const w = workspaceWith({ book: shippingBook(), source: edited });
  try {
    const before = snapshot(w.ws);
    const r = runHook(CHECK_HOOK, w, { tool_input: { path: 'policies/shipping.md' } });
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /error: source-drift: The source sentence for "R1" differs from the book\./);
    assert.match(r.stdout, /Book: "Late deliveries receive a credit\."/);
    assert.match(r.stdout, /Source: "Late deliveries receive a credit of five dollars\."/);
    assert.match(r.stdout, /Save refused/);
    assert.deepEqual(snapshot(w.ws), before, 'the refused save changes no file');
  } finally {
    w.cleanup();
  }
});

test('a reversed approved promise is refused with the case, expected and actual outcome and the deciding rule', () => {
  const w = workspaceWith({ book: BOOK_REVERSED, source: sourceOf([R1, R2]) });
  try {
    const before = snapshot(w.ws);
    const r = runHook(CHECK_HOOK, w, { tool_input: { path: 'rulebooks/shipping.json' } });
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /error: promise-reversed: Approved promise "late-standard-remote" expects "credit"/);
    assert.match(r.stdout, /"zone":"remote"/);
    assert.match(r.stdout, /the later policy gives "none" by R2 "Remote deliveries are not credited\."/);
    assert.match(r.stdout, /The expected outcome is not edited/);
    assert.deepEqual(snapshot(w.ws), before, 'the refused save changes no file and promotes nothing');
  } finally {
    w.cleanup();
  }
});

test('a reversed promise is also refused when the save is the labeled source', () => {
  const w = workspaceWith({ book: BOOK_REVERSED, source: sourceOf([R1, R2]) });
  try {
    const r = runHook(CHECK_HOOK, w, { tool_input: { path: 'policies/shipping.md' } });
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /promise-reversed/);
  } finally {
    w.cleanup();
  }
});

test('a saved file that is not a book or its source is ignored with exit 0', () => {
  const w = workspaceWith({ book: shippingBook(), source: GOOD_SOURCE });
  try {
    writeFiles(w.ws, { 'notes/readme.md': '# notes\n' });
    const r = runHook(CHECK_HOOK, w, { tool_input: { path: 'notes/readme.md' } });
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /ignored notes\/readme\.md/);
  } finally {
    w.cleanup();
  }
});

test('a book beside its <name>.source.md is recognized too, and an absolute path works', () => {
  const w = makeWorkspace();
  try {
    writeFiles(w.ws, {
      'books/shipping.json': pretty(checked(shippingBook())),
      'books/shipping.source.md': GOOD_SOURCE,
    });
    const absolute = join(w.ws, 'books', 'shipping.source.md');
    const r = runHook(CHECK_HOOK, w, { tool_input: { path: absolute } });
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /promises 1\/1 upheld/);
  } finally {
    w.cleanup();
  }
});

test('a saved book that does not load exits 1 with the reason', () => {
  const w = makeWorkspace();
  try {
    writeFiles(w.ws, { 'rulebooks/shipping.json': '{ "book": ' });
    const r = runHook(CHECK_HOOK, w, { tool_input: { path: 'rulebooks/shipping.json' } });
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr + r.stdout, /malformed-json/);
  } finally {
    w.cleanup();
  }
});

test('no file named by the hook event is a usage error (exit 1)', () => {
  const w = makeWorkspace();
  try {
    const r = runHook(CHECK_HOOK, w, {});
    assert.equal(r.status, 1);
    assert.match(r.stderr, /no file named/);
  } finally {
    w.cleanup();
  }
});
