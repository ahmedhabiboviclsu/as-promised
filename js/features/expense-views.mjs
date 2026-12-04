// Views of the expense desk.
//
// Public = the four-line, source-cited ledger of expenses/src/public-ledger.mjs. It is what the page is about.
// Native = the extended eight-clause diagnostic ledger of expenses/src/quote.mjs. Its W1-W8 ids mean different things
// from the public W1-W8 ids, so it has its own section and says so. Never mix the two in one table.
//
// Two kinds of view, by how often they change:
//   create...View(core)   built once, with a fixed shape (a ledger always has 4 or 8 rows). `update(model)` writes only the
//                         text and classes that differ, so a receipt edit touches a few cells and no node is replaced.
//   ...Children(...)      built off-document on a schedule change, and morphed into place (lib/morph.mjs).
import { h } from '../lib/dom.mjs';

const cents = (core, n) => `${n} cents (${core.formatCents(n)})`;
const signed = (n) => `${n > 0 ? '+' : ''}${n}`;
const joinOrNone = (ids) => (ids.length ? ids.join(', ') : 'none');
const setData = (textNode, s) => { if (textNode.data !== s) textNode.data = s; };
const setText = (el, s) => {
  const t = el.firstChild;
  if (t && t.nodeType === 3 && !t.nextSibling) setData(t, s); // rewrite the text in place: no node is replaced
  else if (el.textContent !== s) el.textContent = s;
};

const KIND_TEXT = {
  eligibility: 'Eligibility changes', amount: 'Amount changes only', explanation: 'Explanation changes only, same amount', none: 'No change',
};

// ---- fixed-shape ledger table ------------------------------------------------------------------------------------------

// A table of `rows` rows. Column 0 is the row header. `flagCol` is the column that gets the "Changed" flag.
// update({ caption, rows: [{ id, changed, cells: [string, ...] }] }) rewrites only what differs.
function createLedgerTable({ testid, ledger, className, heads, numeric, flagCol, sourceCol = -1, rows }) {
  const captionText = document.createTextNode('');
  const body = [];
  const tbody = h('tbody', {});
  for (let r = 0; r < rows; r++) {
    const texts = heads.map(() => document.createTextNode(''));
    const flag = h('strong', { class: 'ex-flag', hidden: true }, ' Changed');
    const cells = heads.map((_, c) => {
      const attrs = { class: [numeric[c] ? 'num' : null, c === sourceCol ? 'ex-source' : null].filter(Boolean).join(' ') || null };
      return c === 0 ? h('th', { scope: 'row' }, texts[c]) : h('td', attrs, texts[c], c === flagCol ? flag : null);
    });
    const tr = h('tr', {}, cells);
    body.push({ tr, texts, flag });
    tbody.append(tr);
  }
  const node = h('div', { class: 'tablewrap' }, h('table', { class: className, 'data-testid': testid, 'data-ledger': ledger },
    h('caption', {}, captionText),
    h('thead', {}, h('tr', {}, heads.map((t) => h('th', { scope: 'col' }, t)))),
    tbody));
  return {
    node,
    update({ caption, rows: data }) {
      setData(captionText, caption);
      data.forEach((row, i) => {
        const b = body[i];
        if (b.tr.dataset.clause !== row.id) b.tr.dataset.clause = row.id;
        b.tr.classList.toggle('ex-changed', row.changed);
        if (b.flag.hidden === row.changed) b.flag.hidden = !row.changed;
        row.cells.forEach((s, c) => setData(b.texts[c], s));
      });
    },
  };
}

// ---- public ledger ---------------------------------------------------------------------------------------------------

const publicTable = (side) => createLedgerTable({
  testid: `public-ledger-${side}`, ledger: 'public', className: 'ex-ledger ex-public', rows: 4,
  heads: ['Clause', 'Line', 'Before (cents)', 'Change (cents)', 'After (cents)', 'Cited policy text'],
  numeric: [false, false, true, true, true, false], flagCol: 5,
});

function publicTableData(core, title, q, changed) {
  const sum = q.lines.reduce((s, l) => s + l.deltaCents, 0);
  return {
    caption: `${title}: payable ${cents(core, q.payableCents)}. ${sum === q.payableCents ? 'The four lines add up to the payable amount.' : 'The four lines do not add up.'}`,
    rows: q.lines.map((l) => ({ id: l.id, changed: changed.has(l.id), cells: [l.id, l.label, String(l.beforeCents), signed(l.deltaCents), String(l.afterCents), l.source] })),
  };
}

// The receipt section: the headline, a short reading and the two public ledgers. Mount `nodes` once.
export function createReceiptView(core) {
  const payable = h('p', { class: 'ex-big', 'data-testid': 'one-payable' });
  const kind = h('span', { 'data-testid': 'one-kind' });
  const eligible = h('li', {});
  const diverges = h('li', {});
  const divergeSpan = h('span', { 'data-testid': 'one-diverges' });
  const changedLi = h('li', { 'data-testid': 'one-changed' });
  const base = publicTable('base');
  const proposed = publicTable('proposed');
  const nodes = [
    h('h2', { id: 'ex-one-h' }, 'This receipt under both versions'),
    payable,
    h('ul', {}, h('li', {}, kind), eligible, diverges, changedLi),
    h('h3', { id: 'ex-public-h' }, 'Cited ledger'),
    h('p', { class: 'help' }, 'Four lines, each citing the policy text that applies. Each line starts from the amount the line before it left.'),
    base.node, proposed.node,
  ];
  return {
    nodes,
    update(m) {
      const { public: pc, native } = m;
      const changed = new Set(pc.changedClauses);
      const diverge = pc.after.lines.find((l, i) => l.afterCents !== pc.before.lines[i].afterCents);
      setText(payable, `${core.formatCents(pc.before.payableCents)} under ${pc.before.version} → ${core.formatCents(pc.after.payableCents)} under ${pc.after.version}`);
      setText(kind, KIND_TEXT[native.compare.kind]);
      const el = `Eligible: ${pc.before.eligibility === 'eligible' ? 'yes' : 'no'} → ${pc.after.eligibility === 'eligible' ? 'yes' : 'no'}`;
      setText(eligible, el);
      if (diverge) {
        const t = `The amounts first differ at ${diverge.id} (${diverge.label}).`;
        if (diverges.firstChild !== divergeSpan) diverges.replaceChildren(divergeSpan);
        setText(divergeSpan, t);
      } else if (diverges.firstChild === divergeSpan || !diverges.firstChild) diverges.textContent = 'The running totals never differ.';
      const ch = `Changed policy text (public lines): ${joinOrNone(pc.changedClauses)}.`;
      setText(changedLi, ch);
      base.update(publicTableData(core, `Base ${pc.before.version}`, pc.before, changed));
      proposed.update(publicTableData(core, `Proposed ${pc.after.version}`, pc.after, changed));
    },
  };
}

// ---- schedules -------------------------------------------------------------------------------------------------------

export function scheduleChildren(head) {
  return [
    h('h2', { id: 'ex-sch-h' }, 'What changed in the schedule'),
    h('p', {}, `${head.base.version} (fingerprint ${head.base.fingerprint.slice(0, 12)}) → ${head.proposed.version} (fingerprint ${head.proposed.fingerprint.slice(0, 12)}).`),
    head.termChanges.length
      ? h('ul', { 'data-testid': 'term-changes' }, head.termChanges.map((t) => h('li', {}, `${t.path}: ${t.from} → ${t.to} (drives native clauses ${t.clauses.join(', ')})`)))
      : h('p', {}, 'The two schedules have the same terms.'),
  ];
}

// ---- portfolio -------------------------------------------------------------------------------------------------------

const PORTFOLIO_HEAD = ['Disruption', 'Type', 'Claimed', 'Vouchers', 'Base', 'Proposed', 'Change'];

// The public portfolio, mounted once (`nodes`). A schedule change rewrites the headline, the four statistics and the cells
// of the changed-receipts list that differ. Rows are added or removed only when their number changes. The list keeps its
// nodes and its open state, and it is out of the page when no amount changes.
export function createPortfolioView(core) {
  const heading = h('h2', { id: 'ex-pf-h' });
  const help = h('p', { class: 'help' });
  const amount = h('dd', { 'data-testid': 'pf-amount' });
  const eligibility = h('dd', { 'data-testid': 'pf-eligibility' });
  const unchanged = h('dd', { 'data-testid': 'pf-unchanged-payout' });
  const netCell = h('dd', { 'data-testid': 'pf-net' });
  const stats = h('dl', { class: 'ex-stats' },
    h('div', {}, h('dt', {}, 'Amount changes'), amount),
    h('div', {}, h('dt', {}, 'Eligibility changes'), eligibility),
    h('div', {}, h('dt', {}, 'Payout unchanged'), unchanged),
    h('div', {}, h('dt', {}, 'Net change'), netCell));
  const summary = h('summary', {});
  const tbody = h('tbody', {});
  const details = h('details', { 'data-testid': 'pf-details' }, summary,
    h('div', { class: 'tablewrap' }, h('table', { class: 'ex-ledger' },
      h('caption', {}, 'Receipts with a changed payable amount'),
      h('thead', {}, h('tr', {}, PORTFOLIO_HEAD.map((t) => h('th', { scope: 'col' }, t)))),
      tbody)));
  const rows = []; // { tr, texts }: one per changed receipt, in list order

  function addRow() {
    const texts = PORTFOLIO_HEAD.map(() => document.createTextNode(''));
    const tr = h('tr', {}, texts.map((t, c) => h('td', c < 2 ? {} : { class: 'num' }, t)));
    rows.push({ tr, texts });
    tbody.append(tr);
    return rows[rows.length - 1];
  }

  return {
    nodes: [heading, help, stats],
    update(p) {
      const net = p.changes.reduce((s, c) => s + c.deltaCents, 0);
      setText(heading, `Portfolio of ${p.total} receipts`);
      setText(help, `${p.scope}: 3 disruptions × 2 expense types × 10 claimed amounts × 3 voucher amounts, each priced under both versions with the four public lines.`);
      setText(amount, String(p.amountOnly));
      setText(eligibility, String(p.eligibilityChanges));
      setText(unchanged, String(p.total - p.changes.length));
      setText(netCell, cents(core, net));
      p.changes.forEach((c, i) => {
        const row = rows[i] ?? addRow();
        const values = [c.expense.disruption, c.expense.expenseType, String(c.expense.claimedCents), String(c.expense.voucherCents),
          String(c.beforeCents), String(c.afterCents), signed(c.deltaCents)];
        row.texts.forEach((t, j) => setData(t, values[j]));
      });
      while (rows.length > p.changes.length) rows.pop().tr.remove();
      setText(summary, `Show the ${p.changes.length} receipts whose amount changes`);
      if (!p.changes.length) details.remove();
      else if (details.parentNode !== stats.parentNode) stats.after(details);
    },
  };
}

// ---- native diagnostics ----------------------------------------------------------------------------------------------

const nativeTable = (side) => createLedgerTable({
  testid: `ledger-${side}`, ledger: 'native', className: 'ex-ledger ex-native-table', rows: 8,
  heads: ['Native clause', 'Rule', 'Change (cents)', 'Running (cents)', 'Explanation', 'Source'],
  numeric: [false, false, true, true, false, false], flagCol: 4, sourceCol: 5,
});

function nativeTableData(core, title, q, changed) {
  return {
    caption: `Native ${title}: payable ${cents(core, q.payableCents)}. ${q.balance.balanced ? 'The ledger balances.' : 'The ledger does not balance.'}`,
    rows: q.ledger.map((l) => ({ id: l.id, changed: changed.has(l.id), cells: [l.id, l.title, signed(l.deltaCents), String(l.runningCents), l.text, l.sourceLabel] })),
  };
}

// The static head of the native section: it names what these tables are and are not.
export function nativeHeadChildren() {
  return [
    h('h2', { id: 'ex-native-h' }, 'Native diagnostics: extended eight-clause ledger'),
    h('p', { class: 'help' }, 'Extra working for people who audit the engine. These W1-W8 clauses split the arithmetic into eight steps and are not the four cited public lines above, even where an id is shared. The payable amounts are the same.'),
  ];
}

// This receipt, read with the native ledger. Mount `nodes` once.
export function createNativeReceiptView(core) {
  const diverges = h('li', {});
  const divergeSpan = h('span', { 'data-testid': 'native-diverges' });
  const changedLi = h('li', {});
  const base = nativeTable('base');
  const proposed = nativeTable('proposed');
  const nodes = [
    h('h3', { id: 'ex-native-one-h' }, 'This receipt, native ledger'),
    h('ul', {}, diverges, changedLi),
    base.node, proposed.node,
  ];
  return {
    nodes,
    update(m) {
      const { compare: r, base: bq, proposed: pq } = m.native;
      const changed = new Set(r.changedClauses);
      if (r.divergesAt) {
        const t = `The amounts first differ at native clause ${r.divergesAt} (${core.CLAUSES[r.divergesAt]}).`;
        if (diverges.firstChild !== divergeSpan) diverges.replaceChildren(divergeSpan);
        setText(divergeSpan, t);
      } else if (diverges.firstChild === divergeSpan || !diverges.firstChild) diverges.textContent = 'The native running totals never differ.';
      const ch = `Changed native clauses: ${joinOrNone(r.changedClauses)}.`;
      setText(changedLi, ch);
      base.update(nativeTableData(core, `Base ${r.base.version}`, bq, changed));
      proposed.update(nativeTableData(core, `Proposed ${r.proposed.version}`, pq, changed));
    },
  };
}

// The 180 receipts, read with the native ledger.
export function nativePortfolioChildren(p) {
  const s = p.summary;
  return [
    h('h3', { id: 'ex-native-pf-h' }, `Native portfolio of ${s.receipts} receipts`),
    h('dl', { class: 'ex-stats' },
      h('div', {}, h('dt', {}, 'Explanation-only changes'), h('dd', { 'data-testid': 'pf-explanation' }, String(s.explanationOnly))),
      h('div', {}, h('dt', {}, 'Unchanged in every native clause'), h('dd', { 'data-testid': 'pf-unchanged' }, String(s.unchanged)))),
    h('p', {}, `Changed native clauses (receipts affected): ${Object.entries(s.clauseCounts).filter(([, n]) => n).map(([id, n]) => `${id} ${n}`).join(', ') || 'none'}.`),
  ];
}
