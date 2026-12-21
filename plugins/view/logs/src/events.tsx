import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import {
  hashHref,
  record,
  type UiAlertProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { EventRow, type EventItem } from "./event-row.tsx";
import { t } from "./messages.ts";
import { useEntityNames } from "./names.ts";

type Props = { readonly embedded?: boolean; readonly limit?: number };
type State = {
  readonly items: readonly EventItem[];
  readonly cursor?: string;
  readonly hasEvents?: boolean;
  readonly status: "loading" | "loadingMore" | "ready" | "error";
};
const topicFacets = () => [
  {
    id: "topic",
    label: t("filter-topic"),
    options: [
      { value: "entity.created", label: t("topic-created") },
      { value: "entity.updated", label: t("topic-updated") },
      { value: "entity.deleted", label: t("topic-deleted") },
      { value: "relation.created", label: t("topic-relation-created") },
      { value: "relation.deleted", label: t("topic-relation-deleted") },
    ],
  },
];
function mergePage(prev: State, raw: unknown, updatePresence: boolean, cursor?: string): State {
  const rows = record(raw)?.items;
  const next = Array.isArray(rows)
    ? (rows as unknown[]).flatMap((e) => {
        const r = record(e);
        return r && typeof r.id === "string" && typeof r.topic === "string" && typeof r.occurredAt === "string"
          ? [r as unknown as EventItem]
          : [];
      })
    : [];
  const nextCursor = record(raw)?.cursor;
  const seen = cursor ? new Set(prev.items.map((i) => i.seq)) : undefined;
  return {
    items: seen ? [...prev.items, ...next.filter((i) => !seen.has(i.seq))] : next,
    ...(typeof nextCursor === "string" ? { cursor: nextCursor } : {}),
    status: "ready",
    hasEvents: updatePresence ? next.length > 0 : Boolean(prev.hasEvents),
  };
}
const feedInput = (limit: number, topic: string, query: string, cursor?: string) => {
  const search = query.trim();
  return { limit, ...(topic ? { topic } : {}), ...(search ? { search } : {}), ...(cursor ? { cursor } : {}) };
};
function useEventFeed(ctx: UiComponentContext, enabled: boolean, limit: number) {
  const [query, setQuery] = useState("");
  const [topic, setTopic] = useState("");
  const [state, setState] = useState<State>({ items: [], status: "loading" });
  const [reqId, ctrl, busy] = [useRef(0), useRef<AbortController | null>(null), useRef(false)];
  const filtered = Boolean(topic || query.trim());
  const load = useCallback(
    async (cursor?: string) => {
      if (!enabled || (cursor && busy.current)) return;
      const id = ++reqId.current;
      if (!cursor) ctrl.current?.abort();
      const nextCtrl = new AbortController();
      ctrl.current = nextCtrl;
      busy.current = true;
      setState((p) => ({ ...p, status: cursor ? "loadingMore" : "loading" }));
      const sig = AbortSignal.any([ctx.signal, nextCtrl.signal]);
      const raw = await ctx.invoke("events.list", feedInput(limit, topic, query, cursor), sig).catch(() => null);
      if (reqId.current !== id || sig.aborted) return;
      busy.current = false;
      setState((p) => (raw ? mergePage(p, raw, !filtered && !cursor, cursor) : { ...p, items: [], status: "error" }));
    },
    [ctx, enabled, filtered, limit, query, topic],
  );
  useEffect(() => {
    void load();
    return () => {
      ctrl.current?.abort();
      busy.current = false;
    };
  }, [load]);
  return { query, topic, setQuery, setTopic, state, load, filtered };
}
function EventHeader(p: {
  readonly ctx: UiComponentContext;
  readonly embedded: boolean;
  readonly onRefresh: () => void;
}): ReactElement {
  const [PageHeader, Button] = [
    p.ctx.component<UiPageHeaderProps>("ui.page-header"),
    p.ctx.component<UiButtonProps>("ui.button"),
  ];
  const refresh = (
    <Button variant="outline" size="sm" onClick={p.onRefresh}>
      {t("refresh")}
    </Button>
  );
  if (!p.embedded)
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
function EventFeedBody(p: {
  readonly ctx: UiComponentContext;
  readonly enabled: boolean;
  readonly feed: ReturnType<typeof useEventFeed>;
  readonly names: ReadonlyMap<string, string>;
}): ReactElement {
  const [Skeleton, Alert, Card, Button] = [
    p.ctx.component<{ readonly label: string }>("ui.skeleton"),
    p.ctx.component<UiAlertProps>("ui.alert"),
    p.ctx.component("ui.card"),
    p.ctx.component<UiButtonProps>("ui.button"),
  ];
  const { state, filtered, load } = p.feed;
  if (!p.enabled || state.status === "error") return <Alert title={t("events-title")}>{t("events-unavailable")}</Alert>;
  if (state.status === "loading") return <Skeleton label={t("loading")} />;
  if (!state.items.length)
    return filtered ? (
      <Card title={t("events-no-matches")} />
    ) : (
      <Card title={t("events-empty-title")} description={t("events-empty")} />
    );
  const cur = state.cursor;
  return (
    <>
      <div className="flex min-w-0 flex-col gap-2">
        {state.items.map((item) => (
          <EventRow key={`${item.id}-${String(item.seq)}`} context={p.ctx} item={item} names={p.names} />
        ))}
      </div>
      {cur ? (
        <Button variant="outline" disabled={state.status === "loadingMore"} onClick={() => void load(cur)}>
          {t("load-more")}
        </Button>
      ) : null}
    </>
  );
}
export default function EventsView({ context, props }: UiReactComponentProps<Props>): ReactElement {
  const opts = (props ?? context.props ?? {}) as Props;
  const embedded = Boolean(opts.embedded);
  const enabled = context.operations.some(({ name }) => name === "events.list");
  const feed = useEventFeed(context, enabled, opts.limit ?? (embedded ? 20 : 50));
  const names = useEntityNames(context, feed.state.items);
  const FilterBar = context.component("ui.filter-bar");
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <EventHeader ctx={context} embedded={embedded} onRefresh={() => void feed.load()} />
      {!embedded && feed.state.hasEvents ? (
        <FilterBar
          placeholder={t("search-placeholder")}
          facets={topicFacets()}
          query={feed.query}
          selected={{ topic: feed.topic }}
          onChange={(n: { readonly query: string; readonly facets: Readonly<Record<string, string>> }) => {
            feed.setQuery(n.query);
            feed.setTopic(n.facets.topic ?? "");
          }}
        />
      ) : null}
      <EventFeedBody ctx={context} enabled={enabled} feed={feed} names={names} />
    </section>
  );
}
