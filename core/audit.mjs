// Promise checker: does a later approved policy still honor the promises
// recorded in a previous review? Pure, synchronous, no I/O.
//
// Cases are matched by their original facts, never by case ID.

export class AuditInputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuditInputError';
  }
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isScalar = (v) => ['string', 'number', 'boolean'].includes(typeof v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function parseDocument(doc, label) {
  if (typeof doc !== 'string') return doc;
  try {
    return JSON.parse(doc.charCodeAt(0) === 0xfeff ? doc.slice(1) : doc);
  } catch (e) {
    throw new AuditInputError(`${label} is not valid JSON: ${e.message}`);
  }
}

function fail(label, message) {
  throw new AuditInputError(`${label}: ${message}`);
}

// Validate and normalise the rules of a book. Returns rule objects.
function normaliseRules(book, label) {
  if (!Array.isArray(book.rules)) fail(label, '`book.rules` must be an array');
  const ids = new Set();
  const rules = book.rules.map((r, i) => {
    const where = `${label}: rule #${i + 1}`;
    if (!isObject(r)) fail(label, `rule #${i + 1} must be an object`);
    if (typeof r.id !== 'string' || r.id === '') fail(label, `rule #${i + 1} needs a string \`id\``);
    if (ids.has(r.id)) fail(label, `duplicate rule id "${r.id}"`);
    ids.add(r.id);
    if (r.status !== 'approved' && r.status !== 'draft') {
      fail(label, `rule "${r.id}" has unknown status ${JSON.stringify(r.status)}; expected "approved" or "draft"`);
    }
    if (typeof r.source !== 'string') fail(label, `rule "${r.id}" needs a string \`source\``);
    const when = r.when === undefined ? {} : r.when;
    if (!isObject(when)) fail(label, `rule "${r.id}" has a \`when\` that is not an object`);
    for (const [k, v] of Object.entries(when)) {
      if (!isScalar(v)) fail(label, `rule "${r.id}" condition "${k}" must be a string, number or boolean`);
    }
    const then = r.then;
    if (!isObject(then)) fail(label, `rule "${r.id}" needs a \`then\` object`);
    const hasDecide = has(then, 'decide');
    if (has(then, 'derive') && has(then, 'set')) fail(label, `rule "${r.id}" \`then\` has both \`derive\` and \`set\``);
    const effectKey = has(then, 'set') ? 'set' : 'derive';
    const hasDerive = has(then, effectKey);
    if (hasDecide === hasDerive) {
      fail(label, `rule "${r.id}" \`then\` needs exactly one of \`decide\`, \`set\` or \`derive\``);
    }
    if (hasDecide && !isScalar(then.decide)) fail(label, `rule "${r.id}" has an invalid \`decide\` value`);
    if (hasDerive) {
      if (!isObject(then[effectKey]) || Object.keys(then[effectKey]).length === 0) {
        fail(label, `rule "${r.id}" \`\` must be a non-empty object`);
      }
      for (const [k, v] of Object.entries(then[effectKey])) {
        if (!isScalar(v)) fail(label, `rule "${r.id}" derives "${k}" with an invalid value`);
      }
    }
    const overrides = r.overrides === undefined ? [] : r.overrides;
    if (!Array.isArray(overrides) || overrides.some((o) => typeof o !== 'string')) {
      fail(label, `rule "${r.id}" \`overrides\` must be an array of rule ids`);
    }
    return {
      id: r.id,
      source: r.source,
      status: r.status,
      when: Object.entries(when),
      decide: hasDecide ? then.decide : undefined,
      derive: hasDerive ? Object.entries(then[effectKey]) : [],
      isDecision: hasDecide,
      overrides: [...overrides],
    };
  });

  for (const r of rules) {
    for (const t of r.overrides) {
      if (!ids.has(t)) fail(label, `rule "${r.id}" overrides unknown rule "${t}"`);
    }
  }

  // Override cycles (over all rules, drafts included, so a draft cannot hide one).
  const state = new Map();
  const byRuleId = new Map(rules.map((r) => [r.id, r]));
  const visit = (id, path) => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) {
      const cycle = [...path.slice(path.indexOf(id)), id].join(' -> ');
      fail(label, `override cycle: ${cycle}`);
    }
    state.set(id, 1);
    for (const t of byRuleId.get(id).overrides) visit(t, [...path, id]);
    state.set(id, 2);
  };
  for (const r of rules) visit(r.id, []);
  return rules;
}

function normaliseDomain(name, domain, label) {
  if (!Array.isArray(domain) || domain.length === 0 || !domain.every(isScalar)) {
    fail(label, `input "${name}" needs a non-empty array of allowed values`);
  }
  return domain;
}

function preparedBook(document) {
  const label = 'Later policy';
  const doc = parseDocument(document, label);
  if (!isObject(doc) || !isObject(doc.book)) fail(label, 'missing `book` object');
  const book = doc.book;
  if (!isObject(book.inputs)) fail(label, '`book.inputs` must be an object');
  const inputs = new Map(
    Object.entries(book.inputs).map(([k, v]) => [k, [...normaliseDomain(k, v, label)]]),
  );
  const rules = normaliseRules(book, label);

  const derived = new Set();
  if (book.derived !== undefined) {
    if (Array.isArray(book.derived)) book.derived.forEach((n) => derived.add(String(n)));
    else if (isObject(book.derived)) Object.keys(book.derived).forEach((n) => derived.add(n));
    else fail(label, '`book.derived` must be an object or array');
  }
  for (const r of rules) for (const [k] of r.derive) derived.add(k);

  // Optional derived domains: `{ fact: [values] }`, `{ fact: { values|enum|domain: [...] } }`
  // or a boolean declaration (`"boolean"` / `{ type: "boolean" }`). Produced values must fit.
  if (isObject(book.derived)) {
    for (const [name, decl] of Object.entries(book.derived)) {
      let allowed;
      if (Array.isArray(decl)) allowed = decl;
      else if (decl === 'boolean' || (isObject(decl) && decl.type === 'boolean')) allowed = [true, false];
      else if (isObject(decl)) allowed = [decl.values, decl.enum, decl.domain].find(Array.isArray);
      if (allowed === undefined) continue;
      for (const r of rules) {
        for (const [k, v] of r.derive) {
          if (k === name && !allowed.includes(v)) {
            fail(label, `rule "${r.id}" sets derived fact "${name}" to ${JSON.stringify(v)}, outside its declared domain ${JSON.stringify(allowed)}`);
          }
        }
      }
    }
  }
  for (const k of derived) {
    if (inputs.has(k)) fail(label, `"${k}" is declared both as an input and a derived fact`);
  }
  for (const r of rules) {
    for (const [k] of r.when) {
      if (!inputs.has(k) && !derived.has(k)) fail(label, `rule "${r.id}" tests unknown fact "${k}"`);
    }
  }

  // Derived facts may not depend on themselves.
  const deps = new Map([...derived].map((d) => [d, new Set()]));
  for (const r of rules) {
    for (const [d] of r.derive) {
      for (const [k] of r.when) if (derived.has(k)) deps.get(d).add(k);
    }
  }
  const mark = new Map();
  const walk = (d, path) => {
    if (mark.get(d) === 2) return;
    if (mark.get(d) === 1) fail(label, `derived-fact cycle: ${[...path.slice(path.indexOf(d)), d].join(' -> ')}`);
    mark.set(d, 1);
    for (const n of deps.get(d)) walk(n, [...path, d]);
    mark.set(d, 2);
  };
  for (const d of derived) walk(d, []);

  // Invariants computed once. Everything is copied out of the caller's document,
  // so later mutation of that document cannot change this policy.
  const approved = rules.filter((r) => r.status === 'approved').sort(byId);
  for (const r of rules) r.deriveMap = new Map(r.derive);
  return {
    inputs,
    inputEntries: [...inputs].map(([n, d]) => [n, [...d]]),
    rules,
    approved,
    derivedNames: [...derived].sort(),
  };
}

const cite = (r) => ({ id: r.id, source: r.source });

function evaluate(policy, facts) {
  const { approved, derivedNames, inputEntries } = policy;
  const known = {};
  for (let i = 0; i < inputEntries.length; i++) known[inputEntries[i][0]] = facts[inputEntries[i][0]];

  const maxRounds = derivedNames.length + 2;
  for (let round = 0; round <= maxRounds; round++) {
    const matching = [];
    for (let i = 0; i < approved.length; i++) {
      const r = approved[i];
      let ok = true;
      for (let j = 0; j < r.when.length; j++) {
        if (known[r.when[j][0]] !== r.when[j][1]) { ok = false; break; }
      }
      if (ok) matching.push(r);
    }
    // A matching approved rule suppresses its named targets, whether or not it
    // is itself suppressed. This depends only on the set of matches, not on order.
    let suppressed = null;
    for (const r of matching) {
      if (r.overrides.length === 0) continue;
      suppressed ??= new Set();
      for (const o of r.overrides) suppressed.add(o);
    }
    const survivors = suppressed === null ? matching : matching.filter((r) => !suppressed.has(r.id));

    let conflicts = [];
    let changed = false;
    for (const d of derivedNames) {
      let value;
      let seen = false;
      let disagree = false;
      for (const r of survivors) {
        if (!r.deriveMap.has(d)) continue;
        const v = r.deriveMap.get(d);
        if (!seen) { seen = true; value = v; } else if (v !== value) disagree = true;
      }
      if (disagree) {
        for (const r of survivors) if (r.deriveMap.has(d)) conflicts.push(r);
        value = undefined;
      }
      if (known[d] !== value) {
        changed = true;
        if (value === undefined) delete known[d];
        else known[d] = value;
      }
    }
    if (changed) continue;

    const decisions = survivors.filter((r) => r.isDecision);
    let disagreeing = false;
    for (let i = 1; i < decisions.length; i++) if (decisions[i].decide !== decisions[0].decide) disagreeing = true;
    if (disagreeing) conflicts = conflicts.concat(decisions);
    if (conflicts.length > 0) {
      const unique = [...new Map(conflicts.map((r) => [r.id, r])).values()];
      return { kind: 'conflict', winners: unique.sort(byId) };
    }
    if (decisions.length === 0) return { kind: 'undecided', winners: [] };
    return { kind: 'decided', outcome: decisions[0].decide, winners: decisions };
  }
  return { kind: 'undecided', winners: [] };
}
function readPrecedents(document) {
  const label = 'Previous review';
  const doc = parseDocument(document, label);
  const book = isObject(doc) && isObject(doc.candidate) ? doc.candidate.book : undefined;
  if (!isObject(book) || !Array.isArray(book.precedents)) {
    fail(label, 'missing `candidate.book.precedents` array');
  }
  if (book.rules !== undefined) normaliseRules(book, label);
  const seen = new Set();
  return book.precedents.map((p, i) => {
    if (!isObject(p) || typeof p.id !== 'string' || !isObject(p.facts) || !has(p, 'expected')) {
      fail(label, `precedent #${i + 1} needs \`id\`, \`facts\` object and \`expected\``);
    }
    if (seen.has(p.id)) fail(label, `duplicate precedent id "${p.id}"`);
    seen.add(p.id);
    return p;
  });
}

// Output facts must be independent of the caller's object. Scalar-only facts (the
// normal case) take a cheap shallow copy; anything else gets a deep clone.
function cloneFacts(f) {
  for (const k in f) {
    const v = f[k];
    if (v !== undefined && v !== null && typeof v === 'object') return structuredClone(f);
  }
  return { ...f };
}

function auditCase(policy, precedent) {
  const row = {
    id: precedent.id,
    facts: cloneFacts(precedent.facts),
    expected: precedent.expected,
    status: undefined,
    actual: null,
    deciding: [],
    missing: [],
  };

  const missing = [];
  const incompatible = [];
  for (const [name, domain] of policy.inputEntries) {
    if (!has(precedent.facts, name) || precedent.facts[name] === undefined || precedent.facts[name] === null) {
      missing.push(name);
    } else if (!domain.includes(precedent.facts[name])) {
      missing.push(name);
      incompatible.push(
        `input "${name}" value ${JSON.stringify(precedent.facts[name])} is not in the later domain ${JSON.stringify(domain)}`,
      );
    }
  }
  if (missing.length > 0) {
    row.status = 'missing-input';
    row.missing = missing.sort();
    if (incompatible.length > 0) row.explanation = `Incompatible value: ${incompatible.sort().join('; ')}`;
    return row;
  }

  const result = evaluate(policy, precedent.facts);
  row.deciding = result.winners.map(cite);
  if (result.kind === 'decided') {
    row.actual = result.outcome;
    row.status = result.outcome === precedent.expected ? 'upheld' : 'reversed';
  } else {
    row.status = result.kind;
  }
  return row;
}

export function preparePolicy(laterDocument) {
  const policy = preparedBook(laterDocument);
  return {
    audit(previousReview) {
      const precedents = readPrecedents(previousReview);
      return { cases: precedents.map((p) => auditCase(policy, p)) };
    },
  };
}
