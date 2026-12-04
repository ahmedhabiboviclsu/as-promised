// Exit codes and reason codes shared by every command in integration/.
// No imports, no I/O. Installed beside the guard hook by `setup --kiro-guard`.
//
// Exit codes (the same meaning in every command):
//   0 OK          nothing to report, or the edit is allowed or left to the host
//   1 FINDING     a check ran and found a problem (unmet expectation, drift, failed probe)
//   2 USAGE       bad command line or unsafe target; for the hook, the Kiro block code
//   3 CANNOT_RUN  the check could not run (unreadable input, server did not start)
export const EXIT = Object.freeze({ OK: 0, FINDING: 1, USAGE: 2, BLOCK: 2, CANNOT_RUN: 3 });

// Reason codes. The hook prints one per path; `verify` reports the same codes.
export const REASON = Object.freeze({
  team_setting: 'team-setting-authorized',
  draft: 'draft-area-inert',
  other: 'unclassified-deferred',
  protected_expectation: 'protected-approved-file',
  control_file: 'protected-control-file',
  readOnlyTool: 'read-only-tool',
  noPath: 'no-target-path',
  badEvent: 'unreadable-event',
  badSetup: 'unusable-guard-files',
  unknownDecision: 'unknown-policy-decision',
  notPreToolUse: 'not-pretooluse',
});

// Classes a guard config can name, in match priority (first match wins).
export const CLASS_ORDER = Object.freeze(['control_file', 'protected_expectation', 'draft', 'team_setting']);

// Approved material and administrative files every project installation protects.
// A project may add to these with `--protect`. Directory entries end in "/".
export const DEFAULT_PROTECTED = Object.freeze(['rulebooks/', 'calculation-policies/', 'policies/']);
export const DEFAULT_DRAFT_DIR = '.loom-drafts/';
