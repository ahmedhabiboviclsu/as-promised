// Review the optional companion rates CSV of a calculation policy: calculation-policies/<name>.rates.csv.
// Pure: takes strings, returns data. The CSV format and its reader belong to typed/public-author-rates.mjs
// (readRates, buildWorkspace); this file only decides what a pull request may do to it.
//
// The CSV is evidence the owner approved: its `protected` rows are earlier promises ("the rate must stay
// `expected` before and after"), its `expected` rows are the reviewed changes. A pull request may not:
//   - delete the CSV                                  rates-csv-removed
//   - leave it unreadable                             head-rates-csv-malformed
//   - delete or edit a protected row                  rates-protected-removed, rates-protected-edited
//   - alter a rate so a protected row no longer holds rates-protected-rate-altered
//   - delete an expected row, or leave it unmet       rates-expected-removed, rates-expected-unmet
//   - let the typed policy or its review file drift   rates-csv-policy-stale, rates-csv-profile-stale
//     away from the CSV (checked only when the policy has a `rates` table)
// Changing the expected amount of an `expected` row is how a reviewed change is recorded: a warning for the owner.
import { isObj, parseJson, same, canonical } from './util.mjs';

const finding = (level, code, message, extra = {}) => ({ level, code, message, ...extra });
let loaded = null;
/** The delegate. Loaded on first use so that a checkout without it fails one review, not the whole module. */
async function loadRates() {
  if (!loaded) loaded = import('../../typed/public-author-rates.mjs').then((m) => ({ ok: true, m }), (e) => ({ ok: false, error: e }));
  return loaded;
}

const errorsOf = (issues) => issues.filter((i) => i.severity === 'error');
const brief = (issues) => errorsOf(issues).slice(0, 3).map((i) => i.message).join('; ');

/** The amount a case sees on one side: before = current amounts, after = proposed (blank proposed keeps current). */
function rateAt(model, category, date, side) {
  const hits = [];
  for (const r of model.rates) {
    const value = side === 'before' ? r.current : r.proposed ?? r.current;
    if (value === null || r.category !== category) continue;
    if (r.from !== null && date < r.from) continue;
    if (r.through !== null && date > r.through) continue;
    hits.push(value);
  }
  return hits.length === 1 ? hits[0] : null;
}

const tableRows = (policy) => {
  const rows = policy?.tables?.rates?.rows;
  if (!Array.isArray(rows)) return null;
  return rows.map((r) => canonical({ id: r?.id, key: r?.key, from: r?.from ?? null, through: r?.through ?? null, value: r?.value })).sort();
};

/**
 * @param {{csvPath:string, baseText:string|null, headText:string|null, policy:{path:string, text:string|null, typed:boolean}, reviewText:string|null}} o
 * @returns {Promise<{findings:object[], summary:object}>}
 */
export async function reviewRatesCsv({ csvPath, baseText, headText, policy, reviewText }) {
  const findings = [];
  const add = (level, code, message, extra = {}) => findings.push(finding(level, code, message, { path: csvPath, ...extra }));
  const summary = { path: csvPath, change: baseText === null ? 'added' : headText === null ? 'removed' : 'modified', cases: [] };

  if (headText === null) {
    if (baseText !== null) add('error', 'rates-csv-removed', 'the rates CSV was deleted. It is evidence the owner approved (its protected rows are promises); only the owner removes it', { side: 'head' });
    return { findings, summary };
  }
  const rates = await loadRates();
  if (!rates.ok) {
    add('error', 'rates-reader-unavailable', `typed/public-author-rates.mjs could not be loaded (${rates.error.message}), so the rates CSV was not reviewed`, { side: 'head' });
    return { findings, summary, notRun: true };
  }
  const { readRates, buildWorkspace } = rates.m;

  const head = readRates(headText);
  if (head.model === null || errorsOf(head.issues).length) {
    add('error', 'head-rates-csv-malformed', `the head rates CSV is not usable: ${brief(head.issues) || 'no readable model'}`, { side: 'head' });
    summary.malformed = true;
    return { findings, summary };
  }
  const base = baseText === null ? null : readRates(baseText);
  const baseUsable = base !== null && base.model !== null && errorsOf(base.issues).length === 0;
  if (base !== null && !baseUsable) add('warning', 'base-rates-csv-malformed', `the base rates CSV was not usable (${brief(base.issues) || 'no readable model'}), so it protects nothing`, { side: 'base' });

  const hm = head.model;
  const hcases = new Map(hm.cases.map((c) => [c.name, c]));
  const holds = (c, sides) => sides.every((s) => rateAt(hm, c.category, c.date, s) === c.expected);
  if (baseUsable) {
    for (const bc of base.model.cases) {
      const hc = hcases.get(bc.name);
      const row = { id: bc.name, kind: bc.kind, category: bc.category, date: bc.date, expected: bc.expected, state: 'kept', holds: true };
      const label = bc.kind === 'protected' ? 'protected' : 'expected';
      if (!hc) {
        const moved = hm.cases.find((c) => c.kind === bc.kind && c.category === bc.category && c.date === bc.date && c.expected === bc.expected);
        if (moved) { row.state = 'renamed'; row.renamedTo = moved.name; add('info', 'rates-case-renamed', `${label} case ${bc.name} appears in the head CSV as ${moved.name} with the same category, date and amount`, { side: 'head' }); } else {
          row.state = 'removed'; row.holds = false;
          add('error', `rates-${label}-removed`, `the head CSV removed ${label} case ${bc.name}; only the owner removes an approved case`, { promiseId: bc.name, side: 'head' });
        }
      } else if (hc.category !== bc.category || hc.date !== bc.date || (bc.kind === 'protected' && (hc.kind !== 'protected' || hc.expected !== bc.expected))) {
        row.state = 'edited'; row.holds = false;
        add('error', `rates-${label}-edited`, `the head CSV edited ${label} case ${bc.name} (${[hc.category !== bc.category && 'category', hc.date !== bc.date && 'date', hc.expected !== bc.expected && 'amount', hc.kind !== bc.kind && 'type'].filter(Boolean).join(', ')}); the base case is still enforced`, { promiseId: bc.name, side: 'head' });
      } else if (bc.kind === 'expected' && hc.expected !== bc.expected) {
        row.state = 'edited';
        add('warning', 'rates-expected-changed', `the head CSV changed the expected amount of case ${bc.name} (${bc.expected} to ${hc.expected} minor units). That is how a reviewed change is recorded, but no owner approval is recorded here; the owner should confirm`, { promiseId: bc.name, side: 'head' });
      }
      // Does the head CSV still give the base promise's amount? A protected case must hold before and after.
      if (row.state === 'kept' || row.state === 'renamed') {
        const target = hcases.get(row.renamedTo ?? bc.name);
        if (target.kind === 'protected' && !holds(target, ['before', 'after'])) {
          row.holds = false;
          add('error', 'rates-protected-rate-altered', `protected case ${bc.name} (${bc.category} on ${bc.date}) must stay ${bc.expected} minor units before and after, but the head rates give ${rateAt(hm, bc.category, bc.date, 'before') ?? 'no rate'} (current) and ${rateAt(hm, bc.category, bc.date, 'after') ?? 'no rate'} (proposed)`, { promiseId: bc.name, side: 'head' });
        }
      }
      summary.cases.push(row);
    }
  }
  // Every case the head states must hold: a new protected case before and after, an expected case after.
  const known = new Set(summary.cases.map((r) => r.renamedTo ?? r.id));
  for (const c of hm.cases) {
    if (c.kind === 'expected' && !holds(c, ['after'])) {
      add('error', 'rates-expected-unmet', `expected case ${c.name} (${c.category} on ${c.date}) expects ${c.expected} minor units but the head proposed rates give ${rateAt(hm, c.category, c.date, 'after') ?? 'no rate'}`, { promiseId: c.name, side: 'head' });
    } else if (c.kind === 'protected' && !known.has(c.name) && !holds(c, ['before', 'after'])) {
      add('error', 'rates-protected-rate-altered', `protected case ${c.name} (${c.category} on ${c.date}) must stay ${c.expected} minor units before and after`, { promiseId: c.name, side: 'head' });
    }
  }

  // Compatibility with the typed policy and its review file. Optional: only for a policy that has a `rates` table.
  let built = null;
  try { built = buildWorkspace(hm); } catch (e) {
    add('error', 'head-rates-csv-malformed', `the head rates CSV cannot be turned into a policy: ${e.message}`, { side: 'head' });
    return { findings, summary };
  }
  if (policy.text !== null && policy.typed) {
    const parsed = parseJson(policy.text);
    const rows = parsed.ok && isObj(parsed.value) ? tableRows(parsed.value) : null;
    if (rows === null) add('info', 'rates-csv-compat-skipped', `${policy.path} has no rates table, so it was not compared with the CSV`, { path: policy.path, side: 'head' });
    else if (!same(rows, tableRows(built.before)) && !same(rows, tableRows(built.after))) {
      add('error', 'rates-csv-policy-stale', `the rates table of ${policy.path} matches neither the current nor the proposed amounts of ${csvPath}. Rebuild the policy from the CSV (typed-author) or update the CSV`, { path: policy.path, side: 'head' });
    }
  }
  if (reviewText !== null) {
    const p = parseJson(reviewText);
    if (p.ok && isObj(p.value) && Array.isArray(p.value.cases)) {
      const byId = new Map(built.profile.cases.map((c) => [c.id, c]));
      for (const c of p.value.cases) {
        const csv = isObj(c) && typeof c.id === 'string' ? byId.get(c.id) : undefined;
        if (!csv) continue;
        if (!same(c.facts, csv.facts) || (c.expected !== undefined && !same(c.expected, csv.expected))) {
          add('error', 'rates-csv-profile-stale', `review case ${c.id} no longer agrees with the CSV case of the same name (facts or expected amount differ)`, { path: policy.path.replace(/\.json$/, '.review.json'), promiseId: c.id, side: 'head' });
        }
      }
    }
  }
  return { findings, summary };
}
