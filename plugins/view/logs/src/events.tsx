import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { hashHref, record, type UiAlertProps, type UiButtonProps } from "@madarch/contract-ui";
import type { UiComponentContext, UiPageHeaderProps, UiReactComponentProps } from "@madarch/contract-ui";
import { EventRow, type EventItem } from "./event-row.tsx";
import { t } from "./messages.ts";
import { matchIds, searchGraphIds, useEntityNames } from "./names.ts";

type Props = { readonly embedded?: boolean; readonly limit?: number };
type Names = ReadonlyMap<string, string>;
type State = { items: readonly EventItem[]; cursor?: string; hasEvents?: boolean; status: string };
const opt = (value: string, label: string) => ({ value, label });
const topicFacets = () => [
  {
    id: "topic",
    label: t("filter-topic"),
    options: [
      opt("entity.created", t("topic-created")),
      opt("entity.updated", t("topic-updated")),
      opt("entity.deleted", t("topic-deleted")),
      opt("relation.created", t("topic-relation-created")),
      opt("relation.deleted", t("topic-relation-deleted")),
    ],
  },
];
const asRows = (raw: unknown): EventItem[] => {
  const rows = record(raw)?.items;
  if (!Array.isArray(rows)) return [];
  const ok = (r: ReturnType<typeof record>) =>
    Boolean(r && typeof r.id === "string" && typeof r.topic === "string" && typeof r.occurredAt === "string");
  return (rows as unknown[]).map(record).filter(ok) as unknown as EventItem[];
};
function mergePage(prev: State, raw: unknown, updatePresence: boolean, cursor?: string): State {
  const [next, nextCursor] = [asRows(raw), record(raw)?.cursor];
  const seen = cursor ? new Set(prev.items.map((i) => i.seq)) : undefined;
  return {
    items: seen ? [...prev.items, ...next.filter((i) => !seen.has(i.seq))] : next,
    ...(typeof nextCursor === "string" ? { cursor: nextCursor } : {}),
    status: "ready",
    hasEvents: updatePresence ? next.length > 0 : Boolean(prev.hasEvents),
  };
}
const feedInput = (limit: number, topic: string, search: string, cursor?: string) =>
  Object.assign({ limit }, topic ? { topic } : {}, search ? { search } : {}, cursor ? { cursor } : {});
function mergeFeeds(pages: readonly unknown[], limit: number) {
  const bySeq = new Map<number, EventItem>();
  for (const r of pages) asRows(r).forEach((i) => void bySeq.set(i.seq, i));
  return { items: [...bySeq.values()].sort((a, b) => b.seq - a.seq).slice(0, limit) };
}
const graphIdsFor = (ctx: UiComponentContext, search: string, cur?: string) =>
  search && !cur && ctx.operations.some((o) => o.name === "graph.search")
    ? searchGraphIds(ctx, search, ctx.signal)
    : undefined;
async function fetchFeed(ctx: UiComponentContext, names: Names, limit: number, topic: string, q: string, cur?: string) {
  const search = q.trim();
  const gPromise = graphIdsFor(ctx, search, cur);
  const gIds = gPromise ? await gPromise : [];
  if (ctx.signal.aborted) return null;
  const call = (s: string, c?: string) =>
    ctx.invoke("events.list", feedInput(limit, topic, s, c), ctx.signal).catch(() => null);
  const raw = await call(search, cur);
  const extra = raw && search && !cur ? matchIds(names, gIds, search) : [];
  return extra.length ? mergeFeeds([raw, ...(await Promise.all(extra.map((id) => call(id))))], limit) : raw;
}
function useEventFeed(ctx: UiComponentContext, enabled: boolean, limit: number, namesRef: { current: Names }) {
  const [[query, setQuery], [topic, setTopic], [tick, setTick]] = [useState(""), useState(""), useState(0)];
  const [state, setState] = useState<State>({ items: [], status: "loading" });
  const [reqId, ctrl, busy] = [useRef(0), useRef<AbortController | null>(null), useRef(false)];
  const filtered = Boolean(topic || query.trim());
  const load = useCallback(
    async (cursor?: string) => {
      if (!enabled || (cursor && busy.current)) return;
      const [id, nextCtrl] = [++reqId.current, new AbortController()];
      if (!cursor) ctrl.current?.abort();
      [ctrl.current, busy.current] = [nextCtrl, true];
      setState((p) => ({ ...p, status: cursor ? "loadingMore" : "loading" }));
      const signal = AbortSignal.any([ctx.signal, nextCtrl.signal]);
      const raw = await fetchFeed({ ...ctx, signal }, namesRef.current, limit, topic, query, cursor);
      if (reqId.current !== id || signal.aborted) return;
      busy.current = false;
      setState((p) => (raw ? mergePage(p, raw, !filtered && !cursor, cursor) : { ...p, items: [], status: "error" }));
    },
    [ctx, enabled, filtered, limit, namesRef, query, topic],
  );
  useEffect(() => {
    void load();
    return () => {
      ctrl.current?.abort();
      busy.current = false;
    };
  }, [load]);
  const refresh = () => {
    setTick((n) => n + 1);
    void load();
  };
  return { query, topic, setQuery, setTopic, state, load, refresh, tick, filtered };
}
type HeaderProps = { ctx: UiComponentContext; embedded: boolean; onRefresh: () => void };
function EventHeader({ ctx, embedded, onRefresh }: HeaderProps): ReactElement {
  const [PageHeader, Button] = [
    ctx.component<UiPageHeaderProps>("ui.page-header"),
    ctx.component<UiButtonProps>("ui.button"),
  ];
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
type BodyProps = { ctx: UiComponentContext; enabled: boolean; feed: ReturnType<typeof useEventFeed>; names: Names };
function EventFeedBody({ ctx, enabled, feed: { state, filtered, load }, names }: BodyProps) {
  const [Skeleton, Alert] = [
    ctx.component<{ readonly label: string }>("ui.skeleton"),
    ctx.component<UiAlertProps>("ui.alert"),
  ];
  const [Card, Button] = [ctx.component("ui.card"), ctx.component<UiButtonProps>("ui.button")];
  if (!enabled || state.status === "error") return <Alert title={t("events-title")}>{t("events-unavailable")}</Alert>;
  if (state.status === "loading") return <Skeleton label={t("loading")} />;
  if (!state.items.length)
    return filtered ? (
      <Card title={t("events-no-matches")} />
    ) : (
      <Card title={t("events-empty-title")} description={t("events-empty")} />
    );
  return (
    <>
      <div className="flex min-w-0 flex-col gap-2">
        {state.items.map((item) => (
          <EventRow key={`${item.id}-${String(item.seq)}`} context={ctx} item={item} names={names} />
        ))}
      </div>
      {state.cursor ? (
        <Button variant="outline" disabled={state.status === "loadingMore"} onClick={() => void load(state.cursor)}>
          {t("load-more")}
        </Button>
      ) : null}
    </>
  );
}
export default function EventsView({ context, props }: UiReactComponentProps<Props>): ReactElement {
  const opts = (props ?? context.props ?? {}) as Props;
  const [embedded, enabled] = [Boolean(opts.embedded), context.operations.some(({ name }) => name === "events.list")];
  const namesRef = useRef<Names>(new Map());
  const feed = useEventFeed(context, enabled, opts.limit ?? (embedded ? 20 : 50), namesRef);
  const names = useEntityNames(context, feed.state.items, feed.tick);
  useEffect(() => {
    namesRef.current = names;
  }, [names]);
  const FilterBar = context.component("ui.filter-bar");
  const onChange = (n: { query: string; facets: Readonly<Record<string, string>> }) => {
    feed.setQuery(n.query);
    feed.setTopic(n.facets.topic ?? "");
  };
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <EventHeader ctx={context} embedded={embedded} onRefresh={feed.refresh} />
      {!embedded && feed.state.hasEvents ? (
        <FilterBar
          placeholder={t("search-placeholder")}
          facets={topicFacets()}
          query={feed.query}
          selected={{ topic: feed.topic }}
          onChange={onChange}
        />
      ) : null}
      <EventFeedBody ctx={context} enabled={enabled} feed={feed} names={names} />
    </section>
  );
}
