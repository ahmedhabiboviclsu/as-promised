// Public, browser-compatible API of finite/. No Node built-ins, no I/O, no network.
export { FiniteError } from './errors.mjs';
export { sha256, canonical, hashOf } from './hash.mjs';
export {
  TABLE_FORMAT, createBlankTable, addField, updateField, removeField, addDerived, addOutcome, addRow, updateRow,
  removeRow, approveRow, setPriority, clearPriority, reorderRows, savePrecedent, edit, nextRowId,
  canonicalTable, policyId, exportPolicyDocument, importPolicyDocument,
} from './table.mjs';
export { validateTable } from './validate.mjs';
export { compile, evaluate, enumerate, classifyRows, DEFAULT_LIMIT } from './engine.mjs';
export { analyze, sourceReview, staleSources, confirmSources, correctSource } from './analyze.mjs';
export { interview, runInterview, findAlternatives, GOALS } from './interview.mjs';
export {
  CONSULT_FORMAT, consult, startConsult, answerConsult, editConsult, setConsultGoal, rebaseConsult, consultReport,
  consultLink, openConsultLink, replayConsultLink, traceOf, logicId, clearConsultCache, consultStats,
} from './consult.mjs';
export {
  TEACHING_FORMAT, startTeaching, answerTeaching, rejectCandidate, acceptCandidate,
  teachingStats, resetTeachingStats, clearTeachingCache,
} from './teach.mjs';
export { applyChangeSet, reviewEdit, evaluateThreeWays } from './changes.mjs';
export {
  POLICY_FILE, CASE_FILE, VERDICT_FILE, AMENDMENT_FILE,
  policyLink, parsePolicyLink, exportPolicyFile, openPolicyFile, createCaseFile, openCaseFile, continueCase,
  recordVerdict, verifyVerdict, createAmendmentRecord, replayAmendment,
} from './handoff.mjs';
export { prepareAudit, toAuditDocument } from './audit-bridge.mjs';
