import { useEffect, useRef, useState, type ReactElement } from "react";
import {
  hashHref,
  staticCollection,
  text,
  type UiAlertProps,
  type UiButtonProps,
  type UiCollectionViewProps,
} from "@madarch/contract-ui";
import type {
  UiComponentContext,
  UiEventsProps,
  UiPageHeaderProps,
  UiReactComponentProps,
  UiSkeletonProps,
} from "@madarch/contract-ui";
import { categoryFacet, classifyEvent, DEFAULT_CATEGORY_VALUE, parseEnabledCategories } from "./categories.ts";
import {
  parseEventCatalog,
  type EventCatalog,
  resultTone,
  toFeedItem,
  topicFacets,
  type FeedItem,
} from "./event-row.tsx";
import { FeedDetailSheet, useFeedInspect } from "./event-detail.tsx";
import { t } from "./messages.ts";
import { useEventFeed, type Names } from "./feed-data.ts";
import { useEntityNames } from "./names.ts";

const eventOperation = (raw?: string) => (typeof raw === "string" ? raw.trim() || "events.list" : "events.list");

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
const fields = () =>
  (
    [
      ["time", t("column-time")],
      ["event", t("column-event")],
      ["result", t("column-result")],
      ["author", t("column-author")],
      ["via", t("column-via")],
    ] as const
  ).map(([key, label]) => ({ key, label }));

function eventControls(item: FeedItem | undefined, inspect: ReturnType<typeof useFeedInspect>["inspect"]) {
  if (!item) return undefined;
  return {
    testId: "event-row",
    ...(item.href ? { href: item.href } : {}),
    subtitle: [item.badge.label, item.tag, item.raw].filter(Boolean).join(" · "),
    actions: [
      {
        id: "details",
        label: t("details"),
        variant: "ghost" as const,
        onClick: (trigger: HTMLElement | null) => {
          inspect(item, trigger);
        },
      },
    ],
  };
}
function eventCollection(
  { ctx, feed: { state, filtered, categories, load, reset }, names, catalog }: BodyProps,
  inspect: ReturnType<typeof useFeedInspect>["inspect"],
): UiCollectionViewProps {
  const allowed = parseEnabledCategories(categories);
  const entries = state.items
    .filter((item) => allowed.has(classifyEvent(item)))
    .map((item) => toFeedItem(ctx, item, names, catalog));
  const byId = new Map(entries.map((item) => [item.id, item]));
  const rows = entries.map((item) => ({
    id: item.id,
    occurredAt: item.occurredAt,
    time: item.time,
    event: item.title,
    result: item.result,
    author: item.author,
    via: item.via,
  }));
  const collection = staticCollection({ entityKind: "page", id: "events" }, rows, fields(), "event");
  return {
    ...collection,
    groupByDay: "occurredAt",
    allowed: ["load-more"],
    state: { ...collection.state, busy: state.status === "loadingMore" },
    pagination: { kind: "cursor", ...(state.cursor ? { nextCursor: state.cursor } : {}) },
    mobileColumns: ["time", "result", "author", "via"],
    badgeColumns: ["result"],
    statusVariants: resultTone(),
    empty: filtered
      ? { title: t("events-no-matches"), reset }
      : { title: t("events-empty-title"), description: t("events-empty") },
    onIntent: (intent) => {
      if (intent.kind === "load-more") void load(intent.cursor);
    },
    rowControls: (row) => eventControls(byId.get(text(row.id)), inspect),
  };
}

function EventFeedBody(p: BodyProps) {
  const {
    ctx,
    enabled,
    feed: { state },
  } = p;
  const Skeleton = ctx.component<UiSkeletonProps>("ui.skeleton");
  const Alert = ctx.component<UiAlertProps>("ui.alert");
  const Collection = ctx.component<UiCollectionViewProps>("ui.collection-view");
  const sheet = useFeedInspect();
  if (!enabled || state.status === "error") return <Alert title={t("events-title")}>{t("events-unavailable")}</Alert>;
  if (state.status === "loading") return <Skeleton label={t("loading")} />;
  return (
    <>
      <Collection {...eventCollection(p, sheet.inspect)} />
      {state.status === "moreError" ? <Alert>{t("events-more-error")}</Alert> : null}
      <FeedDetailSheet context={ctx} item={sheet.selected} onClose={sheet.close} onCloseAutoFocus={sheet.restore} />
    </>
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
