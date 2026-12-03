/**
 * The kind counts one graph revision answered (madarch-64o5.68): a status poll reads them once, and a later poll of the
 * same revision reads the answer again. A failed read is never remembered, and a late answer for an older revision never
 * replaces a newer one.
 */
export interface KindCount {
  readonly kind: string;
  readonly count: number;
}

export class KindCountsCache {
  private held: { seq: number; counts: readonly KindCount[] } | undefined;
  private readonly pending = new Map<number, Promise<readonly KindCount[]>>();
  private generation = 0;

  /** Share a revision's in-flight read; failures and reads invalidated by clear are never cached. */
  async counts(seq: number, read: () => Promise<readonly KindCount[]>): Promise<readonly KindCount[]> {
    if (this.held?.seq === seq) return this.held.counts;
    const existing = this.pending.get(seq);
    if (existing !== undefined) return await existing;
    const generation = this.generation;
    const pending = (async () => {
      const counts = await read();
      if (generation === this.generation && (this.held === undefined || this.held.seq <= seq)) {
        this.held = { seq, counts };
      }
      return counts;
    })();
    this.pending.set(seq, pending);
    try {
      return await pending;
    } finally {
      if (this.pending.get(seq) === pending) this.pending.delete(seq);
    }
  }

  clear(): void {
    this.generation++;
    this.held = undefined;
    this.pending.clear();
  }
}
