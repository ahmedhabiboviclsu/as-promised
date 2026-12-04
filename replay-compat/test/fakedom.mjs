// A tiny DOM: enough for the page script and the panel, nothing more.
export class Node_ {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.listeners = {}; this.textContent = ''; this.value = ''; this.className = ''; }
  append(...kids) { for (const k of kids) this.children.push(k); }
  replaceChildren(...kids) { this.children = kids; }
  setAttribute(k, v) { this.attrs[k] = v; if (k === 'id') this.id = v; }
  addEventListener(t, fn) { this.listeners[t] = fn; }
  click() { this.listeners.click?.(); }
  remove() {}
  walk(fn) { fn(this); for (const c of this.children) if (c instanceof Node_) c.walk(fn); }
  text() { let s = this.textContent; for (const c of this.children) s += c instanceof Node_ ? c.text() : String(c); return s; }
}

