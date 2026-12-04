// Public interop API of workspace/. Node only (it reads files). Import from here, not from deep paths.
//
// Adding default books: put `<id>.json` under workspace/catalog/rulebooks and, optionally,
// `<id>.md` (labeled source) under workspace/catalog/policies. They are used when neither
// AS_PROMISED_RULEBOOKS nor ./rulebooks holds a book. Defaults are read-only: approve refuses them.
export { WorkspaceError, toErrorJson } from './errors.mjs';
export { bookSha256, sealBook, readBookText, validateBook, parseSource, renderSource, checkSource } from './book.mjs';
export { compileBook, decide, consult, evalPrecedent, enumerateBook, DEFAULT_LIMIT } from './engine.mjs';
export { PreparedCache, sharedCache } from './cache.mjs';
export {
  createWorkspace, listBooks, selectBook, decideBook, explainBook, consultBook, checkBook, driftBook,
  PACKAGE_ROOT, DEFAULT_CATALOG, ENV_RULEBOOKS, ENV_DRAFTS,
} from './workspace.mjs';
export { loadCandidate, previewChange, approveChange, commitFiles, withLock, REVIEW_SCHEMA, APPROVAL_SCHEMA, DRAFT_SCHEMA } from './review.mjs';
export { saveDraft, listDrafts, previewDraft } from './drafts.mjs';
export { readOnlyTools, draftTools, runStdio } from './tools.mjs';
export { createMcpServer, serveStream } from './mcp.mjs';
export { main as runCli, HELP } from './cli.mjs';
export { crossCheckWithFinite } from './crosscheck.mjs';
