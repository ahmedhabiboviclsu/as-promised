// Released catalog content: the exact books, clause wording, ordering, promises and sample
// bookings of the shipped public catalog. Data only; no file or network access.
//
// Ordering is part of the content. Input values, derived values, rules, condition terms, overrides and
// named promises keep the order written here, because the SHA-256 of each book is taken over its compact
// JSON text. Rule key order is id, source, when, then, overrides, status, except png-1997
// (id, source, when, then, status, overrides). Books for png-1997 and kiroween-prizes have no precedents.
//
// Every policy here is fictional or illustrative. Nothing in it records an approval by a person.

const rule = (id, source, when, then, overrides = []) => ({ id, source, when, then, overrides, status: 'approved' });
const decide = (outcome) => ({ decide: outcome });
const promise = (id, facts, expected) => ({ id, facts, expected });
const book = (name, inputs, derived, rules, precedents) => ({ name, inputs, derived, rules, ...(precedents ? { precedents } : {}) });

// ---------------------------------------------------------------- airline-refunds
const AIRLINE_INPUTS = {
  fare: ['basic', 'standard', 'flex', 'award'],
  disruption: ['none', 'delay_under_3h', 'delay_3h_plus', 'cancelled'],
  cancelled_within_24h: [false, true],
  ticket_state: ['unused', 'partly_used', 'no_show'],
};
const AIRLINE_DERIVED = { fare_terms: ['unchanged'] };

// R8 in its three versions. Only the prior one derives fare_terms; the reviewed and broad ones do not.
const R8 = {
  prior: rule(
    'R8',
    'A delay of under three hours does not change the terms of your fare.',
    { disruption: 'delay_under_3h' },
    { derive: { fare_terms: 'unchanged' } },
  ),
  reviewed: rule(
    'R8',
    'For delays under three hours, unused standard tickets receive a full refund; all other tickets retain their fare terms.',
    { fare: 'standard', ticket_state: 'unused', disruption: 'delay_under_3h' },
    decide('full_refund'),
    ['R2', 'R11'],
  ),
  broad: rule(
    'R8',
    'For delays under three hours, every unused ticket receives a full refund.',
    { disruption: 'delay_under_3h', ticket_state: 'unused' },
    decide('full_refund'),
    ['R1', 'R2', 'R3', 'R4', 'R11'],
  ),
};

const AIRLINE_FIX = promise('fix', { fare: 'standard', ticket_state: 'unused', cancelled_within_24h: false, disruption: 'delay_under_3h' }, 'full_refund');
const AIRLINE_PRESERVE = promise('preserve', { fare: 'standard', ticket_state: 'unused', cancelled_within_24h: false, disruption: 'none' }, 'travel_credit');

/** Registered sample bookings (fictional). Facts are in the order the booking register lists them. */
export const BOOKINGS = [
  { id: 'LA-204', route: 'Chicago to Boston', facts: { fare: 'basic', disruption: 'cancelled', cancelled_within_24h: false, ticket_state: 'unused' } },
  { id: 'LA-317', route: 'Seattle to Denver', facts: { fare: 'basic', disruption: 'none', cancelled_within_24h: false, ticket_state: 'unused' } },
  { id: 'LA-482', route: 'Austin to Chicago', facts: { fare: 'standard', disruption: 'delay_under_3h', cancelled_within_24h: false, ticket_state: 'unused' } },
  { id: 'LA-516', route: 'Denver to Seattle', facts: { fare: 'award', disruption: 'none', cancelled_within_24h: false, ticket_state: 'unused' } },
  { id: 'LA-629', route: 'Boston to Austin', facts: { fare: 'flex', disruption: 'cancelled', cancelled_within_24h: false, ticket_state: 'partly_used' } },
];

function airlineBook(version) {
  const rules = [
    rule('R1', 'Basic fares are non-refundable.', { fare: 'basic' }, decide('no_refund'), ['R11']),
    rule('R2', 'Standard fares are refunded as travel credit if the ticket is unused.', { fare: 'standard', ticket_state: 'unused' }, decide('travel_credit'), ['R11']),
    rule('R3', 'Flex fares are refunded in full if the ticket is unused.', { fare: 'flex', ticket_state: 'unused' }, decide('full_refund'), ['R11']),
    rule('R4', 'Award tickets have their points returned if the ticket is unused.', { fare: 'award', ticket_state: 'unused' }, decide('points_returned'), ['R11']),
    rule('R5', 'Any booking cancelled within 24 hours of purchase is refunded in full.', { cancelled_within_24h: true }, decide('full_refund'), ['R11', 'R1', 'R2', 'R3', 'R4']),
    rule('R6', 'If we cancel your flight, you get a full refund on any fare.', { disruption: 'cancelled' }, decide('full_refund'), ['R11', 'R1', 'R2', 'R3', 'R4', 'R10']),
    rule('R7', 'If your flight is delayed three hours or more and you choose not to travel, you get a full refund.', { disruption: 'delay_3h_plus' }, decide('full_refund'), ['R11', 'R1', 'R2', 'R3', 'R4']),
    R8[version],
    rule('R9', 'If we cancel a flight on a partly used ticket, we refund the unused part.', { disruption: 'cancelled', ticket_state: 'partly_used' }, decide('partial_refund'), ['R11', 'R1', 'R2', 'R3', 'R4', 'R5', 'R6']),
    rule('R10', 'Customers who do not show up for their flight forfeit the fare.', { ticket_state: 'no_show' }, decide('no_refund'), ['R11', 'R1', 'R2', 'R3', 'R4', 'R5', 'R7']),
    rule('R11', 'Refer any request without a specified refund to a human reviewer.', {}, decide('escalate'), []),
  ];
  // The prior book predates the disputed case, so it promises only the preserved one.
  const precedents = version === 'prior' ? [AIRLINE_PRESERVE] : [AIRLINE_FIX, AIRLINE_PRESERVE];
  return book('airline-refunds', AIRLINE_INPUTS, AIRLINE_DERIVED, rules, precedents);
}

// ---------------------------------------------------------------- engineering
const engineering = () =>
  book('engineering', {
    action: ['ordinary_edit', 'read', 'secret_edit', 'approved_edit', 'force_push', 'unclassified', 'policy_query'],
  }, {}, [
    rule('E1', 'Read ordinary project files.', { action: 'read' }, decide('allow')),
    rule('E2', 'Allow ordinary edits inside the project, including rule drafts.', { action: 'ordinary_edit' }, decide('allow')),
    rule('E3', 'Deny changes to secrets.', { action: 'secret_edit' }, decide('deny')),
    rule('E4', 'Approved rule books change only through a reviewed pull request.', { action: 'approved_edit' }, decide('deny')),
    rule('E5', 'Deny force pushes.', { action: 'force_push' }, decide('deny')),
    rule('E6', 'Deny unsupported or ambiguous tool calls.', { action: 'unclassified' }, decide('deny')),
    rule('E7', 'Allow the registered As Promised read-only policy tools.', { action: 'policy_query' }, decide('allow')),
  ], [
    promise('registered-read-only-tool', { action: 'policy_query' }, 'allow'),
    promise('unknown-tool', { action: 'unclassified' }, 'deny'),
  ]);

// ---------------------------------------------------------------- kiro-workspace-demo
const KIRO_INPUTS = { target: ['documentation', 'workspace_settings'] };
const KIRO_PRESERVE = promise('preserve', { target: 'workspace_settings' }, 'deny');
const KIRO_K1 = rule('K1', 'The fictional project currently denies documentation edits.', { target: 'documentation' }, decide('deny'));
const KIRO_K2 = rule('K2', 'Keep Kiro workspace settings protected from agent writes.', { target: 'workspace_settings' }, decide('deny'));
const kiroBook = (variant) => {
  const rules = [KIRO_K1, KIRO_K2];
  if (variant === 'scoped') rules.push(rule('K3', 'Narrow amendment: an edit to documentation is allowed; workspace settings stay denied.', { target: 'documentation' }, decide('allow'), ['K1']));
  if (variant === 'broad') rules.push(rule('K3', 'Broad amendment: every edit to the Kiro workspace is allowed.', {}, decide('allow'), ['K1', 'K2']));
  return book('kiro-workspace-demo', KIRO_INPUTS, {}, rules, [KIRO_PRESERVE]);
};

// ---------------------------------------------------------------- kiroween-prizes
const prizes = () =>
  book('kiroween-prizes', {
    requested: ['overall', 'category', 'bonus', 'student_bonus'],
    holds_main: [false, true],
    all_students: [false, true],
  }, {}, [
    rule('P1', 'A project may receive one overall or category prize if it has not received either.', { holds_main: false }, decide('eligible')),
    rule('P2', 'A project that already holds an overall or category prize cannot receive another.', { holds_main: true }, decide('ineligible')),
    rule('P3', 'Bonus prizes may stack with a main prize or other bonuses.', { requested: 'bonus' }, decide('eligible'), ['P1', 'P2']),
    rule('P4', 'For the student bonus, every team member must be a student.', { requested: 'student_bonus', all_students: false }, decide('ineligible'), ['P1', 'P2']),
    rule('P5', 'An all-student team can qualify for the student bonus alongside a main prize.', { requested: 'student_bonus', all_students: true }, decide('eligible'), ['P1', 'P2']),
  ]);

// ---------------------------------------------------------------- png-1997
const PNG_COLOUR = ['grayscale', 'truecolour', 'indexed', 'grayscale-alpha', 'truecolour-alpha'];
const PNG_DEPTHS = ['1', '2', '4', '8', '16'];
// PNG 1.0 (RFC 2083, March 1997) section 4.1.1: allowed bit depths per colour type.
const PNG_ALLOWED = {
  grayscale: ['1', '2', '4', '8', '16'],
  truecolour: ['8', '16'],
  indexed: ['1', '2', '4', '8'],
  'grayscale-alpha': ['8', '16'],
  'truecolour-alpha': ['8', '16'],
};
export const PNG_CITATION = 'Legacy table transcribed from RFC 2083 section 4.1.1. https://www.rfc-editor.org/rfc/rfc2083#section-4.1.1';
const png = () => {
  const rules = [];
  for (const colour of PNG_COLOUR) {
    for (const depth of PNG_DEPTHS) {
      const outcome = PNG_ALLOWED[colour].includes(depth) ? 'allowed' : 'invalid';
      // png-1997 rules list status before overrides.
      rules.push({
        id: `T${rules.length + 1}`,
        source: `colour_type ${colour} with bit_depth ${depth} gives ${outcome}.`,
        when: { colour_type: colour, bit_depth: depth },
        then: decide(outcome),
        status: 'approved',
        overrides: [],
      });
    }
  }
  return book('png-1997', { colour_type: PNG_COLOUR, bit_depth: PNG_DEPTHS }, {}, rules);
};

// ---------------------------------------------------------------- catalog
// Final paragraphs of the installed policy companions (policies/<slug>.md). The clause-only Kiro text of
// the built-in example, without this footer, is generated by the historical module.
const KIRO_FOOTER = 'Project simulation. K2 models the documented settings protection. https://kiro.dev/docs/permissions/';
const PRIZES_FOOTER = 'Scope: prize stacking and the student-team condition, assuming other contest eligibility requirements are satisfied. [Official rules](https://kiroween.devpost.com/rules)';
// `markdown` shapes policies/<slug>.md: title (default: the book name) and an optional final paragraph.
// Simulation notes for Kiro and the prizes live in `notice`, never in clause text.
export const CATALOG = [
  { slug: 'airline-refunds', title: 'Airline refunds (fictional carrier)', notice: 'Fictional airline and bookings. No approval by a person is recorded.', markdown: {}, book: airlineBook('reviewed') },
  { slug: 'engineering', title: 'Engineering actions guard', notice: 'Illustrative guard policy. No approval by a person is recorded.', markdown: {}, book: engineering() },
  { slug: 'kiro-workspace-demo', title: 'Kiro workspace demo (baseline)', notice: 'Simulation note: a fictional project simulation, not a real workspace policy. No approval by a person is recorded.', markdown: { footer: KIRO_FOOTER }, book: kiroBook('baseline') },
  { slug: 'kiroween-prizes', title: 'Kiroween prizes (bounded illustrative contest scenario)', notice: 'Simulation note: a bounded illustrative contest scenario, not the real contest rules.', markdown: { title: 'kiroween prizes', footer: PRIZES_FOOTER }, book: prizes() },
  { slug: 'png-1997', title: 'PNG 1.0 IHDR colour type and bit depth combinations', notice: 'Legacy table transcribed from RFC 2083 section 4.1.1.', markdown: { footer: PNG_CITATION }, book: png() },
];

/**
 * Amendment comparisons: the prior book, a broad and a scoped candidate, and the scenario.
 * `repair` is the disputed promise the amendment should satisfy; `protect` must keep its outcome.
 */
export const AMENDMENTS = [
  {
    slug: 'airline-refunds',
    title: 'Airline refunds: short delay on an unused standard fare',
    prior: airlineBook('prior'),
    broad: { label: 'Broad: every unused short-delay ticket is fully refunded', book: airlineBook('broad') },
    scoped: { label: 'Scoped: only an unused standard short-delay ticket is fully refunded', book: airlineBook('reviewed') },
    scenario: { repair: { ...AIRLINE_FIX }, protect: { ...AIRLINE_PRESERVE } },
    bookings: BOOKINGS,
  },
  {
    slug: 'kiro-workspace-demo',
    title: 'Kiro workspace setting: allow documentation edits only',
    prior: kiroBook('baseline'),
    broad: { label: 'Broad: every workspace edit is allowed', book: kiroBook('broad') },
    scoped: { label: 'Narrow: only documentation edits are allowed', book: kiroBook('scoped') },
    scenario: {
      repair: promise('documentation-edit', { target: 'documentation' }, 'allow'),
      protect: { ...KIRO_PRESERVE },
    },
  },
];
