// Direct tests of the redraft hook command, power/scripts/redraft.mjs, run as Kiro runs it (saved path as JSON on
// stdin). The hook is off by default in .kiro/hooks; these tests run the command itself. It writes one draft file
// into .runtime/drafts and never edits a book, an expected outcome or an approval.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  R1, R2, REDRAFT_HOOK, checked, makeWorkspace, pretty, runHook, shippingBook, snapshot, sourceOf, writeFiles,
} from './draft-hook-fixtures.mjs';

const R3 = { id: 'R3', source: 'Oversized parcels are not credited.', when: { delivery: 'late' }, then: { decide: 'none' }, overrides: [], status: 'draft' };

/** A workspace with an approved book (R1 and R2) whose source has a changed R1 sentence and a new R3. */
function edited() {
  const w = makeWorkspace();
  const bookText = pretty(checked(shippingBook([R1, R2])));
  writeFiles(w.ws, {
    'rulebooks/shipping.json': bookText,
    'policies/shipping.md': sourceOf([{ ...R1, source: 'Late deliveries receive a credit of five dollars.' }, R2, R3]),
  });
  return { w, bookText };
}

function draftOf(ws) {
  return JSON.parse(readFileSync(join(ws, '.runtime', 'drafts', 'shipping.draft.json'), 'utf8'));
}

test('a saved policies/<name>.md writes a draft: changed and new rules are drafts, the approved book is untouched', () => {
  const { w, bookText } = edited();
  try {
    const before = snapshot(w.ws);
    const r = runHook(REDRAFT_HOOK, w, { tool_input: { path: 'policies/shipping.md' } });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.match(r.stdout, /redraft: policies\/shipping\.md -> \.runtime[\\/]drafts[\\/]shipping\.draft\.json: 1 changed, 1 new, 0 removed, 1 unchanged/);
    assert.match(r.stdout, /nothing is approved/);

    const draft = draftOf(w.ws);
    assert.equal(draft.draft, true);
    assert.deepEqual(draft.approvals, []);
    const byId = Object.fromEntries(draft.book.rules.map((x) => [x.id, x]));
    assert.equal(byId.R1.status, 'draft', 'a changed rule is a draft');
    assert.equal(byId.R1.source, 'Late deliveries receive a credit of five dollars.');
    assert.equal(byId.R3.status, 'draft', 'a new rule is a draft');
    assert.equal(byId.R2.status, 'approved', 'an unchanged rule is carried over as it is');
    assert.deepEqual(draft.book.precedents, shippingBook([R1, R2]).precedents, 'promises are copied unchanged');

    assert.equal(readFileSync(join(w.ws, 'rulebooks', 'shipping.json'), 'utf8'), bookText, 'the book is not edited');
    const after = snapshot(w.ws);
    const changed = Object.keys(after).filter((k) => !k.startsWith('.runtime') && after[k] !== before[k]);
    assert.deepEqual(changed, [], 'only .runtime/drafts changes');
  } finally {
    w.cleanup();
  }
});

test('a saved <name>.source.md beside its book also redrafts', () => {
  const w = makeWorkspace();
  try {
    writeFiles(w.ws, {
      'books/shipping.json': pretty(checked(shippingBook())),
      'books/shipping.source.md': sourceOf([R1, { ...R2, status: 'draft' }]),
    });
    const r = runHook(REDRAFT_HOOK, w, { tool_input: { path: 'books/shipping.source.md' } });
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /1 new, 0 removed, 1 unchanged/);
    assert.equal(draftOf(w.ws).book.rules.find((x) => x.id === 'R2').status, 'draft');
  } finally {
    w.cleanup();
  }
});

test('a policies/<name>.md with no book of that name drafts without a base and says so', () => {
  const w = makeWorkspace();
  try {
    writeFiles(w.ws, { 'policies/parcels.md': sourceOf([{ ...R1, source: 'Parcels are credited.' }]) });
    const r = runHook(REDRAFT_HOOK, w, { tool_input: { path: 'policies/parcels.md' } });
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /no book named "parcels" found; drafting without a base/);
    const draft = JSON.parse(readFileSync(join(w.ws, '.runtime', 'drafts', 'parcels.draft.json'), 'utf8'));
    assert.equal(draft.book.rules[0].status, 'draft');
    assert.equal(draft.basedOn, null);
  } finally {
    w.cleanup();
  }
});

test('a saved rule book (not a source) is ignored and writes nothing', () => {
  const { w } = edited();
  try {
    const before = snapshot(w.ws);
    const r = runHook(REDRAFT_HOOK, w, { tool_input: { path: 'rulebooks/shipping.json' } });
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /ignored rulebooks\/shipping\.json/);
    assert.deepEqual(snapshot(w.ws), before);
  } finally {
    w.cleanup();
  }
});

test('a policy file outside the workspace is ignored', () => {
  const { w } = edited();
  try {
    const before = snapshot(w.ws);
    const r = runHook(REDRAFT_HOOK, w, { tool_input: { path: join(w.tmp, 'elsewhere', 'policies', 'shipping.md') } });
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /outside the workspace/);
    assert.deepEqual(snapshot(w.ws), before);
  } finally {
    w.cleanup();
  }
});
