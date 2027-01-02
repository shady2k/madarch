import { isEventError, projectEventPresentation, type EventPresentation } from "@madarch/contract-event-log";
import type { Plugin } from "@madarch/plugin-api";
import {
  graphRow,
  graphStorage,
  type GraphStorage,
  type GraphTransaction,
  type Justification,
} from "@madarch/contract-graph";
type EventEntry = NonNullable<Parameters<GraphTransaction["record"]>[2]>[number];
type Progress = { runId: string; processed: number; total: number };
type EventRecord = EventEntry & {
  readonly seq: number;
  readonly progress?: Progress;
  readonly presentation?: EventPresentation;
  readonly groupEvents?: readonly EventRecord[];
};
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
const CHUNK = "fill.chunk.completed";
type Payload = Partial<Progress> & {
  operation?: string;
  producerId?: string;
};
const eventPayload = (e: EventRecord) => e.payload as Payload | undefined;
const isReceipt = (e: EventRecord) => e.topic === "operation.receipt";
const presentationOf = (event: EventRecord) => event.presentation ?? projectEventPresentation(event);
const isError = (event: EventRecord) => isEventError(presentationOf(event).result);
const isRead = (event: EventRecord) => presentationOf(event).operation === "read";
const isSystemReceipt = (e: Parameters<typeof isRead>[0]) =>
  e.topic === "operation.receipt" && e.audit?.via === "system";
const isRunEvent = (e: EventRecord) => Boolean(e.audit?.runId ?? eventPayload(e)?.runId);
const receiptOperation = (e: EventRecord) =>
  isReceipt(e)
    ? eventPayload(e)?.operation || e.summary?.match(/^([a-z][a-z0-9_.-]*)\s*\([a-z_]+\)$/i)?.[1]
    : undefined;
const isGraphWriteReceipt = (e: EventRecord) => receiptOperation(e) === "graph.write";
const isInitialization = (e: EventRecord) => e.purpose === "system-initialization";
const isTechnical = (e: EventRecord) =>
  isRead(e) || isGraphWriteReceipt(e) || isSystemReceipt(e) || isInitialization(e);
const matchesChanges = (e: EventRecord, latest: ReadonlySet<number>) =>
  !isRead(e) &&
  !isGraphWriteReceipt(e) &&
  ((!isSystemReceipt(e) && !isInitialization(e)) || isError(e)) &&
  latestOrRegular(e, latest);
function matchesCategory(e: EventRecord, category: EventQuery["category"], latest: ReadonlySet<number>) {
  if (category === "errors") return isError(e);
  if (category === "technical") return isTechnical(e) || e.topic === CHUNK;
  if (category !== "changes") return category === "runs" ? isRunEvent(e) : true;
  return matchesChanges(e, latest);
}
const latestOrRegular = (e: EventRecord, latest: ReadonlySet<number>) =>
  e.topic !== CHUNK || !e.entityId || latest.has(e.seq);
const exactKeys = ["id", "topic", "entityType", "entityId"] as const;
function okMeta(e: EventRecord, q: EventQuery) {
  return (
    exactKeys.every((key) => !q[key] || e[key] === q[key]) &&
    (!q.actor || [e.actor, e.audit?.actor.id, e.audit?.actor.name].includes(q.actor)) &&
    (!q.via || e.audit?.via === q.via)
  );
}
const matchesCodes = (e: EventRecord, q: EventQuery) =>
  (!q.outcome || presentationOf(e).result === q.outcome) &&
  (!q.operation || presentationOf(e).operation === q.operation);
const okRunAndOutcome = (e: EventRecord, q: EventQuery) =>
  (!q.runId || [e.entityId, e.audit?.runId, eventPayload(e)?.runId, e.progress?.runId].includes(q.runId)) &&
  matchesCodes(e, q);
function collectPayloadText(value: unknown, out: string[]): void {
  if (value === undefined || value === null) return;
  if (typeof value === "string") {
    if (value) out.push(value);
    return;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    out.push(String(value));
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectPayloadText(item, out);
    return;
  }
  if (typeof value === "object") {
    for (const item of Object.values(value)) collectPayloadText(item, out);
  }
}
function payloadText(payload: unknown): string {
  const out: string[] = [];
  collectPayloadText(payload, out);
  return out.join(" ");
}
const okText = (e: EventRecord, needle?: string) =>
  !needle ||
  [
    e.topic,
    e.summary,
    e.entityType,
    e.entityId,
    e.id,
    e.actor,
    e.audit?.actor.id,
    e.audit?.actor.name,
    e.audit?.via,
    payloadText(e.payload),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()
    .includes(needle);
function indexChunks(all: readonly EventRecord[], until: number) {
  const byRun = new Map<string, EventRecord[]>();
  const byCause = new Map<string, EventRecord[]>();
  const receipts = new Set<string>();
  for (const e of all) {
    if (Date.parse(e.occurredAt) > until) continue;
    if (isFillReceipt(e)) receipts.add(e.id);
    if (e.topic !== CHUNK) continue;
    appendChunk(byRun, e.entityId, e);
    appendChunk(byCause, e.audit?.causedBy?.eventId, e);
  }
  return { byRun, byCause, receipts };
}
const isFillReceipt = (e: EventRecord) => isReceipt(e) && eventPayload(e)?.operation === "fill.run";
function appendChunk(index: Map<string, EventRecord[]>, key: string | undefined, event: EventRecord) {
  if (key === undefined) return;
  const chunks = index.get(key);
  if (chunks) chunks.push(event);
  else index.set(key, [event]);
}
function visibleChunks(index: ReturnType<typeof indexChunks>) {
  const result = new Set<number>();
  for (const chunks of index.byRun.values()) {
    const latest = chunks.at(-1);
    const cause = latest?.audit?.causedBy?.eventId;
    if (latest && (!cause || !index.receipts.has(cause))) result.add(latest.seq);
  }
  return result;
}
function progressSample(chunk: EventRecord) {
  const payload = eventPayload(chunk);
  if (typeof payload?.processed !== "number" || typeof payload.total !== "number") return undefined;
  const runId = chunk.entityId ?? "";
  return {
    key: JSON.stringify([payload.producerId || "", runId]),
    runId,
    processed: payload.processed,
    total: payload.total,
  };
}
function progressOf(chunks: readonly EventRecord[]) {
  const latest = new Map<string, Progress>();
  for (const chunk of chunks) {
    const sample = progressSample(chunk);
    if (sample) latest.set(sample.key, sample);
  }
  if (!latest.size) return undefined;
  const result = { runId: "", processed: 0, total: 0 };
  for (const item of latest.values()) {
    if (item.runId > result.runId) result.runId = item.runId;
    result.processed += item.processed;
    result.total += item.total;
  }
  return result;
}
function projectProgress(e: EventRecord, q: EventQuery, index: ReturnType<typeof indexChunks>) {
  const chunks = isFillReceipt(e) ? index.byCause.get(e.id) : chunksForRun(e, q, index);
  const progress = chunks && progressOf(chunks);
  return progress ? { ...e, progress } : e;
}
function chunksForRun(e: EventRecord, q: EventQuery, index: ReturnType<typeof indexChunks>) {
  if (q.category !== "changes" || e.topic !== CHUNK || e.entityId === undefined) return undefined;
  return index.byRun.get(e.entityId)?.filter((chunk) => chunk.seq <= e.seq);
}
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
function matcher(q: EventQuery, until: number, latest: ReadonlySet<number>) {
  const since = parseSince(q.since) ?? -Infinity;
  const needle = q.search?.trim().toLowerCase();
  return (e: EventRecord) => {
    const at = Date.parse(e.occurredAt);
    return (
      at >= since &&
      at <= until &&
      okMeta(e, q) &&
      okRunAndOutcome(e, q) &&
      okText(e, needle) &&
      matchesCategory(e, q.category, latest)
    );
  };
}
function buildEventPage(items: EventRecord[], lim: number, hasMore: boolean, total: number, before?: bigint) {
  const cursor = hasMore ? String(items[lim - 1]?.seq) : undefined;
  return {
    items,
    ...(cursor !== undefined ? { cursor } : {}),
    ...(before === undefined ? { total } : {}),
  };
}
const isBetterGroupRep = (prev: EventRecord | undefined, next: EventRecord): boolean => {
  if (!prev) return true;
  if (next.primary === true && prev.primary !== true) return true;
  return Boolean(next.primary) === Boolean(prev.primary) && next.seq > prev.seq;
};
function collectGroupMembers(all: readonly EventRecord[], until: number): Map<string, EventRecord[]> {
  const byGroup = new Map<string, EventRecord[]>();
  for (const e of all) {
    if (!e.groupId || Date.parse(e.occurredAt) > until) continue;
    const list = byGroup.get(e.groupId) ?? [];
    list.push(e);
    byGroup.set(e.groupId, list);
  }
  return byGroup;
}
function attachMemoryGroupMembers(items: readonly EventRecord[], byGroup: ReadonlyMap<string, readonly EventRecord[]>) {
  return items.map((item) => {
    const members = item.groupId ? (byGroup.get(item.groupId) ?? []).filter((m) => m.id !== item.id) : [];
    return members.length ? { ...item, groupEvents: members } : item;
  });
}
function pickGroupedReps(all: readonly EventRecord[], q: EventQuery, until: number): EventRecord[] {
  const index = indexChunks(all, until);
  const matches = matcher(q, until, visibleChunks(index));
  const matchedGroups = new Set<string>();
  const ungrouped: EventRecord[] = [];
  for (const e of all) {
    const item = projectProgress(e, q, index);
    if (!matches(item)) continue;
    if (item.groupId) matchedGroups.add(item.groupId);
    else ungrouped.push(item);
  }
  const reps = new Map<string, EventRecord>();
  for (const e of all) {
    if (!e.groupId || !matchedGroups.has(e.groupId) || Date.parse(e.occurredAt) > until) continue;
    const item = projectProgress(e, q, index);
    if (isBetterGroupRep(reps.get(e.groupId), item)) reps.set(e.groupId, item);
  }
  return [...ungrouped, ...reps.values()].sort((a, b) => b.seq - a.seq);
}
function queryGroupedEvents(all: readonly EventRecord[], q: EventQuery) {
  const [lim, before, until] = [normLimit(q.limit), parseCursor(q.cursor), parseSince(q.until) ?? Infinity];
  const ordered = pickGroupedReps(all, q, until);
  const filtered = before === undefined ? ordered : ordered.filter((e) => BigInt(e.seq) < before);
  const items = attachMemoryGroupMembers(filtered.slice(0, lim), collectGroupMembers(all, until));
  return buildEventPage(items, lim, filtered.length > lim, filtered.length, before);
}
function queryFlatEvents(all: readonly EventRecord[], q: EventQuery) {
  const [lim, before, until] = [normLimit(q.limit), parseCursor(q.cursor), parseSince(q.until) ?? Infinity];
  const index = indexChunks(all, until);
  const matches = matcher(q, until, visibleChunks(index));
  const items: EventRecord[] = [];
  let hasMore = false;
  let total = 0;
  for (let i = findStart(all, before); i >= 0; i--) {
    const e = all[i];
    if (!e) continue;
    const item = projectProgress(e, q, index);
    if (!matches(item)) continue;
    total++;
    if (items.length < lim) items.push(item);
    else hasMore = true;
  }
  return buildEventPage(items, lim, hasMore, total, before);
}
function queryEvents(all: readonly EventRecord[] = [], q: EventQuery) {
  return q.category === "changes" && !q.id ? queryGroupedEvents(all, q) : queryFlatEvents(all, q);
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
  const edge = edgeValue(row);
  return edge !== undefined && edge.active !== false && (edge.fromId === id || edge.toId === id) && live(row, at);
}
function edgeValue(row: Justification) {
  const fact = graphRow.safeParse(row.fact).data;
  return fact?.kind === "edge" ? graphRow.safeParse(fact.value).data : undefined;
}
const orderedEdge = (r: Justification, id: string, type: string, inc: boolean): boolean => {
  const edge = edgeValue(r);
  return edge?.active === true && edge.relationType === type && edge[inc ? "toId" : "fromId"] === id;
};
function makeTx(
  committedRows: Map<string, Justification> | undefined,
  committedReceipts: Map<string, string> | undefined,
  pendingRows: Map<string, Justification>,
  pendingReceipts: Map<string, string>,
  pendingEvents: EventEntry[],
): GraphTransaction {
  const all = () => [...new Map([...(committedRows ?? []), ...pendingRows]).values()];
  const incident = (id: string, at: string) =>
    all().filter((r) => (r.id.startsWith("edge:") || r.id.startsWith("node:")) && liveEdge(r, id, Date.parse(at)));
  return {
    read: () => Promise.resolve(all()),
    liveEdges: (id, at) => Promise.resolve(incident(id, at)),
    hasLiveEdges: (id, at) => Promise.resolve(incident(id, at).length > 0),
    orderedEdges: (id, type, inc) => Promise.resolve(all().filter((r) => orderedEdge(r, id, type, inc))),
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
  const [events, acquire] = [new Map<string, EventRecord[]>(), createGraphLock()];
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
          for (const e of pEvs) b.push({ ...e, seq: ++seq, presentation: projectEventPresentation(e) });
        }
        return { outcome: "committed" };
      } finally {
        release();
      }
    },
    read: (scope) => Promise.resolve([...(rows.get(scope.graphId)?.values() ?? [])]),
    getByIds: ({ graphId }, ids) => Promise.resolve(ids.flatMap((id) => rows.get(graphId)?.get(id) ?? [])),
    getByIdPrefix: ({ graphId }, prefix, _signal, page) => {
      if (!prefix.length) return Promise.resolve([]);
      const { at, afterId, limit } = page ?? {};
      const items = [...(rows.get(graphId)?.values() ?? [])]
        .filter((r) => r.id.startsWith(prefix) && (at === undefined || live(r, at)))
        .sort((a, b) => Buffer.compare(Buffer.from(a.id), Buffer.from(b.id)));
      const after = afterId === undefined ? undefined : Buffer.from(afterId);
      const filtered = after ? items.filter((r) => Buffer.compare(Buffer.from(r.id), after) > 0) : items;
      return Promise.resolve(limit !== undefined ? filtered.slice(0, limit) : filtered);
    },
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
