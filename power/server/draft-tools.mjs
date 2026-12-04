// Tools of the separate draft server (server/draft-index.mjs). They draft, store and check rule
// book drafts. The only thing any of them writes is <name>.draft.json in the drafts directory,
// and only save_draft does that. None approves a rule, edits a book or edits an expectation.
import { ToolError, isObject } from './errors.mjs';
import { LIMITS, asDocument, rejectUnknown } from './inputs.mjs';
import { SOURCES, resolveRoots } from './books.mjs';
import {
  DRAFT_FORMAT, DRAFT_NAME_RE, DRAFT_NOTICE, MAX_SOURCE_CHARS, bookOf, buildDraft, listDrafts, loadBase, readDraft, readWorkspaceText, resolveDraftsDir, verifyDraft, writeDraft, writeLegacyDraft,
} from './draft.mjs';

const anyObject = { type: 'object' };
const common = { openWorldHint: false, idempotentHint: true };
// The legacy { name, json } form takes a rule book of at most this many characters (as text, or as an object's JSON).
const LEGACY_JSON_CHARS = 150_000;

const draftInputProps = {
  sourceText: { type: 'string', minLength: 1, maxLength: MAX_SOURCE_CHARS, description: 'The policy text as labeled Markdown: an optional "# title", then one paragraph per rule, "R1. One exact sentence." Give this or `sourceFile`.' },
  sourceFile: { type: 'string', minLength: 1, description: 'Workspace-relative path of a .md or .txt file holding that text. Give this or `sourceText`.' },
  base: { type: 'string', minLength: 1, maxLength: 128, description: 'Name of an existing book to draft from (see list_books). Rules whose sentence is unchanged are carried over as they are; changed, new and removed rules become drafts. Without it, a new draft has no fields or conditions yet.' },
  baseSource: { enum: SOURCES, description: 'With `base`: look only in this source.' },
  name: { type: 'string', pattern: DRAFT_NAME_RE.source, description: 'Draft name. Default: the base book name.' },
};

function draftFromArgs(args) {
  rejectUnknown(args, ['sourceText', 'sourceFile', 'base', 'baseSource', 'name']);
  if ((args.sourceText === undefined) === (args.sourceFile === undefined)) throw new ToolError('INVALID_INPUT', 'give exactly one of `sourceText` or `sourceFile`');
  if (args.baseSource !== undefined && args.base === undefined) throw new ToolError('INVALID_INPUT', '`baseSource` needs `base`');
  const roots = resolveRoots();
  let sourceText = args.sourceText;
  if (args.sourceFile !== undefined) sourceText = readWorkspaceText(roots.root, args.sourceFile).text;
  else if (typeof sourceText !== 'string') throw new ToolError('INVALID_INPUT', '`sourceText` must be a string');
  const base = args.base === undefined ? null : loadBase(args.base, { source: args.baseSource, roots });
  const name = args.name ?? base?.info.name;
  if (name === undefined) throw new ToolError('INVALID_INPUT', '`name` is required when there is no `base`');
  return buildDraft({ name, sourceText, base });
}

const summaryOf = (d) => ({
  name: d.name,
  basedOn: d.basedOn,
  rules: d.book.rules.length,
  changes: { unchanged: d.changes.unchanged, textChanged: d.changes.textChanged, added: d.changes.added, removedFromSource: d.changes.removedFromSource },
  warnings: d.warnings,
  incomplete: d.incomplete,
});

function draftRules(args) {
  const draft = draftFromArgs(args);
  return {
    written: false,
    summary: summaryOf(draft),
    draft,
    nextStep: 'Review the draft with the policy owner. To keep it, call save_draft with the same arguments. Then verify_draft checks it. Approving a rule is a person\'s decision made outside this server.',
  };
}

function saveDraft(args) {
  if (args.json !== undefined) return saveLegacyDraft(args);
  const draft = draftFromArgs(args);
  const where = resolveDraftsDir();
  const wrote = writeDraft(where, draft.name, draft);
  return { written: true, ...wrote, summary: summaryOf(draft), notice: draft.notice };
}

// The earlier `{ name, json }` form: `json` is a rule book (checked, or raw). Every rule must be a draft.
// It writes rulebooks/drafts/<name>.json in the workspace and nothing else.
function saveLegacyDraft(args) {
  rejectUnknown(args, ['name', 'json']);
  if (typeof args.name !== 'string' || !DRAFT_NAME_RE.test(args.name)) {
    throw new ToolError('INVALID_INPUT', '`name` must be 1 to 64 characters: letters, digits, . _ - (starting with a letter or digit)');
  }
  const size = typeof args.json === 'string' ? args.json.length : JSON.stringify(args.json ?? null).length;
  if (size > LEGACY_JSON_CHARS) throw new ToolError('LIMIT_EXCEEDED', `\`json\` is ${size} characters; the limit is ${LEGACY_JSON_CHARS}`);
  const book = bookOf(asDocument(args.json, 'json'));
  if (book === null || !Array.isArray(book.rules)) throw new ToolError('INVALID_INPUT', '`json` must be a rule book with `inputs` and `rules`');
  for (const r of book.rules) {
    if (!isObject(r) || typeof r.id !== 'string') throw new ToolError('INVALID_INPUT', 'every rule in `json` needs a string `id`');
    if (r.status !== 'draft') throw new ToolError('INVALID_INPUT', `rule "${r.id}" has status ${JSON.stringify(r.status ?? null)}; this form saves draft rules only. Approval is a person's decision made outside this server.`);
  }
  const wrote = writeLegacyDraft({ roots: resolveRoots() }, args.name, structuredClone(book));
  return { written: true, ...wrote, name: args.name, rules: book.rules.length, notice: DRAFT_NOTICE };
}

function listDraftsTool(args) {
  rejectUnknown(args, []);
  const where = resolveDraftsDir();
  const drafts = listDrafts(where);
  return { directory: where.dir.startsWith(where.roots.root) ? where.dir.slice(where.roots.root.length).replace(/^[\\/]+/, '').replaceAll('\\', '/') || '.' : where.dir, count: drafts.length, drafts };
}

function verifyDraftTool(args) {
  rejectUnknown(args, ['name', 'draft']);
  if ((args.name === undefined) === (args.draft === undefined)) throw new ToolError('INVALID_INPUT', 'give exactly one of `name` (a saved draft) or `draft` (an inline draft document)');
  const roots = resolveRoots();
  let doc;
  let file = null;
  if (args.name !== undefined) {
    ({ doc, file } = readDraft(resolveDraftsDir(), args.name));
  } else {
    doc = asDocument(args.draft, 'draft');
    if (JSON.stringify(doc).length > LIMITS.maxDocumentChars * 2) throw new ToolError('LIMIT_EXCEEDED', '`draft` is too large');
  }
  return { file, ...verifyDraft(doc, { roots }) };
}

const tools = [
  {
    name: 'draft_rules',
    title: 'Draft a rule book from policy text (nothing is written)',
    description: 'Builds a draft rule book from labeled policy text and returns it. Nothing is written or approved. With `base` (an existing book) rules whose sentence is unchanged are carried over untouched; changed, new and removed rules become status "draft", which has no authority over a decision; saved promises and their expected outcomes are copied unchanged. Without `base` the draft has rules only; the owner defines fields, conditions and outcomes. Never invents an approval.',
    inputSchema: { type: 'object', properties: draftInputProps, additionalProperties: false },
    outputSchema: { type: 'object', properties: { written: { const: false }, summary: anyObject, draft: anyObject }, required: ['written', 'summary', 'draft'] },
    annotations: { readOnlyHint: true, destructiveHint: false, ...common },
    handler: draftRules,
  },
  {
    name: 'save_draft',
    title: 'Save a draft',
    description: 'Writes a draft and nothing else; this is the only tool that writes. Native form (sourceText or sourceFile, optional base, name): builds the same draft as draft_rules and writes <name>.draft.json into the drafts directory ($LOOM_DRAFTS_DIR, default .runtime/drafts under the workspace). Legacy form ({ name, json }): `json` is a rule book whose every rule has status "draft" and whose own name is `name`; it writes that rule book itself (no envelope) to rulebooks/drafts/<name>.json in the workspace. It refuses a book unless a checked rule book of that name exists, its inputs and derived values are unchanged, and every override it carries is one that the rule with the same id in that checked book already has. Either way it never writes to a book or catalog directory, never approves a rule, never edits a book or expectation, and never replaces anything that is not an earlier loom draft. The file is written atomically.',
    inputSchema: { type: 'object', properties: { ...draftInputProps, json: { type: ['object', 'string'], maxLength: LEGACY_JSON_CHARS, description: 'Legacy form, with `name`: a rule book (checked `{sha256, book}` or raw) named like `name`, whose rules all have status "draft".' } }, additionalProperties: false },
    outputSchema: { type: 'object', properties: { written: { const: true }, file: { type: 'string' }, sha256: { type: 'string' }, bytes: { type: 'integer' } }, required: ['written', 'file', 'sha256', 'bytes'] },
    annotations: { readOnlyHint: false, destructiveHint: false, ...common },
    handler: saveDraft,
    textView: (value, args) => args.json === undefined ? value : `Saved ${value.file} for review.`,
  },
  {
    name: 'list_drafts',
    title: 'List saved drafts',
    description: 'Read-only. Lists the drafts in the drafts directory with what each one changes.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema: { type: 'object', properties: { count: { type: 'integer' }, drafts: { type: 'array', items: anyObject } }, required: ['count', 'drafts'] },
    annotations: { readOnlyHint: true, destructiveHint: false, ...common },
    handler: listDraftsTool,
  },
  {
    name: 'verify_draft',
    title: 'Verify a draft without changing it',
    description: 'Read-only. Checks a saved draft (`name`) or an inline `draft`: each rule\'s sentence against its labeled paragraph in the source, that no rule is approved unless it is an unchanged copy from the base book, whether the base book changed since, and the base book\'s saved promises against the draft. A promise that is reversed or undecided is a finding for the owner; no expectation is edited.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', pattern: DRAFT_NAME_RE.source }, draft: { type: ['object', 'string'], description: 'An inline draft document.' } },
      additionalProperties: false,
    },
    outputSchema: { type: 'object', properties: { ok: { type: 'boolean' }, findings: { type: 'array', items: anyObject }, promises: { type: ['object', 'null'] } }, required: ['ok', 'findings'] },
    annotations: { readOnlyHint: true, destructiveHint: false, ...common },
    handler: verifyDraftTool,
  },
];

export const DRAFT_TOOLS = tools;
