#!/usr/bin/env node
// Public command line for finite/. A thin adapter over index.mjs: it parses arguments, reads
// and writes files, and prints JSON. It contains no decision logic of its own.
//
// Exit codes: 0 success, 1 a valid report that says "no" (failed verification, rejected edit,
// no decision), 2 bad usage or bad input (details as JSON on stderr).

import { readFileSync, writeFileSync, existsSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as F from './index.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EXHIBITS = ['shipping', 'refund'];

class UsageError extends F.FiniteError {
  constructor(message, details) { super('usage', message, details); }
}
const fail = (code, message, details) => { throw new F.FiniteError(code, message, details); };

// ---- Help ---------------------------------------------------------------------

const COMMANDS = {
  exhibits: { args: '', text: 'List the built-in exhibits and their teaching scenarios.', opts: [] },
  inspect: { args: '<policy>', text: 'Summarize a table: fields, rows, precedents, identity, validation diagnostics. Exit 1 if any diagnostic is an error.', opts: ['--limit'] },
  analyze: { args: '<policy> [--limit N] [--strict]', text: 'Find gaps, conflicts, overlaps, unreachable rows, uncovered assumptions and stale explanations by testing every combination (bounded). --strict exits 1 when any gap, conflict, unreachable row or stale statement exists.', opts: ['--limit N', '--strict'] },
  decide: { args: '<policy> (--facts JSON | --set field=value ...)', text: 'Decide one case from complete facts, with the deciding rules and sources, checked on three evaluators. --verdict-out FILE saves a sealed verdict (--by NAME, --note TEXT). Exit 1 if the policy gives no decision.', opts: ['--facts', '--set', '--verdict-out', '--by', '--note', '--force'] },
  consult: { args: '<policy> [--facts JSON | --set field=value ...] [--unset field ...] [--goal outcome|rules|trace] [--link LINK] [--detail] [--case FILE] [--save-case FILE]', text: 'Interview with missing facts. Returns the one next question (with its authored prompt, reason and source), or the decision and whether it follows from the known facts or from testing every completion. --goal chooses how certain the answer must be: outcome (default), rules (same deciding rows) or trace (same full trace with derivations, overrides and sources). --goal, --link, --unset and --detail also report the remaining compatible completions (--completions N lists at most N; --traces N bounds trace samples), the winning rules common to all of them and those only possible, the smallest change of answers that gives another outcome, the answer history (--unset withdraws an earlier answer, --set changes one) and a compact replay link. --link starts from a link made by an earlier run and must name exactly this policy version. --case continues a saved case file after verifying it; --save-case writes the updated sealed case. Exit 1 on no decision or a case that fails verification.', opts: ['--facts', '--set', '--unset', '--goal', '--link', '--detail', '--completions', '--traces', '--case', '--save-case', '--by', '--note', '--limit', '--force'] },
  alternatives: { args: '<policy> (--facts JSON | --set ...) [--target OUTCOME]', text: 'Smallest changes to the facts that change the outcome (or reach --target): every one-input change, then two-input changes where neither input alone works.', opts: ['--facts', '--set', '--target', '--limit'] },
  teach: { args: '<policy> [--repair CASE --protect CASE | --session FILE] [--answers JSON|FILE] [--expect OUTCOME --by NAME] [--reject ID --by NAME]', text: 'Preview an exception. A CASE is {"facts":{...},"expected":"..."} (JSON or file); exhibits supply theirs. Shows every plausible rule, the one question that separates them and the exact change set for each answer. --expect records the owner\'s outcome for the proposed question; --answers replays recorded owner answers ([{facts,expected,approvedBy}]). --session-out FILE saves the session for later accept. Nothing is chosen for the owner. Exit 1 if no rule can satisfy both cases.', opts: ['--repair', '--protect', '--session', '--answers', '--expect', '--reject', '--reason', '--by', '--rule-id', '--session-out', '--limit', '--force'] },
  accept: { args: '<policy> --session FILE --by NAME --source TEXT --approve-overrides [--stale JSON|FILE]', text: 'Accept the one remaining candidate of a saved session. Needs the approver, the new row\'s source statement, explicit priority approval, and for each statement the change makes stale either {"ID":{"text":"..."}} or {"ID":{"keep":true}}. Writes the new policy file (--policy-out) and the sealed amendment record (--amendment-out), or prints them inline.', opts: ['--session', '--by', '--source', '--approve-overrides', '--stale', '--candidate', '--at', '--policy-out', '--amendment-out', '--force'] },
  review: { args: '<base-policy> <candidate-policy>', text: 'Check a proposed table against every promise saved in the base (matched by facts, never by id). Exit 1 if any promise is reversed or unevaluable.', opts: [] },
  policy: { args: '<policy> [--out FILE] [--link LINK]', text: 'Create the policy file and exact-policy link. --link checks that the policy is the version the link names (exit 1 if not).', opts: ['--out', '--link', '--force'] },
  verify: { args: '<file> [--policy POLICY] [--link LINK]', text: 'Verify a separate file. Verdict: recalculated on three evaluators (a recomputed hash does not help). Amendment: replayed on its base policy (--policy). Case: sealed, matches the policy, answers valid. Policy file: content matches its id and --link. Exit 1 on any failed check.', opts: ['--policy', '--link', '--limit'] },
  help: { args: '[command]', text: 'Show this help, or the help for one command.', opts: [] },
};
const SHORT = {
  exhibits: 'List the built-in exhibits and their teaching scenarios.',
  inspect: 'Summarize a table and list its validation diagnostics.',
  analyze: 'Find gaps, conflicts, overlaps, unreachable rows and stale explanations.',
  decide: 'Decide one case from complete facts; optionally save a sealed verdict.',
  consult: 'Interview with missing facts: ask the next question or give the decision.',
  alternatives: 'Find one-input and two-input changes that change the outcome.',
  teach: 'Preview an exception: plausible rules, the separating question, change sets.',
  accept: 'Accept the one remaining candidate; write the new policy and amendment files.',
  review: 'Check a proposed table against the promises saved in a base table.',
  policy: 'Create the policy file and exact-policy link; check a link.',
  verify: 'Verify a verdict, amendment, case or policy file.',
  help: 'Show help.',
};
const SPECS = {
  limit: 's', strict: 'b', facts: 's', set: 'm', 'verdict-out': 's', by: 's', note: 's', force: 'b', case: 's', 'save-case': 's', target: 's',
  repair: 's', protect: 's', session: 's', answers: 's', expect: 's', reject: 's', reason: 's', 'rule-id': 's', 'session-out': 's',
  source: 's', 'approve-overrides': 'b', stale: 's', candidate: 's', at: 's', 'policy-out': 's', 'amendment-out': 's',
  out: 's', link: 's', policy: 's', goal: 's', unset: 'm', detail: 'b', completions: 's', traces: 's',
};

function usage(cmd) {
  if (cmd) {
    const c = COMMANDS[cmd];
    return `finite ${cmd} ${c.args}\n\n${c.text}\n\nAll output is JSON on stdout. Errors are JSON on stderr.\n`;
  }
  return `finite: finite decision tables, consultation and offline handoff.

Usage: finite <command> [options]

Commands:
${Object.keys(COMMANDS).map((n) => `  ${n.padEnd(14)}${SHORT[n]}`).join('\n')}

A <policy> is a table file, a policy file, an exhibit file, a policy document with a "book", or
exhibit:${EXHIBITS.join(' | exhibit:')}. Run "finite help <command>" for options.

Output: JSON on stdout. Exit codes: 0 success; 1 a valid report that says no (failed
verification, rejected edit, no decision); 2 bad usage or input (error JSON on stderr).

Limits: combinations are enumerated up to --limit (default ${F.DEFAULT_LIMIT}; teaching 5000). Beyond it the
command stops with an error and the count. Nothing is sampled. Requires Node 22.12 or newer.

Not implemented here: interactive prompts (consult is one step per call), blank-table authoring
(use the web app or the library), signatures (files are hash-sealed and recalculated, not signed),
and editing a saved precedent or its expected outcome. Approvals are recorded only when you pass
--by; the tool never invents an approver.
`;
}

// ---- Arguments ----------------------------------------------------------------

function parseArgs(args, allowed) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('--') || a === '--') { pos.push(a); continue; }
    const eq = a.indexOf('=');
    const name = eq < 0 ? a.slice(2) : a.slice(2, eq);
    const kind = SPECS[name];
    if (!kind || !allowed.includes(`--${name}`)) {
      throw new UsageError(`Unknown option --${name} for this command. Allowed: ${allowed.map((x) => x.split(' ')[0]).join(', ') || '(none)'}.`);
    }
    if (kind === 'b') { opt[name] = true; continue; }
    let v = eq >= 0 ? a.slice(eq + 1) : args[++i];
    if (v === undefined) throw new UsageError(`Option --${name} needs a value.`);
    if (kind === 'm') (opt[name] ??= []).push(v); else opt[name] = v;
  }
  return { pos, opt };
}

const allowedOf = (cmd) => COMMANDS[cmd].opts.map((o) => o.split(' ')[0]);

function readJsonFile(path, label) {
  if (!existsSync(path)) fail('file-not-found', `${label}: no such file "${path}".`, { path });
  try {
    const text = readFileSync(path, 'utf8');
    return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (e) {
    fail('bad-json', `${label}: "${path}" is not valid JSON (${e.message}).`, { path });
  }
}
/** An argument that is either inline JSON ({...} or [...]) or a path to a JSON file. */
function jsonArg(arg, label) {
  const t = arg.trim();
  if (t.startsWith('{') || t.startsWith('[')) {
    try { return JSON.parse(t); } catch (e) { fail('bad-json', `${label}: not valid JSON (${e.message}).`); }
  }
  return readJsonFile(arg, label);
}

function limitOf(opt, fallback) {
  if (opt.limit === undefined) return fallback;
  if (!/^[1-9]\d*$/.test(opt.limit)) throw new UsageError(`--limit must be a positive whole number, got "${opt.limit}".`);
  return Number(opt.limit);
}

function loadPolicy(ref, label = 'policy') {
  if (ref === undefined) throw new UsageError(`Missing <${label}>. Give a file or exhibit:${EXHIBITS.join('|exhibit:')}.`);
  let doc;
  let origin = ref;
  if (ref.startsWith('exhibit:')) {
    const name = ref.slice(8);
    if (!EXHIBITS.includes(name)) fail('unknown-exhibit', `No exhibit "${name}". Available: ${EXHIBITS.join(', ')}.`);
    doc = JSON.parse(readFileSync(resolve(HERE, 'exhibits', `${name}.json`), 'utf8'));
  } else doc = readJsonFile(ref, label);
  let table;
  let scenario = null;
  if (doc && doc.format === F.POLICY_FILE) table = F.openPolicyFile(doc);
  else if (doc && doc.format === 'finite-exhibit/1') { table = doc.table; scenario = doc.scenario ?? null; }
  else if (doc && doc.book) table = F.importPolicyDocument(doc);
  else if (doc && typeof doc === 'object' && doc.fields && Array.isArray(doc.rows)) table = doc;
  else fail('unrecognized-policy', `${label}: "${origin}" is not a table, policy file, exhibit or policy document.`, { origin });
  return { table, scenario, origin };
}

function factsOf(opt, table) {
  const facts = opt.facts ? jsonArg(opt.facts, '--facts') : {};
  if (facts === null || typeof facts !== 'object' || Array.isArray(facts)) throw new UsageError('--facts must be a JSON object such as {"zone":"local"}.');
  for (const kv of opt.set ?? []) {
    const i = kv.indexOf('=');
    if (i < 1) throw new UsageError(`--set needs field=value, got "${kv}".`);
    const k = kv.slice(0, i);
    const raw = kv.slice(i + 1);
    const spec = table.fields[k];
    if (!spec) fail('unknown-field', `Unknown field "${k}". Fields: ${Object.keys(table.fields).join(', ')}.`, { field: k });
    const hit = spec.values.find((v) => String(v) === raw);
    if (hit === undefined) fail('value-out-of-domain', `${k} = ${raw} is not allowed. Choose one of: ${spec.values.join(', ')}.`, { field: k });
    facts[k] = hit;
  }
  return facts;
}

function writeOut(path, data, opt, label) {
  const file = resolve(path);
  if (existsSync(file) && !opt.force) fail('file-exists', `${label}: "${path}" already exists. Pass --force to overwrite it.`, { path });
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
  return path;
}

const identity = (table) => ({ name: table.name, id: F.policyId(table), link: F.policyLink(table) });

// ---- Commands -----------------------------------------------------------------
// Each returns { report, code }.

const COMMAND_IMPL = {
  exhibits() {
    const exhibits = EXHIBITS.map((n) => {
      const d = JSON.parse(readFileSync(resolve(HERE, 'exhibits', `${n}.json`), 'utf8'));
      return { name: n, ref: `exhibit:${n}`, title: d.title, policy: identity(d.table), scenario: d.scenario };
    });
    return { report: { ok: true, command: 'exhibits', exhibits }, code: 0 };
  },

  inspect(pos, opt) {
    const { table } = loadPolicy(pos[0]);
    const diagnostics = F.validateTable(table);
    const errors = diagnostics.filter((d) => d.severity === 'error');
    let combinations = 1;
    for (const f of Object.values(table.fields)) combinations *= f.values.length;
    return {
      report: {
        ok: errors.length === 0,
        command: 'inspect',
        policy: identity(table),
        fields: Object.entries(table.fields).map(([name, f]) => ({ name, ...f })),
        derived: Object.entries(table.derived ?? {}).map(([name, f]) => ({ name, values: f.values })),
        outcomes: table.outcomes,
        rows: table.rows.map((r) => ({ id: r.id, status: r.status, when: r.when, effect: r.effect, overrides: (r.overrides ?? []).map((o) => (typeof o === 'string' ? o : o.target)), source: r.source, approvedBy: r.approvedBy ?? null })),
        precedents: table.precedents,
        combinations,
        diagnostics,
      },
      code: errors.length ? 1 : 0,
    };
  },

  analyze(pos, opt) {
    const { table } = loadPolicy(pos[0]);
    const limit = limitOf(opt, F.DEFAULT_LIMIT);
    const analysis = F.analyze(table, { limit });
    const sources = F.sourceReview(table, { limit });
    const clean = analysis.ok && sources.stale.length === 0;
    return { report: { ok: clean, command: 'analyze', policy: identity(table), limit, ...analysis, sources }, code: opt.strict && !clean ? 1 : 0 };
  },

  decide(pos, opt) {
    const { table } = loadPolicy(pos[0]);
    const facts = factsOf(opt, table);
    const missing = Object.keys(table.fields).filter((n) => !(n in facts));
    if (missing.length) fail('incomplete-facts', `decide needs every fact; missing: ${missing.join(', ')}. Use "finite consult" to be asked for them.`, { missing });
    const r = F.interview(table, facts);
    const evaluators = F.evaluateThreeWays(table, facts);
    const report = {
      ok: r.status === 'decided',
      command: 'decide',
      policy: identity(table),
      facts,
      status: r.status,
      outcome: r.outcome ?? null,
      kind: r.kind ?? 'decided',
      deciding: r.deciding,
      context: r.context ?? r.rows,
      evaluators,
    };
    if (opt['verdict-out']) {
      if (r.status !== 'decided') fail('no-decision', `No verdict was written: the policy gives no decision (${r.kind}).`);
      const verdict = F.recordVerdict(table, facts, { by: opt.by ?? null, note: opt.note ?? '' });
      report.verdictFile = writeOut(opt['verdict-out'], verdict, opt, 'verdict');
      report.verdictHash = verdict.hash;
    }
    return { report, code: r.status === 'decided' ? 0 : 1 };
  },

  consult(pos, opt) {
    const { table } = loadPolicy(pos[0]);
    const limit = limitOf(opt, F.DEFAULT_LIMIT);
    let facts = {};
    if (opt.case) {
      const opened = F.openCaseFile(readJsonFile(opt.case, '--case'), { policy: table, limit });
      if (!opened.ok) return { report: { ok: false, command: 'consult', policy: identity(table), problems: opened.problems }, code: 1 };
      facts = { ...opened.answers };
    }
    let goal = opt.goal;
    if (opt.link) {
      const opened = F.openConsultLink(opt.link, table);
      facts = { ...Object.fromEntries(opened.answers.map((a) => [a.field, a.value])), ...facts };
      goal ??= opened.goal;
    }
    facts = { ...facts, ...factsOf(opt, table) };
    for (const f of opt.unset ?? []) {
      if (!(f in table.fields)) fail('unknown-field', `Unknown field "${f}". Fields: ${Object.keys(table.fields).join(', ')}.`, { field: f });
      delete facts[f];
    }
    if (goal !== undefined || opt.detail || opt.unset || opt.completions !== undefined || opt.traces !== undefined) {
      const count = (v, name) => { if (v === undefined) return undefined; if (!/^\d+$/.test(v)) throw new UsageError(`--${name} must be a whole number, got "${v}".`); return Number(v); };
      const detail = F.consult(table, facts, { goal: goal ?? 'outcome', limit, show: { completions: count(opt.completions, 'completions'), traces: count(opt.traces, 'traces') } });
      const report = { ok: detail.status !== 'no-decision', command: 'consult', policy: identity(table), known: facts, ...detail };
      if (opt['save-case']) {
        const c = F.createCaseFile(table, facts, { note: opt.note ?? '', createdBy: opt.by ?? null });
        report.caseFile = writeOut(opt['save-case'], c, opt, 'case file');
        report.caseHash = c.hash;
      }
      return { report, code: detail.status === 'no-decision' ? 1 : 0 };
    }
    const interview = F.interview(table, facts, { limit });
    const report = { ok: interview.status !== 'no-decision', command: 'consult', policy: identity(table), known: facts, ...interview };
    if (opt['save-case']) {
      const c = F.createCaseFile(table, facts, { note: opt.note ?? '', createdBy: opt.by ?? null });
      report.caseFile = writeOut(opt['save-case'], c, opt, 'case file');
      report.caseHash = c.hash;
    }
    return { report, code: interview.status === 'no-decision' ? 1 : 0 };
  },

  alternatives(pos, opt) {
    const { table } = loadPolicy(pos[0]);
    const facts = factsOf(opt, table);
    const r = F.findAlternatives(table, facts, { target: opt.target, limit: limitOf(opt, F.DEFAULT_LIMIT) });
    return { report: { ok: true, command: 'alternatives', policy: identity(table), facts, ...r }, code: 0 };
  },

  teach(pos, opt) {
    const { table, scenario } = loadPolicy(pos[0]);
    const limit = limitOf(opt, 5000);
    let session;
    if (opt.session) {
      session = readJsonFile(opt.session, '--session');
      if (session.format !== F.TEACHING_FORMAT) fail('bad-session', `"${opt.session}" is not a teaching session.`);
      if (session.baseId !== F.policyId(table)) fail('stale-policy', 'This session was started on a different version of the policy. Start again without --session.', { expected: session.baseId, actual: F.policyId(table) });
    } else {
      const repair = opt.repair ? jsonArg(opt.repair, '--repair') : scenario?.repair;
      const protect = opt.protect ? jsonArg(opt.protect, '--protect') : scenario?.protect;
      if (!repair || !protect) throw new UsageError('teach needs --repair and --protect cases, each {"facts":{...},"expected":"..."} as JSON or a file. (Exhibits supply their own.)');
      session = F.startTeaching(table, { repair, protect, ruleId: opt['rule-id'], limit });
    }
    if (opt.answers) {
      const a = jsonArg(opt.answers, '--answers');
      for (const ans of Array.isArray(a) ? a : [a]) session = F.answerTeaching(table, session, ans);
    }
    if (opt.expect !== undefined) {
      if (!session.question) fail('no-question', `There is no open question to answer (status: ${session.status}).`);
      session = F.answerTeaching(table, session, { facts: session.question.facts, expected: opt.expect, approvedBy: opt.by });
    }
    if (opt.reject) session = F.rejectCandidate(table, session, opt.reject, { by: opt.by, reason: opt.reason });
    const report = { ok: session.status !== 'impossible', command: 'teach', policy: identity(table), ...session };
    if (opt['session-out']) report.sessionFile = writeOut(opt['session-out'], session, opt, 'session');
    return { report, code: session.status === 'impossible' ? 1 : 0 };
  },

  accept(pos, opt) {
    const { table } = loadPolicy(pos[0]);
    if (!opt.session) throw new UsageError('accept needs --session FILE (write one with "teach --session-out").');
    const session = readJsonFile(opt.session, '--session');
    const result = F.acceptCandidate(table, session, {
      candidateId: opt.candidate,
      approvedBy: opt.by,
      source: opt.source,
      approveOverrides: !!opt['approve-overrides'],
      staleResolutions: opt.stale ? jsonArg(opt.stale, '--stale') : {},
      at: opt.at,
    });
    const policyFile = F.exportPolicyFile(result.table);
    const report = {
      ok: true,
      command: 'accept',
      base: identity(table),
      policy: identity(result.table),
      changeSet: result.changeSet,
      amendmentHash: result.record.hash,
    };
    if (opt['policy-out']) report.policyFile = writeOut(opt['policy-out'], policyFile, opt, 'policy file'); else report.policyFileContent = policyFile;
    if (opt['amendment-out']) report.amendmentFile = writeOut(opt['amendment-out'], result.record, opt, 'amendment'); else report.amendment = result.record;
    return { report, code: 0 };
  },

  review(pos) {
    const base = loadPolicy(pos[0], 'base-policy').table;
    const candidate = loadPolicy(pos[1], 'candidate-policy').table;
    const r = F.reviewEdit(base, candidate);
    return { report: { ok: r.accepted, command: 'review', base: identity(base), candidate: identity(candidate), ...r }, code: r.accepted ? 0 : 1 };
  },

  policy(pos, opt) {
    const { table } = loadPolicy(pos[0]);
    const file = F.exportPolicyFile(table);
    const report = { ok: true, command: 'policy', ...identity(table), rows: table.rows.length, precedents: table.precedents.length };
    let code = 0;
    if (opt.link) {
      const named = F.parsePolicyLink(opt.link);
      report.linkMatches = named === file.id;
      if (!report.linkMatches) { report.ok = false; report.namedId = named; code = 1; }
    }
    if (opt.out) report.file = writeOut(opt.out, file, opt, 'policy file');
    return { report, code };
  },

  verify(pos, opt) {
    if (!pos[0]) throw new UsageError('verify needs a <file> to check.');
    const doc = readJsonFile(pos[0], 'file');
    const kind = { [F.VERDICT_FILE]: 'verdict', [F.AMENDMENT_FILE]: 'amendment', [F.CASE_FILE]: 'case', [F.POLICY_FILE]: 'policy' }[doc?.format];
    if (!kind) fail('unknown-file', `"${pos[0]}" is not a finite verdict, amendment, case or policy file.`);
    const limit = limitOf(opt, F.DEFAULT_LIMIT);
    const needPolicy = () => { if (!opt.policy) throw new UsageError(`Verifying a ${kind} needs --policy (the policy file or table it was made on).`); };
    const done = (ok, extra) => ({ report: { ok, command: 'verify', kind, file: pos[0], ...extra }, code: ok ? 0 : 1 });
    if (kind === 'policy') {
      try { F.openPolicyFile(doc, { link: opt.link }); } catch (e) {
        if (e instanceof F.FiniteError && ['policy-altered', 'link-mismatch', 'invalid-table'].includes(e.code)) return done(false, { problems: [{ code: e.code, message: e.message, ...e.details }] });
        throw e;
      }
      return done(true, { id: doc.id, link: doc.link });
    }
    needPolicy();
    let policy;
    try { policy = loadPolicy(opt.policy, 'policy').table; } catch (e) {
      if (e instanceof F.FiniteError && ['policy-altered', 'invalid-table'].includes(e.code)) return done(false, { problems: [{ code: e.code, message: e.message }] });
      throw e;
    }
    if (kind === 'verdict') {
      const r = F.verifyVerdict(doc, policy);
      return done(r.ok, { facts: doc.facts, recordedOutcome: doc.outcome, checks: r.checks });
    }
    if (kind === 'amendment') {
      const r = F.replayAmendment(doc, policy);
      return done(r.ok, { baseId: doc.baseId, candidateId: doc.candidateId, checks: r.checks });
    }
    const r = F.openCaseFile(doc, { policy, link: opt.link, limit });
    return done(r.ok, r.ok ? { answers: r.answers, interview: r.interview } : { problems: r.problems });
  },
};

// ---- Main ---------------------------------------------------------------------

function nodeOk() {
  const [maj, min] = process.versions.node.split('.').map(Number);
  return maj > 22 || (maj === 22 && min >= 12);
}

function errorReport(e) {
  const details = { ...e.details };
  if (Array.isArray(details.diagnostics)) details.diagnostics = details.diagnostics.filter((d) => d.severity === 'error').slice(0, 20);
  return { ok: false, error: { code: e.code, message: e.message, details } };
}

export function main(argv) {
  const out = (o) => process.stdout.write(`${JSON.stringify(o, null, 2)}\n`);
  try {
    if (!nodeOk()) fail('unsupported-node', `finite needs Node 22.12 or newer; this is ${process.versions.node}. Install a newer Node and retry.`);
    const [cmd, ...rest] = argv;
    if (cmd === undefined) { process.stdout.write(usage()); return 2; }
    if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
      if (rest[0] && !COMMANDS[rest[0]]) throw new UsageError(`No command "${rest[0]}". Run "finite help".`);
      process.stdout.write(usage(rest[0])); return 0;
    }
    if (cmd === '--version' || cmd === 'version') {
      process.stdout.write(`${JSON.parse(readFileSync(resolve(HERE, 'package.json'), 'utf8')).version}\n`); return 0;
    }
    if (!COMMAND_IMPL[cmd]) throw new UsageError(`Unknown command "${cmd}". Run "finite help".`);
    if (rest.includes('--help') || rest.includes('-h')) { process.stdout.write(usage(cmd)); return 0; }
    const { pos, opt } = parseArgs(rest, allowedOf(cmd));
    const { report, code } = COMMAND_IMPL[cmd](pos, opt);
    out(report);
    return code;
  } catch (e) {
    if (!(e instanceof F.FiniteError)) {
      process.stderr.write(`${JSON.stringify({ ok: false, error: { code: 'internal', message: e.message } }, null, 2)}\n`);
      return 2;
    }
    process.stderr.write(`${JSON.stringify(errorReport(e), null, 2)}\n`);
    return 2;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
