import type { Page, Query, Scope } from "@madarch/contract-graph";

export interface CursorChange {
  readonly graphId?: string;
  readonly subject?: string;
}

interface SavedCursor {
  readonly backendCursor: string;
  readonly scope: Scope;
  readonly signal: AbortSignal;
  readonly unlisten: () => void;
}

function sameScope(a: Scope, b: Scope): boolean {
  return a.graphId === b.graphId && a.subject === b.subject && a.revision === b.revision;
}

function matchesFilter(scope: Scope, filter?: CursorChange): boolean {
  if (!filter) return true;
  const gMatch = filter.graphId === undefined || filter.graphId === scope.graphId;
  const sMatch = filter.subject === undefined || filter.subject === scope.subject;
  return gMatch && sMatch;
}

export class CursorStore {
  private readonly entries = new Map<string, SavedCursor>();
  private stopped = false;

  constructor(private readonly maxEntries: number) {
    if (!Number.isInteger(maxEntries) || maxEntries <= 0) throw new Error("Invalid maxCursors");
  }

  private remove(token: string): SavedCursor | undefined {
    const entry = this.entries.get(token);
    if (!entry) return undefined;
    this.entries.delete(token);
    entry.unlisten();
    return entry;
  }

  private pruneAndEvict(): void {
    for (const [token, entry] of this.entries) {
      if (entry.signal.aborted) this.remove(token);
    }
    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.remove(oldest);
    }
  }

  invalidate(filter?: CursorChange): void {
    for (const [token, entry] of [...this.entries]) {
      if (matchesFilter(entry.scope, filter)) this.remove(token);
    }
  }

  resolve(query: Query, scope: Scope): Query {
    if (this.stopped) throw new Error("Graph operations stopped");
    if (query.cursor === undefined) return query;
    const saved = this.remove(query.cursor);
    if (!saved || saved.signal.aborted || !sameScope(saved.scope, scope)) throw new Error("Invalid cursor");
    return { ...query, cursor: saved.backendCursor };
  }

  save(page: Page, scope: Scope, signal: AbortSignal): Page {
    if (this.stopped || signal.aborted || page.cursor === undefined) {
      return { items: page.items };
    }
    this.pruneAndEvict();
    const token = crypto.randomUUID();
    const onAbort = () => {
      this.remove(token);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    this.entries.set(token, {
      backendCursor: page.cursor,
      scope: { ...scope },
      signal,
      unlisten: () => {
        signal.removeEventListener("abort", onAbort);
      },
    });
    return { items: page.items, cursor: token };
  }

  stop(): void {
    this.stopped = true;
    this.invalidate();
  }
}
