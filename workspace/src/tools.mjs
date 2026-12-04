// MCP tool sets. Read-only tools never write. Draft tools write only to the draft area.
// There is deliberately no tool that approves or promotes a candidate.
import { createWorkspace, PACKAGE_CATALOG, listBooks, decideBook, explainBook, consultBook } from './workspace.mjs';
import { saveDraft, listDrafts, previewDraft } from './drafts.mjs';
import { createMcpServer, serveStream } from './mcp.mjs';

const bookProp = { type: 'string', description: 'Book id or name. Optional when the project has exactly one book.' };
const factsProp = { type: 'object', description: 'Facts as {input: value}. Values are strings or booleans from the book domains.', additionalProperties: { type: ['string', 'boolean'] } };
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export function readOnlyTools(ws) {
  return [
    {
      name: 'list_books',
      description: 'List the rule books in this project (./rulebooks, AS_PROMISED_RULEBOOKS, or the packaged defaults) with rule counts, inputs and source status.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: readOnly,
      handler: () => { const { root, ...rest } = listBooks(ws); return rest; },
    },
    {
      name: 'decide',
      description: 'Decide one complete set of facts. Returns kind (decision, conflict or gap), the outcome, deciding rule ids and an ordered trace with matched facts, effects and overriddenBy.',
      inputSchema: { type: 'object', properties: { book: bookProp, facts: factsProp }, required: ['facts'], additionalProperties: false },
      annotations: readOnly,
      handler: (a) => decideBook(ws, a.book, a.facts),
    },
    {
      name: 'explain',
      description: 'Explain a decision in sentences, with each rule\'s exact source sentence and why every other rule did not apply.',
      inputSchema: { type: 'object', properties: { book: bookProp, facts: factsProp }, required: ['facts'], additionalProperties: false },
      annotations: readOnly,
      handler: (a) => explainBook(ws, a.book, a.facts),
    },
    {
      name: 'consult',
      description: 'Consult with partial facts. Returns decided when every completion agrees, otherwise the next question to ask.',
      inputSchema: { type: 'object', properties: { book: bookProp, facts: factsProp }, required: ['facts'], additionalProperties: false },
      annotations: readOnly,
      handler: (a) => consultBook(ws, a.book, a.facts),
    },
  ];
}

export function draftTools(ws) {
  return [
    {
      name: 'save_draft',
      description: 'Save a candidate book as a draft in the dedicated draft area. Writes nothing else. A person must review and promote it with the CLI approve command.',
      inputSchema: {
        type: 'object',
        properties: {
          candidate: { type: 'object', description: 'A book: raw {name, inputs, derived, rules, precedents}, checked {sha256, book}, or {book, source}.' },
          source: { type: 'string', description: 'Labeled Markdown source for the candidate (optional).' },
          base: { type: 'string', description: 'Id or name of the book this draft would replace (optional).' },
          title: { type: 'string' },
        },
        required: ['candidate'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      handler: (a) => saveDraft(ws, a),
    },
    {
      name: 'list_drafts',
      description: 'List drafts in the draft area.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: readOnly,
      handler: () => listDrafts(ws),
    },
    {
      name: 'preview_draft',
      description: 'Preview a saved draft against its base book: promises kept or broken, decision changes, blockers and the digest a reviewer needs. Writes nothing.',
      inputSchema: { type: 'object', properties: { draft: { type: 'string' }, book: bookProp }, required: ['draft'], additionalProperties: false },
      annotations: readOnly,
      handler: (a) => previewDraft(ws, a),
    },
  ];
}

/** Run a server over stdio. `kind` is 'read-only' or 'draft'. */
export function runStdio(kind, { input = process.stdin, output = process.stdout, errput = process.stderr, ws = createWorkspace({ catalogDir: PACKAGE_CATALOG }) } = {}) {
  const readonly = kind === 'read-only';
  const server = createMcpServer({
    name: readonly ? 'loom-workspace' : 'loom-workspace-draft',
    version: '0.1.0',
    instructions: readonly
      ? 'Read-only. Tools read the rule books of the current project and never write.'
      : 'Draft-only. Tools write only to the draft area and never change a rule book or policy. Promotion is a separate, explicit CLI step.',
    tools: readonly ? readOnlyTools(ws) : draftTools(ws),
    write: (m) => output.write(`${JSON.stringify(m)}\n`),
    log: (m) => errput.write(`${m}\n`),
  });
  serveStream(input, server);
  return server;
}
