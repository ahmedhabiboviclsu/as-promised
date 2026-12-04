// Reading saved files back in. Every check is the engine's (finite/handoff.mjs): this module only
// routes each file to the right check and reports what the engine said.
import { friendly } from './table-core.mjs';

export const slug = (s) => String(s || 'table').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'table';
export const fileName = (table, suffix) => `${slug(table.name)}.${suffix}.json`;
export const asJson = (v) => `${JSON.stringify(v, null, 2)}\n`;

const ORDER = { policy: 0, table: 0, case: 1, verdict: 2, amendment: 2 };

function parse(name, text) {
  try {
    return { value: JSON.parse(String(text).charCodeAt(0) === 0xfeff ? String(text).slice(1) : text) };
  } catch (e) {
    return { error: `${name} is not valid JSON (${e.message}).` };
  }
}

const fromChecks = (checks) => checks.map((c) => ({ ok: c.ok, text: c.detail ? `${c.name}: ${c.detail}` : c.name }));

/**
 * @param {object} eng the engine API
 * @param {{name: string, text: string}[]} files
 * @param {object} current the table the owner is working on now
 * @returns results in display order; policy files come first and become the policy the others are checked against
 */
export function inspectFiles(eng, files, current) {
  const parsed = files.map((f) => ({ name: f.name, ...parse(f.name, f.text) }));
  const kindOf = (p) => (p.error ? 'unreadable' : { 'finite-policy/1': 'policy', 'finite-case/1': 'case', 'finite-verdict/1': 'verdict', 'finite-amendment/1': 'amendment', 'finite-table/1': 'table' }[p.value?.format] ?? 'unknown');
  const items = parsed.map((p) => ({ ...p, kind: kindOf(p) })).sort((a, b) => (ORDER[a.kind] ?? 3) - (ORDER[b.kind] ?? 3));
  const results = [];
  let staged = null;
  for (const it of items) {
    const base = { name: it.name, kind: it.kind };
    try {
      if (it.kind === 'unreadable') results.push({ ...base, ok: false, headline: it.error, details: [] });
      else if (it.kind === 'unknown') results.push({ ...base, ok: false, headline: `${it.name} is not a policy, case, verdict or amendment file from this tool.`, details: [] });
      else if (it.kind === 'policy') {
        const table = eng.openPolicyFile(it.value);
        staged ??= table;
        results.push({ ...base, ok: true, headline: `Policy "${table.name}" matches its recorded fingerprint.`, details: [{ ok: true, text: `Link: ${eng.policyLink(table)}` }], table });
      } else if (it.kind === 'table') {
        const errors = eng.validateTable(it.value).filter((d) => d.severity === 'error');
        if (errors.length) results.push({ ...base, ok: false, headline: `This table has errors. First: ${errors[0].message}`, details: [] });
        else {
          staged ??= it.value;
          results.push({ ...base, ok: true, headline: `Table "${it.value.name}" is valid. It carries no fingerprint, so nothing proves it is unchanged since it was saved.`, details: [], table: it.value });
        }
      } else if (it.kind === 'case') {
        const r = eng.openCaseFile(it.value, { policy: staged ?? current });
        if (r.ok) {
          const known = Object.keys(r.answers).length;
          results.push({ ...base, ok: true, headline: `Unfinished case for policy "${it.value.policy?.name}" restored with ${known} answer${known === 1 ? '' : 's'}.`, details: r.problems.map((p) => ({ ok: false, text: p.message })), table: r.table, answers: r.answers, interview: r.interview, note: it.value.note, createdBy: it.value.createdBy });
        } else {
          const policyHint = r.problems.some((p) => p.code === 'stale-policy' || p.code === 'policy-missing') ? [{ ok: false, text: `Open the policy file ${it.value.policy?.link ?? ''} together with this case to continue it.` }] : [];
          results.push({ ...base, ok: false, headline: 'This case cannot be continued.', details: [...r.problems.map((p) => ({ ok: false, text: p.message })), ...policyHint] });
        }
      } else if (it.kind === 'verdict') {
        const r = eng.verifyVerdict(it.value, staged ?? current);
        results.push({ ...base, ok: r.ok, headline: r.ok ? `Recorded verdict "${it.value.outcome}" is confirmed by recalculation.` : 'This verdict does not hold up.', details: fromChecks(r.checks) });
      } else if (it.kind === 'amendment') {
        const r = eng.replayAmendment(it.value, staged ?? current);
        results.push({ ...base, ok: r.ok, headline: r.ok ? 'The recorded change replays correctly on its base policy.' : 'The recorded change does not replay correctly. Open the base policy (the one before the change) with it.', details: fromChecks(r.checks) });
      }
    } catch (e) {
      results.push({ ...base, ok: false, headline: friendly(e), details: [] });
    }
  }
  return results;
}
