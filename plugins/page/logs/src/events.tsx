import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { hashHref, record, type UiAlertProps, type UiButtonProps } from "@madarch/contract-ui";
import type {
  UiComponentContext,
  UiEventsProps,
  UiPageHeaderProps,
  UiReactComponentProps,
  UiSkeletonProps,
} from "@madarch/contract-ui";
import { categoryFacet, classifyEvent, DEFAULT_CATEGORY_VALUE, parseEnabledCategories } from "./categories.ts";
import {
  isEventItem,
  parseEventCatalog,
  toFeedItem,
  topicFacets,
  type EventCatalog,
  type EventItem,
} from "./event-row.tsx";
import { t } from "./messages.ts";
import { matchIds, searchGraphIds, useEntityNames } from "./names.ts";

type FeedSpec = { op: string; limit: number; topic: string; q: string; cur: string | undefined };
type FeedCfg = { enabled: boolean; op: string; limit: number };
type Names = ReadonlyMap<string, string>;
type State = { items: readonly EventItem[]; cursor?: string; hasEvents?: boolean; status: string };
const eventOperation = (raw?: string) => (typeof raw === "string" ? raw.trim() || "events.list" : "events.list");
const asRows = (raw: unknown): EventItem[] => {
  const rows = record(raw)?.items;
  return Array.isArray(rows) ? rows.map(record).filter(isEventItem) : [];
};
function mergePage(prev: State, raw: unknown, updatePresence: boolean, cursor?: string): State {
  const [next, nextCursor] = [asRows(raw), record(raw)?.cursor];
  const seen = cursor ? new Set(prev.items.map((i) => BigInt(i.seq))) : undefined;
  return {
    items: seen ? [...prev.items, ...next.filter((i) => !seen.has(BigInt(i.seq)))] : next,
    ...(typeof nextCursor === "string" ? { cursor: nextCursor } : {}),
    status: "ready",
    hasEvents: updatePresence ? next.length > 0 : Boolean(prev.hasEvents),
  };
}
const feedInput = (limit: number, topic: string, search: string, cursor?: string) =>
  Object.assign({ limit }, topic ? { topic } : {}, search ? { search } : {}, cursor ? { cursor } : {});
function mergeFeeds(pages: readonly unknown[], limit: number) {
  const bySeq = new Map<bigint, EventItem>();
  for (const r of pages) asRows(r).forEach((i) => void bySeq.set(BigInt(i.seq), i));
  return { items: [...bySeq.values()].sort((a, b) => Number(BigInt(b.seq) - BigInt(a.seq))).slice(0, limit) };
}
const graphIdsFor = (ctx: UiComponentContext, search: string, cur?: string) =>
  search && !cur && ctx.operations.some((o) => o.name === "graph.search")
    ? searchGraphIds(ctx, search, ctx.signal)
    : undefined;
async function fetchFeed(ctx: UiComponentContext, names: Names, { op, limit, topic, q, cur }: FeedSpec) {
  const search = q.trim();
  const gIds = (await graphIdsFor(ctx, search, cur)) ?? [];
  if (ctx.signal.aborted) return null;
  const call = (s: string, c?: string) => ctx.invoke(op, feedInput(limit, topic, s, c), ctx.signal).catch(() => null);
  const raw = await call(search, cur);
  const extra = raw && search && !cur ? matchIds(names, gIds, search) : [];
  return extra.length ? mergeFeeds([raw, ...(await Promise.all(extra.map((id) => call(id))))], limit) : raw;
}
function useEventFeed(ctx: UiComponentContext, { enabled, op, limit }: FeedCfg, namesRef: { current: Names }) {
  const [[query, setQuery], [topic, setTopic]] = [useState(""), useState("")];
  const [[categories, setCategories], [tick, setTick]] = [useState(DEFAULT_CATEGORY_VALUE), useState(0)];
  const [state, setState] = useState<State>({ items: [], status: "loading" });
  const [reqId, ctrl, busy] = [useRef(0), useRef<AbortController | null>(null), useRef(false)];
  const filtered = Boolean(topic || query.trim() || categories !== DEFAULT_CATEGORY_VALUE);
  const load = useCallback(
    async (cursor?: string) => {
      if (!enabled || (cursor && busy.current)) return;
      const [id, nextCtrl] = [++reqId.current, new AbortController()];
      if (!cursor) ctrl.current?.abort();
      [ctrl.current, busy.current] = [nextCtrl, true];
      setState((p) => ({ ...p, status: cursor ? "loadingMore" : "loading" }));
      const signal = AbortSignal.any([ctx.signal, nextCtrl.signal]);
      const raw = await fetchFeed({ ...ctx, signal }, namesRef.current, { op, limit, topic, q: query, cur: cursor });
      if (reqId.current !== id || signal.aborted) return;
      busy.current = false;
      setState((p) => (raw ? mergePage(p, raw, !filtered && !cursor, cursor) : { ...p, items: [], status: "error" }));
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
function EventHeader({
  ctx,
  embedded,
  onRefresh,
}: {
  ctx: UiComponentContext;
  embedded: boolean;
  onRefresh: () => void;
}) {
  const PageHeader = ctx.component<UiPageHeaderProps>("ui.page-header");
  const Button = ctx.component<UiButtonProps>("ui.button");
  const refresh = (
    <Button variant="outline" size="sm" onClick={onRefresh}>
      {t("refresh")}
    </Button>
  );
  if (!embedded)
    return <PageHeader title={t("events-title")} description={t("events-description")} actions={refresh} />;
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <a href={hashHref("events")} className="text-small text-ink underline-offset-2 hover:underline">
        {t("all-events")}
      </a>
      {refresh}
    </div>
  );
}
function useEventCatalog(ctx: UiComponentContext, tick: number): EventCatalog {
  const [catalog, setCatalog] = useState<EventCatalog>({});
  useEffect(() => {
    if (!ctx.operations.some(({ name }) => name === "events.catalog")) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([ctx.signal, ctrl.signal]);
    void ctx.invoke("events.catalog", {}, signal).then(
      (raw) => {
        if (!signal.aborted) setCatalog(parseEventCatalog(raw));
      },
      () => undefined,
    );
    return () => {
      ctrl.abort();
    };
  }, [ctx, tick]);
  return catalog;
}
type BodyProps = {
  ctx: UiComponentContext;
  enabled: boolean;
  feed: ReturnType<typeof useEventFeed>;
  names: Names;
  catalog: EventCatalog;
};
function EventFeedBody({
  ctx,
  enabled,
  feed: { state, filtered, categories, load, reset },
  names,
  catalog,
}: BodyProps) {
  const Skeleton = ctx.component<UiSkeletonProps>("ui.skeleton");
  const Alert = ctx.component<UiAlertProps>("ui.alert");
  const LogViewer = ctx.component("ui.log-viewer");
  if (!enabled || state.status === "error") return <Alert title={t("events-title")}>{t("events-unavailable")}</Alert>;
  if (state.status === "loading") return <Skeleton label={t("loading")} />;
  const allowed = parseEnabledCategories(categories);
  const visible = state.items.filter((item) => allowed.has(classifyEvent(item)));
  const more = state.cursor
    ? {
        loadMoreLabel: t("load-more"),
        loadingMore: state.status === "loadingMore",
        onLoadMore: () => void load(state.cursor),
      }
    : {};
  return (
    <LogViewer
      feed={visible.map((item) => toFeedItem(ctx, item, names, catalog))}
      filtered={filtered}
      emptyTitle={t("events-empty-title")}
      emptyDescription={t("events-empty")}
      noMatchesTitle={t("events-no-matches")}
      onReset={reset}
      {...more}
    />
  );
}
export default function EventsView({ context, props }: UiReactComponentProps<UiEventsProps>): ReactElement {
  const opts = (props ?? context.props ?? {}) as UiEventsProps;
  const op = eventOperation(opts.operation);
  const [embedded, enabled] = [Boolean(opts.embedded), context.operations.some(({ name }) => name === op)];
  const namesRef = useRef<Names>(new Map());
  const feed = useEventFeed(context, { enabled, op, limit: opts.limit ?? (embedded ? 20 : 50) }, namesRef);
  const catalog = useEventCatalog(context, feed.tick);
  const names = useEntityNames(context, feed.state.items, feed.tick);
  useEffect(() => {
    namesRef.current = names;
  }, [names]);
  const FilterBar = context.component("ui.filter-bar");
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <EventHeader ctx={context} embedded={embedded} onRefresh={feed.refresh} />
      {!embedded && feed.state.hasEvents ? (
        <FilterBar
          collapsible
          placeholder={t("search-placeholder")}
          facets={[categoryFacet(), ...topicFacets(catalog)]}
          query={feed.query}
          selected={{ category: feed.categories, topic: feed.topic }}
          onChange={({ query, facets }: { query: string; facets: Readonly<Record<string, string>> }) => {
            feed.setQuery(query);
            feed.setTopic(facets.topic ?? "");
            feed.setCategories(facets.category ?? DEFAULT_CATEGORY_VALUE);
          }}
        />
      ) : null}
      <EventFeedBody ctx={context} enabled={enabled} feed={feed} names={names} catalog={catalog} />
    </section>
  );
}
