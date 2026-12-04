// Named profiles. A profile says which files in a project are policy files the report reviews: its footprint.
// Profiles are data. The report reads them from this module, never from the head revision, so a pull request
// cannot change the rules by which it is reviewed.
import { safePath } from './util.mjs';

const NAME = '[A-Za-z0-9][A-Za-z0-9._-]*';
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const PROFILES = Object.freeze({
  legacy: Object.freeze({
    name: 'legacy',
    title: 'Legacy layout: checked finite rulebooks with companion Markdown, and calculation policies with review files',
    // <prefix>/rulebooks/<name>.json is a finite checked document (or raw finite book); its source is <prefix>/policies/<name>.md.
    rulebook: Object.freeze({ dir: 'rulebooks', sourceDir: 'policies', sourceExt: '.md' }),
    // <prefix>/calculation-policies/<name>.json is a native or loom-typed-1 policy; its profile is <name>.review.json beside it.
    calculation: Object.freeze({ dir: 'calculation-policies', reviewSuffix: '.review.json', ratesSuffix: '.rates.csv' }),
  }),
});

export const profileNames = () => Object.keys(PROFILES);
export const getProfile = (name) => (typeof name === 'string' && Object.hasOwn(PROFILES, name) ? PROFILES[name] : null);

/** One line per kind of file the profile covers, for the report. */
export function footprintRows(profile) {
  const r = profile.rulebook, c = profile.calculation;
  return [
    { kind: 'finite rulebook', files: [`${r.dir}/<name>.json`, `${r.sourceDir}/<name>${r.sourceExt}`], note: 'checked document, raw finite book or book with source; the quotes are checked against the Markdown' },
    { kind: 'calculation policy', files: [`${c.dir}/<name>.json`, `${c.dir}/<name>${c.reviewSuffix}`, `${c.dir}/<name>${c.ratesSuffix}`], note: 'native calculation dialect (calc-cases/1) or public typed loom-typed-1 (mode and cases); the rates CSV is optional evidence' },
  ];
}

/**
 * Group the paths of two revisions into subjects. A subject is one rulebook (json + Markdown) or one
 * calculation policy (json + review file). Paths may sit under any folder prefix (for example catalog/rulebooks/).
 * Returns [{kind, name, key, paths:{...}}] sorted by key. `paths` lists every file of the subject, present or not.
 */
export function subjectsOf(profile, basePaths, headPaths) {
  const all = [...new Set([...basePaths, ...headPaths])].filter(safePath).sort();
  const rb = new RegExp(`^(?:(.+)/)?${esc(profile.rulebook.dir)}/(${NAME})\\.json$`);
  const sourceRe = new RegExp(`^(?:(.+)/)?${esc(profile.rulebook.sourceDir)}/(${NAME})${esc(profile.rulebook.sourceExt)}$`);
  const calc = new RegExp(`^(?:(.+)/)?${esc(profile.calculation.dir)}/(${NAME})\\.json$`);
  const suffix = profile.calculation.reviewSuffix;
  const ratesSuffix = profile.calculation.ratesSuffix;
  const ratesRe = new RegExp(`^(?:(.+)/)?${esc(profile.calculation.dir)}/(${NAME})${esc(ratesSuffix)}$`);
  const subjects = new Map();
  const put = (kind, key, name, paths, rates) => { if (!subjects.has(key)) subjects.set(key, { kind, name, key, paths, ...(rates ? { rates } : {}) }); };

  // The optional rates CSV sits beside its policy: <prefix>/calculation-policies/<name>.rates.csv.
  const ratesOf = (policyPath, name) => {
    const slash = policyPath.lastIndexOf('/');
    return `${slash < 0 ? '' : policyPath.slice(0, slash + 1)}${name}${ratesSuffix}`;
  };
  for (const p of all) {
    let m = rb.exec(p);
    if (m) {
      const prefix = m[1] ? `${m[1]}/` : '';
      put('rulebook', p, m[2], { json: p, source: `${prefix}${profile.rulebook.sourceDir}/${m[2]}${profile.rulebook.sourceExt}` });
      continue;
    }
    m = calc.exec(p);
    if (m) {
      const prefix = m[1] ? `${m[1]}/` : '';
      const dir = `${prefix}${profile.calculation.dir}`;
      if (p.endsWith(suffix)) {
        const stem = p.slice(0, -suffix.length);
        const name = m[2].replace(/\.review$/, '');
        put('calculation', `${stem}.json`, name, { policy: `${stem}.json`, review: p }, ratesOf(p, name));
      } else put('calculation', p, m[2], { policy: p, review: `${dir}/${m[2]}${suffix}` }, ratesOf(p, m[2]));
      continue;
    }
    m = ratesRe.exec(p);
    if (m) {
      const prefix = m[1] ? `${m[1]}/` : '';
      const dir = `${prefix}${profile.calculation.dir}`;
      put('calculation', `${dir}/${m[2]}.json`, m[2], { policy: `${dir}/${m[2]}.json`, review: `${dir}/${m[2]}${suffix}` }, p);
    }
  }
  // A Markdown file with no rulebook on either side is outside the footprint. One whose rulebook exists is part of it.
  const inFootprint = new Set();
  for (const s of subjects.values()) { for (const f of Object.values(s.paths)) inFootprint.add(f); if (s.rates) inFootprint.add(s.rates); }
  const orphans = all.filter((p) => sourceRe.test(p) && !inFootprint.has(p));
  return { subjects: [...subjects.values()].sort((a, b) => (a.key < b.key ? -1 : 1)), orphans, inFootprint };
}
