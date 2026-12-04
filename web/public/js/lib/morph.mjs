// Minimal in-place DOM update for screens that rebuild their whole view on every state change.
//
//   const h = withHandlers(baseH);         // use this h to build the view: event handlers become replaceable
//   morph(root, view());                   // instead of root.replaceChildren(...view())
//
// morph() makes `root` look like the freshly built nodes while keeping every existing element that is still wanted: the
// same <input>, <select> and <button> stay in the page with their focus, caret and typed value; only changed text and
// attributes are written, and only nodes that are really new or gone are inserted or removed. Elements are matched by
// tag and a key (data-focus, data-field, data-answer, data-rule, data-testid, id, an option's value), otherwise by their
// order among siblings of the same tag. Nothing is parsed as markup: text goes in as text.
//
// Event handlers of a kept element are replaced by the new ones (see withHandlers), so a kept control never calls a
// closure that belongs to an earlier render.

const KEYS = ['data-focus', 'data-field', 'data-answer', 'data-rule', 'data-testid', 'id'];
const PROPS = { INPUT: ['checked', 'value'], SELECT: ['value'], TEXTAREA: ['value'], OPTION: ['selected'] };

/** h with replaceable handlers: `on*` attributes are stored on the element and dispatched through one listener per type. */
export function withHandlers(baseH) {
  return function h(tag, attrs, ...kids) {
    let plain = attrs;
    let handlers = null;
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (k.startsWith('on') && typeof v === 'function') {
          if (plain === attrs) plain = { ...attrs };
          delete plain[k];
          (handlers ??= {})[k.slice(2)] = v;
        }
      }
    }
    const el = baseH(tag, plain, ...kids);
    if (handlers) setHandlers(el, handlers);
    return el;
  };
}

function setHandlers(el, handlers) {
  el.__on = handlers;
  el.__listening ??= new Set();
  for (const type of Object.keys(handlers)) {
    if (el.__listening.has(type)) continue;
    el.__listening.add(type);
    el.addEventListener(type, (ev) => el.__on?.[ev.type]?.(ev));
  }
}

const keyOf = (node, seen) => {
  let key;
  if (node.nodeType === 3) key = '#text';
  else if (node.nodeType !== 1) key = `#${node.nodeType}`;
  else {
    key = node.tagName;
    if (node.tagName === 'OPTION') key += `|${node.getAttribute('value') ?? ''}`;
    else for (const a of KEYS) { const v = node.getAttribute(a); if (v !== null && v !== '') { key += `|${a}=${v}`; break; } }
  }
  const n = seen.get(key) ?? 0;
  seen.set(key, n + 1);
  return `${key}#${n}`;
};

function syncAttributes(old, next) {
  for (const a of [...old.attributes]) if (!next.hasAttribute(a.name)) old.removeAttribute(a.name);
  for (const a of next.attributes) if (old.getAttribute(a.name) !== a.value) old.setAttribute(a.name, a.value);
}

function morphNode(old, next) {
  if (old.nodeType === 3 || old.nodeType === 8) { if (old.nodeValue !== next.nodeValue) old.nodeValue = next.nodeValue; return; }
  syncAttributes(old, next);
  old.__on = next.__on ?? null;
  if (next.__on) setHandlers(old, next.__on);
  morphChildren(old, [...next.childNodes]);
  // live state that attributes do not carry: a ticked radio, a chosen option, a read-only field's text
  for (const p of PROPS[old.tagName] ?? []) if (old[p] !== next[p]) old[p] = next[p];
}

/** Makes the children of `parent` equal to `wanted` (nodes built off-document), reusing matching existing nodes. */
export function morphChildren(parent, wanted) {
  const have = new Map();
  const seenOld = new Map();
  for (const c of parent.childNodes) have.set(keyOf(c, seenOld), c);
  const seenNew = new Map();
  const result = wanted.map((n) => {
    const k = keyOf(n, seenNew);
    const o = have.get(k);
    if (!o) return n;
    have.delete(k);
    morphNode(o, n);
    return o;
  });
  for (const gone of have.values()) gone.remove();
  let at = parent.firstChild;
  for (const r of result) {
    if (r === at) at = at.nextSibling;
    else parent.insertBefore(r, at);
  }
}

/** Replaces `root`'s content with `nodes`, keeping what can be kept. Null, undefined and false are skipped. */
export function morph(root, nodes) {
  morphChildren(root, nodes.flat(Infinity).filter((n) => n != null && n !== false));
}
