// Bounded cache of prepared books. Keys are built from the exact bytes of the book file and its
// source, so any change (even one that keeps size and modification time) creates a new key.
// Entries sharing a `group` (the file path) replace each other, so stale data is dropped at once.

export class PreparedCache {
  constructor({ maxEntries = 32, maxBytes = 32 * 1024 * 1024 } = {}) {
    if (!(maxEntries >= 1) || !(maxBytes >= 1)) throw new RangeError('maxEntries and maxBytes must be positive');
    this.maxEntries = maxEntries;
    this.maxBytes = maxBytes;
    this.map = new Map(); // key -> {value, group, bytes}
    this.counters = { hits: 0, misses: 0, builds: 0, evictions: 0, invalidations: 0, enumerations: 0 };
  }

  get bytes() {
    let n = 0;
    for (const e of this.map.values()) n += e.bytes;
    return n;
  }

  /** Return the cached value for `key`, or build and store it. `build()` returns {value, bytes}. */
  get(key, group, build) {
    const hit = this.map.get(key);
    if (hit) {
      this.counters.hits++;
      this.map.delete(key);
      this.map.set(key, hit); // most recently used last
      return hit.value;
    }
    this.counters.misses++;
    for (const [k, e] of this.map) if (group && e.group === group) { this.map.delete(k); this.counters.invalidations++; }
    const { value, bytes } = build();
    this.counters.builds++;
    this.map.set(key, { value, group, bytes });
    this.#trim();
    return value;
  }

  /** Account for memory a cached value grew by (for example a memoized enumeration). */
  charge(key, extra) {
    const e = this.map.get(key);
    if (!e) return;
    e.bytes += extra;
    this.#trim();
  }

  #trim() {
    while (this.map.size > this.maxEntries || (this.map.size > 0 && this.bytes > this.maxBytes)) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
      this.counters.evictions++;
    }
  }

  stats() {
    return { entries: this.map.size, bytes: this.bytes, maxEntries: this.maxEntries, maxBytes: this.maxBytes, ...this.counters };
  }

  reset() {
    this.map.clear();
    for (const k of Object.keys(this.counters)) this.counters[k] = 0;
  }
}

/** Shared by the CLI and both MCP servers inside one process. */
export const sharedCache = new PreparedCache();
