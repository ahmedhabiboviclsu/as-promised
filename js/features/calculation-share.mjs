// Case links: a compact, policy-fingerprinted text that restores one row's facts.
// Everything is made and read by the engine's share.js (caseLink / openCaseLink /
// policyFingerprint). A link carries facts and a policy fingerprint, never a result,
// so a link for a different policy revision can only be recalculated, not "replayed".
import { h } from '../lib/dom.mjs';
import { isCalcError } from './calculation-engine.mjs';
import { engineFacts, rebaseRow, newRow } from './calculation-ledger.mjs';

export const FP_SHOWN = 16;
export const shortFingerprint = (api, policy) => api.policyFingerprint(policy).slice(0, FP_SHOWN);

// -> { ok: true, link } | { ok: false, message }
export function makeRowLink(api, policy, facts, row) {
  try { return { ok: true, link: api.caseLink(policy, engineFacts(facts, row)) }; } catch (e) {
    if (!isCalcError(e)) throw e;
    return { ok: false, message: `This row cannot be turned into a link yet: ${e.message}` };
  }
}

// Reads a pasted link against the loaded policy. Never throws for bad text.
// -> { status: 'matches', facts, fingerprint }
//  | { status: 'mismatch', facts, linkFingerprint, currentFingerprint, usable, problem? }
//  | { status: 'corrupt' | 'invalid', message }
export function readLink(api, policy, text) {
  const link = String(text ?? '').trim();
  if (!link) return { status: 'corrupt', message: 'Paste a case link first (it starts with "calc1.").' };
  try {
    const r = api.openCaseLink(link, policy);
    return { status: 'matches', facts: r.facts, fingerprint: r.linkPolicyFingerprint };
  } catch (e) {
    if (!isCalcError(e)) throw e;
    if (e.code === 'STALE_POLICY') {
      const d = e.detail ?? {};
      const out = { status: 'mismatch', linkFingerprint: d.linkPolicyFingerprint, currentFingerprint: (d.policyFingerprint ?? '').slice(0, FP_SHOWN) };
      try {
        const bare = api.openCaseLink(link);
        out.facts = bare.facts;
        try { api.prepare(policy).checkFacts(bare.facts); out.usable = true; } catch (x) {
          if (!isCalcError(x)) throw x;
          out.usable = false; out.problem = x.message;
        }
      } catch (x) {
        if (!isCalcError(x)) throw x;
        return { status: 'corrupt', message: x.message };
      }
      return out;
    }
    return { status: e.code === 'LINK_CORRUPT' ? 'corrupt' : 'invalid', message: e.message };
  }
}

// Editor row for restored facts. Scalar facts that are absent from the link stay unknown.
export function rowFromLink(facts, linkFacts, id, label) {
  const base = newRow(facts, id, label);
  base.facts = { ...base.facts, ...structuredClone(linkFacts) };
  base.unknown = facts.filter((d) => d.type !== 'list' && !(d.name in linkFacts)).map((d) => d.name);
  return rebaseRow(base, facts);
}

const factLine = (facts) => Object.entries(facts).map(([k, v]) => `${k} = ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ') || 'no facts';

// Per-row control: shows the link in a read-only box with a copy button.
export function rowLinkControl(getLink, say) {
  const box = h('input', { type: 'text', readonly: true, 'aria-label': 'Case link', class: 'calc-link', autocomplete: 'off', spellcheck: 'false' });
  const note = h('span', { class: 'help', 'aria-live': 'polite' });
  const wrap = h('div', { class: 'calc-linkbox', hidden: true }, box, note);
  const btn = h('button', { type: 'button', class: 'secondary', 'data-make-link': '', onclick: async () => {
    const r = getLink();
    wrap.hidden = false;
    if (!r.ok) { box.value = ''; note.textContent = r.message; return; }
    box.value = r.link;
    box.select();
    let copied = false;
    try { await navigator.clipboard.writeText(r.link); copied = true; } catch { /* clipboard may be blocked; the text is selected */ }
    note.textContent = copied ? 'Link copied. It restores these facts for this policy revision only.' : 'Select and copy the link. It restores these facts for this policy revision only.';
    say?.(note.textContent);
  } }, 'Case link');
  return h('div', {}, btn, wrap);
}

// Section: paste a link, restore it, or handle a policy mismatch.
// ctx: { api, getPolicy, getFacts, addRow(linkFacts, label), canAddRow(), say(kind,text) }
export function linkSection(ctx) {
  const input = h('input', { type: 'text', id: 'calc-link-in', autocomplete: 'off', spellcheck: 'false', placeholder: 'calc1.…' });
  const result = h('div', { 'aria-live': 'polite', 'data-link-result': '' });
  const open = () => {
    result.replaceChildren();
    const policy = ctx.getPolicy();
    const r = readLink(ctx.api, policy, input.value);
    if (r.status === 'matches') {
      if (!ctx.canAddRow()) { result.replaceChildren(h('p', { class: 'alert', role: 'alert' }, 'The ledger is full. Remove a row first.')); return; }
      ctx.addRow(r.facts, 'Restored from case link');
      result.replaceChildren(h('p', { class: 'check ok', 'data-link-status': 'matches' }, `\u2713 The link matches this policy (fingerprint ${r.fingerprint}). Its facts were added as a new row and calculated.`));
      return;
    }
    if (r.status === 'mismatch') {
      const fix = r.usable
        ? h('p', {}, h('button', { type: 'button', id: 'calc-link-recompute', onclick: () => {
          if (!ctx.canAddRow()) { result.replaceChildren(h('p', { class: 'alert', role: 'alert' }, 'The ledger is full. Remove a row first.')); return; }
          ctx.addRow(r.facts, 'Link from another policy revision, recalculated');
          result.replaceChildren(h('p', { class: 'notice', role: 'status', 'data-link-status': 'recomputed' },
            `Added as a new row and recalculated with the loaded policy (fingerprint ${r.currentFingerprint}). The link carries no result, so the answer the other revision gave is not known and may differ.`));
        } }, 'Recalculate these facts with the loaded policy'))
        : h('p', { class: 'meta' }, `These facts do not fit the loaded policy (${r.problem}), so nothing can be recalculated.`);
      result.replaceChildren(h('div', { class: 'alert', role: 'alert', 'data-link-status': 'mismatch' },
        h('p', {}, h('strong', {}, 'This link was made for a different policy revision.')),
        h('p', {}, `Link policy fingerprint ${r.linkFingerprint}; loaded policy ${r.currentFingerprint}. Nothing was added to the ledger.`),
        h('p', { class: 'meta' }, `Facts in the link: ${factLine(r.facts)}`)), fix);
      return;
    }
    result.replaceChildren(h('p', { class: 'alert', role: 'alert', 'data-link-status': r.status }, r.status === 'corrupt' ? `The link cannot be used: ${r.message}` : `The link does not fit this policy: ${r.message}`));
  };
  return h('div', {},
    h('h3', {}, 'Open a case link'),
    h('div', { class: 'row' },
      h('label', { class: 'field' }, h('span', {}, 'Case link'), input,
        h('span', { class: 'help' }, 'Use "Case link" on a row to make one. The link holds the facts and a fingerprint of the policy it was made for.')),
      h('button', { type: 'button', id: 'calc-link-open', onclick: open }, 'Open link')),
    result);
}
