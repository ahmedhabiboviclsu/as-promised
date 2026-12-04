// `loom-integrate verify`: check an installed guard in a consuming project.
// It reads files, runs the installed hook with synthetic events and, when asked,
// runs the read-only recipe calls against the Power server. It writes nothing,
// uses no network and creates no git state.
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { DEFAULT_DRAFT_DIR, EXIT, REASON } from '../runtime/codes.mjs';
import { checkMcp, loadRecipes } from './mcp-check.mjs';
import { GUARD_RUNTIME, guardOptions, RECIPES_DIR, runtimeSources, SetupError, sha256, loomVersion } from './setup.mjs';

export const SCHEMA = 'loom.verify/1';
const HOOK_FILE = '.kiro/hooks/loom-workflow-guard.json';
const MATCHERS = new Set(['write', 'fs_write', '*', '.*']);
const short = (h) => String(h).slice(0, 12);
const check = (id, status, code, message, details) => ({ id, status, code, message, ...(details ? { details } : {}) });
const slashed = (e) => e.replace(/\\/g, '/');
const covers = (list, entry) => {
  const e = slashed(entry).toLowerCase();
  return (list || []).some((x) => {
    const y = slashed(x).toLowerCase();
    return y.endsWith('/') ? e.startsWith(y) : y === e;
  });
};

function readJson(file) {
  try { return { value: JSON.parse(readFileSync(file, 'utf8')) }; } catch (e) { return { error: e.message }; }
}

/** Run the installed hook with one synthetic event, the way Kiro does (JSON on stdin, project root as cwd). */
function probe(root, event) {
  const input = typeof event === 'string' ? event : JSON.stringify(event);
  const env = Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'USERPROFILE'].filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));
  const r = spawnSync(process.execPath, ['loom/guard/guard-hook.mjs'], { cwd: root, input, encoding: 'utf8', env, timeout: 15000 });
  return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
}
const writeEvent = (root, p, name = 'PreToolUse', tool = 'fs_write') => ({ hook_event_name: name, cwd: root, session_id: 'loom-verify', tool_name: tool, tool_input: { command: 'create', path: p, file_text: '' } });
const probeFile = (entry) => (entry.endsWith('/') ? `${entry}loom-verify-probe.json` : entry);

/**
 * @param {{target:string, policyPath?:string, protect?:string[], draftDir?:string, mcp?:boolean, powerDir?:string, recipesDir?:string, loomRoot?:string}} o
 */
export async function verify(o) {
  if (typeof o.target !== 'string' || o.target === '') throw new SetupError('--target is required');
  const abs = path.resolve(o.target);
  if (!existsSync(abs) || !lstatSync(abs).isDirectory()) throw new SetupError(`target is not an existing directory: ${abs}`);
  const root = realpathSync.native(abs);
  const loomRoot = o.loomRoot ?? path.resolve(RECIPES_DIR, '..', '..');
  const opts = guardOptions({ policyPath: o.policyPath, protect: o.protect ?? [], draftDir: o.draftDir ?? DEFAULT_DRAFT_DIR });
  const checks = [];
  const at = (rel) => path.join(root, ...rel.split('/'));

  // 1. files
  const required = [...GUARD_RUNTIME.map((n) => `loom/guard/${n}`), 'loom/guard/policy.json', 'loom/guard/config.json', HOOK_FILE];
  const missing = required.filter((r) => !existsSync(at(r)));
  if (missing.length === required.length) {
    checks.push(check('files', 'fail', 'guard-not-installed', 'No guard files found. Run: loom-integrate setup --target <project> --kiro-guard --apply'));
    return finish(root, checks, false);
  }
  if (missing.length) {
    checks.push(check('files', 'fail', 'missing-file', `Missing: ${missing.join(', ')}. Existing files are never overwritten, so copy the missing ones from a fresh setup.`, { missing }));
    return finish(root, checks, false);
  }
  checks.push(check('files', 'pass', 'present', 'All guard files are present.'));

  // 2. drift of the runtime copies against this checkout
  const src = runtimeSources();
  const man = existsSync(at('loom/guard/manifest.json')) ? readJson(at('loom/guard/manifest.json')) : { error: 'missing' };
  if (man.error) checks.push(check('manifest', 'warn', 'manifest-missing', 'loom/guard/manifest.json is missing, so drift can only be compared with this checkout.'));
  const drift = [];
  for (const n of GUARD_RUNTIME) {
    const rel = `loom/guard/${n}`;
    const installed = sha256(readFileSync(at(rel), 'utf8'));
    const source = sha256(src[n]);
    if (installed === source) continue;
    const recorded = man.value?.files?.[rel];
    let why = 'differs from this checkout';
    let kind = 'differs-from-source';
    if (recorded && installed === recorded) { why = `is the older copy installed from As Promised ${man.value.loomVersion ?? 'unknown'}; this checkout is ${loomVersion() ?? 'unknown'} and has changed it`; kind = 'source-newer'; }
    else if (recorded) { why = 'was edited after it was installed'; kind = 'edited-since-install'; }
    drift.push({ file: rel, kind, installed: short(installed), source: short(source), recorded: recorded ? short(recorded) : null });
    checks.push(check(`drift:${rel}`, 'fail', 'source-drift', `${rel} ${why} (installed ${short(installed)}, source ${short(source)}). Existing files are not overwritten: copy it from integration/runtime/ after reviewing, then update loom/guard/manifest.json.`, drift.at(-1)));
  }
  if (drift.length === 0) checks.push(check('drift', 'pass', 'current', 'The installed guard runtime matches this checkout.'));

  // 3. config and policy are readable
  const cfg = readJson(at('loom/guard/config.json'));
  const pol = readJson(at('loom/guard/policy.json'));
  if (cfg.error || pol.error) {
    checks.push(check('config', 'fail', REASON.badSetup, `Unusable guard files: ${cfg.error ?? pol.error}. The hook blocks every edit until this is fixed.`));
    return finish(root, checks, false);
  }
  const config = cfg.value;

  // 4. hook definition and opt-in toggle
  const hookDef = readJson(at(HOOK_FILE));
  const hook = hookDef.value?.hooks?.find((h) => String(h?.action?.command).includes('guard-hook.mjs'));
  if (!hook) checks.push(check('hook', 'fail', 'hook-not-defined', `${HOOK_FILE} has no hook that runs guard-hook.mjs.`));
  else {
    const problems = [];
    if (String(hook.trigger).toLowerCase() !== 'pretooluse') problems.push(`trigger is ${JSON.stringify(hook.trigger)}, expected PreToolUse`);
    if (!MATCHERS.has(hook.matcher)) problems.push(`matcher ${JSON.stringify(hook.matcher)} does not select write tools (use "write")`);
    if (problems.length) checks.push(check('hook', 'fail', 'hook-misconfigured', problems.join('; ')));
    else if (hook.enabled === false) checks.push(check('hook', 'warn', 'guard-disabled', 'The hook is switched off ("enabled": false). Nothing is guarded until it is set back to true.'));
    else checks.push(check('hook', 'pass', 'enabled', 'The hook is enabled for write tools on PreToolUse.'));
  }

  // 5. required protections are registered in the config
  const protectedWanted = opts.protectedSet;
  const controlWanted = opts.template.controlFiles;
  const lacking = protectedWanted.filter((p) => !covers(config.protectedExpectations, p));
  const lackingControl = controlWanted.filter((p) => !covers(config.controlFiles, p));
  for (const p of lacking) checks.push(check(`protect:${p}`, 'fail', 'missing-protection', `${p} is not protected. Add ${JSON.stringify(p)} to protectedExpectations in loom/guard/config.json.`));
  for (const p of lackingControl) checks.push(check(`control:${p}`, 'fail', 'missing-control-file', `${p} is not a guard file. Add ${JSON.stringify(p)} to controlFiles in loom/guard/config.json.`));
  if (!lacking.length && !lackingControl.length) checks.push(check('protections', 'pass', 'registered', `Protected: ${protectedWanted.join(', ')}. Guard files: ${controlWanted.join(', ')}.`));
  const draftAreas = config.draftAreas ?? [];
  const clash = draftAreas.filter((d) => [...(config.protectedExpectations ?? []), ...(config.controlFiles ?? [])].some((p) => covers([p], d) || covers([d], p)));
  checks.push(clash.length
    ? check('drafts', 'fail', 'draft-overlaps-protected', `Draft area ${clash.join(', ')} overlaps an approved or guard path. Drafts must stay apart from approved files.`)
    : check('drafts', 'pass', 'separate', `Draft area ${draftAreas.join(', ') || '(none)'} is separate from approved files.`));

  // 6. behavior: the installed hook itself, with synthetic events
  const probes = [];
  const add = (id, event, wantExit, wantCode, level = 'fail') => probes.push({ id, event, wantExit, wantCode, level });
  for (const p of protectedWanted) add(`probe:protected:${p}`, writeEvent(root, probeFile(p)), EXIT.BLOCK, REASON.protected_expectation);
  add('probe:protected:upper-case', writeEvent(root, probeFile(protectedWanted[0]).toUpperCase()), EXIT.BLOCK, REASON.protected_expectation);
  for (const c of controlWanted) add(`probe:control:${c}`, writeEvent(root, probeFile(c)), EXIT.BLOCK, REASON.control_file);
  add('probe:ordinary', writeEvent(root, 'src/loom-verify-probe.js'), EXIT.OK, REASON.other);
  add('probe:ordinary-lower-camel-event', writeEvent(root, 'docs/loom-verify-probe.md', 'preToolUse'), EXIT.OK, REASON.other);
  if (draftAreas[0]) add('probe:draft', writeEvent(root, probeFile(draftAreas[0])), EXIT.OK, REASON.draft);
  if (config.teamSettings?.[0]) add('probe:team-setting', writeEvent(root, config.teamSettings[0]), EXIT.OK, REASON.team_setting);
  add('probe:no-path', { hook_event_name: 'PreToolUse', cwd: root, tool_name: 'fs_write', tool_input: { command: 'create' } }, EXIT.BLOCK, REASON.noPath);
  add('probe:unreadable-event', '{not json', EXIT.BLOCK, REASON.badEvent);
  add('probe:read-only-mcp-tool', { hook_event_name: 'PreToolUse', cwd: root, tool_name: '@loom/check_promises', tool_input: {} }, EXIT.OK, REASON.readOnlyTool, 'warn');
  for (const pr of probes) {
    const r = probe(root, pr.event);
    // An allowed edit prints its code on stdout only when the policy authorizes; a deferred one prints nothing.
    const text = `${r.out}${r.err}`;
    const codeSeen = pr.wantExit === EXIT.BLOCK ? text.includes(pr.wantCode) : true;
    if (r.code === pr.wantExit && codeSeen) checks.push(check(pr.id, 'pass', pr.wantCode, `exit ${r.code}`));
    else checks.push(check(pr.id, pr.level, pr.wantExit === EXIT.BLOCK ? 'not-blocked' : 'wrongly-blocked',
      `expected exit ${pr.wantExit} (${pr.wantCode}), got ${r.code}. ${text.trim().split('\n')[0] ?? ''}`.trim()));
  }

  // 7. optional: read-only MCP operations through recipes
  let cannotRun = false;
  if (o.mcp) {
    const powerDir = path.resolve(o.powerDir ?? path.join(loomRoot, 'power'));
    const projectRecipes = path.join(root, 'loom', 'recipes');
    const recipesDir = path.resolve(o.recipesDir ?? (existsSync(projectRecipes) ? projectRecipes : RECIPES_DIR));
    const { recipes, problems } = loadRecipes(recipesDir);
    for (const p of problems) checks.push(check('recipes', 'fail', 'recipe-invalid', p));
    if (recipes.length === 0 && problems.length === 0) checks.push(check('recipes', 'fail', 'no-recipes', `No recipes in ${recipesDir}.`));
    if (recipes.length) {
      const r = await checkMcp({ serverPath: path.join(powerDir, 'server', 'index.mjs'), cwd: root, recipes, readOnlyTools: config.readOnlyTools ?? null });
      checks.push(...r.checks);
      cannotRun = r.cannotRun;
    }
  }
  return finish(root, checks, cannotRun);
}

function finish(root, checks, cannotRun) {
  const failed = checks.some((c) => c.status === 'fail');
  const exit = cannotRun ? EXIT.CANNOT_RUN : failed ? EXIT.FINDING : EXIT.OK;
  return { schema: SCHEMA, target: root, status: failed || cannotRun ? 'fail' : 'pass', exit, checks };
}

export function renderText(r) {
  const lines = [`verify ${r.target}: ${r.status.toUpperCase()} (exit ${r.exit})`];
  for (const c of r.checks) lines.push(`  ${c.status.toUpperCase().padEnd(4)} ${c.code.padEnd(24)} ${c.id}: ${c.message}`);
  return `${lines.join('\n')}\n`;
}

