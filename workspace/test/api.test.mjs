import test from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../src/index.mjs';

test('public interop API exports the documented contract', () => {
  for (const name of ['createWorkspace', 'listBooks', 'selectBook', 'decideBook', 'explainBook', 'consultBook', 'checkBook', 'driftBook', 'previewChange', 'approveChange', 'saveDraft', 'listDrafts', 'previewDraft', 'readBookText', 'sealBook', 'bookSha256', 'validateBook', 'checkSource', 'renderSource', 'compileBook', 'decide', 'consult', 'PreparedCache', 'sharedCache', 'readOnlyTools', 'draftTools', 'runStdio', 'createMcpServer', 'runCli', 'DEFAULT_CATALOG', 'ENV_RULEBOOKS', 'WorkspaceError']) {
    assert.ok(name in api, name);
  }
  assert.match(api.DEFAULT_CATALOG.replace(/\\/g, '/'), /workspace\/catalog$/);
  assert.equal(api.ENV_RULEBOOKS, 'PRECEDENT_LOOM_RULEBOOKS');
});
