// Fictional team workflow guard. Pure: evaluates proposed setting edits against
// a rule list and reports a decision. It never applies or writes anything.
import { ToolError, isObject, isScalar } from './errors.mjs';

export const MAX_GUARD_RULES = 100;
export const MAX_EDITS = 50;

// "Harbor Lane shipping desk" is invented for this demonstration.
export const DEFAULT_GUARD = {
  team: 'Harbor Lane shipping desk (fictional)',
  rules: [
    {
      setting: 'team.standupTime',
      effect: 'allow',
      values: ['09:00', '09:30', '10:00'],
      reason: 'Any team member may move the stand-up within the agreed window.',
    },
    {
      setting: 'policy.promises.expected',
      effect: 'protect',
      reason: 'Expected outcomes are owner-approved promises. Only the policy owner changes them.',
    },
  ],
};

export const DEFAULT_EDITS = [
  { setting: 'team.standupTime', value: '09:30' },
  { setting: 'policy.promises.expected', value: 'no_credit' },
];

export function validateGuard(guard) {
  if (!isObject(guard) || !Array.isArray(guard.rules)) {
    throw new ToolError('INVALID_INPUT', '`guard` must be an object with a `rules` array');
  }
  if (guard.rules.length > MAX_GUARD_RULES) {
    throw new ToolError('LIMIT_EXCEEDED', `\`guard.rules\` has ${guard.rules.length} entries; the limit is ${MAX_GUARD_RULES}`);
  }
  const seen = new Set();
  guard.rules.forEach((r, i) => {
    const at = `guard.rules[${i}]`;
    if (!isObject(r) || typeof r.setting !== 'string' || r.setting === '') {
      throw new ToolError('INVALID_INPUT', `${at} needs a non-empty string \`setting\``);
    }
    if (seen.has(r.setting)) throw new ToolError('INVALID_INPUT', `${at}: duplicate setting "${r.setting}"`);
    seen.add(r.setting);
    if (r.effect !== 'allow' && r.effect !== 'protect') {
      throw new ToolError('INVALID_INPUT', `${at}: \`effect\` must be "allow" or "protect"`);
    }
    if (r.values !== undefined && (!Array.isArray(r.values) || r.values.length === 0 || !r.values.every(isScalar))) {
      throw new ToolError('INVALID_INPUT', `${at}: \`values\` must be a non-empty array of strings, numbers or booleans`);
    }
    if (r.reason !== undefined && typeof r.reason !== 'string') {
      throw new ToolError('INVALID_INPUT', `${at}: \`reason\` must be a string`);
    }
  });
}

export function validateEdits(edits) {
  if (!Array.isArray(edits) || edits.length === 0) {
    throw new ToolError('INVALID_INPUT', '`edits` must be a non-empty array');
  }
  if (edits.length > MAX_EDITS) {
    throw new ToolError('LIMIT_EXCEEDED', `\`edits\` has ${edits.length} entries; the limit is ${MAX_EDITS}`);
  }
  edits.forEach((e, i) => {
    if (!isObject(e) || typeof e.setting !== 'string' || e.setting === '' || !isScalar(e.value)) {
      throw new ToolError('INVALID_INPUT', `edits[${i}] needs a string \`setting\` and a string, number or boolean \`value\``);
    }
  });
}

export function evaluateEdit(guard, edit) {
  const rule = guard.rules.find((r) => r.setting === edit.setting);
  const base = { setting: edit.setting, requestedValue: edit.value, applied: false };
  if (!rule) {
    return { ...base, decision: 'denied', code: 'unlisted-setting', reason: 'No guard rule covers this setting, so the edit is denied by default.' };
  }
  if (rule.effect === 'protect') {
    return { ...base, decision: 'blocked', code: 'protected-setting', reason: rule.reason ?? 'This setting is protected.' };
  }
  if (rule.values && !rule.values.includes(edit.value)) {
    return {
      ...base,
      decision: 'denied',
      code: 'value-not-permitted',
      reason: `Value ${JSON.stringify(edit.value)} is not one of the permitted values ${JSON.stringify(rule.values)}.`,
    };
  }
  return { ...base, decision: 'allowed', code: 'allowed', reason: rule.reason ?? 'This setting may be edited by the team.' };
}

export function guardEdits(guard, edits) {
  validateGuard(guard);
  validateEdits(edits);
  return {
    team: typeof guard.team === 'string' ? guard.team : null,
    readOnly: true,
    results: edits.map((e) => evaluateEdit(guard, e)),
  };
}
