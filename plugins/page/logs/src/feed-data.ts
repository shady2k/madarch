import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { record, type UiComponentContext } from "@madarch/contract-ui";
import type { EventItem } from "./event-row.tsx";
import { asRows, type EventFilters, type RefreshPage, type FeedState } from "./feed-types.ts";
import { matchIds, searchGraphIds } from "./names.ts";
import { useLiveFeed } from "./live-feed.ts";

const DEFAULT_FILTERS = { category: "changes" };
type FeedSpec = {
  op: string;
  limit: number;
  filters: EventFilters;
  q: string;
  cur: string | undefined;
  after: string | undefined;
};
type FeedContext = Pick<UiComponentContext, "invoke" | "operations" | "signal">;
type FeedCfg = { enabled: boolean; op: string; limit: number };
export type Names = ReadonlyMap<string, string>;
const sortDesc = (items: Iterable<EventItem>) => [...items].sort((a, b) => (BigInt(a.seq) > BigInt(b.seq) ? -1 : 1));
const SNAPSHOT_RE = /^\d+:\d+:(?:\d+(?:,\d+)*)?$/;
type SnapshotParts = { readonly xmin: bigint; readonly xmax: bigint; readonly xips: readonly bigint[] };
const compareBig = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0);
const parseSnapshot = (value: string): SnapshotParts | undefined => {
  const [xmin, xmax, xip] = value.split(":");
  if (xmin === undefined || xmax === undefined) return undefined;
  const xips = xip ? xip.split(",").map((item) => BigInt(item)) : [];
  return { xmin: BigInt(xmin), xmax: BigInt(xmax), xips };
};
const formatSnapshot = ({ xmin, xmax, xips }: SnapshotParts) =>
  `${String(xmin)}:${String(xmax)}:${xips.map(String).join(",")}`;
const earlierSnapshot = (a: string | undefined, b: string | undefined): string | undefined => {
  if (!a) return b;
  if (!b) return a;
  const [pa, pb] = [parseSnapshot(a), parseSnapshot(b)];
  if (!pa || !pb) return a;
  const bounds = compareBig(pa.xmin, pb.xmin) || compareBig(pa.xmax, pb.xmax);
  if (bounds !== 0) return bounds < 0 ? a : b;
  const xips = [...new Set([...pa.xips, ...pb.xips])].sort(compareBig);
  return formatSnapshot({ xmin: pa.xmin, xmax: pa.xmax, xips });
};
function pageFields(fields: object = {}) {
  return {
    cursor: "cursor" in fields ? fields.cursor : undefined,
    total: "total" in fields ? fields.total : undefined,
    snapshot: "snapshot" in fields ? fields.snapshot : undefined,
  };
}

function decodePage(fields: object | undefined, hasResponse: boolean) {
  const { cursor, total, snapshot } = pageFields(fields);
  return {
    items: asRows(fields),
    cursor: typeof cursor === "string" ? cursor : undefined,
    total: typeof total === "number" && Number.isFinite(total) ? total : undefined,
    snapshot: typeof snapshot === "string" && SNAPSHOT_RE.test(snapshot) ? snapshot : undefined,
    isRecord: fields !== undefined,
    hasResponse,
  };
}

function pageTotal(prev: FeedState, page: ReturnType<typeof decodePage>, cursor?: string) {
  return page.total ?? (cursor ? prev.total : undefined);
}

function mergePage(prev: FeedState, page: ReturnType<typeof decodePage>, cursor?: string): FeedState {
  const { items: next, cursor: nextCursor } = page;
  const total = pageTotal(prev, page, cursor);
  const bySeq = new Map((cursor ? prev.items : []).map((i) => [BigInt(i.seq), i]));
  for (const item of next) if (!bySeq.has(BigInt(item.seq))) bySeq.set(BigInt(item.seq), item);
  const items = sortDesc(bySeq.values());
  return {
    items,
    ...(nextCursor !== undefined && nextCursor !== cursor ? { cursor: nextCursor } : {}),
    ...(total !== undefined ? { total } : {}),
    status: "ready",
    loaded: true,
  };
}
function mergePrepend(prev: readonly EventItem[], items: readonly EventItem[]) {
  const bySeq = new Map(prev.map((item) => [BigInt(item.seq), item]));
  for (const item of items) bySeq.set(BigInt(item.seq), item);
  return sortDesc(bySeq.values());
}
function mergeRefresh(prev: FeedState, page: RefreshPage): FeedState {
  const items = mergePrepend(prev.items, page.items);
  const added = items.length - prev.items.length;
  const total = prev.total !== undefined ? prev.total + Math.max(0, added) : undefined;
  return {
    ...prev,
    items,
    ...(total !== undefined ? { total } : {}),
    status: "ready",
  };
}
function feedInput(limit: number, filters: EventFilters, search: string, cursor?: string, after?: string) {
  const query = Object.fromEntries(
    Object.entries(filters).flatMap(([key, raw]) => {
      const value = raw.trim();
      if (!value) return [];
      if (key !== "since" && key !== "until") return [[key, value]];
      const date = new Date(value);
      return Number.isFinite(date.getTime()) ? [[key, date.toISOString()]] : [];
    }),
  );
  return {
    limit,
    ...query,
    ...(search ? { search } : {}),
    ...(cursor ? { cursor } : {}),
    ...(after ? { afterSnapshot: after } : {}),
  };
}
function cursorOf(cursor: string | undefined): bigint {
  return cursor !== undefined && /^\d+$/.test(cursor) ? BigInt(cursor) : -1n;
}
type PageResult = ReturnType<typeof decodePage>;
type PageFetch = (cursor?: string, after?: string) => Promise<PageResult | null>;
function newestSeq(items: readonly EventItem[]): bigint | undefined {
  let newest: bigint | undefined;
  for (const item of items) {
    const seq = BigInt(item.seq);
    if (newest === undefined || seq > newest) newest = seq;
  }
  return newest;
}
function reachedBoundary(items: readonly EventItem[], boundary: bigint | undefined): boolean {
  return boundary !== undefined && items.some((item) => BigInt(item.seq) <= boundary);
}
async function collectRefreshPages(
  fetchPage: PageFetch,
  after: string | undefined,
  boundary: bigint | undefined,
): Promise<RefreshPage | null> {
  const bySeq = new Map<bigint, EventItem>();
  let snapshot: string | undefined;
  for (let cursor: string | undefined; ; ) {
    const page = await fetchPage(cursor, after);
    if (!page?.isRecord) return null;
    const { items, cursor: nextCursor, snapshot: pageSnapshot } = page;
    snapshot = earlierSnapshot(snapshot, pageSnapshot);
    items.forEach((item) => void bySeq.set(BigInt(item.seq), item));
    if (after === undefined && reachedBoundary(items, boundary)) break;
    const next = cursorOf(nextCursor);
    if (next < 0n) break;
    cursor = String(next);
  }
  return { items: sortDesc(bySeq.values()), ...(snapshot ? { snapshot } : {}) };
}
function mergeFeeds(pages: readonly ReturnType<typeof decodePage>[], limit: number) {
  const bySeq = new Map<bigint, EventItem>();
  let frontier = -1n;
  let snapshot: string | undefined;
  for (const page of pages) {
    page.items.forEach((item) => void bySeq.set(BigInt(item.seq), item));
    snapshot = earlierSnapshot(snapshot, page.snapshot);
    const next = cursorOf(page.cursor);
    if (next > frontier) frontier = next;
  }
  // Each branch is complete only down to its own cursor. Do not emit older rows before the next fetch.
  const ready = [...bySeq.entries()].filter(([seq]) => seq >= frontier).sort(([a], [b]) => (a > b ? -1 : 1));
  const page = ready.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map(([, item]) => item),
    ...(last && (frontier >= 0n || ready.length > limit) ? { cursor: String(last[0]) } : {}),
    ...(snapshot === undefined ? {} : { snapshot }),
  };
}
async function fetchFeed(
  ctx: FeedContext,
  { op, limit, filters, q, cur, after }: FeedSpec,
  aliases: readonly string[],
) {
  const search = q.trim();
  const call = (s: string) =>
    ctx
      .invoke(op, feedInput(limit, filters, s, cur, after), ctx.signal)
      .catch(() => null)
      .then((raw) => decodePage(record(raw), Boolean(raw)));
  if (!aliases.length) return call(search);
  const pages = await Promise.all([search, ...aliases].map(call));
  if (!pages.every((page) => page.hasResponse)) return decodePage(undefined, false);
  return decodePage(mergeFeeds(pages, limit), true);
}
function updateState(prev: FeedState, page: ReturnType<typeof decodePage> | null, cursor?: string): FeedState {
  if (page) return mergePage(prev, page, cursor);
  if (cursor) return { ...prev, status: "moreError", loaded: true };
  return { items: [], status: "error", loaded: true };
}

async function findAliases(ctx: FeedContext, names: Names, q: string) {
  const search = q.trim();
  return search ? matchIds(names, await searchGraphIds(ctx, search, ctx.signal), search) : [];
}

const canLoadMore = (cursor: string | undefined, busy: boolean) => !cursor || !busy;
const isCurrent = (current: number, id: number, signal: AbortSignal) => current === id && !signal.aborted;

type FeedQuery = Readonly<{ op: string; limit: number; query: string; filters: EventFilters }>;
type FeedBoundary = { q: FeedQuery; after: string | undefined; newest: bigint | undefined };
const readBoundary = (ref: { current: FeedBoundary }, q: FeedQuery): FeedBoundary => {
  if (ref.current.q !== q) ref.current = { q, after: undefined, newest: undefined };
  return ref.current;
};
const assignBoundary = (
  ref: { current: FeedBoundary },
  q: FeedQuery,
  snapshot: string | undefined,
  seen: bigint | undefined,
) => {
  if (ref.current.q !== q) return;
  ref.current.after = snapshot;
  ref.current.newest = snapshot === undefined ? seen : undefined;
};
type FeedRefs = {
  reqId: number;
  ctrl: AbortController | null;
  busy: boolean;
  aliases: readonly string[];
  waiters: Array<() => void>;
  active: boolean;
  generation: number;
};
const newFeedRefs = (): FeedRefs => ({
  reqId: 0,
  ctrl: null,
  busy: false,
  aliases: [],
  waiters: [],
  active: false,
  generation: 0,
});
const waitIdle = (refs: FeedRefs) =>
  refs.busy ? new Promise<void>((resolve) => refs.waiters.push(resolve)) : Promise.resolve();
const releaseBusy = (refs: FeedRefs, id?: number) => {
  if (id !== undefined && refs.reqId !== id) return;
  refs.busy = false;
  for (const resume of refs.waiters.splice(0)) resume();
};

async function executeFeed(
  ctx: FeedContext,
  q: FeedQuery,
  namesRef: { current: Names },
  aliases: readonly string[],
  cursor: string | undefined,
  signal: AbortSignal,
  after?: string,
): Promise<{ page: PageResult; searches: readonly string[] } | null> {
  const scoped = { ...ctx, signal };
  const searches = cursor ? aliases : await findAliases(scoped, namesRef.current, q.query);
  if (signal.aborted) return null;
  return {
    page: await fetchFeed(
      scoped,
      { op: q.op, limit: q.limit, filters: q.filters, q: q.query, cur: cursor, after },
      searches,
    ),
    searches,
  };
}

async function runFeedPages<Result>(
  ctx: FeedContext,
  q: FeedQuery,
  namesRef: { current: Names },
  refs: FeedRefs,
  initialCursor: string | undefined,
  work: (fetchPage: PageFetch) => Promise<Result>,
): Promise<Result> {
  const id = ++refs.reqId;
  const nextCtrl = new AbortController();
  if (!initialCursor) refs.ctrl?.abort();
  refs.ctrl = nextCtrl;
  refs.busy = true;
  const signal = AbortSignal.any([ctx.signal, nextCtrl.signal]);
  const fetchPage: PageFetch = async (cursor, after) => {
    const result = await executeFeed(ctx, q, namesRef, refs.aliases, cursor, signal, after);
    if (!result) return null;
    refs.aliases = result.searches;
    if (!isCurrent(refs.reqId, id, signal)) return null;
    return result.page;
  };
  try {
    return await work(fetchPage);
  } finally {
    releaseBusy(refs, id);
  }
}

function useInitialFeed(load: (cursor?: string) => Promise<void>, refs: { current: FeedRefs }) {
  useEffect(() => {
    const current = refs.current;
    current.active = true;
    const generation = ++current.generation;
    void Promise.resolve().then(() => {
      return current.active && current.generation === generation ? load() : undefined;
    });
    return () => {
      if (current.generation !== generation) return;
      current.active = false;
      current.ctrl?.abort();
      releaseBusy(current);
    };
  }, [load, refs]);
}

type FeedCommit = (update: (prev: FeedState) => FeedState) => void;
function useFeedCommit() {
  const [state, setState] = useState<FeedState>({ items: [], status: "loading", loaded: false });
  const stateRef = useRef(state);
  const commit = useCallback<FeedCommit>((update) => {
    const next = update(stateRef.current);
    stateRef.current = next;
    setState(next);
  }, []);
  return { state, mutate: commit };
}

function useFeedLoad(
  ctx: FeedContext,
  enabled: boolean,
  q: FeedQuery,
  namesRef: { current: Names },
  refs: { current: FeedRefs },
  commit: FeedCommit,
  boundaryRef: { current: FeedBoundary },
) {
  return useCallback(
    async (cursor?: string) => {
      if (!enabled || !canLoadMore(cursor, refs.current.busy)) return;
      commit((p) => ({ ...p, status: cursor ? "loadingMore" : p.loaded ? "reloading" : "loading" }));
      await runFeedPages(ctx, q, namesRef, refs.current, cursor, async (fetchPage) => {
        const page = await fetchPage(cursor);
        if (page) {
          commit((p) => updateState(p, page.hasResponse ? page : null, cursor));
          if (!cursor) {
            readBoundary(boundaryRef, q);
            assignBoundary(boundaryRef, q, page.snapshot, newestSeq(page.items));
          }
        }
        return page;
      });
    },
    [boundaryRef, commit, ctx, enabled, namesRef, q, refs],
  );
}

function useFeedRefresh(
  ctx: FeedContext,
  enabled: boolean,
  q: FeedQuery,
  namesRef: { current: Names },
  refs: { current: FeedRefs },
  boundaryRef: { current: FeedBoundary },
) {
  return useCallback(async () => {
    if (!enabled) return null;
    const refsNow = refs.current;
    const generation = refsNow.generation;
    await waitIdle(refsNow);
    if (!refsNow.active || refsNow.generation !== generation) return null;
    const boundary = readBoundary(boundaryRef, q);
    const result = await runFeedPages(ctx, q, namesRef, refsNow, undefined, (fetchPage) =>
      collectRefreshPages(fetchPage, boundary.after, boundary.newest),
    );
    if (!result) return null;
    const { snapshot } = result;
    if (snapshot) assignBoundary(boundaryRef, q, snapshot, undefined);
    else if (boundary.after === undefined) {
      assignBoundary(boundaryRef, q, undefined, newestSeq(result.items));
    }
    return result;
  }, [boundaryRef, ctx, enabled, namesRef, q, refs]);
}

function useFeedMutations(commit: FeedCommit) {
  const apply = useCallback(
    (page: RefreshPage) => {
      commit((p) => mergeRefresh(p, page));
    },
    [commit],
  );
  const prepend = useCallback(
    (items: readonly EventItem[]) => {
      if (!items.length) return;
      commit((p) => ({ ...p, items: mergePrepend(p.items, items) }));
    },
    [commit],
  );
  return { apply, prepend };
}

function useFeedRequest(
  ctx: FeedContext,
  { enabled, op, limit }: FeedCfg,
  namesRef: { current: Names },
  { query, filters }: { query: string; filters: EventFilters },
) {
  const { state, mutate } = useFeedCommit();
  const refs = useRef<FeedRefs>(newFeedRefs());
  const q: FeedQuery = useMemo(() => ({ op, limit, query, filters }), [op, limit, query, filters]);
  const boundaryRef = useRef<FeedBoundary>({ q, after: undefined, newest: undefined });
  const load = useFeedLoad(ctx, enabled, q, namesRef, refs, mutate, boundaryRef);
  const refresh = useFeedRefresh(ctx, enabled, q, namesRef, refs, boundaryRef);
  const { apply, prepend } = useFeedMutations(mutate);
  useInitialFeed(load, refs);
  return { state, load, refresh, apply, prepend };
}

const SEARCH_DEBOUNCE_MS = 200;
function useDebouncedSearch(query: string): string {
  const [debounced, setDebounced] = useState(query);
  useEffect(() => {
    if (!query) {
      setDebounced("");
      return;
    }
    const timer = setTimeout(() => {
      setDebounced(query);
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [query]);
  return query ? debounced : "";
}

export function useEventFeed(ctx: UiComponentContext, cfg: FeedCfg, namesRef: { current: Names }, runId?: string) {
  const [query, setQuery] = useState("");
  const debouncedQuery = useDebouncedSearch(query);
  const [filters, setFilters] = useState<EventFilters>(runId ? { ...DEFAULT_FILTERS, runId } : DEFAULT_FILTERS);
  const filtered =
    Boolean(query.trim()) ||
    Object.entries(filters).some(([key, value]) => (key === "category" ? value !== "changes" : Boolean(value.trim())));
  const { invoke, operations, signal } = ctx;
  const transport = useMemo(() => ({ invoke, operations, signal }), [invoke, operations, signal]);
  const request = useFeedRequest(transport, cfg, namesRef, { query: debouncedQuery, filters });
  const live = useLiveFeed(ctx, cfg.enabled, request, debouncedQuery, filters);
  const { state } = request;
  const reset = () => {
    setQuery("");
    setFilters(runId ? { ...DEFAULT_FILTERS, runId } : DEFAULT_FILTERS);
  };
  return { query, filters, setQuery, setFilters, state, load: live.load, reset, filtered, live };
}
