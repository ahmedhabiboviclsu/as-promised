// Share section: hand a case to someone else and check what comes back.
//   compact case code      bundled policies only; the recipient's page resolves the policy from this server
//   portable case          a validated loom-typed-case-1 file that carries its policy
//   offline calculator     one HTML file with the policy, the runtime and a calculator that works with no server;
//                          the recipient can finish the case there and return a proof
//   returned proof         checked here against the policy and the case that was sent
import { announce, download } from '../lib/dom.mjs';
import { checkList, copyBox, readFileText, slug } from './public-calculation-ui.mjs';

const errText = (e) => `${e.code ? `${e.code}: ` : ''}${e.message}`;

export async function mount(ctx, host, route) {
  const { h, put, say, rt } = ctx;
  const subject = route.example ? { example: route.example, section: route.section, edition: route.edition ?? 'archived' } : ctx.state.subject ?? { example: 'library', section: 'after', edition: 'archived' };
  const [share, pkg, model, bundle] = await ctx.helpers('share', 'package', 'model', 'bundle');
  const typedExplore = await ctx.typed('public-explore-prepare');
  const native = subject.edition === 'native';
  let entry;
  try { entry = await ctx.useSubject(subject); } catch (e) { host.replaceChildren(h('div', { class: 'alert', role: 'alert' }, e.message)); return {}; }
  const { policy } = entry;
  const key = entry.key;
  const codec = subject.example === 'draft' ? null : await ctx.codec(subject);
  const state = ctx.state;
  if (state.caseKey !== key) { ctx.resetCase({}, null, null); state.caseKey = key; state.link = null; }
  const bundled = subject.example !== 'draft';
  state.sent ??= {};

  const what = h('section', { class: 'panel', 'aria-labelledby': 'pc-sh-what-h' });
  const codeBox = h('section', { class: 'panel', 'aria-labelledby': 'pc-sh-code-h' });
  const caseBox = h('section', { class: 'panel', 'aria-labelledby': 'pc-sh-case-h' });
  const htmlBox = h('section', { class: 'panel', 'aria-labelledby': 'pc-sh-html-h' });
  const backBox = h('section', { class: 'panel', 'aria-labelledby': 'pc-sh-back-h' });
  host.replaceChildren(what, codeBox, caseBox, htmlBox, backBox);

  const facts = () => state.facts;
  const goal = () => state.goal;

  put(what, h('h2', { id: 'pc-sh-what-h' }, 'What is being shared'),
    h('p', { 'data-testid': 'pc-sh-what' }, h('strong', {}, entry.title), `. ${Object.keys(facts()).length} answer${Object.keys(facts()).length === 1 ? '' : 's'} given${goal() ? `, goal ${goal()}` : ''}. Policy fingerprint ${entry.fingerprint.slice(0, 16)}.`),
    h('p', { class: 'meta' }, 'Answers and the goal come from Consult. Anything shared carries exactly these answers, and the policy it was made for.'));

  // ---- compact code ---------------------------------------------------------------------------------------------------------
  const codeOut = h('div', { 'data-testid': 'pc-sh-code-out', 'aria-live': 'polite' });
  put(codeBox, h('h2', { id: 'pc-sh-code-h' }, 'Compact case code'),
    bundled ? h('div', {},
      h('p', { class: 'meta' }, 'The code holds the answers and the goal and is bound to this exact policy text; the page that opens it fetches the policy from this server and refuses the code if anything differs. ' + (native ? 'This is the native exhibit\'s own code, which only the native exhibit opens.' : 'This is the shared reference code, the one the case package and the command line also use.')),
      h('div', { class: 'pc-actions' }, h('button', { type: 'button', 'data-testid': 'pc-sh-make-code', onclick: () => {
        try {
          const code = codec.encode(policy, { facts: facts(), goal: goal() });
          state.sent = { code, example: subject.example, section: subject.section, edition: subject.edition };
          const url = ctx.absoluteUrl({ kind: 'consult', ...subject, code });
          put(codeOut, h('p', {}, `Code (${code.length} characters): `, h('code', { 'data-testid': 'pc-sh-code' }, code)), copyBox(h, { label: 'Case link', value: url, testid: 'pc-sh-url', rows: 2 }));
          announce('Case code created');
        } catch (e) { put(codeOut, h('p', { class: 'alert', role: 'alert' }, errText(e))); }
      } }, 'Create case code')), codeOut)
      : h('p', { class: 'meta', 'data-testid': 'pc-sh-no-code' }, 'A working policy is not bundled with this server, so a code could not be resolved by the recipient. Use a portable case or the offline calculator below.'));

  // ---- portable case ----------------------------------------------------------------------------------------------------------
  const caseOut = h('div', { 'data-testid': 'pc-sh-case-out', 'aria-live': 'polite' });
  const verifyOut = h('div', { 'data-testid': 'pc-sh-verify-out', 'aria-live': 'polite' });
  const paste = h('textarea', { id: 'pc-sh-paste', rows: 4, spellcheck: 'false', 'data-testid': 'pc-sh-paste' });
  // The answer is computed here from the verified policy and facts, never read from the file.
  function computedAnswer(r) {
    try {
      const program = typedExplore.prepareExploreTyped(r.policy);
      const view = model.consultView(program, r.facts, r.goal, { allOutputs: true });
      return h('div', { 'data-testid': 'pc-sh-answer' },
        h('h4', {}, 'Computed answer'),
        h('p', { class: 'meta' }, view.complete ? 'Finished: every output is decided.' : 'Not finished: some facts are still open.'),
        h('ul', { class: 'pc-outputs' }, view.outputs.map((o) => h('li', { class: o.decided ? 'decided' : '', 'data-output': o.name },
          h('strong', {}, o.label), ': ', o.decided ? h('span', { 'data-testid': 'pc-sh-value' }, o.display) : h('em', {}, 'not decided yet'),
          o.decided ? h('div', { class: 'pc-cite', 'data-testid': 'pc-sh-cite' }, `Decided by ${o.step}: ${o.source}`) : null,
          !o.decided && o.needs ? h('div', { class: 'pc-cite' }, `Needs ${o.needs}.`) : null))),
        view.next ? h('p', { class: 'pc-cite', 'data-testid': 'pc-sh-next' }, `Next question: ${view.next.prompt}`) : null);
    } catch (e) { return h('p', { class: 'alert', role: 'alert' }, errText(e)); }
  }
  function showVerification(r, into, offerOpen) {
    put(into, h('p', { class: `pc-status ${r.ok ? 'settled' : 'refused'}`, role: 'status', 'data-testid': 'pc-sh-verdict' }, r.ok ? (r.via === 'package' ? 'This package verifies: its policy and code belong together and the answer below was recomputed from them.' : 'This case verifies: its hash, policy, goal, facts and answer all recompute.') : 'This case does not verify. Do not rely on it.'),
      checkList(h, r.checks, 'pc-sh-checks'),
      r.ok ? computedAnswer(r) : null,
      r.ok && offerOpen ? h('div', { class: 'pc-actions' }, h('button', { type: 'button', 'data-testid': 'pc-sh-open-case', onclick: () => {
        ctx.setDraft({ policy: r.policy, base: null });
        ctx.resetCase(r.facts, r.goal, null);
        state.subject = { example: 'draft', section: 'current' };
        state.caseKey = 'draft/current';
        ctx.go({ kind: 'consult', example: 'draft', section: 'current', code: null });
      } }, 'Open it in Consult (its policy becomes the working policy)')) : null);
  }
  put(caseBox, h('h2', { id: 'pc-sh-case-h' }, 'Portable case file'),
    h('p', { class: 'meta' }, 'A validated file that carries its policy, so the recipient needs nothing from this server. It is replayed before it is offered, and again when anyone opens it.'),
    h('div', { class: 'pc-actions' },
      h('button', { type: 'button', 'data-testid': 'pc-sh-make-case', onclick: () => {
        try {
          const sealed = share.portableCase(policy, facts(), { goal: goal() });
          state.sent = { sealed };
          const text = JSON.stringify(sealed);
          const replay = share.readPortableCase(text);
          put(caseOut, h('p', { class: 'meta', 'data-testid': 'pc-sh-case-info' }, `${(text.length / 1024).toFixed(1)} KiB, digest ${share.caseId(sealed).slice(0, 16)}.`),
            checkList(h, replay.checks, 'pc-sh-case-checks'),
            copyBox(h, { label: 'Case text', value: text, testid: 'pc-sh-case-text', rows: 3 }),
            h('div', { class: 'pc-actions' }, h('button', { type: 'button', 'data-testid': 'pc-sh-download-case', onclick: () => download(`${slug(entry.title)}.case.json`, `${JSON.stringify(sealed, null, 2)}\n`, 'application/json') }, 'Download case file'),
              h('button', { type: 'button', class: 'secondary', 'data-testid': 'pc-sh-server-replay', onclick: async () => {
                try { const r = await rt.post('replay', { case: sealed }); put(caseOut, ...caseOut.childNodes, h('p', { 'data-testid': 'pc-sh-server-result', class: r.ok ? 'notice' : 'alert' }, `The server replayed it with ${r.engine}: ${r.ok ? 'every check passed' : `refused (${r.refused.join(', ')})`}.`)); } catch (e) { say('alert', e.message); }
              } }, 'Ask the server to replay it too')));
          announce('Portable case created');
        } catch (e) { put(caseOut, h('p', { class: 'alert', role: 'alert', 'data-testid': 'pc-sh-case-error' }, errText(e))); }
      } }, 'Create portable case')), caseOut,
    h('h3', {}, 'Check a case you were sent'),
    h('p', { class: 'meta' }, 'A portable case file (loom-typed-case-1) or a case package (loom-case-package-1). Either way the answer shown is computed here.'),
    h('div', { class: 'field' }, h('label', { for: 'pc-sh-file' }, 'Case file'), h('input', { id: 'pc-sh-file', type: 'file', accept: '.json,application/json', 'data-testid': 'pc-sh-file', onchange: async (e) => { const f = e.target.files?.[0]; if (!f) return; try { showVerification(pkg.readSharedCase(await readFileText(f)), verifyOut, true); } catch (err) { put(verifyOut, h('p', { class: 'alert', role: 'alert' }, err.message)); } } })),
    h('div', { class: 'field' }, h('label', { for: 'pc-sh-paste' }, 'Or paste its text'), paste),
    h('div', { class: 'pc-actions' }, h('button', { type: 'button', class: 'secondary', 'data-testid': 'pc-sh-verify-case', onclick: () => showVerification(pkg.readSharedCase(paste.value, { current: policy }), verifyOut, true) }, 'Verify')), verifyOut);

  // ---- offline calculator --------------------------------------------------------------------------------------------------------
  const htmlOut = h('div', { 'data-testid': 'pc-sh-html-out', 'aria-live': 'polite' });
  const withCase = h('input', { id: 'pc-sh-with-case', type: 'checkbox', checked: Object.keys(facts()).length > 0 });
  const withReturn = h('input', { id: 'pc-sh-with-return', type: 'checkbox', checked: true });
  put(htmlBox, h('h2', { id: 'pc-sh-html-h' }, 'Offline calculator'),
    h('p', { class: 'meta' }, 'One HTML file with the policy, the evaluator and a calculator. The recipient needs no server and no network: they can recompute with new inputs, and finish your case and make a return proof for you.'),
    h('div', { class: 'row' }, h('label', { class: 'pc-choice', for: 'pc-sh-with-case' }, withCase, ' Include this case'), h('label', { class: 'pc-choice', for: 'pc-sh-with-return' }, withReturn, ' Ask for a return proof')),
    h('div', { class: 'pc-actions' }, h('button', { type: 'button', 'data-testid': 'pc-sh-make-html', onclick: async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      try {
        put(htmlOut, h('p', { class: 'meta' }, 'Building...'));
        const runtime = await bundle.offlineRuntimeSource((p) => rt.moduleText(p));
        const data = { title: entry.title, policy };
        if (withCase.checked) {
          const sealed = share.portableCase(policy, facts(), { goal: goal() });
          data.case = sealed;
          state.sent = { ...state.sent, sealed };
          if (withReturn.checked) data.request = share.requestOf({ sealed });
        }
        const html = bundle.buildOfflineHtml(data, runtime);
        download(`${slug(entry.title)}.calculator.html`, html, 'text/html');
        put(htmlOut, h('p', { class: 'notice', role: 'status', 'data-testid': 'pc-sh-html-done' }, `Built ${(html.length / 1024).toFixed(0)} KiB${data.case ? ' with your case' : ''}.`));
        announce('Offline calculator built');
      } catch (e) { put(htmlOut, h('p', { class: 'alert', role: 'alert', 'data-testid': 'pc-sh-html-error' }, errText(e))); } finally { btn.disabled = false; }
    } }, 'Download offline calculator')), htmlOut);

  // ---- returned proof ---------------------------------------------------------------------------------------------------------------
  const backOut = h('div', { 'data-testid': 'pc-sh-back-out', 'aria-live': 'polite' });
  const proofPaste = h('textarea', { id: 'pc-sh-proof', rows: 4, spellcheck: 'false', 'data-testid': 'pc-sh-proof' });
  const checkProof = (text) => {
    try {
      const sent = state.sent?.sealed ?? (state.sent?.code ? { code: state.sent.code, example: state.sent.example, section: state.sent.section } : undefined);
      const r = share.verifyReturn(text, { policy, sent });
      put(backOut,
        h('p', { class: `pc-status ${r.ok ? 'settled' : 'refused'}`, role: 'status', 'data-testid': 'pc-sh-proof-verdict' }, r.ok ? 'The returned proof checks out against this policy.' : 'The returned proof does not check out.'),
        checkList(h, r.checks, 'pc-sh-proof-checks'),
        sent ? null : h('p', { class: 'meta' }, 'Nothing was sent from this page, so the origin was not compared. Create a case code or a portable case first to check it too.'),
        r.ok ? h('p', { 'data-testid': 'pc-sh-proof-outputs' }, `Finished answers: ${Object.entries(r.outputs).map(([k, v]) => `${k} = ${v}`).join(', ')}`) : null,
        h('div', { class: 'pc-actions' }, h('button', { type: 'button', class: 'secondary', 'data-testid': 'pc-sh-server-verify', onclick: async () => {
          try { const j = await rt.post('verify-return', { proof: JSON.parse(text), policy, sent }); put(backOut, ...backOut.childNodes, h('p', { class: j.ok ? 'notice' : 'alert', 'data-testid': 'pc-sh-server-proof' }, `The server checked it with ${j.engine}: ${j.ok ? 'every check passed' : 'refused'}.`)); } catch (e) { say('alert', e.message); }
        } }, 'Ask the server to check it too')));
    } catch (e) { put(backOut, h('p', { class: 'alert', role: 'alert' }, errText(e))); }
  };
  put(backBox, h('h2', { id: 'pc-sh-back-h' }, 'Check a returned proof'),
    h('p', { class: 'meta' }, 'The recipient finishes your case and sends back a return proof. Checking it recomputes their finished case, confirms it uses this policy, that nothing you sent was changed, and that it is finished.'),
    h('div', { class: 'field' }, h('label', { for: 'pc-sh-proof-file' }, 'Proof file'), h('input', { id: 'pc-sh-proof-file', type: 'file', accept: '.json,application/json', 'data-testid': 'pc-sh-proof-file', onchange: async (e) => { const f = e.target.files?.[0]; if (f) { try { checkProof(await readFileText(f)); } catch (err) { put(backOut, h('p', { class: 'alert', role: 'alert' }, err.message)); } } } })),
    h('div', { class: 'field' }, h('label', { for: 'pc-sh-proof' }, 'Or paste it'), proofPaste),
    h('div', { class: 'pc-actions' }, h('button', { type: 'button', 'data-testid': 'pc-sh-check-proof', onclick: () => checkProof(proofPaste.value) }, 'Check proof')), backOut);

  return { destroy() {} };
}

