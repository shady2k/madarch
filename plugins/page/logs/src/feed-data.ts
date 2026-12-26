import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { record, type UiComponentContext } from "@madarch/contract-ui";
import type { EventItem } from "./event-row.tsx";
import { asRows, type EventFilters, type FeedState } from "./feed-types.ts";
import { matchIds, searchGraphIds } from "./names.ts";
import { useLiveFeed } from "./live-feed.ts";

const DEFAULT_FILTERS = { category: "changes" };
type FeedSpec = { op: string; limit: number; filters: EventFilters; q: string; cur: string | undefined };
type FeedCfg = { enabled: boolean; op: string; limit: number };
export type Names = ReadonlyMap<string, string>;
function mergePage(prev: FeedState, raw: unknown, cursor?: string): FeedState {
  const [next, nextCursor] = [asRows(raw), record(raw)?.cursor];
  const bySeq = new Map((cursor ? prev.items : []).map((i) => [BigInt(i.seq), i]));
  for (const item of next) if (!bySeq.has(BigInt(item.seq))) bySeq.set(BigInt(item.seq), item);
  const items = [...bySeq.values()].sort((a, b) => (BigInt(a.seq) > BigInt(b.seq) ? -1 : 1));
  return {
    items,
    ...(typeof nextCursor === "string" && nextCursor !== cursor ? { cursor: nextCursor } : {}),
    status: "ready",
  };
}
function mergePrepend(prev: readonly EventItem[], items: readonly EventItem[]) {
  const bySeq = new Map(prev.map((item) => [BigInt(item.seq), item]));
  for (const item of items) bySeq.set(BigInt(item.seq), item);
  return [...bySeq.values()].sort((a, b) => (BigInt(a.seq) > BigInt(b.seq) ? -1 : 1));
}
function feedInput(limit: number, filters: EventFilters, search: string, cursor?: string) {
  const query = Object.fromEntries(
    Object.entries(filters).flatMap(([key, raw]) => {
      const value = raw.trim();
      if (!value) return [];
      if (key !== "since" && key !== "until") return [[key, value]];
      const date = new Date(value);
      return Number.isFinite(date.getTime()) ? [[key, date.toISOString()]] : [];
    }),
  );
  return { limit, ...query, ...(search ? { search } : {}), ...(cursor ? { cursor } : {}) };
}
function cursorOf(raw: unknown): bigint {
  const cursor = record(raw)?.cursor;
  return typeof cursor === "string" && /^\d+$/.test(cursor) ? BigInt(cursor) : -1n;
}
function mergeFeeds(pages: readonly unknown[], limit: number) {
  const bySeq = new Map<bigint, EventItem>();
  let frontier = -1n;
  for (const page of pages) {
    asRows(page).forEach((item) => void bySeq.set(BigInt(item.seq), item));
    const next = cursorOf(page);
    if (next > frontier) frontier = next;
  }
  // Each branch is complete only down to its own cursor. Do not emit older rows before the next fetch.
  const ready = [...bySeq.entries()].filter(([seq]) => seq >= frontier).sort(([a], [b]) => (a > b ? -1 : 1));
  const page = ready.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map(([, item]) => item),
    ...(last && (frontier >= 0n || ready.length > limit) ? { cursor: String(last[0]) } : {}),
  };
}
async function fetchFeed(
  ctx: UiComponentContext,
  { op, limit, filters, q, cur }: FeedSpec,
  aliases: readonly string[],
) {
  const search = q.trim();
  const call = (s: string) => ctx.invoke(op, feedInput(limit, filters, s, cur), ctx.signal).catch(() => null);
  if (!aliases.length) return call(search);
  const pages = await Promise.all([search, ...aliases].map(call));
  return pages.every(Boolean) ? mergeFeeds(pages, limit) : null;
}
function updateState(prev: FeedState, raw: unknown, cursor?: string): FeedState {
  if (raw) return mergePage(prev, raw, cursor);
  if (cursor) return { ...prev, status: "moreError" };
  return { items: [], status: "error" };
}

async function findAliases(ctx: UiComponentContext, names: Names, q: string) {
  const search = q.trim();
  return search ? matchIds(names, await searchGraphIds(ctx, search, ctx.signal), search) : [];
}

const canLoadMore = (cursor: string | undefined, busy: boolean) => !cursor || !busy;
const isCurrent = (current: number, id: number, signal: AbortSignal) => current === id && !signal.aborted;

type FeedQuery = Readonly<{ op: string; limit: number; query: string; filters: EventFilters }>;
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
  ctx: UiComponentContext,
  q: FeedQuery,
  namesRef: { current: Names },
  aliases: readonly string[],
  cursor: string | undefined,
  signal: AbortSignal,
): Promise<{ raw: unknown; searches: readonly string[] } | null> {
  const scoped = { ...ctx, signal };
  const searches = cursor ? aliases : await findAliases(scoped, namesRef.current, q.query);
  if (signal.aborted) return null;
  return {
    raw: await fetchFeed(scoped, { op: q.op, limit: q.limit, filters: q.filters, q: q.query, cur: cursor }, searches),
    searches,
  };
}

async function runFeedCall(
  ctx: UiComponentContext,
  q: FeedQuery,
  namesRef: { current: Names },
  refs: FeedRefs,
  cursor: string | undefined,
): Promise<{ raw: unknown } | null> {
  const id = ++refs.reqId;
  const nextCtrl = new AbortController();
  if (!cursor) refs.ctrl?.abort();
  refs.ctrl = nextCtrl;
  refs.busy = true;
  const signal = AbortSignal.any([ctx.signal, nextCtrl.signal]);
  try {
    const result = await executeFeed(ctx, q, namesRef, refs.aliases, cursor, signal);
    if (!result) return null;
    refs.aliases = result.searches;
    if (!isCurrent(refs.reqId, id, signal)) return null;
    return { raw: result.raw };
  } finally {
    releaseBusy(refs, id);
  }
}

function useInitialFeed(load: (cursor?: string) => Promise<void>, refs: { current: FeedRefs }) {
  useEffect(() => {
    const current = refs.current;
    current.active = true;
    const generation = ++current.generation;
    void load();
    return () => {
      if (current.generation !== generation) return;
      current.active = false;
      current.ctrl?.abort();
      releaseBusy(current);
    };
  }, [load, refs]);
}

function useFeedRequest(
  ctx: UiComponentContext,
  { enabled, op, limit }: FeedCfg,
  namesRef: { current: Names },
  { query, filters }: { query: string; filters: EventFilters },
) {
  const [state, setState] = useState<FeedState>({ items: [], status: "loading" });
  const refs = useRef<FeedRefs>(newFeedRefs());
  const q: FeedQuery = useMemo(() => ({ op, limit, query, filters }), [op, limit, query, filters]);
  const load = useCallback(
    async (cursor?: string) => {
      if (!enabled || !canLoadMore(cursor, refs.current.busy)) return;
      setState((p) => ({ ...p, status: cursor ? "loadingMore" : "loading" }));
      const result = await runFeedCall(ctx, q, namesRef, refs.current, cursor);
      if (result) setState((p) => updateState(p, result.raw, cursor));
    },
    [ctx, enabled, namesRef, q],
  );
  const refresh = useCallback(async () => {
    if (!enabled) return null;
    const refsNow = refs.current;
    const generation = refsNow.generation;
    await waitIdle(refsNow);
    if (!refsNow.active || refsNow.generation !== generation) return null;
    const result = await runFeedCall(ctx, q, namesRef, refsNow, undefined);
    return result ? result.raw : null;
  }, [ctx, enabled, namesRef, q]);
  const apply = useCallback((raw: unknown) => {
    if (raw) setState((p) => mergePage(p, raw));
  }, []);
  const prepend = useCallback((items: readonly EventItem[]) => {
    if (!items.length) return;
    setState((p) => ({ ...p, items: mergePrepend(p.items, items) }));
  }, []);
  useInitialFeed(load, refs);
  return { state, load, refresh, apply, prepend };
}

export function useEventFeed(ctx: UiComponentContext, cfg: FeedCfg, namesRef: { current: Names }, runId?: string) {
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<EventFilters>(runId ? { ...DEFAULT_FILTERS, runId } : DEFAULT_FILTERS);
  const filtered =
    Boolean(query.trim()) ||
    Object.entries(filters).some(([key, value]) => (key === "category" ? value !== "changes" : Boolean(value.trim())));
  const request = useFeedRequest(ctx, cfg, namesRef, { query, filters });
  const live = useLiveFeed(ctx, cfg.enabled, request, query, filters);
  const { state } = request;
  const reset = () => {
    setQuery("");
    setFilters(runId ? { ...DEFAULT_FILTERS, runId } : DEFAULT_FILTERS);
  };
  return { query, filters, setQuery, setFilters, state, load: live.load, reset, filtered, live };
}
