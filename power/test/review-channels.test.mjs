// review_calculation's two response channels, checked independently through the stdio MCP client.
//
//   * Every request with seed facts (probe_facts_json) publishes, as content[0].text, exactly the ordered document that
//     the CLI's typed-probe reports (typed/public-explore-ordered.mjs). The expected value is computed in this process from
//     this checkout's modules, so the server cannot answer on its own.
//   * The structured channel is native: the legacy rich probe under `probe`, and the review fields (verdict, report) only when
//     an optional profile parses and evaluates. An unusable profile never fails a probe and never invents a verdict.
//   * An ordinary review publishes RV.portableReport(report) as text; structured content keeps the full report and verdict.
//   * Sealed receipts are the bare document in each channel and replay from either one.
// Only the seven allowlisted public examples (PUBLIC_EXAMPLE_NAMES) are used as genuine owner inputs.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { DEFAULT_SERVER, McpStdioClient } from './packed-mcp-client.mjs';
import { repoRoot } from './fixtures.mjs';
import { sdkAccepts } from './schema-validate.mjs';

const req = createRequire(join(repoRoot, 'package.json'));
const load = (rel) => req(join(repoRoot, ...rel.split('/')));
const EX = load('typed/examples-public/index.mjs');
const AR = load('typed/examples-public/archived.mjs');
const ORDERED = load('typed/public-explore-ordered.mjs');
const REVIEW = load('typed/public-review.mjs');
const PROBE = load('typed/public-explore-probe.mjs');

const json = (v) => JSON.stringify(v);
// Expected values are normalized through JSON: the channel is text, so an undefined field is absent on the other side.
const plain = (v) => JSON.parse(JSON.stringify(v));
const same = (actual, expected, message) => assert.deepEqual(actual, plain(expected), message);
const PROBE_FORMAT = 'loom-typed-probe-changes-1';
const ORDERED_KEYS = ['scope', 'tested', 'unchanged', 'changed', 'invalid', 'witnesses', 'errors', 'truncated'];

let tmp;
let client;
const env = () => {
  const e = { ...process.env };
  for (const k of ['LOOM_PROJECT_DIR', 'PRECEDENT_LOOM_RULEBOOKS', 'LOOM_WORKSPACE_DIR', 'LOOM_CATALOG_DIR']) delete e[k];
  return e;
};

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'loom-channels-'));
  client = new McpStdioClient({ serverPath: DEFAULT_SERVER, cwd: tmp, env: env() });
  await client.handshake();
});
after(async () => {
  await client.close();
  rmSync(tmp, { recursive: true, force: true });
});

const listed = new Map();
async function toolOf(name) {
  if (!listed.has(name)) listed.set(name, (await client.listTools()).result.tools.find((t) => t.name === name));
  return listed.get(name);
}
/** The raw MCP result of a successful call, with the SDK-style schema check of its structured channel. */
async function ok(name, args) {
  const r = (await client.callTool(name, args)).result;
  assert.equal(r.isError, false, JSON.stringify(r.content));
  same(sdkAccepts(await toolOf(name), r), [], `${name}: structured channel rejected by the advertised schema`);
  return r;
}
async function refused(name, args) {
  const r = (await client.callTool(name, args)).result;
  assert.equal(r.isError, true, `expected a refusal: ${r.content[0].text.slice(0, 200)}`);
  return JSON.parse(r.content[0].text).error;
}
const textOf = (r) => JSON.parse(r.content[0].text);

const ARCHIVED = (name) => ({ before: AR.loadArchivedPublicExample(name, 'before'), after: AR.loadArchivedPublicExample(name, 'after') });
const customArgs = (name, extra = {}) => {
  const { before: b, after: a } = ARCHIVED(name);
  return { before_json: json(b), after_json: json(a), ...extra };
};

describe('boundary probe: the text is the CLI ordered document for every seed request', () => {
  for (const name of EX.PUBLIC_EXAMPLE_NAMES) {
    test(`${name}: seed-only custom inputs publish the ordered document; the structured channel carries the rich probe and no verdict`, async () => {
      const seed = EX.loadPublicExample(name, 'facts');
      const { before: b, after: a } = ARCHIVED(name);
      const want = ORDERED.probeOrderedTyped(b, a, seed, {});
      const r = await ok('review_calculation', customArgs(name, { probe_facts_json: json(seed) }));
      same(textOf(r), want);
      same(Object.keys(textOf(r)), ORDERED_KEYS);
      const s = r.structuredContent;
      assert.equal(s.probe.format, PROBE_FORMAT);
      same(s.probe, PROBE.probeChangesTyped(b, a, seed, {}), 'the rich probe is the project probe');
      assert.equal(s.verdict, undefined, 'no profile, no verdict');
      assert.equal(s.report, undefined);
      for (const key of ORDERED_KEYS) assert.ok(key in s, `structured keeps ${key}`);
    });

    test(`${name}: the named example probe publishes the same ordered document and keeps the named review`, async () => {
      const seed = EX.loadPublicExample(name, 'facts');
      const { before: b, after: a } = ARCHIVED(name);
      const profile = AR.loadArchivedPublicExample(name, 'profile');
      const r = await ok('review_calculation', { example: name, probe_facts_json: json(seed) });
      same(textOf(r), ORDERED.probeOrderedTyped(b, a, seed, {}));
      const expected = REVIEW.reviewPublicTyped(b, a, profile);
      same(r.structuredContent.report, expected);
      assert.equal(r.structuredContent.verdict, expected.passed ? 'profile-passed' : 'profile-failed');
      assert.equal(r.structuredContent.probe.format, PROBE_FORMAT);
    });
  }

  test('an optional profile that parses and evaluates is kept in the structured channel; the text stays the ordered probe', async () => {
    const { before: b, after: a } = ARCHIVED('library');
    const seed = EX.loadPublicExample('library', 'facts');
    const profile = EX.loadPublicExample('library', 'profile');
    const r = await ok('review_calculation', customArgs('library', { profile_json: json(profile), probe_facts_json: json(seed) }));
    same(textOf(r), ORDERED.probeOrderedTyped(b, a, seed, {}));
    same(r.structuredContent.report, REVIEW.reviewPublicTyped(b, a, profile));
    assert.equal(r.structuredContent.verdict, REVIEW.reviewPublicTyped(b, a, profile).passed ? 'profile-passed' : 'profile-failed');
    assert.equal(r.structuredContent.probe.format, PROBE_FORMAT);
  });

  test('an optional profile that does not parse is ignored: the probe answers, with no verdict and no refusal', async () => {
    const { before: b, after: a } = ARCHIVED('library');
    const seed = EX.loadPublicExample('library', 'facts');
    const r = await ok('review_calculation', customArgs('library', { profile_json: '{not json', probe_facts_json: json(seed), diagnostics: true }));
    same(textOf(r), ORDERED.probeOrderedTyped(b, a, seed, {}));
    assert.equal(r.structuredContent.verdict, undefined);
    assert.equal(r.structuredContent.report, undefined);
    assert.equal(r.structuredContent.probe.format, PROBE_FORMAT);
    assert.equal(r.structuredContent.diagnostics.profile, 'ignored');
    assert.match(r.structuredContent.diagnostics.reason, /profile_json/);
  });

  test('an optional profile that parses but does not evaluate is ignored the same way', async () => {
    const { before: b, after: a } = ARCHIVED('library');
    const seed = EX.loadPublicExample('library', 'facts');
    const badProfile = { mode: 'no-such-mode' };
    assert.throws(() => REVIEW.reviewPublicTyped(b, a, badProfile), 'the fixture profile must be refused by the project review');
    const r = await ok('review_calculation', customArgs('library', { profile_json: json(badProfile), probe_facts_json: json(seed), diagnostics: true }));
    same(textOf(r), ORDERED.probeOrderedTyped(b, a, seed, {}));
    assert.equal(r.structuredContent.verdict, undefined);
    assert.equal(r.structuredContent.diagnostics.profile, 'ignored');
  });

  test('pairs and budgets: the text follows interactions and probe_limit exactly as the CLI does', async () => {
    const { before: b, after: a } = ARCHIVED('reimbursement');
    const seed = EX.loadPublicExample('reimbursement', 'facts');
    for (const [limit, pairs] of [[40, true], [1, false], [256, false]]) {
      const args = customArgs('reimbursement', { probe_facts_json: json(seed), probe_limit: limit, ...(pairs ? { interactions: true } : {}) });
      const r = await ok('review_calculation', args);
      same(textOf(r), ORDERED.probeOrderedTyped(b, a, seed, { pairs, limit }), `limit ${limit} pairs ${pairs}`);
      assert.equal(textOf(r).scope, pairs ? 'one- and two-input boundary probes' : 'one-input boundary probes');
    }
  });

  test('refusals: a seed with a receipt, options without a seed, limits outside 1..256 and a non-object seed', async () => {
    const seed = json(EX.loadPublicExample('library', 'facts'));
    assert.equal((await refused('review_calculation', customArgs('library', { receipt: true, probe_facts_json: seed }))).code, 'INVALID_INPUT');
    for (const extra of [{ interactions: true }, { probe_limit: 5 }, { diagnostics: true }]) {
      assert.equal((await refused('review_calculation', customArgs('library', extra))).code, 'INVALID_INPUT', json(extra));
    }
    for (const bad of [0, -1, 257, 1.5, '4', null]) {
      assert.equal((await refused('review_calculation', customArgs('library', { probe_facts_json: seed, probe_limit: bad }))).code, 'INVALID_INPUT', String(bad));
    }
    for (const good of [1, 256]) {
      const r = await ok('review_calculation', customArgs('library', { probe_facts_json: seed, probe_limit: good }));
      assert.equal(textOf(r).tested <= good, true, String(good));
    }
    assert.equal((await refused('review_calculation', customArgs('library', { probe_facts_json: '[1]' }))).code, 'INVALID_INPUT');
    assert.equal((await refused('review_calculation', { before_json: '{}', probe_facts_json: seed })).code, 'INVALID_INPUT');
  });

  test('refusals without a seed keep their codes: no profile, a bare example form, and a revision on the JSON form', async () => {
    const { before: b, after: a } = ARCHIVED('library');
    assert.equal((await refused('review_calculation', { before_json: json(b), after_json: json(a) })).code, 'INVALID_INPUT');
    assert.equal((await refused('review_calculation', { example: 'library', before_json: '{}' })).code, 'INVALID_INPUT');
    assert.equal((await refused('review_calculation', { before_json: json(b), after_json: json(a), profile_json: json(EX.loadPublicExample('library', 'profile')), revision: 'after' })).code, 'INVALID_INPUT');
  });
});

describe('ordinary review: the text is the portable report; structured content keeps the full report', () => {
  test('a custom profile: text is RV.portableReport(report), structured is the native report and verdict', async () => {
    const { before: b, after: a } = ARCHIVED('library');
    const profile = EX.loadPublicExample('library', 'profile');
    const r = await ok('review_calculation', customArgs('library', { profile_json: json(profile) }));
    const report = REVIEW.reviewPublicTyped(b, a, profile);
    same(textOf(r), REVIEW.portableReport(report));
    same(r.structuredContent.report, report);
    assert.equal(r.structuredContent.verdict, report.passed ? 'profile-passed' : 'profile-failed');
    assert.equal(r.structuredContent.probe, undefined, 'no seed, no probe');
  });

  test('a named example with a failing revision: the portable text lists the failures without the full diagnostics', async () => {
    const r = await ok('review_calculation', { example: 'library', revision: 'broad' });
    const full = r.structuredContent.report;
    assert.equal(r.structuredContent.verdict, 'profile-failed');
    same(textOf(r), REVIEW.portableReport(full));
    assert.ok(full.failures.length > 0, 'the broad revision fails at least one case');
    assert.ok(textOf(r).failures.every((f) => !('source' in f)), 'portable failures carry no engine source text');
  });
});

describe('sealed receipts: the bare document, replayable from either channel', () => {
  test('a named receipt is one document in both channels and replays from each', async () => {
    const r = await ok('review_calculation', { example: 'library', receipt: true });
    assert.equal(r.structuredContent.format, 'loom-typed-receipt-1');
    for (const piped of [r.content[0].text, r.structuredContent]) {
      const replay = await ok('replay_receipt', { receipt_json: typeof piped === 'string' ? piped : json(piped) });
      assert.equal(replay.structuredContent.ok, true);
    }
  });
});
