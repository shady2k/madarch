import type { Plugin } from "@madarch/plugin-api";
import { graphStorage, type GraphStorage, type GraphTransaction, type Justification } from "@madarch/contract-graph";
type EventEntry = NonNullable<Parameters<GraphTransaction["record"]>[2]>[number];
type EventRecord = EventEntry & { readonly seq: number };
type EventQuery = Parameters<NonNullable<GraphStorage["listEvents"]>>[1];
const MAX_BIGINT = 9223372036854775807n;
function findStart(all: readonly EventRecord[], before: bigint | undefined): number {
  if (before === undefined) return all.length - 1;
  let [lo, hi] = [0, all.length];
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const row = all[mid];
    if (row && BigInt(row.seq) < before) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}
const okMeta = (e: EventRecord, q: EventQuery) =>
  (!q.topic || e.topic === q.topic) &&
  (!q.entityType || e.entityType === q.entityType) &&
  (!q.entityId || e.entityId === q.entityId);
const okText = (e: EventRecord, needle?: string) =>
  !needle || [e.topic, e.summary, e.entityType, e.entityId].some((v) => v?.toLowerCase().includes(needle));
const matchRow = (e: EventRecord | undefined, q: EventQuery, sinceMs?: number, needle?: string): e is EventRecord =>
  Boolean(e && (sinceMs === undefined || Date.parse(e.occurredAt) >= sinceMs) && okMeta(e, q) && okText(e, needle));
function parseCursor(raw?: string): bigint | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d{1,19}$/.test(raw) || BigInt(raw) > MAX_BIGINT) throw new Error("Invalid cursor");
  return BigInt(raw);
}
function parseSince(raw?: string): number | undefined {
  if (raw === undefined) return undefined;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) throw new Error("Invalid since");
  return ms;
}
const normLimit = (raw?: number) => Math.min(Math.max(Math.trunc(raw ?? 50), 1), 200);
function queryEvents(all: readonly EventRecord[] | undefined, q: EventQuery) {
  if (!all?.length) return { items: [] };
  const [lim, before, sinceMs] = [normLimit(q.limit), parseCursor(q.cursor), parseSince(q.since)];
  const needle = q.search?.trim().toLowerCase();
  const items: EventRecord[] = [];
  for (let i = findStart(all, before); i >= 0; i--) {
    const e = all[i];
    if (!matchRow(e, q, sinceMs, needle)) continue;
    if (items.length === lim) return { items, cursor: String(items[lim - 1]?.seq) };
    items.push(e);
  }
  return { items };
}
interface MemoryGraphSeed {
  readonly graphId: string;
  readonly items: readonly Justification[];
}
function createGraphLock() {
  const queues = new Map<string, Promise<void>>();
  return async (id: string): Promise<() => void> => {
    const previous = queues.get(id) ?? Promise.resolve();
    let release = () => {};
    queues.set(id, new Promise<void>((resolve) => void (release = resolve)));
    await previous;
    return release;
  };
}
function mergeInto<V>(target: Map<string, Map<string, V>>, id: string, pending: Map<string, V>): void {
  if (!pending.size) return;
  const inner = target.get(id) ?? new Map<string, V>();
  target.set(id, inner);
  for (const [k, v] of pending) inner.set(k, v);
}
const live = (row: Justification, at: number) =>
  !(Date.parse(row.validFrom) > at || (row.revokedAt && Date.parse(row.revokedAt) <= at));
function liveEdge(row: Justification, id: string, at: number): boolean {
  const fact = row.fact as { kind?: unknown; value?: Record<string, unknown> } | null;
  const { active, fromId, toId } = fact?.value ?? {};
  return fact?.kind === "edge" && active !== false && (fromId === id || toId === id) && live(row, at);
}
const orderedEdge = (r: Justification, id: string, type: string, inc: boolean): boolean => {
  const f = r.fact as { kind?: unknown; value?: Record<string, unknown> } | null;
  return (
    f?.kind === "edge" &&
    f.value?.active === true &&
    f.value.relationType === type &&
    f.value[inc ? "toId" : "fromId"] === id
  );
};
function makeTx(
  committedRows: Map<string, Justification> | undefined,
  committedReceipts: Map<string, string> | undefined,
  pendingRows: Map<string, Justification>,
  pendingReceipts: Map<string, string>,
  pendingEvents: EventEntry[],
): GraphTransaction {
  return {
    hasLiveEdges: (id, at) =>
      Promise.resolve(
        Array.from(committedRows?.values() ?? []).some(
          (r) => (r.id.startsWith("edge:") || r.id.startsWith("node:")) && liveEdge(r, id, Date.parse(at)),
        ),
      ),
    orderedEdges: (id, type, inc) =>
      Promise.resolve(
        [...new Map([...(committedRows ?? []), ...pendingRows]).values()].filter((r) => orderedEdge(r, id, type, inc)),
      ),
    getByIds: (ids) => {
      const found: Justification[] = [];
      for (const id of ids) {
        const entry = pendingRows.get(id) ?? committedRows?.get(id);
        if (entry !== undefined) found.push(entry);
      }
      return Promise.resolve(found);
    },
    upsert: (items) => {
      for (const item of items) pendingRows.set(item.id, item);
      return Promise.resolve();
    },
    receipt: (id) => Promise.resolve(pendingReceipts.get(id) ?? committedReceipts?.get(id)),
    record: (id, payload, events) => {
      pendingReceipts.set(id, payload);
      if (events?.length) pendingEvents.push(...events);
      return Promise.resolve();
    },
  };
}
function createMemoryStorage(seed?: MemoryGraphSeed): GraphStorage {
  const rows = new Map<string, Map<string, Justification>>();
  const receipts = new Map<string, Map<string, string>>();
  const events = new Map<string, EventRecord[]>(),
    acquire = createGraphLock();
  let seq = 0;
  if (seed?.items.length) rows.set(seed.graphId, new Map(seed.items.map((item) => [item.id, item])));
  return {
    async transaction(scope, signal, work) {
      const release = await acquire(scope.graphId);
      try {
        const [pRows, pRecs, pEvs] = [new Map<string, Justification>(), new Map<string, string>(), [] as EventEntry[]];
        await work(makeTx(rows.get(scope.graphId), receipts.get(scope.graphId), pRows, pRecs, pEvs));
        if (signal.aborted) return { outcome: "rolled_back" };
        mergeInto(rows, scope.graphId, pRows);
        mergeInto(receipts, scope.graphId, pRecs);
        if (pEvs.length) {
          const b = events.get(scope.graphId) ?? (events.set(scope.graphId, []).get(scope.graphId) as EventRecord[]);
          for (const e of pEvs) b.push({ ...e, seq: ++seq });
        }
        return { outcome: "committed" };
      } finally {
        release();
      }
    },
    read: (scope) => Promise.resolve([...(rows.get(scope.graphId)?.values() ?? [])]),
    getByIds: ({ graphId }, ids) => Promise.resolve(ids.flatMap((id) => rows.get(graphId)?.get(id) ?? [])),
    listEvents: (scope, q) => Promise.resolve(queryEvents(events.get(scope.graphId), q)),
  };
}
export function createMemoryGraphStorage(seed?: MemoryGraphSeed): Plugin {
  const store = createMemoryStorage(seed);
  return {
    manifest: { version: "0.1.0", id: "graph-storage-memory", requires: [], provides: [graphStorage] },
    setup: (ctx) => void ctx.provide(graphStorage, store),
  };
}
