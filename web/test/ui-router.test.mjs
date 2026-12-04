// Route table and hash parsing for the shell (web/public/js/routes.mjs). Pure code, no browser.
// Covers which panel file opens for each page and each kind of public link, the canonical hash the shell shows,
// and that every panel the table names exists (a pending public panel is allowed to be absent).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ROUTES, SHELL_PATHS, canonicalHash, caseKind, panelModules, parseRoute } from '../public/js/routes.mjs';

const PUBLIC = fileURLToPath(new URL('../public', import.meta.url));
const exists = (module) => existsSync(PUBLIC + module);
const CONSULT_LINK = 'loom-case/v1/interview/eyJib29rIjoiYSJ9/' + 'a'.repeat(64);
const LEGACY_LINK = 'loom-case/v1/eyJmb3JtYXQiOiJ4In0';

const consult = ROUTES.find((r) => r.path === '/consult');
const calculations = ROUTES.find((r) => r.path === '/calculations');
const expenses = ROUTES.find((r) => r.path === '/expenses');

test('/consult opens the public interview; legacy links and the checker keep their own panels', () => {
  assert.equal(consult.module, '/js/features/public-consult.mjs');
  assert.equal(consult.linkModule, '/js/features/replay-compat.mjs');
  const check = ROUTES.find((r) => r.path === '/consult/check');
  assert.equal(check.module, '/js/features/replay-compat.mjs');
  assert.equal(check.nav, undefined, 'the checker is a nav tab');
  assert.equal(check.parent, undefined, 'a parent would highlight two nav items');
  assert.ok(SHELL_PATHS.includes('/consult'));
});

test('a plain consult page and a checker page are parsed to their own routes', () => {
  assert.equal(parseRoute('#/consult').route, consult);
  assert.equal(parseRoute('#/consult/check').route.path, '/consult/check');
  assert.equal(parseRoute('#/consult/check').caseKind, null);
  assert.equal(parseRoute('#/consult?x=1').query, 'x=1');
});

test('an interview link opens consult from a bare hash, after /consult and from any other page', () => {
  for (const hash of [`#${CONSULT_LINK}`, `#/consult#${CONSULT_LINK}`, `#/consult/check#${CONSULT_LINK}`, `#/expenses#${CONSULT_LINK}`, `#/tables#${CONSULT_LINK}`]) {
    const p = parseRoute(hash);
    assert.equal(p.route, consult, hash);
    assert.equal(p.caseKind, 'interview', hash);
    assert.equal(p.fragment, CONSULT_LINK, hash);
  }
});

test('a legacy case link stays with the page it came from and opens that page\'s linkModule', () => {
  const onConsult = parseRoute(`#/consult#${LEGACY_LINK}`);
  assert.equal(onConsult.route, consult);
  assert.equal(onConsult.caseKind, 'case');
  assert.deepEqual(panelModules(consult, onConsult), ['/js/features/replay-compat.mjs']);

  const bare = parseRoute(`#${LEGACY_LINK}`);
  assert.equal(bare.route, consult);
  assert.deepEqual(panelModules(bare.route, bare), ['/js/features/replay-compat.mjs']);

  const onExpenses = parseRoute(`#/expenses#${LEGACY_LINK}`);
  assert.equal(onExpenses.route, expenses, 'a legacy case link on the expense page keeps that page');
  assert.deepEqual(panelModules(expenses, onExpenses), ['/js/features/replay-compat.mjs']);
});

const EXPENSE_LINK = 'loom-case/v1/expense/%7B%22baseline%22%3A%22x%22%7D/' + 'b'.repeat(64);
const expenseModule = '/js/features/expense-panel.mjs';

test('an expense link opens the expense desk wherever it is pasted, never the generic case viewer', () => {
  for (const hash of [`#${EXPENSE_LINK}`, `#/expenses#${EXPENSE_LINK}`, `#/consult#${EXPENSE_LINK}`, `#/tables#${EXPENSE_LINK}`]) {
    const p = parseRoute(hash);
    assert.equal(p.route, expenses, hash);
    assert.equal(p.caseKind, 'expense', hash);
    assert.equal(p.fragment, EXPENSE_LINK, hash);
    assert.deepEqual(panelModules(p.route, p), [expenseModule], hash);
  }
  assert.equal(caseKind(EXPENSE_LINK), 'expense');
});

test('an expense link pasted after another page is shown as the desk link, and the desk link is left alone', () => {
  assert.equal(canonicalHash(`#/consult#${EXPENSE_LINK}`), `#/expenses#${EXPENSE_LINK}`);
  assert.equal(canonicalHash(`#/tables#${EXPENSE_LINK}`), `#/expenses#${EXPENSE_LINK}`);
  assert.equal(canonicalHash(`#/expenses#${EXPENSE_LINK}`), `#/expenses#${EXPENSE_LINK}`);
  assert.equal(canonicalHash(`#${EXPENSE_LINK}`), `#${EXPENSE_LINK}`);
});


test('panelModules: the interview opens the consult module, not the checker', () => {
  const p = parseRoute(`#${CONSULT_LINK}`);
  assert.deepEqual(panelModules(consult, p), ['/js/features/public-consult.mjs']);
  assert.deepEqual(panelModules(consult, parseRoute('#/consult')), ['/js/features/public-consult.mjs']);
});

test('a calculator fragment tries the public calculator, then the native panel', () => {
  const p = parseRoute('#/calculations#consultation/abc');
  assert.equal(p.route, calculations);
  assert.equal(p.fragment, 'consultation/abc');
  assert.deepEqual(panelModules(calculations, p), ['/js/features/public-calculation.mjs', '/js/features/calculation-panel.mjs']);
  // the bare page and a foreign fragment open the public calculator too; it shows the native desk for the foreign one
  assert.deepEqual(panelModules(calculations, parseRoute('#/calculations')), ['/js/features/public-calculation.mjs', '/js/features/calculation-panel.mjs']);
  assert.deepEqual(panelModules(calculations, parseRoute('#/calculations#consultations-are-not-this')), ['/js/features/public-calculation.mjs', '/js/features/calculation-panel.mjs']);
});

test('the shell shows an interview link as the bare link, and leaves every other hash alone', () => {
  assert.equal(canonicalHash(`#/consult#${CONSULT_LINK}`), `#${CONSULT_LINK}`);
  assert.equal(canonicalHash(`#/expenses#${CONSULT_LINK}`), `#${CONSULT_LINK}`);
  assert.equal(canonicalHash(`#${CONSULT_LINK}`), `#${CONSULT_LINK}`);
  assert.equal(canonicalHash('#/consult'), '#/consult');
  assert.equal(canonicalHash('#main'), '#main');
  assert.equal(canonicalHash(`#/consult#${LEGACY_LINK}`), `#/consult#${LEGACY_LINK}`);
  assert.equal(canonicalHash(''), '');
});

test('caseKind tells interview links, other case links and everything else apart', () => {
  assert.equal(caseKind(CONSULT_LINK), 'interview');
  assert.equal(caseKind(LEGACY_LINK), 'case');
  assert.equal(caseKind('consult'), null);
  assert.equal(caseKind(undefined), null);
});

test('route table: every panel named by a route exists, except a pending public calculator', () => {
  for (const r of ROUTES) {
    assert.ok(exists(r.module), `${r.path} native panel ${r.module}`);
    if (r.linkModule) assert.ok(exists(r.linkModule), `${r.path} linkModule ${r.linkModule}`);
    for (const f of r.fragmentModules ?? []) {
      // Fragment routes use a feature module path and a slash-terminated prefix.
      assert.match(f.module, /^\/js\/features\//);
      assert.equal(f.prefix.endsWith('/'), true, f.prefix);
    }
  }
});

test('route table: paths are unique and each one is served as the shell', () => {
  const paths = ROUTES.map((r) => r.path);
  assert.equal(new Set(paths).size, paths.length);
  for (const r of ROUTES) assert.ok(SHELL_PATHS.includes(`/${r.path.split('/')[1]}`), r.path);
});

// The mount document is the contract between the shell and the panels. A route, panel file or feature file that
// the document does not name, or names but does not exist, is stale.
const DOC = readFileSync(new URL('../FEATURE-MOUNTS.md', import.meta.url), 'utf8');
const NOT_DELIVERED = new Set();

test('FEATURE-MOUNTS.md names every route, its panel files and the consult API', () => {
  for (const r of ROUTES) {
    assert.ok(DOC.includes(`#${r.path}`), `route ${r.path} is missing from the document`);
    for (const m of [r.module, r.linkModule, ...(r.fragmentModules ?? []).map((f) => f.module)].filter(Boolean)) {
      const doc = m.replace(/^\/js\//, 'public/js/');
      assert.ok(DOC.includes(doc), `${doc} is missing from the document`);
    }
  }
  assert.ok(DOC.includes('`#/calculations#consultation/...`'), 'the calculator fragment route is documented');
  assert.ok(DOC.includes("`/api/consult/*`") && DOC.includes('public-consult-api.mjs'), 'the consult API mount is documented');
});

test('every web or public file the document names exists, except a panel that is not delivered yet', () => {
  const named = new Set(DOC.match(/(?:web\/)?(?:public\/js\/[\w./-]+\.mjs|features\/[\w.-]+\.mjs|PUBLIC-CONSULT-HANDOFF\.md)/g) ?? []);
  assert.ok(named.size > 0);
  for (const name of named) {
    if (NOT_DELIVERED.has(name)) continue;
    const file = name.startsWith('web/') ? name : name.startsWith('features/') ? `web/${name}` : `web/public/${name.startsWith('public/') ? name.slice('public/'.length) : name}`;
    assert.ok(existsSync(new URL(`../../${file}`, import.meta.url)), `${name} is named in the document but ${file} does not exist`);
  }
});

