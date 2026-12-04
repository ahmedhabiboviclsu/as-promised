// Script that runs inside an offline review file. Self-contained: it is
// embedded with Function.prototype.toString(), after sha256Hex and loomKit.
// It only uses textContent / createElement, never innerHTML.
export async function viewerMain() {
  const kit = loomKit(sha256Hex);
  const root = document.getElementById('app');
  const el = (tag, attrs, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'class') n.className = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (v === true) n.setAttribute(k, '');
      else if (v !== false && v != null) n.setAttribute(k, String(v));
    }
    for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) n.append(kid);
    return n;
  };
  const LABELS = {
    upheld: ['✔', 'Promise kept', 'protect'],
    reversed: ['✖', 'Promise broken', 'fix'],
    conflict: ['⚠', 'Rules conflict', 'fix'],
    undecided: ['?', 'No rule decides', 'fix'],
    'missing-input': ['∅', 'Input missing', 'fix'],
  };
  const human = (s) => String(s).replace(/[_-]+/g, ' ');
  const fail = (msg) => root.replaceChildren(el('p', { class: 'error', role: 'alert' }, msg));

  let data;
  try {
    data = JSON.parse(document.getElementById('loom-data').textContent);
  } catch (e) {
    return fail(`This file's data cannot be read: ${e.message}`);
  }

  let engine = null;
  let engineError = '';
  try {
    const url = URL.createObjectURL(new Blob([data.engine.source], { type: 'text/javascript' }));
    engine = await import(url);
  } catch (e) {
    engineError = `This browser could not start the embedded checker: ${e.message}`;
  }
  const result = engine
    ? kit.verify(data, engine)
    : { ok: false, checks: [{ id: 'engine', level: 'fail', message: engineError }], recomputed: null };

  const decisions = JSON.parse(JSON.stringify(data.decisions || {}));
  const live = el('p', { class: 'sr-only', role: 'status', 'aria-live': 'polite' });
  const rows = (result.recomputed || data.report).cases;
  const fixRows = rows.filter((c) => (LABELS[c.status] || ['', '', 'fix'])[2] === 'fix');

  const chip = (status) => {
    const [icon, label] = LABELS[status] || ['!', `Unrecognised status "${status}"`];
    return el('span', { class: `chip s-${status}` }, el('span', { 'aria-hidden': 'true' }, icon), ' ', label);
  };
  const quote = (label, clause) =>
    el('blockquote', {}, el('span', { class: 'label' }, `${label} ${clause.id}`), clause.source);

  const card = (c) => {
    const earlier = (data.earlier && data.earlier[c.id]) || [];
    const isFix = fixRows.includes(c);
    const d = (decisions[c.id] = decisions[c.id] || {});
    const kids = [
      el('h3', {}, c.id, ' ', chip(c.status)),
      el('dl', { class: 'facts' }, Object.entries(c.facts).map(([k, v]) => [el('dt', {}, human(k)), el('dd', {}, String(v))])),
      el('p', {}, 'Promised: ', el('strong', {}, human(c.expected)), ' → Now: ',
        el('strong', {}, c.actual == null ? 'no single outcome' : human(c.actual))),
      c.missing && c.missing.length ? el('p', {}, `Missing input: ${c.missing.join(', ')}`) : null,
      c.deciding.map((x) => quote('Later clause', x)),
      earlier.map((x) => quote('Earlier clause', x)),
    ];
    if (isFix) {
      const name = `intent-${c.id}`;
      const status = el('span', { class: 'saved' }, d.confirmedAt ? `Confirmed ${d.confirmedAt}` : 'Not confirmed yet');
      const radio = (value, text) => el('label', { class: 'choice' },
        el('input', {
          type: 'radio', name, value, checked: d.intent === value,
          onchange: () => { d.intent = value; delete d.confirmedAt; status.textContent = 'Not confirmed yet'; },
        }), ' ', text);
      kids.push(el('fieldset', {},
        el('legend', {}, `Your intent for ${c.id}`),
        radio('keep-promise', 'Keep the earlier promise. The later policy needs repair.'),
        radio('ask-owner', 'Not sure. Ask the policy owner.'),
        el('label', {}, 'Note ', el('textarea', {
          rows: 2, oninput: (e) => { d.note = e.target.value; },
        }, d.note || '')),
        el('button', { type: 'button', onclick: () => {
          if (!d.intent) { live.textContent = `Choose an intent for ${c.id} first.`; return; }
          d.confirmedAt = new Date().toISOString();
          status.textContent = `Confirmed ${d.confirmedAt}`;
          live.textContent = `Intent confirmed for ${c.id}.`;
        } }, 'Confirm intent'), ' ', status));
    }
    return el('article', { class: `case ${isFix ? 'fix' : 'protect'}` }, kids);
  };

  const download = () => {
    const state = JSON.parse(JSON.stringify(data));
    delete state.engine.source;
    state.format = 'precedent-loom/review-state-1';
    state.parentDigest = data.digest;
    state.decisions = decisions;
    state.savedAt = new Date().toISOString();
    state.digest = kit.digest(state);
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const a = el('a', { href: URL.createObjectURL(blob), download: `loom-progress-${state.digest.slice(0, 8)}.json` });
    document.body.append(a);
    a.click();
    a.remove();
    live.textContent = 'Progress file downloaded.';
  };

  root.replaceChildren(
    el('h1', {}, data.title),
    el('p', { class: 'meta' }, `Saved ${data.createdAtDisplay}. Fingerprint ${data.digest.slice(0, 12)}…`),
    el('section', { 'aria-labelledby': 'vh' }, el('h2', { id: 'vh' }, result.ok ? 'Verified on this computer' : 'Verification failed'),
      el('ul', { class: 'checks' }, result.checks.map((c) =>
        el('li', { class: `check ${c.level}` }, el('strong', {}, c.level === 'ok' ? '✔ Pass: ' : c.level === 'warn' ? '⚠ Warning: ' : '✖ Fail: '), c.message)))),
    el('section', { 'aria-labelledby': 'ch' }, el('h2', { id: 'ch' }, 'Cases'),
      el('p', {}, `${fixRows.length} to fix, ${rows.length - fixRows.length} to protect. Nothing here changes the policy.`),
      el('div', { class: 'columns' },
        el('section', { 'aria-labelledby': 'fh' }, el('h3', { id: 'fh' }, 'Fix'), fixRows.map(card)),
        el('section', { 'aria-labelledby': 'ph' }, el('h3', { id: 'ph' }, 'Protect'), rows.filter((c) => !fixRows.includes(c)).map(card)))),
    el('p', {}, el('button', { type: 'button', onclick: download }, 'Download progress file'),
      ' Open it in the As Promised app (Promise check → Resume) to continue.'),
    live,
  );
}
