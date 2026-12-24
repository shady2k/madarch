import { useCallback, useEffect, useRef, useState } from "react";
import { record, type UiComponentContext } from "@madarch/contract-ui";
import { DEFAULT_CATEGORY_VALUE } from "./categories.ts";
import { isEventItem, type EventItem } from "./event-row.tsx";
import { matchIds, searchGraphIds } from "./names.ts";

type FeedSpec = { op: string; limit: number; topic: string; q: string; cur: string | undefined };
type FeedCfg = { enabled: boolean; op: string; limit: number };
export type Names = ReadonlyMap<string, string>;
type State = { items: readonly EventItem[]; cursor?: string; hasEvents?: boolean; status: string };
const asRows = (raw: unknown): EventItem[] => {
  const rows = record(raw)?.items;
  return Array.isArray(rows) ? rows.map(record).filter(isEventItem) : [];
};
function mergePage(prev: State, raw: unknown, updatePresence: boolean, cursor?: string): State {
  const [next, nextCursor] = [asRows(raw), record(raw)?.cursor];
  const bySeq = new Map((cursor ? prev.items : []).map((i) => [BigInt(i.seq), i]));
  for (const item of next) if (!bySeq.has(BigInt(item.seq))) bySeq.set(BigInt(item.seq), item);
  return {
    items: [...bySeq.values()],
    ...(typeof nextCursor === "string" && nextCursor !== cursor ? { cursor: nextCursor } : {}),
    status: "ready",
    hasEvents: updatePresence ? next.length > 0 : Boolean(prev.hasEvents),
  };
}
const feedInput = (limit: number, topic: string, search: string, cursor?: string) =>
  Object.assign({ limit }, topic ? { topic } : {}, search ? { search } : {}, cursor ? { cursor } : {});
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
async function fetchFeed(ctx: UiComponentContext, { op, limit, topic, q, cur }: FeedSpec, aliases: readonly string[]) {
  const search = q.trim();
  const call = (s: string) => ctx.invoke(op, feedInput(limit, topic, s, cur), ctx.signal).catch(() => null);
  if (!aliases.length) return call(search);
  const pages = await Promise.all([search, ...aliases].map(call));
  return pages.every(Boolean) ? mergeFeeds(pages, limit) : null;
}
function updateState(prev: State, raw: unknown, filtered: boolean, cursor?: string): State {
  if (raw) return mergePage(prev, raw, !filtered && !cursor, cursor);
  if (cursor) return { ...prev, status: "moreError" };
  return { items: [], status: "error", hasEvents: Boolean(prev.hasEvents) };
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
  { query, topic, filtered }: { query: string; topic: string; filtered: boolean },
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
      const raw = await fetchFeed(scoped, { op, limit, topic, q: query, cur: cursor }, searches);
      if (!isCurrent(reqId.current, id, signal)) return;
      busy.current = false;
      setState((p) => updateState(p, raw, filtered, cursor));
    },
    [ctx, enabled, filtered, limit, namesRef, op, query, topic],
  );
  useEffect(() => {
    void load();
    return () => {
      ctrl.current?.abort();
      busy.current = false;
    };
  }, [load]);
  return { state, load };
}

export function useEventFeed(ctx: UiComponentContext, cfg: FeedCfg, namesRef: { current: Names }) {
  const [[query, setQuery], [topic, setTopic]] = [useState(""), useState("")];
  const [[categories, setCategories], [tick, setTick]] = [useState(DEFAULT_CATEGORY_VALUE), useState(0)];
  const filtered = Boolean(topic || query.trim() || categories !== DEFAULT_CATEGORY_VALUE);
  const { state, load } = useFeedRequest(ctx, cfg, namesRef, { query, topic, filtered });
  const reset = () => {
    setQuery("");
    setTopic("");
    setCategories(DEFAULT_CATEGORY_VALUE);
  };
  const refresh = () => {
    setTick((n) => n + 1);
    void load();
  };
  return { query, topic, categories, setQuery, setTopic, setCategories, state, load, refresh, reset, tick, filtered };
}
