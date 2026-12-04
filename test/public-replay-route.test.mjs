// The root `replay` and `typed-replay` commands for a public typed review: one routed verification, one recomputation, and
// only the modules that verification needs. Nothing here changes what the commands answer; the answers are compared with an
// independent direct replay (typed/public-review replayTypedReceipt) of the same receipt.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = path.join(ROOT, 'bin', 'as-promised.mjs');
const made = [];
const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), 'pe-replay-route-')); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const lib = (...p) => import(pathToFileURL(path.join(ROOT, ...p)).href);

function run(argv, { cwd, env } = {}) {
  const r = spawnSync(process.execPath, [ENTRY, ...argv], { cwd, encoding: 'utf8', env: env ? { ...process.env, ...env } : process.env });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, out: () => JSON.parse(r.stdout), error: () => JSON.parse(r.stderr).error };
}
const put = (cwd, name, value) => writeFileSync(path.join(cwd, name), typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
const read = (cwd, name) => JSON.parse(readFileSync(path.join(cwd, name), 'utf8'));

/** before/after/broad/profile of the first registered example, and sealed receipts for the passing and the failing review. */
function receipts() {
  const cwd = tmp();
  const name = run(['typed-example'], { cwd }).out()[0].name;
  for (const section of ['before', 'after', 'broad', 'profile']) put(cwd, `${section}.json`, run(['typed-example', name, section], { cwd }).stdout);
  put(cwd, 'pass.json', run(['typed-seal', 'before.json', 'after.json', 'profile.json'], { cwd }).stdout);
  put(cwd, 'fail.json', run(['typed-seal', 'before.json', 'broad.json', 'profile.json'], { cwd }).stdout);
  return cwd;
}

test('one verification of a public typed review replays the receipt once and answers what the direct replay says', async () => {
  const cwd = receipts();
  const P = await lib('typed', 'public-review.mjs');
  const { dispatchPublic } = await lib('bin', 'public-entry.mjs');
  for (const [file, passes] of [['pass.json', true], ['fail.json', false]]) {
    const receipt = read(cwd, file);
    const direct = P.replayTypedReceipt(receipt);
    assert.equal(direct.ok, true);
    for (const word of ['typed-replay', 'replay']) {
      P.clearReviewCache();
      const r = await dispatchPublic([word, file], { cwd });
      const stats = P.reviewCacheStats();
      assert.equal(stats.hits + stats.misses, 1, `${word} ${file}: the receipt's policy pair is prepared once, so the review ran once`);
      assert.equal(r.exit, passes ? 0 : 1, `${word} ${file}`);
      const out = JSON.parse(r.stdout);
      assert.equal(out.verified, true);
      assert.equal(out.fingerprint, receipt.fingerprint);
      if (word === 'replay') {
        assert.equal(out.kind, 'calculation');
        assert.deepEqual(out.evidence, direct.report);
      } else {
        // the default answer is exactly the verified envelope, for an approval and a denial alike
        assert.deepEqual(Object.keys(out), ['verified', 'fingerprint', 'report']);
        assert.deepEqual(out.report, direct.report);
        // --diagnostics adds the review engine's own diagnostics from the same replay; the report is the same
        const withDiagnostics = await dispatchPublic([word, file, '--diagnostics'], { cwd });
        assert.equal(withDiagnostics.exit, passes ? 0 : 1, `${word} ${file} --diagnostics`);
        const full = JSON.parse(withDiagnostics.stdout);
        assert.deepEqual(Object.keys(full), ['verified', 'fingerprint', 'report', 'native']);
        assert.deepEqual(full.report, out.report);
        assert.deepEqual(Object.keys(full.native), ['ok', 'fingerprintValid', 'mismatches', 'passed', 'evidenceDigest', 'engines', 'checks']);
        const { ok, fingerprintValid, mismatches, passed, evidenceDigest } = direct;
        assert.deepEqual({ ...full.native, engines: undefined, checks: undefined }, { ok, fingerprintValid, mismatches, passed, evidenceDigest, engines: undefined, checks: undefined });
        assert.deepEqual(full.native.engines, ['typed/public-review']);
        assert.deepEqual(full.native.checks.map((c) => [c.name, c.ok]), [['shape', true], ['fingerprint', true], ['evidence', true]]);
      }
    }
  }
});

test('a replay is still a recomputation: an edited report with a refreshed fingerprint and a changed verifier are refused', async () => {
  const cwd = receipts();
  const P = await lib('typed', 'public-review.mjs');
  const forged = read(cwd, 'pass.json');
  forged.report.passed = !forged.report.passed;
  forged.fingerprint = P.receiptFingerprint(forged);
  put(cwd, 'forged.json', forged);
  const verifier = read(cwd, 'pass.json');
  verifier.verifier = 'someone/else';
  verifier.fingerprint = P.receiptFingerprint(verifier);
  put(cwd, 'verifier.json', verifier);
  for (const file of ['forged.json', 'verifier.json']) {
    for (const word of ['typed-replay', 'replay']) {
      const r = run([word, file], { cwd });
      assert.equal(r.status, 1, `${word} ${file}: ${r.stderr}`);
      assert.equal(r.error().code, 'replay-refused');
    }
  }
  assert.equal(run(['typed-replay', 'pass.json', 'before.json'], { cwd }).status, 2, 'a review carries its own policies');
  assert.equal(run(['replay', 'pass.json', 'before.json'], { cwd }).status, 2);
  assert.equal(run(['typed-replay', 'missing.json'], { cwd }).error().code, 'file-not-found');
});

// Records every local module a process loads. Passed as `--import`; the list is written to $LOOM_MODULE_LIST at exit.
const RECORD = `data:text/javascript,${encodeURIComponent(`
import { registerHooks } from 'node:module';
import { writeFileSync } from 'node:fs';
const seen = [];
registerHooks({ load(url, ctx, next) { if (url.startsWith('file:')) seen.push(url); return next(url, ctx); } });
process.on('exit', () => writeFileSync(process.env.LOOM_MODULE_LIST, JSON.stringify(seen)));
`)}`;

function modulesLoaded(cwd, argv) {
  const list = path.join(cwd, `modules-${argv.join('_').replace(/\W/g, '')}.json`);
  const r = spawnSync(process.execPath, ['--import', RECORD, ENTRY, ...argv], { cwd, encoding: 'utf8', env: { ...process.env, LOOM_MODULE_LIST: list } });
  return { status: r.status, files: JSON.parse(readFileSync(list, 'utf8')).map((u) => path.relative(ROOT, fileURLToPath(u)).replaceAll('\\', '/')) };
}

test('replaying a public typed review loads neither the finite engines, the web codecs, the expense ledger nor the workspace library', () => {
  const cwd = receipts();
  for (const word of ['typed-replay', 'replay']) {
    const { status, files } = modulesLoaded(cwd, [word, 'pass.json']);
    assert.equal(status, 0);
    const unwanted = files.filter((f) => /^(workspace|expenses|finite|calculations|interchange|power|catalog|typed-workflows)\//.test(f)
      || /^web\/(?!public\/js\/features\/replay-compat-engine\.mjs$)/.test(f) || f === 'replay-compat/src/index.mjs' || f === 'replay-compat/src/engines.mjs' || f === 'src/audit.mjs');
    assert.deepEqual(unwanted, [], `${word} imported modules a typed review does not need`);
    assert.ok(files.includes('typed/public-review.mjs'));
    assert.ok(files.length <= 32, `${word} loaded ${files.length} local modules`);
  }
});

test('any other receipt still takes the complete replay-compat set', () => {
  const cwd = receipts();
  const { status, files } = modulesLoaded(cwd, ['replay', path.join(ROOT, 'samples', 'previous.review.json')]);
  assert.ok([0, 1, 2].includes(status));
  assert.ok(files.includes('replay-compat/src/index.mjs'), 'a finite review receipt needs the engines');
});
