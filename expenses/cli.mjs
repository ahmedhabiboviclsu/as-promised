// In-process CLI. `run(argv, io)` never spawns a process and never calls process.exit, so tests
// and wrappers call it directly. argv[0] is the command.
//
//   quote <expense.json> [schedule.json]                         public quote, JSON
//   compare-expenses [<before.json> <after.json> [<expense.json>]]   public compare or portfolio, JSON
//   native-quote <receipt.json> [schedule.json] [--json]         native W1-W8 ledger, text or JSON
//   native-compare-expenses [<base.json> <proposed.json> [<receipt.json>]] [--json]   native comparison
//
// Default schedule: WL-2026.1. With no files, compare-expenses compares WL-2026.1 with WL-2026.2
// over the 180-expense portfolio. Public commands always print JSON (`--json` is accepted, no effect). Exit codes: 0 done (a change is a finding, not a failure),
// 1 invalid input or unreadable file, 2 usage.
import { readFileSync } from 'node:fs';
import {
  BASE_SCHEDULE, REVISED_SCHEDULE, quote, compareOne, comparePortfolio, formatCents, isExpenseError, ExpenseError,
  quoteReimbursement, compareReimbursements, compareReimbursementPortfolio,
} from './src/index.mjs';

const MAX_FILE_BYTES = 256 * 1024;

export const USAGE = `Usage:
  quote <expense.json> [schedule.json]
  compare-expenses [<before.json> <after.json> [<expense.json>]]
  native-quote <receipt.json> [schedule.json] [--json]
  native-compare-expenses [<base.json> <proposed.json> [<receipt.json>]] [--json]

Expense/receipt: { "disruption": "delay|cancelled|on_time", "expenseType": "meals|lodging", "claimedCents": 0, "voucherCents": 0 }
Schedule: { "version": "WL-2026.1", "terms": { "meals": { "rateBps": 10000, "capCents": 7500 }, "lodging": { ... } } }
Default schedule is WL-2026.1. compare-expenses with no files compares WL-2026.1 with WL-2026.2 on the 180-expense portfolio.
quote and compare-expenses print public JSON; native-* print the extended diagnostic ledger.
`;

function defaultIo() {
  return {
    stdout: (s) => process.stdout.write(s),
    stderr: (s) => process.stderr.write(s),
    readFile: (p) => readFileSync(p),
  };
}

function loadJson(io, path, label) {
  let buf;
  try { buf = io.readFile(path); } catch (e) {
    throw new ExpenseError('BAD_INPUT', `Cannot read ${label} file "${path}": ${e.code ?? e.message}`);
  }
  if (buf.length > MAX_FILE_BYTES) throw new ExpenseError('INPUT_TOO_LARGE', `${label} file "${path}" is larger than ${MAX_FILE_BYTES} bytes.`);
  try { return JSON.parse(String(buf).replace(/^\uFEFF/, '')); } catch {
    throw new ExpenseError('BAD_INPUT', `${label} file "${path}" is not valid JSON.`);
  }
}

function quoteText(q) {
  const r = q.receipt;
  const out = [
    `Schedule ${q.schedule.version} (fingerprint ${q.schedule.fingerprint.slice(0, 12)})`,
    `Receipt: ${r.disruption}, ${r.expenseType}, claimed ${formatCents(r.claimedCents)}, vouchers ${formatCents(r.voucherCents)}`,
    '',
  ];
  for (const l of q.ledger) {
    const sign = l.deltaCents > 0 ? '+' : '';
    out.push(`${l.id}  ${String(`${sign}${l.deltaCents}`).padStart(8)}  ${String(l.runningCents).padStart(8)}  ${l.text}  [${l.sourceLabel}]`);
  }
  out.push('', `Payable: ${q.payableCents} cents (${formatCents(q.payableCents)}). Ledger ${q.balance.balanced ? 'balances' : 'DOES NOT BALANCE'}.`);
  return `${out.join('\n')}\n`;
}

function changeLine(c) {
  const r = c.receipt;
  return `  ${r.disruption} ${r.expenseType} claimed ${r.claimedCents} vouchers ${r.voucherCents}: ${c.base.payableCents} -> ${c.proposed.payableCents} (${c.deltaCents >= 0 ? '+' : ''}${c.deltaCents}) ${c.kind}, first differs at ${c.divergesAt ?? 'none'}, clauses ${c.changedClauses.join(',') || 'none'}`;
}

function headText(c) {
  const out = [`Compare ${c.base.version} (${c.base.fingerprint.slice(0, 12)}) -> ${c.proposed.version} (${c.proposed.fingerprint.slice(0, 12)})`];
  if (c.identical) out.push('The schedules have identical terms.');
  for (const t of c.termChanges) out.push(`  ${t.path}: ${t.from} -> ${t.to} (clauses ${t.clauses.join(', ')})`);
  return out;
}

function compareText(c) {
  const out = headText(c);
  if (c.kind === 'receipt') {
    const r = c.result;
    out.push('', `Receipt: ${r.receipt.disruption} ${r.receipt.expenseType} claimed ${r.receipt.claimedCents} vouchers ${r.receipt.voucherCents}`);
    out.push(`Eligible: ${r.base.eligible ? 'yes' : 'no'} -> ${r.proposed.eligible ? 'yes' : 'no'}`);
    out.push(`Payable: ${r.base.payableCents} -> ${r.proposed.payableCents} cents (${formatCents(r.base.payableCents)} -> ${formatCents(r.proposed.payableCents)})`);
    out.push(`Change: ${r.kind}${r.divergesAt ? `, first differs at ${r.divergesAt}` : ''}; changed clauses: ${r.changedClauses.join(', ') || 'none'}`);
    for (const x of r.clauseChanges) out.push(`  ${x.id}: ${x.base.deltaCents} -> ${x.proposed.deltaCents}  "${x.base.text}" -> "${x.proposed.text}"`);
  } else {
    const s = c.summary;
    out.push('', `Receipts compared: ${s.receipts}`,
      `Amount changes: ${s.amountChanged} (${s.decreases} lower, ${s.increases} higher, net ${s.totalDeltaCents} cents)`,
      `Eligibility changes: ${s.eligibilityChanged}`,
      `Explanation-only changes: ${s.explanationOnly}`,
      `Unchanged: ${s.unchanged}`,
      `Clauses changed (receipts): ${Object.entries(s.clauseCounts).filter(([, n]) => n).map(([id, n]) => `${id}=${n}`).join(' ') || 'none'}`);
    const amount = c.changes.filter((x) => x.amountChanged);
    if (amount.length) out.push('', 'Amount changes:', ...amount.map(changeLine));
  }
  return `${out.join('\n')}\n`;
}

function publicCommand(io, cmd, files) {
  if (cmd === 'quote') {
    if (files.length < 1 || files.length > 2) throw new ExpenseError('USAGE', 'quote needs an expense file and optionally a schedule file.');
    const expense = loadJson(io, files[0], 'Expense');
    const schedule = files[1] ? loadJson(io, files[1], 'Schedule') : BASE_SCHEDULE;
    return quoteReimbursement(schedule, expense);
  }
  if (files.length !== 0 && files.length !== 2 && files.length !== 3) throw new ExpenseError('USAGE', 'compare-expenses takes no files, or <before> <after> [<expense>].');
  const before = files[0] ? loadJson(io, files[0], 'Before schedule') : BASE_SCHEDULE;
  const after = files[1] ? loadJson(io, files[1], 'After schedule') : REVISED_SCHEDULE;
  return files[2] ? compareReimbursements(before, after, loadJson(io, files[2], 'Expense')) : compareReimbursementPortfolio(before, after);
}

export function run(argv, ioIn = {}) {
  const io = { ...defaultIo(), ...ioIn };
  const args = argv.slice();
  const cmd = args.shift();
  const json = args.includes('--json');
  const rest = args.filter((a) => a !== '--json');
  const flags = rest.filter((a) => a.startsWith('--'));
  const files = rest.filter((a) => !a.startsWith('--'));
  const help = args.includes('--help') || args.includes('-h') || cmd === '--help' || cmd === '-h' || cmd === undefined;
  if (help) { io.stdout(USAGE); return cmd === undefined ? 2 : 0; }
  try {
    if (flags.some((f) => f !== '--help')) throw new ExpenseError('USAGE', `Unknown option ${flags.find((f) => f !== '--help')}.`);
    if (cmd === 'quote' || cmd === 'compare-expenses') {
      const pub = publicCommand(io, cmd, files);
      io.stdout(`${JSON.stringify(pub, null, 2)}\n`);
      return 0;
    }
    if (cmd === 'native-quote') {
      if (files.length < 1 || files.length > 2) throw new ExpenseError('USAGE', 'native-quote needs a receipt file and optionally a schedule file.');
      const receipt = loadJson(io, files[0], 'Receipt');
      const schedule = files[1] ? loadJson(io, files[1], 'Schedule') : BASE_SCHEDULE;
      const q = quote(receipt, schedule);
      io.stdout(json ? `${JSON.stringify(q, null, 2)}\n` : quoteText(q));
      return 0;
    }
    if (cmd === 'native-compare-expenses') {
      if (files.length !== 0 && files.length !== 2 && files.length !== 3) throw new ExpenseError('USAGE', 'native-compare-expenses takes no files, or <base> <proposed> [<receipt>].');
      const base = files[0] ? loadJson(io, files[0], 'Base schedule') : BASE_SCHEDULE;
      const proposed = files[1] ? loadJson(io, files[1], 'Proposed schedule') : REVISED_SCHEDULE;
      const c = files[2] ? compareOne(loadJson(io, files[2], 'Receipt'), base, proposed) : comparePortfolio(base, proposed);
      io.stdout(json ? `${JSON.stringify(c, null, 2)}\n` : compareText(c));
      return 0;
    }
    throw new ExpenseError('USAGE', `Unknown command "${String(cmd).slice(0, 40)}".`);
  } catch (e) {
    if (!isExpenseError(e)) throw e;
    io.stderr(`${e.code}: ${e.message}\n`);
    if (e.code === 'USAGE') io.stderr(USAGE);
    return e.code === 'USAGE' ? 2 : 1;
  }
}
