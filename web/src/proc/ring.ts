/** Fixed-capacity ring buffer of numeric columns (struct-of-arrays, no allocation per push). */
export class Ring<K extends string> {
  private cols: Record<K, Float64Array>;
  private head = 0;
  private n = 0;

  constructor(readonly keys: readonly K[], readonly capacity: number) {
    this.cols = Object.fromEntries(keys.map((k) => [k, new Float64Array(capacity)])) as Record<K, Float64Array>;
  }

  push(row: Record<K, number>): void {
    for (const k of this.keys) this.cols[k][this.head] = row[k];
    this.head = (this.head + 1) % this.capacity;
    if (this.n < this.capacity) this.n++;
  }

  get length(): number {
    return this.n;
  }

  clear(): void {
    this.head = 0;
    this.n = 0;
  }

  /** Oldest-to-newest copies of each column, keeping only rows where `key` >= `min` (key must be monotonic). */
  since(key: K, min: number): Record<K, Float64Array> {
    const start = (this.head - this.n + this.capacity) % this.capacity;
    const first = Math.min(this.n, this.capacity - start);
    // binary search on the key column (logical index -> physical index)
    const kc = this.cols[key];
    const at = (i: number) => kc[i < first ? start + i : i - first];
    let lo = 0, hi = this.n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (at(mid) < min) lo = mid + 1;
      else hi = mid;
    }
    const out = {} as Record<K, Float64Array>;
    const len = this.n - lo;
    for (const k of this.keys) {
      const src = this.cols[k];
      const dst = new Float64Array(len);
      if (lo < first) {
        dst.set(src.subarray(start + lo, start + first), 0);
        dst.set(src.subarray(0, this.n - first), first - lo);
      } else {
        dst.set(src.subarray(lo - first, this.n - first), 0);
      }
      out[k] = dst;
    }
    return out;
  }
}
