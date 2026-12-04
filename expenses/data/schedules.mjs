// Public data: the two bundled schedules and a sample receipt. Plain JSON-shaped values,
// frozen, importable in Node and in the browser. examples/*.json mirror these (a test checks).
const deep = (v) => {
  if (v && typeof v === 'object') for (const x of Object.values(v)) deep(x);
  return Object.freeze(v);
};

export const BASE_SCHEDULE = deep({
  version: 'WL-2026.1',
  terms: {
    meals: { rateBps: 10000, capCents: 7500 },
    lodging: { rateBps: 8000, capCents: 18000 },
  },
});

export const REVISED_SCHEDULE = deep({
  version: 'WL-2026.2',
  terms: {
    meals: { rateBps: 10000, capCents: 5000 },
    lodging: { rateBps: 8000, capCents: 18000 },
  },
});

export const SAMPLE_RECEIPT = deep({
  disruption: 'delay',
  expenseType: 'meals',
  claimedCents: 10000,
  voucherCents: 0,
});

export const BUNDLED_SCHEDULES = deep([BASE_SCHEDULE, REVISED_SCHEDULE]);

export function bundledSchedule(version) {
  return BUNDLED_SCHEDULES.find((s) => s.version === version) ?? null;
}
