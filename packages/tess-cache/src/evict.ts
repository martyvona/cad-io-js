// The stores' bookkeeping: each entry's size, cost and uses, which entries to evict to stay within `maxBytes`, and the
// total. GreedyDual-Size-Frequency: each entry's priority H = L + uses x cost / size, set when it's stored or used; the
// least H evicted first (ties the least recently used), and L raised to it, so an entry not used ages against those
// that are. Cost is what it took to make the entry (its meshing time): a cache smaller than a model, read again in
// the same order, then keeps the entries that cost the most per byte rather than those used last, which a scan of
// cheap ones would evict (LRU evicts on each miss the entry asked next and hits nothing). Without a cost, an entry's
// cost is its size: uses alone, aged.

/** An entry's standing: its size, cost, uses and priority (what a store persists to rank it again when reopened). */
export interface Standing {
  size: number;
  cost: number;
  uses: number;
  h: number;
}

export class Gdsf {
  /** Insertion order is recency: the first key is the least recently used (ties in H go to it). */
  private entries = new Map<string, Standing>();
  /** The priority of the entry evicted last (aging: entries stored or used later rank above it). */
  private l = 0;
  /** Whether a standing persisted before has been taken (a reopened store's L is the least of them). */
  private restored = false;
  total = 0;
  readonly maxBytes: number;

  constructor(maxBytes: number) {
    this.maxBytes = maxBytes;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  /** The keys, least recently used first. */
  keys(): string[] {
    return [...this.entries.keys()];
  }

  /** The entry's standing (a copy), if held. */
  standing(key: string): Standing | undefined {
    const s = this.entries.get(key);
    return s && { ...s };
  }

  /** Marks `key` as just used: one more use, its priority set again from L. */
  touch(key: string): void {
    const s = this.entries.get(key);
    if (!s) return;
    this.entries.delete(key);
    s.uses++;
    s.h = this.l + (s.uses * s.cost) / Math.max(s.size, 1);
    this.entries.set(key, s);
  }

  /**
   * Records `key` as just stored with `size` bytes that cost `cost` to make (default its size), and returns the keys
   * to evict to stay within `maxBytes`, the least priority first: just `key` if `size` alone exceeds it (as when
   * `maxBytes` was lowered between runs). `kept`: a standing persisted before (a store reopened), taken as it was,
   * the least of them L.
   */
  add(key: string, size: number, cost?: number, kept?: Standing): string[] {
    this.remove(key);
    if (size > this.maxBytes) return [key];
    const c = cost !== undefined && cost > 0 ? cost : size;
    const s: Standing = kept ? { ...kept, size } : { size, cost: c, uses: 1, h: this.l + c / Math.max(size, 1) };
    if (kept) this.l = this.restored ? Math.min(this.l, s.h) : s.h, this.restored = true;
    this.entries.set(key, s);
    this.total += size;
    const evict: string[] = [];
    while (this.total > this.maxBytes) {
      let least: string | undefined, lh = Infinity;
      for (const [k, x] of this.entries) if (x.h < lh) { least = k; lh = x.h; }
      const x = this.entries.get(least!)!;
      this.l = Math.max(this.l, x.h);
      evict.push(least!);
      this.entries.delete(least!);
      this.total -= x.size;
    }
    return evict;
  }

  remove(key: string): void {
    const s = this.entries.get(key);
    if (s === undefined) return;
    this.entries.delete(key);
    this.total -= s.size;
  }

  clear(): void {
    this.entries.clear();
    this.total = 0;
    this.l = 0;
    this.restored = false;
  }
}
