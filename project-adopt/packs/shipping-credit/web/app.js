// All policy text is inserted with textContent, never as markup.
// Every answer is asked of the server when it is needed. A reply that arrives after a newer question was
// asked (another rulebook, another fact) is dropped, so the page never shows a stale answer.
// A link can preselect: /?rulebook=NAME&service=priority&arrival=late
const $ = (id) => document.getElementById(id);
const el = (tag, text, attrs = {}) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); return n; };

const query = new URLSearchParams(location.search);
let view = null;
let ticket = 0;

const showError = (text) => {
  $('status').textContent = text;
  $('status').className = 'error';
  $('result').dataset.status = 'error';
  $('result').dataset.decision = '';
  $('result').dataset.clauses = '';
  $('clauses').replaceChildren();
};

function drawForm(preset) {
  const form = $('form');
  form.replaceChildren();
  for (const [name, values] of Object.entries(view.inputs)) {
    const label = el('label', view.questions[name]?.prompt ?? name, { for: `f-${name}` });
    const select = el('select', undefined, { id: `f-${name}`, name });
    select.append(el('option', 'unknown', { value: '' }));
    for (const v of values) select.append(el('option', v, { value: v }));
    if (preset.has(name) && values.includes(preset.get(name))) select.value = preset.get(name);
    select.addEventListener('change', ask);
    form.append(label, select);
  }
}

function drawPromises() {
  const body = $('promises').tBodies[0];
  body.replaceChildren();
  for (const p of view.promises) {
    const tr = el('tr');
    tr.append(el('td', p.id), el('td', p.expected), el('td', p.actual ?? p.status), el('td', p.holds ? 'yes' : 'NO'));
    body.append(tr);
  }
}

async function ask() {
  if (!view) return;
  const mine = ++ticket;
  const facts = {};
  for (const s of document.querySelectorAll('#form select')) if (s.value) facts[s.name] = s.value;
  try {
    const res = await fetch('/api/consult', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: view.name, facts }) });
    const r = await res.json();
    if (mine !== ticket) return;
    if (!res.ok) { showError(`Error ${res.status}: ${r.error.message}`); return; }
    if (r.digest !== view.digest) { showError('The rulebook changed on disk. Choose it again to reload.'); return; }
    const status = $('status');
    status.className = '';
    const list = $('clauses');
    list.replaceChildren();
    if (r.status === 'decided') status.textContent = `Decision: ${r.decision} (${r.basis === 'known-facts' ? 'from the facts given' : `the same in all ${r.completions} ways the unknown facts could turn out`}).`;
    else if (r.status === 'needs-fact') status.textContent = `Not settled. ${r.question.prompt} Possible results so far: ${Object.entries(r.outcomes).map(([k, n]) => `${k} (${n})`).join(', ')}.`;
    else status.textContent = `The rules give ${r.status} here. This is a rulebook defect for the owner to fix.`;
    for (const c of r.deciding) list.append(el('li', `${c.id}: ${c.source}`));
    $('result').dataset.status = r.status;
    $('result').dataset.decision = r.decision ?? '';
    $('result').dataset.clauses = r.deciding.map((c) => c.id).join(',');
  } catch (e) { if (mine === ticket) showError(`Could not reach the local server: ${e.message}`); }
}

async function choose(name, preset = new URLSearchParams()) {
  const mine = ++ticket;
  view = null;
  try {
    const res = await fetch(`/api/rulebook?name=${encodeURIComponent(name)}`);
    const r = await res.json();
    if (mine !== ticket) return;
    if (!res.ok) { $('form').replaceChildren(); $('promises').tBodies[0].replaceChildren(); showError(`Error ${res.status}: ${r.error.message}${(r.error.problems ?? []).map((p) => `\n- ${p.message}`).join('')}`); return; }
    view = r;
    document.title = `${view.name} consult`;
    drawForm(preset);
    drawPromises();
    await ask();
  } catch (e) { if (mine === ticket) showError(`Could not load the rulebook: ${e.message}`); }
}

async function list(wanted) {
  try {
    const res = await fetch('/api/rulebooks');
    const { rulebooks } = await res.json();
    const sel = $('rulebook');
    sel.replaceChildren();
    for (const r of rulebooks) sel.append(el('option', r.state === 'ok' ? r.name : `${r.name} (${r.state})`, { value: r.name }));
    if (rulebooks.length === 0) { showError('There is no rulebook in rulebooks/.'); return; }
    sel.value = rulebooks.some((r) => r.name === wanted) ? wanted : rulebooks[0].name;
    await choose(sel.value, query);
  } catch (e) { showError(`Could not list rulebooks: ${e.message}`); }
}

$('rulebook').addEventListener('change', () => choose($('rulebook').value));
$('refresh').addEventListener('click', () => list($('rulebook').value));
$('form').addEventListener('submit', (e) => e.preventDefault());
list(query.get('rulebook'));
