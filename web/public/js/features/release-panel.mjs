// Submission preflight panel. Mount with `await render(main, deps?)`.
//
// This is the human-facing release check, separate from the generic policy preflight in the import
// panel. Repository evidence (observed) and entrant input (stated) are shown and stored apart.
// The browser cannot read a local git repository: local evidence arrives as a receipt file written
// by the CLI (`release-preflight preflight --json > receipt.json`). GitHub evidence is collected
// from this page with read-only GET requests to api.github.com, only when the button is pressed.
//
// deps (all optional, for tests and embedding): { fetch, storage, now }
import { h, announce, download } from '../lib/dom.mjs';
import {
  OBSERVATION_IDS, OBSERVATION_LABELS, ANSWER_IDS, ANSWER_LABELS, ANSWER_VALUES, DEFAULT_LIMIT_SECONDS,
  buildReceipt, exampleEvidence, ReleaseInputError, normalizeEntrant,
} from './release-core.mjs';
import { collectGithub, parseRepoSlug } from './release-github.mjs';
import { replayReceipt } from './release-replay.mjs';
import { readMediaMetadata } from './release-media.mjs';
import {
  PublicReceiptError, RULES_URL, NOT_CHECKED, detectReceiptKind, decodeReceiptBytes, exportPublic, importPublic, replayPublicReceipt, summarizePublic, PUBLIC_LOSSES,
} from './release-public.mjs';
import {
  makeDraft, openDraft, saveToStorage, loadFromStorage, sameEntrant,
} from './release-store.mjs';

export const ROUTE = '/release';
export const TITLE = 'Submission preflight';

const STATUS_TEXT = { found: 'Found', missing: 'Missing', unknown: 'Unknown' };
const SEV_TEXT = { blocker: 'Blocker', warning: 'Warning', info: 'Note' };
const VERDICT_TEXT = {
  'needs-attention': 'Needs attention',
  incomplete: 'Incomplete',
  'no-problems-found': 'No problems found',
  'example-only': 'Example only',
};

/** Append the children that exist. DOM append() would write the text "null" for a null child. */
const put = (box, ...kids) => { box.append(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false)); return box; };

function safeStorage() { try { return globalThis.localStorage ?? null; } catch { return null; } }

export async function render(main, deps = {}) {
  const fetchImpl = deps.fetch ?? (globalThis.fetch ? globalThis.fetch.bind(globalThis) : null);
  const storage = deps.storage ?? safeStorage();
  const now = deps.now;
  if (!document.getElementById('rl-styles')) {
    document.head.append(h('link', { id: 'rl-styles', rel: 'stylesheet', href: new URL('./release-panel.css', import.meta.url).pathname }));
  }
  const st = { evidence: null, receipt: null, media: null, restored: null, replay: null, busy: false, pub: null, pubEntrant: null, pubNote: null, pubReplay: null, pubRefused: null, pubOpened: false };

  // ---------- form ----------
  const uid = (n) => `rl-${n}`;
  const input = (id, attrs = {}) => h('input', { id: uid(id), name: id, autocomplete: 'off', spellcheck: 'false', ...attrs });
  const area = (id, rows) => h('textarea', { id: uid(id), name: id, rows, maxlength: 5000 });
  const field = (id, label, control, hint) => h('div', { class: 'rl-field' },
    h('label', { for: uid(id) }, label), hint ? h('p', { class: 'rl-hint', id: uid(`${id}-hint`) }, hint) : null, control);
  const $ = (id) => main.querySelector(`#${uid(id)}`);

  const appUrl = input('appUrl', { type: 'url', inputmode: 'url', 'aria-describedby': uid('appUrl-hint') });
  const youtubeUrl = input('youtubeUrl', { type: 'url', inputmode: 'url', 'aria-describedby': uid('youtubeUrl-hint') });
  const seconds = input('seconds', { type: 'text', inputmode: 'decimal' });
  const kiroEvidence = area('kiroEvidence', 4);
  const notes = area('notes', 3);
  const durEntrant = h('input', { type: 'radio', id: uid('dur-entrant'), name: 'durationSource', value: 'entrant', checked: true });
  const durFile = h('input', { type: 'radio', id: uid('dur-file'), name: 'durationSource', value: 'file', disabled: true });
  const mediaInput = h('input', { type: 'file', id: uid('media'), accept: 'video/*,audio/*,.mp4,.m4v,.mov,.webm,.mkv', 'aria-describedby': uid('media-status') });
  const mediaStatus = h('p', { id: uid('media-status'), class: 'rl-hint', role: 'status' }, 'No file measured.');

  const answerGroups = ANSWER_IDS.map((id) => h('fieldset', { class: 'rl-answer', id: uid(`ans-${id}`) },
    h('legend', {}, ANSWER_LABELS[id]),
    ['', ...ANSWER_VALUES].map((v) => h('label', { class: 'rl-radio' },
      h('input', { type: 'radio', name: `answer-${id}`, value: v, checked: v === '' }), ` ${v === '' ? 'Not answered' : v[0].toUpperCase() + v.slice(1)}`))));

  const readEntrant = () => ({
    appUrl: appUrl.value, youtubeUrl: youtubeUrl.value, seconds: seconds.value,
    durationSource: durFile.checked ? 'file' : 'entrant', media: st.media,
    kiroEvidence: kiroEvidence.value, notes: notes.value,
    answers: Object.fromEntries(ANSWER_IDS.map((id) => [id, main.querySelector(`input[name="answer-${id}"]:checked`)?.value ?? ''])),
  });
  const fillEntrant = (e) => {
    appUrl.value = e.appUrl; youtubeUrl.value = e.youtubeUrl; seconds.value = e.seconds ?? '';
    kiroEvidence.value = e.kiroEvidence; notes.value = e.notes;
    st.media = e.media;
    // A receipt can name a selected file as the source without a length (the file was not measured). That is kept.
    durFile.disabled = !st.media && e.durationSource !== 'file';
    (e.durationSource === 'file' ? durFile : durEntrant).checked = true;
    mediaStatus.textContent = st.media ? `Recorded: ${st.media.name}, ${st.media.seconds} seconds. The file itself is not kept; choose it again to re-measure.`
      : e.durationSource === 'file' ? 'The source is a selected video file, but its length was not recorded. Choose the file again to measure it, or type the seconds.' : 'No file measured.';
    for (const id of ANSWER_IDS) {
      const r = main.querySelector(`input[name="answer-${id}"][value="${e.answers[id]}"]`);
      if (r) r.checked = true;
    }
  };

  // ---------- regions ----------
  const evidenceBox = h('div', { id: uid('evidence'), class: 'rl-box', tabindex: '-1' });
  const resultBox = h('div', { id: uid('result'), class: 'rl-box', tabindex: '-1' });
  const publicBox = h('div', { id: uid('public'), class: 'rl-box', tabindex: '-1' });
  const msg = h('p', { id: uid('msg'), class: 'rl-msg', role: 'status' });
  const say = (text, bad = false) => { msg.textContent = text; msg.className = bad ? 'rl-msg rl-bad' : 'rl-msg'; announce(text); };

  // ---------- evidence view ----------
  function showEvidence() {
    evidenceBox.replaceChildren();
    const e = st.evidence;
    if (!e) { put(evidenceBox, h('p', {}, 'No repository evidence yet. Use the example, collect from GitHub, or open a receipt written by the CLI.')); return; }
    const s = e.source;
    put(evidenceBox,
      h('h3', { tabindex: '-1' }, 'Repository evidence'),
      h('p', { class: `rl-kind rl-kind-${s.type}` }, s.type === 'example' ? 'EXAMPLE: not a real repository' : s.type === 'github' ? 'GitHub (read-only, unauthenticated)' : 'Local checkout (read by the CLI)'),
      h('dl', { class: 'rl-facts' },
        h('dt', {}, 'Repository'), h('dd', {}, s.repository + (s.remote ? ` (${s.remote})` : '')),
        h('dt', {}, 'Revision'), h('dd', { class: 'rl-mono' }, s.revision ?? 'none: no commit was inspected'),
        h('dt', {}, 'Requested'), h('dd', {}, s.requestedRevision ?? 'default (HEAD or default branch)'),
        h('dt', {}, 'Collected at'), h('dd', {}, s.collectedAt ?? 'not applicable')),
      s.issues.length ? h('ul', { class: 'rl-issues', 'aria-label': 'Collection issues' }, s.issues.map((i) => h('li', {}, h('strong', {}, `${i.severity}: `), i.message))) : null,
      h('table', { class: 'rl-table' },
        h('caption', {}, 'Six repository facts. Found, missing and unknown are observed, never assumed.'),
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Fact'), h('th', { scope: 'col' }, 'Status'), h('th', { scope: 'col' }, 'Detail'))),
        h('tbody', {}, OBSERVATION_IDS.map((id) => {
          const o = e.observations.find((x) => x.id === id);
          return h('tr', {}, h('th', { scope: 'row' }, OBSERVATION_LABELS[id]), h('td', {}, h('span', { class: `rl-st rl-st-${o.status}` }, STATUS_TEXT[o.status])), h('td', {}, o.detail));
        }))));
  }

  // ---------- public receipt view ----------
  const limitNow = () => { const n = Number($('limit').value); return Number.isFinite(n) && n > 0 ? { limitSeconds: n } : {}; };
  const list = (title, items, cls) => h('div', { class: `rl-sum ${cls}` }, h('h4', {}, title),
    items.length ? h('ul', {}, items.map((x) => h('li', {}, x))) : h('p', {}, 'None.'));

  function showPublic() {
    publicBox.replaceChildren();
    if (st.pubRefused) {
      put(publicBox,
        h('h3', { id: uid('public-h'), tabindex: '-1' }, 'Public receipt refused'),
        h('p', { class: 'rl-warn', role: 'alert' }, `${st.pubRefused.message} Your form was not changed.`),
        st.pubRefused.problems.length ? h('ul', { class: 'rl-issues' }, st.pubRefused.problems.map((x) => h('li', {}, x))) : null);
      return;
    }
    const p = st.pub;
    if (!p) return;
    const stale = st.pubEntrant && !sameEntrant(readEntrant(), st.pubEntrant);
    const slug = p.summary.status.toLowerCase().replace(/\s+/g, '-');
    // The current health check is recomputed from the verified receipt and the selected limit, so it is never stale.
    const health = summarizePublic(p.receipt, limitNow());
    put(publicBox,
      h('h3', { id: uid('public-h'), tabindex: '-1' }, 'Public receipt summary'),
      p.receipt.snapshot.mode === 'example' ? h('p', { class: 'rl-warn', role: 'note', id: uid('public-example') }, 'EXAMPLE: this receipt records the built-in example. It describes no real repository.') : null,
      st.pubNote ? h('p', { class: 'rl-warn', role: 'note', id: uid('public-note') }, st.pubNote) : null,
      stale ? h('p', { class: 'rl-warn', role: 'note', id: uid('public-stale') }, 'The form has changed since this summary. Download or run again before relying on it.') : null,
      h('p', { class: `rl-verdict rl-p-${slug}`, id: uid('public-status') }, h('strong', {}, p.summary.status),
        ': a record of evidence, not an approval and not a statement about eligibility or winning.'),
      list('Blockers', p.summary.blockers, 'rl-sev-blocker'),
      list('Not verified or still pending', p.summary.unverified, ''),
      list('Advice (does not block)', p.summary.advice, ''),
      h('div', { class: 'rl-sum', id: uid('public-health') },
        h('h4', {}, 'Current health check (wider repository check; not the recorded verdict)'),
        h('p', {}, `Current check: ${health.status}.`),
        list('Current blockers', health.blockers, 'rl-sev-blocker'),
        list('Current not verified or still pending', health.unverified, ''),
        list('Current advice', health.advice, '')),
      h('div', { class: 'rl-sum', id: uid('public-notchecked') }, h('h4', {}, 'Not checked by this tool'), h('ul', {}, NOT_CHECKED.map((x) => h('li', {}, x)))),
      h('p', { class: 'rl-mono rl-small' }, `Public receipt sha256 ${p.receipt.sha256}`),
      st.pubReplay ? h('div', { class: 'rl-sum', id: uid('public-replay') },
        h('h4', { id: uid('public-replay-h'), tabindex: '-1' }, st.pubReplay.heading),
        h('ul', {}, st.pubReplay.lines.map((x) => h('li', {}, x)))) : null);
  }
  const rulesLink = () => h('a', { href: RULES_URL, rel: 'noopener noreferrer' }, 'the official Kiroween rules');

  // ---------- result view ----------
  function showResult() {
    resultBox.replaceChildren();
    const r = st.receipt;
    if (!r) return;
    const stale = !sameEntrant(readEntrant(), r.entrant);
    const v = r.report.verdict;
    put(resultBox,
      h('h3', { id: uid('result-h'), tabindex: '-1' }, 'Preflight result'),
      st.restored ? h('p', { class: 'rl-warn', role: 'note' }, st.restored === 'intact'
        ? 'Reopened from a saved receipt. It is intact, but it has not been re-run. Check it again to see whether the repository changed.'
        : 'Reopened receipt is damaged and was not trusted. Run the preflight again.') : null,
      stale ? h('p', { class: 'rl-warn', role: 'note', id: uid('stale') }, 'The form has changed since this result. Run the preflight again before relying on it.') : null,
      h('p', { class: `rl-verdict rl-v-${v.code}` }, h('strong', {}, VERDICT_TEXT[v.code] ?? v.code), `: ${v.summary}`),
      h('h4', {}, 'Issues'),
      r.report.issues.length ? h('ul', { class: 'rl-issues' }, r.report.issues.map((i) => h('li', { class: `rl-sev-${i.severity}` },
        h('strong', {}, `${SEV_TEXT[i.severity]} (${i.scope === 'evidence' ? 'repository' : i.scope === 'entrant' ? 'entrant' : 'repository vs entrant'}): `), i.message))) : h('p', {}, 'None.'),
      h('h4', {}, 'Stated by the entrant, not verified'),
      r.report.attestations.length ? h('ul', {}, r.report.attestations.map((a) => h('li', {}, a.label))) : h('p', {}, 'No answers of "yes".'),
      h('h4', {}, 'Not checked by this tool'),
      h('ul', {}, r.report.notVerified.map((n) => h('li', {}, n))),
      h('p', { class: 'rl-mono rl-small' }, `Receipt digest ${r.digest}`));
    if (st.replay) {
      const p = st.replay;
      put(resultBox,
        h('h4', { id: uid('replay-h'), tabindex: '-1' }, `Replay: ${p.outcome}`),
        p.verdictBefore ? h('p', {}, `Verdict in receipt: ${p.verdictBefore.code}${p.verdictNow ? `. Verdict now: ${p.verdictNow.code}.` : '.'}`) : null,
        p.changes?.length ? h('ul', {}, p.changes.map((c) => h('li', {}, h('strong', {}, `${c.field}: `), `${c.before ?? 'none'} → ${c.after ?? 'none'}`))) : null,
        p.notes.length ? h('ul', {}, p.notes.map((n) => h('li', {}, n))) : null);
    }
  }

  // ---------- actions ----------
  function adopt(evidence) {
    st.evidence = evidence; st.receipt = null; st.restored = null; st.replay = null;
    st.pub = null; st.pubEntrant = null; st.pubNote = null; st.pubReplay = null; st.pubRefused = null; st.pubOpened = false;
    showEvidence(); showResult(); showPublic();
  }

  async function collect() {
    if (!fetchImpl) { say('This browser has no fetch, so GitHub cannot be read from here.', true); return; }
    let parsed;
    try { parsed = parseRepoSlug($('slug').value); } catch (e) { say(e.message, true); $('slug').focus(); return; }
    const revision = $('revision').value.trim() || null;
    say(`Reading ${parsed.owner}/${parsed.repo} from GitHub (read-only, no sign-in)...`);
    try {
      adopt(await collectGithub({ ...parsed, revision, fetch: fetchImpl, now }));
      say(`Collected ${st.evidence.source.repository}. See the repository evidence.`);
      evidenceBox.querySelector('h3')?.focus();
    } catch (e) { say(e instanceof ReleaseInputError ? e.message : `Collection failed: ${e.message}`, true); }
  }

  function run() {
    if (!st.evidence) { say('Choose repository evidence first: the example, GitHub, or a receipt file.', true); return; }
    const limit = Number($('limit').value);
    try {
      st.receipt = buildReceipt(st.evidence, readEntrant(), Number.isFinite(limit) && limit > 0 ? { limitSeconds: limit } : {});
    } catch (e) { say(e.message, true); return; }
    st.restored = null; st.replay = null;
    publishPublic('Built from the form and the repository evidence just now.');
    showResult();
    say(`Preflight finished: ${VERDICT_TEXT[st.receipt.report.verdict.code]}. Public receipt summary: ${st.pub ? st.pub.summary.status : 'not available'}.`);
    resultBox.querySelector('h3')?.focus();
  }

  const draftNow = () => makeDraft({ entrant: readEntrant(), evidence: st.evidence, receipt: st.receipt, limitSeconds: Number($('limit').value) || null, form: { publicReceipt: st.pub ? st.pub.receipt : null } });

  function save() {
    if (!storage) { say('This browser does not allow saving here. Use Download instead.', true); return; }
    const r = saveToStorage(storage, draftNow());
    say(r.ok ? 'Saved in this browser. Reopen it later with "Reopen saved".' : r.why, !r.ok);
  }

  function applyOpened(o, where, { auto = false } = {}) {
    if (!o.ok) { say(`${where}: ${o.problems.join(' ')}`, true); return; }
    st.pub = null; st.pubEntrant = null; st.pubNote = null; st.pubReplay = null; st.pubRefused = null; st.pubOpened = false;
    fillEntrant(normalizeEntrant(o.entrant).entrant);
    if (o.draft.limitSeconds) $('limit').value = String(o.draft.limitSeconds);
    st.evidence = o.evidence; st.receipt = o.receipt; st.replay = null;
    st.restored = o.receipt ? o.receiptStatus : null;
    if (o.receiptStatus === 'damaged') st.receipt = null;
    // A public receipt saved with the draft comes back too, but only if it still verifies.
    const savedPublic = o.draft.form?.publicReceipt;
    if (savedPublic) {
      try {
        const opened = importPublic(savedPublic, limitNow());
        st.pub = { receipt: opened.receipt, summary: opened.summary }; st.pubEntrant = opened.entrant;
        st.pubOpened = sameEntrant(opened.entrant, readEntrant());
        st.pubNote = 'Restored with the saved draft. It was verified (format and sha256) but not run again.';
      } catch { /* a damaged copy is dropped: the form and the repository evidence above are what was saved */ }
    }
    showEvidence(); showResult(); showPublic();
    say(auto ? `Restored the draft you saved in this browser.${o.problems.length ? ` ${o.problems.length} problem(s): ${o.problems.join(' ')}` : ''}${o.receiptStatus === 'damaged' ? ' The saved receipt is damaged and was not trusted.' : ''}`
      : `${where}: reopened.${o.problems.length ? ` ${o.problems.length} problem(s): ${o.problems.join(' ')}` : ''}${o.receiptStatus === 'damaged' ? ' The receipt is damaged and was not trusted.' : ''}`, o.receiptStatus === 'damaged');
    if (o.receiptStatus === 'damaged') resultBox.replaceChildren(h('h3', { tabindex: '-1' }, 'Preflight result'), h('p', { class: 'rl-warn', role: 'alert' }, `The saved receipt was damaged or edited and was not trusted. ${o.problems.join(' ')} Run the preflight again.`));
    if (!auto) (resultBox.querySelector('h3') ?? evidenceBox.querySelector('h3'))?.focus();
  }

  function reopen() {
    if (!storage) { say('This browser does not allow saving here.', true); return; }
    applyOpened(loadFromStorage(storage), 'Saved draft');
  }

  /**
   * Ordinary load of the page: bring back what was saved with "Save in this browser". This runs once, inside
   * render() and before anyone can choose a file, so it can never replace a receipt that was just selected.
   * Nothing is restored when nothing was saved, and a draft that cannot be read is reported and left alone.
   */
  function restoreSaved() {
    if (!storage) return;
    const r = loadFromStorage(storage);
    if (r.empty) return;
    if (!r.ok) { say(`The draft saved in this browser could not be restored. ${r.problems.join(' ')}`, true); return; }
    applyOpened(r, 'Saved draft', { auto: true });
  }

  // ---------- public receipt actions ----------
  /** Build the public receipt from the current evidence and form, and show its summary. */
  function publishPublic(note) {
    try {
      const receipt = exportPublic(st.evidence, readEntrant(), { now });
      st.pub = { receipt, summary: importPublic(receipt, limitNow()).summary };
      st.pubEntrant = normalizeEntrant(readEntrant()).entrant;
      st.pubNote = note; st.pubReplay = null; st.pubRefused = null; st.pubOpened = false;
    } catch (e) {
      st.pub = null; st.pubEntrant = null; st.pubReplay = null; st.pubOpened = false;
      st.pubRefused = { message: `A public receipt cannot be made yet. ${e.message}`, problems: e.problems ?? [] };
    }
    showPublic();
  }

  function downloadPublic() {
    if (!st.evidence) { say('Choose repository evidence first, so the receipt has something to record.', true); return; }
    // A receipt that was opened and not changed is handed back exactly as it was signed. Building it again from the
    // form would normalise text (trimming, issue wording) and could change the digest of a historical file.
    const unchanged = st.pub && st.pubOpened && st.pubEntrant && sameEntrant(readEntrant(), st.pubEntrant);
    if (!unchanged) publishPublic('Built from the form and the repository evidence just now.');
    if (!st.pub) { say(st.pubRefused.message, true); publicBox.querySelector('h3')?.focus(); return; }
    download('as-promised-receipt.json', `${JSON.stringify(st.pub.receipt, null, 2)}\n`, 'application/json');
    say(`Public receipt downloaded. Status: ${st.pub.summary.status}. The file is made on this device; nothing was sent anywhere.`);
    publicBox.querySelector('h3')?.focus();
  }

  /** Open a public receipt file. A refused file changes nothing in the form. */
  function openPublic(text, where) {
    let opened;
    try { opened = importPublic(text, limitNow()); } catch (e) {
      if (!(e instanceof PublicReceiptError)) throw e;
      st.pubRefused = { message: `${where}: ${e.message}`, problems: e.problems }; st.pub = null; st.pubReplay = null;
      showPublic(); say(`${where}: refused. ${e.problems[0] ?? e.message}`, true);
      publicBox.querySelector('h3')?.focus();
      return;
    }
    fillEntrant(opened.entrant);
    st.evidence = opened.evidence; st.receipt = null; st.restored = null; st.replay = null;
    st.pub = { receipt: opened.receipt, summary: opened.summary }; st.pubEntrant = opened.entrant; st.pubRefused = null; st.pubReplay = null; st.pubOpened = true;
    st.pubNote = `Opened from ${where}. It was verified (format and sha256) but not run again. A public receipt keeps less than a native one, so the remote URL, the requested revision name, issue codes and the video file's name and size are not restored.`;
    showEvidence(); showResult(); showPublic();
    say(`${where}: public receipt opened. Your answers were restored. Status: ${opened.summary.status}.`);
    publicBox.querySelector('h3')?.focus();
  }

  const pubChanges = (changes) => changes.map((c) => `${c.field}: ${c.before ?? 'none'} -> ${c.after ?? 'none'}`);

  /** Offline replay of the public receipt shown. Looks nothing up. */
  async function replayPublicOffline() {
    try {
      const r = await replayPublicReceipt(st.pub.receipt, limitNow());
      st.pub = { receipt: r.receipt, summary: r.summary };
      st.pubReplay = { heading: 'Offline replay: verified', lines: [`The format and sha256 are intact. Status: ${r.summary.status}.`, 'Nothing was looked up, so unknown stays unknown and this says nothing about the repository now.'] };
    } catch (e) {
      st.pubReplay = { heading: 'Offline replay: refused', lines: [e.message, ...(e.problems ?? [])] };
    }
    showPublic();
    say(`${st.pubReplay.heading}.`);
    publicBox.querySelector('#rl-public-replay-h')?.focus();
  }

  /** Explicit: look at the pinned revision again on GitHub. Only for a github receipt with a full SHA. */
  async function recollectPublic() {
    const r = st.pub?.receipt;
    if (!r) { say('Open or build a public receipt first.', true); return; }
    if (!fetchImpl) { say('This browser has no fetch, so GitHub cannot be read from here.', true); return; }
    if (r.snapshot.mode !== 'github') {
      st.pubReplay = {
        heading: 'Not looked at again',
        lines: [r.snapshot.mode === 'example' ? 'The example receipt describes no real repository, so there is nothing to look at again.'
          : 'A local checkout can only be looked at again by the CLI. In the repository, run "preflight-replay <file> --recollect".'],
      };
      showPublic(); say('Not looked at again.');
      publicBox.querySelector('#rl-public-replay-h')?.focus();
      return;
    }
    say('Looking at the pinned revision on GitHub (read-only, no sign-in)...');
    try {
      const out = await replayPublicReceipt(r, {
        ...limitNow(),
        recollect: async (rc) => {
          if (rc.snapshot.mode !== 'github') throw new Error('Only a GitHub receipt can be looked at again from the browser. For a local one, run "preflight-replay <file> --recollect" in the repository.');
          const { owner, repo } = parseRepoSlug(rc.snapshot.repository);
          return collectGithub({ owner, repo, revision: rc.snapshot.revision, fetch: fetchImpl, now });
        },
      });
      const re = out.recollect;
      st.pubReplay = {
        heading: `Looked again at the pinned revision: ${re.outcome}`,
        lines: [...(re.changes.length ? pubChanges(re.changes) : re.outcome === 'unchanged' ? ['Same revision and same observations as in the receipt.'] : []), ...re.notes,
          ...(re.summaryNow ? [`Status now: ${re.summaryNow.status}.`] : [])],
      };
    } catch (e) {
      st.pubReplay = { heading: 'Not looked at again', lines: [e.message, ...(e.problems ?? [])] };
    }
    showPublic();
    say(`${st.pubReplay.heading}.`);
    publicBox.querySelector('#rl-public-replay-h')?.focus();
  }

  async function openFile(file) {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { say('That file is too large to be a receipt.', true); return; }
    const text = decodeReceiptBytes(new Uint8Array(await file.arrayBuffer())).text;
    // One file input, two handlers: the file itself says which one applies. Native receipts and drafts
    // keep every field they have; public receipts are checked against the public format.
    if (detectReceiptKind(text) === 'public') { openPublic(text, file.name); return; }
    applyOpened(openDraft(text), file.name);
    showPublic();
  }

  async function replay() {
    if (!st.receipt && st.pub) { await replayPublicOffline(); return; }
    if (!st.receipt) { say('There is no receipt to check. Run the preflight or open a receipt first.', true); return; }
    const t = st.receipt;
    const recollect = t.evidence.source.type === 'example' ? async () => exampleEvidence()
      : t.evidence.source.type === 'github' && fetchImpl ? async (rc) => {
        const { owner, repo } = parseRepoSlug(rc.evidence.source.repository);
        return collectGithub({ owner, repo, revision: rc.evidence.source.requestedRevision, fetch: fetchImpl, now });
      } : null;
    say('Checking the receipt again...');
    st.replay = await replayReceipt(t, { recollect });
    if (!recollect) st.replay.notes.push(t.evidence.source.type === 'local'
      ? 'A local checkout can only be re-read by the CLI: run "preflight-replay receipt.json" inside the repository.' : 'No fetch is available, so nothing was re-read.');
    showResult();
    say(`Replay: ${st.replay.outcome}.`);
    resultBox.querySelector('#rl-replay-h')?.focus();
  }

  async function measure(file) {
    if (!file) return;
    mediaStatus.textContent = 'Reading the length from the file on this device...';
    try {
      const m = await readMediaMetadata(file);
      st.media = m; seconds.value = String(m.seconds); durFile.disabled = false; durFile.checked = true;
      mediaStatus.textContent = `Measured ${m.seconds} seconds from ${m.name}. The file stayed on this device and is not kept; choose it again to re-measure.`;
    } catch (e) {
      st.media = null; durFile.disabled = true; durEntrant.checked = true;
      mediaStatus.textContent = e.message;
    } finally { mediaInput.value = ''; }
    announce(mediaStatus.textContent);
    if (st.receipt) showResult();
  }

  seconds.addEventListener('input', () => {
    if (st.media && Number(seconds.value) !== st.media.seconds) {
      st.media = null; durFile.disabled = true; durEntrant.checked = true;
      mediaStatus.textContent = 'The measurement was dropped because the seconds were edited by hand.';
    } else if (!st.media && durFile.checked) {
      // A selected-file source restored from a receipt without a recorded length: typing a length makes it the entrant's own.
      durFile.disabled = true; durEntrant.checked = true;
      mediaStatus.textContent = 'The selected-file source was dropped because the seconds were typed by hand.';
    }
  });
  mediaInput.addEventListener('change', () => measure(mediaInput.files?.[0]));
  const openInput = h('input', { type: 'file', id: uid('open'), accept: 'application/json,.json', 'aria-describedby': uid('open-hint') });
  openInput.addEventListener('change', async () => { const f = openInput.files?.[0]; openInput.value = ''; await openFile(f); });
  main.addEventListener('input', () => {
    if (st.receipt) { const s = main.querySelector('#rl-stale'); const stale = !sameEntrant(readEntrant(), st.receipt.entrant); if (stale && !s) showResult(); else if (!stale && s) showResult(); }
    if (st.pub && st.pubEntrant) { const s = main.querySelector('#rl-public-stale'); const stale = !sameEntrant(readEntrant(), st.pubEntrant); if (stale !== !!s) showPublic(); }
  });

  const btn = (id, label, fn, primary = false) => h('button', { type: 'button', id: uid(id), class: primary ? 'rl-primary' : '', onclick: fn }, label);

  main.replaceChildren(h('div', { class: 'rl' },
    h('h1', { tabindex: '-1' }, TITLE),
    h('p', {}, 'Checks a repository and your submission details before you submit. It is separate from the policy preflight. It never opens your app or your video, and it never says a submission is approved: it lists what was found, what is missing, what could not be determined, and what you stated yourself.'),
    h('p', { class: 'rl-hint' }, 'The rules can change. Read ', rulesLink(), ' yourself; this page never fetches them and does not say whether you are eligible or will win.'),
    msg,
    h('section', { 'aria-labelledby': uid('s1') },
      h('h2', { id: uid('s1') }, '1. Repository evidence'),
      h('div', { class: 'rl-row' },
        field('slug', 'GitHub repository (owner/repo)', input('slug', { type: 'text' })),
        field('revision', 'Revision (optional)', input('revision', { type: 'text' }), 'A branch, tag or commit. Blank means the default branch. It is pinned to one commit before anything is read.')),
      h('div', { class: 'rl-actions' },
        btn('collect', 'Collect from GitHub', collect),
        btn('example', 'Use the built-in example', () => { adopt(exampleEvidence()); say('Example evidence loaded. It describes no real repository.'); })),
      h('p', { class: 'rl-hint' }, 'Collecting sends read-only requests from this browser to api.github.com, without signing in. Nothing is sent until you press the button.'),
      field('open', 'Open a receipt or saved draft (.json)', openInput, 'Accepts a version 1 public submission receipt, a native receipt or a saved draft. A public receipt is checked against its sha256 and restores your answers; one that fails the check is refused and changes nothing. For a local commit, run "release-preflight preflight --json > receipt.json" in the repository and open that file here.'),
      evidenceBox),
    h('section', { 'aria-labelledby': uid('s2') },
      h('h2', { id: uid('s2') }, '2. Your submission details'),
      h('p', { class: 'rl-hint' }, 'These are your own statements. They are kept apart from the repository evidence and are never verified.'),
      field('appUrl', 'App URL', appUrl, 'Checked for shape only. The address is never requested.'),
      field('youtubeUrl', 'YouTube URL', youtubeUrl, 'Checked for shape only. The video is never requested.'),
      field('seconds', 'Video length in seconds', seconds),
      h('fieldset', { class: 'rl-field' }, h('legend', {}, 'Where does the length come from?'),
        h('label', { class: 'rl-radio' }, durEntrant, ' I typed it'),
        h('label', { class: 'rl-radio' }, durFile, ' Measured from a file on this device (available after you select one)')),
      field('media', 'Measure from a video file (optional)', mediaInput, 'The browser reads only the length. The file is not uploaded or kept.'),
      mediaStatus,
      field('kiroEvidence', 'Kiro evidence', kiroEvidence, 'Where judges can see how Kiro was used: specs, steering, hooks, timestamps in the video.'),
      field('notes', 'Notes', notes),
      field('limit', 'Recommended video length in seconds', input('limit', { type: 'text', inputmode: 'numeric', value: String(DEFAULT_LIMIT_SECONDS) }), 'A video this long or longer gets a recommendation to shorten it. That is advice and never blocks. Confirm the current rule yourself.'),
      h('div', { class: 'rl-answers' }, h('h3', {}, 'Your answers'), answerGroups)),
    h('section', { 'aria-labelledby': uid('s3') },
      h('h2', { id: uid('s3') }, '3. Run, save and re-check'),
      h('div', { class: 'rl-actions' },
        btn('run', 'Run preflight', run, true),
        btn('save', 'Save in this browser', save),
        btn('reopen', 'Reopen saved', reopen),
        btn('download', 'Download receipt', () => { if (!st.receipt && !st.evidence) { say('Nothing to download yet.', true); return; } download(st.receipt ? 'release-receipt.json' : 'release-draft.json', `${JSON.stringify(st.receipt ?? draftNow(), null, 2)}\n`, 'application/json'); }),
        btn('download-public', 'Download public receipt', downloadPublic),
        btn('replay', 'Check receipt again', replay),
        btn('recollect', 'Look at the pinned GitHub revision again', recollectPublic)),
      h('details', { class: 'rl-hint', id: uid('losses') },
        h('summary', {}, 'What a public receipt keeps and what it drops'),
        h('p', {}, 'The public receipt is the compact exchange format. The native receipt above keeps everything; the public one drops:'),
        h('ul', {}, PUBLIC_LOSSES.map((x) => h('li', {}, x)))),
      resultBox,
      publicBox)));
  showEvidence();
  restoreSaved();
}