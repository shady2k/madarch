import { useEffect, useRef, useState, type ReactElement } from "react";
import { hashHref, staticCollection, text, type UiAlertProps, type UiCollectionViewProps } from "@madarch/contract-ui";
import type { UiComponentContext, UiEventsProps, UiPageHeaderProps, UiReactComponentProps } from "@madarch/contract-ui";
import { parseEventCatalog, resultTone, toFeedItem, type EventCatalog, type FeedItem } from "./event-row.tsx";
import { EventDetail } from "./event-detail.tsx";
import { EventFiltersPanel } from "./event-filters.tsx";
import { t } from "./messages.ts";
import { useEventFeed, type Names } from "./feed-data.ts";
import { useEntityNames } from "./names.ts";

const eventOperation = (raw?: string) => (typeof raw === "string" ? raw.trim() || "events.list" : "events.list");

function EventHeader({ ctx, embedded }: { ctx: UiComponentContext; embedded: boolean }) {
  const PageHeader = ctx.component<UiPageHeaderProps>("ui.page-header");
  if (!embedded) return <PageHeader title={t("events-title")} description={t("events-description")} />;
  return (
    <a href={hashHref("events")} className="text-small text-ink underline">
      {t("all-events")}
    </a>
  );
}
function useEventCatalog(ctx: UiComponentContext): EventCatalog | undefined {
  const [catalog, setCatalog] = useState<{ context: UiComponentContext; catalog: EventCatalog }>();
  useEffect(() => {
    if (!ctx.operations.some(({ name }) => name === "events.catalog")) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([ctx.signal, ctrl.signal]);
    void ctx.invoke("events.catalog", {}, signal).then(
      (raw) => {
        if (!signal.aborted) setCatalog({ context: ctx, catalog: parseEventCatalog(raw) });
      },
      () => {
        if (!signal.aborted) setCatalog({ context: ctx, catalog: {} });
      },
    );
    return () => {
      ctrl.abort();
    };
  }, [ctx]);
  if (!ctx.operations.some(({ name }) => name === "events.catalog")) return {};
  return catalog?.context === ctx ? catalog.catalog : undefined;
}
type BodyProps = {
  ctx: UiComponentContext;
  enabled: boolean;
  feed: ReturnType<typeof useEventFeed>;
  names: Names;
  catalog: EventCatalog | undefined;
};
const fields = () =>
  (
    [
      ["time", t("column-time")],
      ["event", t("column-event")],
      ["result", t("column-result")],
      ["author", t("column-author")],
      ["onBehalfOf", t("column-on-behalf-of")],
      ["via", t("column-via")],
    ] as const
  ).map(([key, label]) => ({ key, label }));

function eventControls(item?: FeedItem) {
  if (!item) return undefined;
  return {
    testId: "event-row",
    href: item.runHref ?? hashHref("events", item.eventId),
    subtitle: [item.progress ?? item.badge.label, item.tag].filter(Boolean).join(" · "),
  };
}
function eventCollection({
  ctx,
  feed: { state, filtered, load, reset },
  names,
  catalog,
}: BodyProps): UiCollectionViewProps {
  const entries = state.items.map((item) => toFeedItem(ctx, item, names, catalog));
  const byId = new Map(entries.map((item) => [item.id, item]));
  const rows = entries.map((item) => ({
    id: item.id,
    occurredAt: item.occurredAt,
    time: item.time,
    event: item.title,
    result: item.result,
    author: item.author,
    onBehalfOf: item.onBehalfOf,
    via: item.via,
  }));
  const collection = staticCollection({ entityKind: "page", id: "events" }, rows, fields(), "event");
  return {
    ...collection,
    groupByDay: "occurredAt",
    allowed: ["load-more"],
    state: { ...collection.state, busy: state.status === "loadingMore" },
    pagination: { kind: "cursor", ...(state.cursor ? { nextCursor: state.cursor } : {}) },
    mobileColumns: ["time", "result", "author", "onBehalfOf", "via"],
    mobileLabeledRows: true,
    badgeColumns: ["result"],
    statusIcons: true,
    showStatusLabels: true,
    statusVariants: resultTone(),
    empty: filtered
      ? { title: t("events-no-matches"), reset }
      : { title: t("events-empty-title"), description: t("events-empty") },
    onIntent: (intent) => {
      if (intent.kind === "load-more") void load(intent.cursor);
    },
    rowControls: (row) => eventControls(byId.get(text(row.id))),
  };
}

function EventFeedBody(p: BodyProps & { embedded: boolean }) {
  const { ctx, enabled, feed, embedded } = p;
  const Alert = ctx.component<UiAlertProps>("ui.alert");
  const Collection = ctx.component<UiCollectionViewProps>("ui.collection-view");
  if (!enabled) return <Alert title={t("events-title")}>{t("events-unavailable")}</Alert>;
  const collection = eventCollection(p);
  return (
    <>
      <Collection
        {...collection}
        {...(!embedded && { filterPanel: <EventFiltersPanel ctx={ctx} catalog={p.catalog ?? {}} feed={feed} /> })}
        {...(feed.state.status === "loading" && { empty: { title: t("loading") } })}
        {...(feed.state.status === "error" && { empty: { title: t("events-unavailable"), reset: feed.reset } })}
      />
      {feed.state.status === "moreError" ? <Alert>{t("events-more-error")}</Alert> : null}
    </>
  );
}

function EventFeed({
  context,
  opts,
  runId,
  catalog,
}: {
  context: UiComponentContext;
  opts: UiEventsProps;
  runId: string | undefined;
  catalog: EventCatalog | undefined;
}): ReactElement {
  const op = eventOperation(opts.operation);
  const [embedded, enabled] = [Boolean(opts.embedded), context.operations.some(({ name }) => name === op)];
  const namesRef = useRef<Names>(new Map());
  const feed = useEventFeed(context, { enabled, op, limit: opts.limit ?? (embedded ? 20 : 50) }, namesRef, runId);
  const names = useEntityNames(context, feed.state.items, 0);
  useEffect(() => {
    namesRef.current = names;
  }, [names]);
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <EventHeader ctx={context} embedded={embedded} />
      <EventFeedBody ctx={context} enabled={enabled} feed={feed} names={names} catalog={catalog} embedded={embedded} />
    </section>
  );
}

function eventRoute(context: UiComponentContext, opts: UiEventsProps): readonly string[] {
  return opts.embedded ? [] : (context.route ?? []);
}
export default function EventsView({ context, props }: UiReactComponentProps<UiEventsProps>): ReactElement {
  const opts = (props ?? context.props ?? {}) as UiEventsProps;
  const catalog = useEventCatalog(context);
  const [page, id, runId] = eventRoute(context, opts);
  if (page === "events" && id && !runId) {
    return (
      <EventDetail key={id} context={context} id={id} operation={eventOperation(opts.operation)} catalog={catalog} />
    );
  }
  return <EventFeed key={runId ?? ""} context={context} opts={opts} runId={runId} catalog={catalog} />;
}
