// Prior-versus-proposed exhibit documents (JSON) and their static HTML rendering.
// An exhibit never records an approval by a person: `approvals.recorded` is always false.
import { assignments, checkPrecedents, digestBook, diffRules, evaluate } from './core.mjs';

export const EXHIBIT_FORMAT = 'catalog-exhibit/1';

const ruleView = (r) => ({ id: r.id, source: r.source, when: r.when, then: r.then, overrides: r.overrides });
const side = (label, book) => ({ label, sha256: digestBook(book), rules: book.rules.map(ruleView) });

/**
 * Build the exhibit for one amendment definition { slug, title, prior, broad:{label,book}, scoped:{label,book}, scenario }.
 * Protected cases are the prior book's precedents plus the scenario's protect case.
 */
export function buildExhibit(def, { notice }) {
  const books = { prior: def.prior, broad: def.broad.book, proposed: def.scoped.book };
  const table = Object.fromEntries(Object.entries(books).map(([k, b]) => [k, assignments(b)]));
  const protectedCases = [...(def.prior.precedents ?? [])];
  if (!protectedCases.some((c) => JSON.stringify(c.facts) === JSON.stringify(def.scenario.protect.facts))) {
    protectedCases.push({ id: def.scenario.protect.id, facts: def.scenario.protect.facts, expected: def.scenario.protect.expected });
  }
  const variantReport = (key) => {
    const checks = checkPrecedents(protectedCases, books[key]);
    const repair = checkPrecedents([{ ...def.scenario.repair }], books[key])[0];
    const changes = table[key].map((x, i) => ({ n: x.n, facts: x.facts, prior: { outcome: table.prior[i].outcome, deciding: table.prior[i].deciding }, now: { outcome: x.outcome, deciding: x.deciding } })).filter((c) => c.prior.outcome !== c.now.outcome);
    return { repairMet: repair.upheld, repairOutcome: repair.outcome, repairDeciding: repair.deciding, protectedCases: checks, reversedProtected: checks.filter((c) => !c.upheld).map((c) => c.id), outcomeChanges: changes.length, changes };
  };
  const report = { prior: variantReport('prior'), proposed: variantReport('proposed'), broad: variantReport('broad') };
  // Registered sample bookings, decided under each version (not promises; nothing is protected by them).
  const decision = (book, facts) => { const r = evaluate(book, facts); return { outcome: r.outcome ?? null, deciding: r.deciding.map((d) => d.id) }; };
  const bookings = def.bookings?.map((b) => ({ id: b.id, route: b.route, facts: b.facts, prior: decision(books.prior, b.facts), proposed: decision(books.proposed, b.facts), broad: decision(books.broad, b.facts) }));
  return {
    format: EXHIBIT_FORMAT,
    slug: def.slug,
    title: def.title,
    notice,
    approvals: { recorded: false, approvedBy: null, note: 'No person has approved this amendment. Both candidates are proposals for the policy owner to decide.' },
    scenario: { repair: def.scenario.repair, protect: def.scenario.protect },
    ...(bookings ? { bookings } : {}),
    prior: { ...side('Prior (unamended)', def.prior), ...report.prior },
    proposed: { ...side(def.scoped.label, def.scoped.book), ...report.proposed, ruleDiff: diffRules(def.prior, def.scoped.book) },
    broad: { ...side(def.broad.label, def.broad.book), ...report.broad, ruleDiff: diffRules(def.prior, def.broad.book) },
    summary: {
      assignments: table.prior.length,
      proposedOutcomeChanges: report.proposed.outcomeChanges,
      broadOutcomeChanges: report.broad.outcomeChanges,
      proposedRepairsDisputedCase: report.proposed.repairMet,
      broadRepairsDisputedCase: report.broad.repairMet,
      proposedReversedProtected: report.proposed.reversedProtected,
      broadReversedProtected: report.broad.reversedProtected,
    },
  };
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const factsText = (f) => Object.entries(f).map(([k, v]) => `${k}=${v}`).join(', ');
const code = (s) => `<code>${esc(s)}</code>`;

function rulesTable(side) {
  const rows = side.rules.map((r) => `<tr><td>${esc(r.id)}</td><td>${esc(r.source)}</td><td>${code(JSON.stringify(r.then))}</td><td>${esc(r.overrides.join(', '))}</td></tr>`).join('');
  return `<table><thead><tr><th>ID</th><th>Source text</th><th>Effect</th><th>Overrides</th></tr></thead><tbody>${rows}</tbody></table>`;
}

/** Self-contained HTML (no script, no external resources) for an exhibit document. */
export function renderExhibitHtml(ex) {
  const sc = ex.scenario;
  const variants = [['Prior', ex.prior], ['Proposed', ex.proposed], ['Broad alternative', ex.broad]];
  const scenarioRows = variants.map(([name, v]) => {
    const prot = v.protectedCases.map((c) => `${esc(c.id)}: ${esc(c.outcome)} (${c.upheld ? 'kept' : 'REVERSED'})`).join('<br>');
    return `<tr><td>${esc(name)}</td><td>${esc(v.label)}</td><td>${esc(v.repairOutcome)} ${v.repairMet ? '(as wanted)' : '(not as wanted)'} by ${esc(v.repairDeciding.join(', '))}</td><td>${prot}</td><td>${v.outcomeChanges}</td></tr>`;
  }).join('');
  const changed = (v) => v.changes.map((c) => `<tr><td>${esc(factsText(c.facts))}</td><td>${esc(c.prior.outcome)} (${esc(c.prior.deciding.join(', '))})</td><td>${esc(c.now.outcome)} (${esc(c.now.deciding.join(', '))})</td></tr>`).join('');
  const changeTable = (v) => `<table><thead><tr><th>Facts</th><th>Prior</th><th>Now</th></tr></thead><tbody>${changed(v) || '<tr><td colspan="3">No assignment changes.</td></tr>'}</tbody></table>`;
  const dec = (d) => `${esc(d.outcome)} (${esc(d.deciding.join(', '))})`;
  const bookingTable = ex.bookings ? `<h2>Sample bookings</h2><table><thead><tr><th>Booking</th><th>Facts</th><th>Prior</th><th>Proposed</th><th>Broad</th></tr></thead><tbody>${ex.bookings.map((b) => `<tr><td>${esc(b.id)} ${esc(b.route)}</td><td>${esc(factsText(b.facts))}</td><td>${dec(b.prior)}</td><td>${dec(b.proposed)}</td><td>${dec(b.broad)}</td></tr>`).join('')}</tbody></table>` : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(ex.title)}</title>
<style>body{font:15px/1.45 system-ui,sans-serif;max-width:60rem;margin:2rem auto;padding:0 1rem}table{border-collapse:collapse;width:100%;margin:.5rem 0 1.5rem}td,th{border:1px solid #bbb;padding:.3rem .5rem;text-align:left;vertical-align:top}.note{background:#fff7d6;border:1px solid #d9c36a;padding:.6rem}</style></head>
<body>
<h1>${esc(ex.title)}</h1>
<p class="note">${esc(ex.notice)} ${esc(ex.approvals.note)}</p>
<h2>Scenario</h2>
<p>Disputed case (${esc(sc.repair.id)}): ${esc(factsText(sc.repair.facts))}; wanted outcome ${esc(sc.repair.expected)}.<br>Protected case (${esc(sc.protect.id)}): ${esc(factsText(sc.protect.facts))}; must stay ${esc(sc.protect.expected)}.</p>
${bookingTable}
<h2>Result by version</h2>
<table><thead><tr><th>Version</th><th>Description</th><th>Disputed case</th><th>Protected cases</th><th>Assignments changed from prior</th></tr></thead><tbody>${scenarioRows}</tbody></table>
<h2>Prior rules</h2><p>SHA-256 ${code(ex.prior.sha256)}</p>${rulesTable(ex.prior)}
<h2>Proposed rules</h2><p>SHA-256 ${code(ex.proposed.sha256)}. Added: ${esc(ex.proposed.ruleDiff.added.join(', ') || 'none')}. Changed: ${esc(ex.proposed.ruleDiff.changed.join(', ') || 'none')}.</p>${rulesTable(ex.proposed)}
<h2>Assignments the proposal changes</h2>${changeTable(ex.proposed)}
<h2>Broad alternative</h2><p>SHA-256 ${code(ex.broad.sha256)}. It reverses protected cases: ${esc(ex.summary.broadReversedProtected.join(', ') || 'none')}.</p>${changeTable(ex.broad)}
</body></html>
`;
}
