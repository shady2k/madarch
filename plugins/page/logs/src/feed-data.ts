import { useCallback, useEffect, useRef, useState } from "react";
import { record, type UiComponentContext } from "@madarch/contract-ui";
import { isEventItem, type EventItem } from "./event-row.tsx";
import { matchIds, searchGraphIds } from "./names.ts";
import { useLiveFeed } from "./live-feed.ts";

export type EventFilters = Readonly<Record<string, string>>;
const DEFAULT_FILTERS = { category: "changes" };
type FeedSpec = { op: string; limit: number; filters: EventFilters; q: string; cur: string | undefined };
type FeedCfg = { enabled: boolean; op: string; limit: number };
export type Names = ReadonlyMap<string, string>;
type State = { items: readonly EventItem[]; cursor?: string; status: string };
export const asRows = (raw: unknown): EventItem[] => {
  const rows = record(raw)?.items;
  return Array.isArray(rows) ? rows.map(record).filter(isEventItem) : [];
};
function mergePage(prev: State, raw: unknown, cursor?: string): State {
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
function updateState(prev: State, raw: unknown, cursor?: string): State {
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

function useFeedRequest(
  ctx: UiComponentContext,
  { enabled, op, limit }: FeedCfg,
  namesRef: { current: Names },
  { query, filters }: { query: string; filters: EventFilters },
) {
  const [state, setState] = useState<State>({ items: [], status: "loading" });
  const [reqId, ctrl, busy] = [useRef(0), useRef<AbortController | null>(null), useRef(false)];
  const aliases = useRef<readonly string[]>([]);
  const load = useCallback(
    async (cursor?: string) => {
      if (!enabled || !canLoadMore(cursor, busy.current)) return;
      const [id, nextCtrl] = [++reqId.current, new AbortController()];
      if (!cursor) ctrl.current?.abort();
      [ctrl.current, busy.current] = [nextCtrl, true];
      setState((p) => ({ ...p, status: cursor ? "loadingMore" : "loading" }));
      const signal = AbortSignal.any([ctx.signal, nextCtrl.signal]);
      const scoped = { ...ctx, signal };
      const searches = cursor ? aliases.current : await findAliases(scoped, namesRef.current, query);
      if (signal.aborted) return;
      aliases.current = searches;
      const raw = await fetchFeed(scoped, { op, limit, filters, q: query, cur: cursor }, searches);
      if (!isCurrent(reqId.current, id, signal)) return;
      busy.current = false;
      setState((p) => updateState(p, raw, cursor));
    },
    [ctx, enabled, limit, namesRef, op, query, filters],
  );
  const refresh = useCallback(async () => {
    if (!enabled || busy.current) return null;
    const [id, nextCtrl] = [++reqId.current, new AbortController()];
    ctrl.current = nextCtrl;
    busy.current = true;
    const signal = AbortSignal.any([ctx.signal, nextCtrl.signal]);
    const scoped = { ...ctx, signal };
    const searches = await findAliases(scoped, namesRef.current, query);
    if (signal.aborted) return null;
    aliases.current = searches;
    const raw = await fetchFeed(scoped, { op, limit, filters, q: query, cur: undefined }, searches);
    if (!isCurrent(reqId.current, id, signal)) return null;
    busy.current = false;
    return raw;
  }, [ctx, enabled, limit, namesRef, op, query, filters]);
  const apply = useCallback((raw: unknown) => {
    if (raw) setState((p) => mergePage(p, raw));
  }, []);
  useEffect(() => {
    void load();
    return () => {
      ctrl.current?.abort();
      busy.current = false;
    };
  }, [load]);
  return { state, load, refresh, apply };
}
export type FeedRequest = ReturnType<typeof useFeedRequest>;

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
