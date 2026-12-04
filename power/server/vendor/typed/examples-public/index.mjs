// Public typed examples (loom-typed-1, public dialect). See README.md in this folder for the contracts.
//
//   listPublicExamples()                          -> [{ name, title, description, baseline, sections, reviewFile }]
//   loadPublicExample(name, section?)             -> whole example, or one section (fresh copies every call)
//   evaluatePublicExample(name, facts?, variant?) -> compilePublicTyped(variant).evaluate(facts ?? sample facts)
//   reviewPublicExample(name, variant?, options?) -> public review { report, evidenceDigest, coverage, fingerprints }
//   buildReviewDocument(name) / formatReviewDocument(doc) / loadReviewDocument(name)
//   registerPublicExampleWorkflows(register?)     -> names registered with the public review workflow registry
//
// Policies come from calculation-policies/<baseline>.json; variants are explicit step or calendar patches.
// Every value is computed by typed/public-runtime.mjs; this module holds no answers of its own.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseJsonText, TypedError } from '../errors.mjs';
import { compilePublicTyped } from '../public-runtime.mjs';
import { reviewPublicTypedDetailed, registerPublicWorkflow } from '../public-review.mjs';
import { hashJson } from '../public-review-hash.mjs';
import { DEFINITIONS } from './definitions.mjs';

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const CALCULATION_POLICIES_DIR = join(REPO_ROOT, 'calculation-policies');
export const PUBLIC_EXAMPLE_NAMES = Object.freeze(Object.keys(DEFINITIONS));
export const SECTIONS = Object.freeze(['title', 'description', 'before', 'after', 'broad', 'profile', 'facts']);
export const VARIANTS = Object.freeze(['before', 'after', 'broad']);
export const REVIEW_DOCUMENT_FORMAT = 'loom-typed-example-review-1';

const clone = (v) => JSON.parse(JSON.stringify(v));
const bad = (code, message) => { throw new TypedError(code, message); };

function definitionOf(name) {
  if (typeof name !== 'string' || !Object.hasOwn(DEFINITIONS, name)) bad('UNKNOWN_EXAMPLE', `unknown public example ${JSON.stringify(name)}; have ${PUBLIC_EXAMPLE_NAMES.join(', ')}`);
  return DEFINITIONS[name];
}

// An example has a review file when its `before` is the unmodified baseline.
const hasReviewFile = (def) => !def.patches.before;
export const baselinePolicyPath = (name) => join(CALCULATION_POLICIES_DIR, `${definitionOf(name).baseline}.json`);
export function reviewDocumentPath(name) {
  const def = definitionOf(name);
  return hasReviewFile(def) ? join(CALCULATION_POLICIES_DIR, `${def.baseline}.review.json`) : null;
}

const textCache = new Map();
function readBaseline(name) {
  const file = baselinePolicyPath(name);
  if (!textCache.has(file)) textCache.set(file, readFileSync(file, 'utf8'));
  return parseJsonText(textCache.get(file), `${definitionOf(name).baseline}.json`);
}

// patch: { steps?: { <stepId>: { source?, expr? } }, calendars?: { <name>: <calendar resource> } } -> new policy.
// Only existing steps and calendars can be patched, so a patch never changes the policy's schema.
export function applyPatch(policy, patch = {}) {
  const out = clone(policy);
  for (const [id, change] of Object.entries(patch.steps ?? {})) {
    const step = out.steps.find((s) => s.id === id);
    if (!step) bad('BAD_PATCH', `policy ${out.name} has no step ${id}`);
    if (change.source !== undefined) step.source = change.source;
    if (change.expr !== undefined) step.expr = clone(change.expr);
  }
  for (const [name, cal] of Object.entries(patch.calendars ?? {})) {
    if (!out.calendars || !Object.hasOwn(out.calendars, name)) bad('BAD_PATCH', `policy ${out.name} has no calendar ${name}`);
    if (typeof cal.source !== 'string' || !cal.source) bad('BAD_PATCH', `calendar ${name} needs a source`);
    out.calendars[name] = clone(cal);
  }
  return out;
}

function variant(name, which) {
  const def = definitionOf(name);
  const before = applyPatch(readBaseline(name), def.patches.before);
  if (which === 'before') return before;
  if (!def.patches[which]) bad('NO_SUCH_SECTION', `example ${name} has no ${which} variant`);
  return applyPatch(before, def.patches[which]);
}

const profileOf = (def) => ({ mode: def.profileMode ?? 'examples', cases: def.cases().map(clone) });

export function listPublicExamples() {
  return PUBLIC_EXAMPLE_NAMES.map((name) => {
    const def = DEFINITIONS[name];
    const file = reviewDocumentPath(name);
    return {
      name, title: def.title, description: def.description, baseline: `calculation-policies/${def.baseline}.json`,
      sections: SECTIONS.filter((s) => s !== 'broad' || def.patches.broad),
      reviewFile: file && `calculation-policies/${def.baseline}.review.json`,
      expect: clone(def.expect),
    };
  });
}

// loadPublicExample(name)          -> { name, title, description, before, after, broad?, profile, facts }
// loadPublicExample(name, section) -> that section. before/after/broad are policies, profile is {mode, cases},
// facts is one raw fact object accepted by every variant. Throws TypedError UNKNOWN_EXAMPLE, UNKNOWN_SECTION or
// NO_SUCH_SECTION (broad on an example without one).
export function loadPublicExample(name, section) {
  const def = definitionOf(name);
  if (section !== undefined) {
    if (!SECTIONS.includes(section)) bad('UNKNOWN_SECTION', `unknown section ${JSON.stringify(section)}; have ${SECTIONS.join(', ')}`);
    if (section === 'title') return def.title;
    if (section === 'description') return def.description;
    if (section === 'facts') return clone(def.facts);
    if (section === 'profile') return profileOf(def);
    return variant(name, section);
  }
  const out = { name, title: def.title, description: def.description, before: variant(name, 'before'), after: variant(name, 'after') };
  if (def.patches.broad) out.broad = variant(name, 'broad');
  out.profile = profileOf(def);
  out.facts = clone(def.facts);
  return out;
}

// Evaluates one variant with the public runtime. facts defaults to the example's sample facts.
export function evaluatePublicExample(name, facts, which = 'before', options) {
  if (!VARIANTS.includes(which)) bad('NO_SUCH_SECTION', `variant must be one of ${VARIANTS.join(', ')}`);
  return compilePublicTyped(variant(name, which)).evaluate(facts ?? clone(definitionOf(name).facts), options);
}

// Public review of before against `after` (default) or `broad`, with the example's profile.
export function reviewPublicExample(name, which = 'after', options) {
  if (which !== 'after' && which !== 'broad') bad('NO_SUCH_SECTION', 'a review compares before with after or broad');
  const def = definitionOf(name);
  return reviewPublicTypedDetailed(variant(name, 'before'), variant(name, which), profileOf(def), options);
}

// ---- review documents ------------------------------------------------------------------------------------
// calculation-policies/<baseline>.review.json: what a CLI, MCP tool or reviewer needs to replay the example
// without this module. `before` is referenced by file and canonical SHA-256 (hashJson); after/broad/profile
// are embedded. Regenerate with `node typed/bench-examples.mjs --write-reviews` after changing a definition.
export function buildReviewDocument(name) {
  const def = definitionOf(name);
  if (!hasReviewFile(def)) bad('NO_REVIEW_FILE', `example ${name} changes its baseline before review, so it has no review file; use loadPublicExample`);
  const before = variant(name, 'before');
  const doc = {
    format: REVIEW_DOCUMENT_FORMAT,
    example: name,
    title: def.title,
    description: def.description,
    before: { file: `calculation-policies/${def.baseline}.json`, fingerprint: hashJson(before) },
    after: variant(name, 'after'),
  };
  if (def.patches.broad) doc.broad = variant(name, 'broad');
  doc.facts = clone(def.facts);
  doc.profile = profileOf(def);
  return doc;
}

export const formatReviewDocument = (doc) => `${JSON.stringify(doc, null, 2)}\n`;

// Reads a review file and checks that the referenced baseline still has the recorded fingerprint.
// Returns { document, before }. Throws TypedError NO_REVIEW_FILE or STALE_REVIEW.
export function loadReviewDocument(name) {
  const file = reviewDocumentPath(name);
  if (!file) bad('NO_REVIEW_FILE', `example ${name} has no review file`);
  const document = parseJsonText(readFileSync(file, 'utf8'), file);
  const before = readBaseline(name);
  const actual = hashJson(before);
  if (document.before?.fingerprint !== actual) bad('STALE_REVIEW', `${file} was made for a different ${document.before?.file}; regenerate it`);
  return { document, before };
}

// Registers each example with the public review workflow registry (public-review-workflows.mjs) as
// `example-<name>` and, where present, `example-<name>-broad`. Pass a different register function to collect
// entries instead. Returns the registered names.
export function registerPublicExampleWorkflows(register = registerPublicWorkflow, options = { replace: true }) {
  const names = [];
  for (const name of PUBLIC_EXAMPLE_NAMES) {
    const def = DEFINITIONS[name];
    for (const which of def.patches.broad ? ['after', 'broad'] : ['after']) {
      const id = which === 'after' ? `example-${name}` : `example-${name}-broad`;
      register(id, () => ({ title: which === 'after' ? def.title : `${def.title} (broad)`, before: variant(name, 'before'), after: variant(name, which), profile: profileOf(def) }), options);
      names.push(id);
    }
  }
  return names;
}
