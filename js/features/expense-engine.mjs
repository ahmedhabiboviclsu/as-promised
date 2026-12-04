// Loads the pure expense library (expenses/src/index.mjs) from the same origin and prices drafts with it.
// The server must serve it at `/core/expenses/` (see expenses/README.md, "Browser mount").
// `coreBase` can be overridden through render(main, { coreBase }).
import { appPath } from '../lib/app-path.mjs';
export const DEFAULT_CORE_BASE = appPath('/core/expenses/');

let cached = null;
let cachedBase = null;

export async function loadCore(coreBase = DEFAULT_CORE_BASE) {
  if (cached && cachedBase === coreBase) return cached;
  const base = new URL(coreBase, import.meta.url).href;
  cached = await import(`${base}src/index.mjs`);
  cachedBase = coreBase;
  return cached;
}

// A pricer splits the work of one screen by what it depends on, so an edit only pays for what it changed.
//
//   schedules(base, proposed)  depends on the two schedules only: their combined key, the schedule-level facts
//                              (versions, fingerprints, term changes) and, once asked, the 180-receipt portfolio.
//   receipt(sched, receipt)    depends on the schedules and one receipt: the public four-line comparison and the
//                              native eight-clause diagnostics for that receipt.
//
// A receipt edit reuses the last `sched` when the validated schedules are unchanged, so it never re-reads the
// portfolio. `stats` counts each kind of computation (tests and the benchmark read it). Every call re-validates its
// inputs, so a mutated object is priced from its current content; only the work derived from them is reused.
export function createPricer(core) {
  const stats = { schedules: 0, scheduleReuse: 0, receipts: 0, portfolios: 0 };
  let last = null; // the most recent schedule pair, with its derived facts

  const keyOf = (base, proposed) => JSON.stringify([base, proposed]);

  function schedules(baseInput, proposedInput) {
    const base = core.validateSchedule(baseInput);
    const proposed = core.validateSchedule(proposedInput);
    const key = keyOf(base, proposed);
    if (last && last.key === key) { stats.scheduleReuse++; return last; }
    const head = core.compareSchedules(base, proposed); // throws SAME_VERSION_CHANGED; two SHA-256 fingerprints
    stats.schedules++;
    last = { key, base, proposed, head, portfolio: null };
    return last;
  }

  // The 180 receipts under both schedules, public and native. Computed at most once per schedule pair.
  function portfolio(sched) {
    if (!sched.portfolio) {
      stats.portfolios++;
      sched.portfolio = {
        public: core.compareReimbursementPortfolio(sched.base, sched.proposed),
        native: core.comparePortfolio(sched.base, sched.proposed),
      };
    }
    return sched.portfolio;
  }

  function receipt(sched, receiptInput) {
    const r = core.validateReceipt(receiptInput);
    stats.receipts++;
    // The two quotes are computed once and shared by the comparison and the native ledgers.
    const base = core.quote(r, sched.base);
    const proposed = core.quote(r, sched.proposed);
    return {
      receipt: r,
      public: core.compareReimbursements(sched.base, sched.proposed, r),
      native: { compare: core.compareQuotes(r, base, proposed), base, proposed },
    };
  }

  return { schedules, portfolio, receipt, stats: () => ({ ...stats }) };
}
