// Digest and verification for saved reviews.
// `loomKit` is self-contained so the offline review file can embed it with
// Function.prototype.toString() and run the very same checks as the app.
// It makes no policy decisions: the recalculation is delegated to the engine
// (src/audit.mjs) that is passed in.
export function loomKit(sha) {
  const canon = (v) => {
    if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
    if (v && typeof v === 'object') {
      return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
    }
    return JSON.stringify(v === undefined ? null : v);
  };
  const strip = (t) => (t.charCodeAt(0) === 0xfeff ? t.slice(1) : t);
  const digest = (d) => sha(canon({
    format: d.format,
    title: d.title,
    createdAt: d.createdAt,
    reviewer: d.reviewer,
    engineSha: d.engine && d.engine.sha256,
    previousSha: d.previousSha,
    laterSha: d.laterSha,
    report: d.report,
    earlier: d.earlier,
    decisions: d.decisions,
    parentDigest: d.parentDigest || null,
  }));
  const recompute = (engine, d) =>
    engine.preparePolicy(JSON.parse(strip(d.laterText))).audit(JSON.parse(strip(d.previousText)));

  // Returns { ok, checks:[{id, level:'ok'|'warn'|'fail', message}], recomputed }.
  const verify = (d, engine, opts) => {
    const options = opts || {};
    const checks = [];
    const add = (id, level, message) => checks.push({ id, level, message });
    let recomputed = null;
    if (!d || typeof d !== 'object' || typeof d.previousText !== 'string' || typeof d.laterText !== 'string') {
      add('shape', 'fail', 'The file does not contain a saved review.');
      return { ok: false, checks, recomputed };
    }
    if (digest(d) === d.digest) add('digest', 'ok', 'Saved answers match the file fingerprint.');
    else add('digest', 'fail', 'Saved answers do not match the file fingerprint. The file was changed after it was saved.');

    const prevOk = sha(d.previousText) === d.previousSha;
    const laterOk = sha(d.laterText) === d.laterSha;
    if (prevOk && laterOk) add('sources', 'ok', 'The earlier review and later policy match their recorded fingerprints.');
    else add('sources', 'fail', `The ${prevOk ? '' : 'earlier review'}${!prevOk && !laterOk ? ' and ' : ''}${laterOk ? '' : 'later policy'} text does not match its recorded fingerprint.`);

    if (d.engine && typeof d.engine.source === 'string') {
      if (sha(d.engine.source) === d.engine.sha256) add('engine', 'ok', 'The embedded checker matches its recorded fingerprint.');
      else add('engine', 'fail', 'The embedded checker was changed after it was saved.');
    } else if (options.engineSha && d.engine && d.engine.sha256 !== options.engineSha) {
      add('engine', 'warn', 'This review was recorded with a different version of the checker than the one running now.');
    } else if (options.engineSha) {
      add('engine', 'ok', 'Recorded with the same checker version that is running now.');
    }

    try {
      recomputed = recompute(engine, d);
      const same = canon(recomputed) === canon(d.report);
      if (same) add('verdict', 'ok', 'Recalculating every case gives the recorded verdicts.');
      else {
        const was = new Map((d.report && d.report.cases || []).map((c) => [c.id, canon(c)]));
        const diff = recomputed.cases.filter((c) => was.get(c.id) !== canon(c)).map((c) => c.id);
        const gone = [...was.keys()].filter((id) => !recomputed.cases.some((c) => c.id === id));
        add('verdict', 'fail', `Recalculation disagrees with the recorded verdicts for: ${diff.concat(gone).join(', ') || 'the report layout'}.`);
      }
    } catch (e) {
      add('verdict', 'fail', `The checker could not recalculate the review: ${e && e.message ? e.message : e}`);
    }
    return { ok: !checks.some((c) => c.level === 'fail'), checks, recomputed };
  };
  return { canon, digest, recompute, verify };
}
