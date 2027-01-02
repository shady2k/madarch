import { automationRuleListOperation } from "@madarch/contract-automation";
import { eventsCatalogOperation } from "@madarch/contract-graph/operations";
import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import {
  hashHref,
  staticCollection,
  text,
  type UiAlertProps,
  type UiBadgeProps,
  type UiButtonProps,
  type UiCollectionRowControls,
  type UiCollectionViewProps,
  type UiComponentContext,
  type UiDialogProps,
  type UiDisclosureProps,
  type UiEventsProps,
  type UiPageHeaderProps,
  type UiPageLoadingProps,
  type UiReactComponentProps,
  type ViewSpec,
} from "@madarch/contract-ui";
import {
  eventCaption,
  eventHeading,
  groupFactsLabel,
  parseAutomationTitles,
  parseEventCatalog,
  resultTone,
  toFeedItem,
  type AutomationTitles,
  type EventCatalog,
  type FeedItem,
} from "./event-row.tsx";
import { EventDetail, EventTrace } from "./event-detail.tsx";
import { EventFiltersPanel, eventCategories } from "./event-filters.tsx";
import type { EventFilters, FeedState } from "./feed-types.ts";
import { t } from "./messages.ts";
import { useEventFeed, type Names } from "./feed-data.ts";
import { liveCollectionProps } from "./live-feed.ts";
import { entityNames } from "./names.ts";

const eventOperation = (raw?: string) => (typeof raw === "string" ? raw.trim() || "events.list" : "events.list");

function EventHeader({ embedded }: { embedded: boolean }) {
  if (!embedded) return null;
  return (
    <a href={hashHref("events")} className="text-small text-ink underline">
      {t("all-events")}
    </a>
  );
}
function useEventCatalog(ctx: UiComponentContext): EventCatalog | undefined {
  const { invoke, signal: lifetime } = ctx;
  const enabled = ctx.operations.some(({ name }) => name === eventsCatalogOperation.name);
  const [catalog, setCatalog] = useState<{ signal: AbortSignal; catalog: EventCatalog }>();
  useEffect(() => {
    if (!enabled) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([lifetime, ctrl.signal]);
    void Promise.resolve()
      .then(() =>
        signal.aborted
          ? undefined
          : eventsCatalogOperation.call({ invoke: (name, input) => invoke(name, input, signal) }, {}),
      )
      .then(
        (raw) => {
          if (!signal.aborted) setCatalog({ signal: lifetime, catalog: raw ? parseEventCatalog(raw) : {} });
        },
        () => {
          if (!signal.aborted) setCatalog({ signal: lifetime, catalog: {} });
        },
      );
    return () => {
      ctrl.abort();
    };
  }, [enabled, invoke, lifetime]);
  if (!enabled) return {};
  return catalog?.signal === lifetime ? catalog.catalog : undefined;
}
function useAutomationRules(ctx: UiComponentContext): AutomationTitles {
  const { invoke: invokeRaw, signal: lifetime } = ctx;
  const enabled = ctx.operations.some(({ name }) => name === automationRuleListOperation.name);
  const [rules, setRules] = useState<{ signal: AbortSignal; titles: AutomationTitles }>();
  useEffect(() => {
    if (!enabled) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([lifetime, ctrl.signal]);
    void Promise.resolve()
      .then(() =>
        signal.aborted
          ? undefined
          : automationRuleListOperation.call({ invoke: (name, input) => invokeRaw(name, input, signal) }, {}),
      )
      .then(
        (raw) => {
          if (!signal.aborted) setRules({ signal: lifetime, titles: raw ? parseAutomationTitles(raw) : {} });
        },
        () => {
          if (!signal.aborted) setRules({ signal: lifetime, titles: {} });
        },
      );
    return () => {
      ctrl.abort();
    };
  }, [enabled, invokeRaw, lifetime]);
  return rules?.signal === lifetime ? rules.titles : {};
}

type FeedProps = {
  ctx: UiComponentContext;
  enabled: boolean;
  feed: ReturnType<typeof useEventFeed>;
  names: Names;
  catalog: EventCatalog | undefined;
  automations: AutomationTitles;
};
type BodyProps = FeedProps & {
  settings: ViewSpec;
  onPreview: (settings: ViewSpec) => void;
  onAbout: () => void;
};
const fields = () =>
  (
    [
      ["time", t("column-time")],
      ["event", t("column-event")],
      ["operation", t("column-operation")],
      ["result", t("column-result")],
      ["author", t("column-author")],
      ["causedBy", t("column-caused-by")],
      ["via", t("event-source")],
      ["duration", t("column-duration")],
    ] as const
  ).map(([key, label]) => ({ key, label }));

function relationSubtitle(ctx: UiComponentContext, endpoints: NonNullable<FeedItem["endpoints"]>) {
  const Button = ctx.component<UiButtonProps>("ui.button");
  const label = ({ label, href }: typeof endpoints.from) => {
    const text = (
      <span className="line-clamp-1 break-words" title={label}>
        {label}
      </span>
    );
    return href ? (
      <Button
        href={href}
        variant="ghost"
        size="content"
        className="max-w-full min-w-0 justify-start whitespace-normal text-left underline"
      >
        {text}
      </Button>
    ) : (
      text
    );
  };
  return (
    <span className="grid min-w-0">
      {label(endpoints.from)}
      <span className="flex min-w-0 gap-1">
        <span aria-hidden="true">→</span>
        {label(endpoints.to)}
      </span>
    </span>
  );
}
function GroupedFactItem({ ctx, member }: { readonly ctx: UiComponentContext; readonly member: FeedItem }) {
  const Button = ctx.component<UiButtonProps>("ui.button");
  const heading = eventHeading(member);
  const caption = eventCaption(member);
  return (
    <li className="flex min-w-0 flex-col gap-0.5 text-small text-secondary">
      <Button
        href={hashHref("events", member.eventId)}
        variant="ghost"
        size="content"
        className="max-w-full min-w-0 justify-start whitespace-normal text-left text-secondary hover:text-ink hover:underline"
      >
        <span className="break-words">{heading}</span>
      </Button>
      {member.endpoints ? (
        relationSubtitle(ctx, member.endpoints)
      ) : caption ? (
        <span className="line-clamp-1 break-words text-meta text-muted" title={caption}>
          {caption}
        </span>
      ) : null}
    </li>
  );
}
function groupedFactsSubtitle(ctx: UiComponentContext, item: FeedItem, members: readonly FeedItem[]) {
  const Disclosure = ctx.component<UiDisclosureProps>("ui.disclosure");
  const Button = ctx.component<UiButtonProps>("ui.button");
  return (
    <div
      className="mt-1 min-w-0"
      data-testid="event-group-disclosure"
      onClick={(event) => {
        event.stopPropagation();
      }}
    >
      <Disclosure appearance="plain" label={groupFactsLabel(members.length)}>
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {members.map((member) => (
            <GroupedFactItem key={member.id} ctx={ctx} member={member} />
          ))}
        </ul>
        <div className="mt-2">
          <Button
            href={hashHref("events", item.eventId)}
            variant="ghost"
            size="content"
            className="text-small font-medium text-ink underline"
          >
            {t("group-open-journal")}
          </Button>
        </div>
      </Disclosure>
    </div>
  );
}
function eventSubtitle(ctx: UiComponentContext, item: FeedItem) {
  if (item.groupEvents?.length) return groupedFactsSubtitle(ctx, item, item.groupEvents);
  if (item.endpoints) return relationSubtitle(ctx, item.endpoints);
  const subtitle = eventCaption(item);
  if (!subtitle) return undefined;
  return (
    <span className="line-clamp-2" title={subtitle}>
      {subtitle}
    </span>
  );
}

function eventControls(ctx: UiComponentContext, item?: FeedItem): UiCollectionRowControls | undefined {
  if (!item) return undefined;
  const detail = hashHref("events", item.eventId);
  return {
    testId: "event-row",
    href: detail,
    activateOnRowClick: true,
    subtitle: eventSubtitle(ctx, item),
  };
}
const sortValue = (row: Record<string, string>, field: string): string => {
  const value = field === "time" ? row.occurredAt : row[field];
  return value ?? "";
};
const sortRows = (rows: readonly Record<string, string>[], settings: ViewSpec) => {
  const sort = settings.sort;
  if (!sort) return [...rows];
  const sign = sort.direction === "desc" ? -1 : 1;
  return [...rows].sort((a, b) => {
    const left = sortValue(a, sort.field);
    const right = sortValue(b, sort.field);
    if (left === right) return 0;
    return (left < right ? -1 : 1) * sign;
  });
};
const DEFAULT_EVENT_COLUMNS = [
  "time",
  "event",
  "operation",
  "result",
  "author",
  "causedBy",
  "via",
  "duration",
] as const;
function eventDataView(settings: ViewSpec): NonNullable<UiCollectionViewProps["data"]["view"]> {
  return {
    display: "table",
    density: "normal",
    ...settings,
    ...(settings.display === "board" && !settings.groupBy && { groupBy: "result" }),
    columns: settings.columns?.length ? settings.columns : [...DEFAULT_EVENT_COLUMNS],
  };
}

function eventChromeProps(
  embedded: boolean,
  ctx: UiComponentContext,
  catalog: EventCatalog | undefined,
  filters: EventFilters,
  feed: { query: string; setQuery: (value: string) => void; setFilters: (value: EventFilters) => void },
): Partial<UiCollectionViewProps> {
  if (embedded) return { allowed: ["load-more"] };
  const category = filters.category || "changes";
  return {
    views: eventCategories.map(([id, label]) => ({ ref: { entityKind: "events-category", id }, title: t(label) })),
    active: { entityKind: "events-category", id: category },
    allowed: ["load-more", "select-view", "search", "preview", "about"],
    searchPlaceholder: t("search-placeholder"),
    hideViewDescription: true,
    filterPanel: <EventFiltersPanel ctx={ctx} catalog={catalog ?? {}} feed={{ ...feed, filters }} />,
  };
}

function eventIntent(input: {
  readonly load: (cursor?: string) => Promise<void> | void;
  readonly filters: EventFilters;
  readonly setFilters: (value: EventFilters) => void;
  readonly setQuery: (value: string) => void;
  readonly onPreview: (settings: ViewSpec) => void;
  readonly onAbout: () => void;
}): UiCollectionViewProps["onIntent"] {
  return (intent) => {
    if (intent.kind === "load-more") void input.load(intent.cursor);
    else if (intent.kind === "select-view") input.setFilters({ ...input.filters, category: intent.ref.id });
    else if (intent.kind === "search") input.setQuery(intent.text);
    else if (intent.kind === "preview") input.onPreview(intent.settings);
    else if (intent.kind === "about") input.onAbout();
  };
}

function eventPresentation(): Partial<UiCollectionViewProps> {
  return {
    mobileColumns: ["time", "result", "operation", "author", "causedBy", "via", "duration"],
    mobileHeaderColumns: ["time", "result"],
    mobileFooterColumns: ["duration"],
    mobileLabeledRows: true,
    columnWidths: {
      time: "12%",
      event: "26%",
      operation: "10%",
      result: "9%",
      author: "13%",
      causedBy: "11%",
      via: "8%",
      duration: "11%",
    },
    badgeColumns: ["result"],
    statusIcons: false,
    showStatusLabels: true,
    statusVariants: resultTone(),
  };
}

function eventTableRows(entries: readonly FeedItem[], settings: ViewSpec) {
  return sortRows(
    entries.map((item) => ({
      id: item.id,
      occurredAt: item.occurredAt,
      time: item.time,
      event: eventHeading(item),
      operation: item.operation,
      result: item.result,
      author: item.author,
      causedBy: item.causedBy,
      via: item.via,
      duration: item.duration ?? "—",
    })),
    settings,
  );
}

function eventsEmpty(filtered: boolean, reset: () => void) {
  return filtered
    ? { title: t("events-no-matches"), reset }
    : { title: t("events-empty-title"), description: t("events-empty") };
}

function eventCollection({
  ctx,
  feed: { state, filtered, load, reset, live, filters, query, setFilters, setQuery },
  names,
  catalog,
  automations,
  embedded,
  settings,
  onPreview,
  onAbout,
}: BodyProps & { readonly embedded: boolean }): UiCollectionViewProps {
  const entries = state.items.map((item) => toFeedItem(ctx, item, names, catalog, automations));
  const byId = new Map(entries.map((item) => [item.id, item]));
  const rows = eventTableRows(entries, settings);
  const collection = staticCollection({ entityKind: "page", id: "events" }, rows, fields(), "event");
  const total = state.total ?? rows.length;
  return {
    ...collection,
    data: { ...collection.data, total, view: eventDataView(settings) },
    hideChrome: embedded,
    ...eventChromeProps(embedded, ctx, catalog, filters, { query, setQuery, setFilters }),
    state: { ...collection.state, search: query, busy: state.status === "loadingMore" || state.status === "reloading" },
    pagination: { kind: "cursor", ...(state.cursor ? { nextCursor: state.cursor } : {}) },
    ...eventPresentation(),
    empty: eventsEmpty(filtered, reset),
    ...liveCollectionProps(live),
    onIntent: eventIntent({ load, filters, setFilters, setQuery, onPreview, onAbout }),
    rowControls: (row) => eventControls(ctx, byId.get(text(row.id))),
  };
}

function EventsHeader({ ctx, count }: { readonly ctx: UiComponentContext; readonly count: number }) {
  const Badge = ctx.component<UiBadgeProps>("ui.badge");
  const Header = ctx.component<UiPageHeaderProps>("ui.page-header");
  return (
    <Header
      className="!mb-0"
      title={t("events-title")}
      titleControl={
        <Badge variant="neutral" data-testid="events-count">
          {count}
        </Badge>
      }
    />
  );
}

function EventsAbout({
  ctx,
  open,
  onOpenChange,
}: {
  readonly ctx: UiComponentContext;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const Dialog = ctx.component<UiDialogProps>("ui.dialog");
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t("events-title")} closeLabel={t("close-dialog")}>
      <p className="m-0 text-body text-secondary">{t("events-description")}</p>
    </Dialog>
  );
}

const feedCount = (state: Pick<FeedState, "items" | "total">) => state.total ?? state.items.length;
const isInitialLoading = (state: { readonly loaded?: boolean; readonly status: string }) =>
  !state.loaded && state.status === "loading";

function EventFeedBody(p: FeedProps & { embedded: boolean }) {
  const { ctx, enabled, feed, embedded } = p;
  const [settings, setSettings] = useState<ViewSpec>({});
  const [aboutOpen, setAboutOpen] = useState(false);
  const Alert = ctx.component<UiAlertProps>("ui.alert");
  const Collection = ctx.component<UiCollectionViewProps>("ui.collection-view");
  const PageLoading = ctx.component<UiPageLoadingProps>("ui.page-loading");
  if (!enabled) return <Alert title={t("events-title")}>{t("events-unavailable")}</Alert>;
  const count = feedCount(feed.state);
  const collection = eventCollection({
    ...p,
    embedded,
    settings,
    onPreview: setSettings,
    onAbout: () => {
      setAboutOpen(true);
    },
  });
  return (
    <>
      {!embedded && <EventsHeader ctx={ctx} count={count} />}
      {feed.state.status === "moreError" && <Alert>{t("events-more-error")}</Alert>}
      {isInitialLoading(feed.state) ? (
        <PageLoading label={t("loading")} variant="strip" />
      ) : (
        <Collection
          {...collection}
          {...(feed.state.status === "error" && { empty: { title: t("events-unavailable"), reset: feed.reset } })}
        />
      )}
      {!embedded && aboutOpen ? <EventsAbout ctx={ctx} open={aboutOpen} onOpenChange={setAboutOpen} /> : null}
    </>
  );
}

function EventFeed({
  context,
  opts,
  runId,
  catalog,
  automations,
}: {
  context: UiComponentContext;
  opts: UiEventsProps;
  runId: string | undefined;
  catalog: EventCatalog | undefined;
  automations: AutomationTitles;
}): ReactElement {
  const op = eventOperation(opts.operation);
  const [embedded, enabled] = [Boolean(opts.embedded), context.operations.some(({ name }) => name === op)];
  const namesRef = useRef<Names>(new Map());
  const feed = useEventFeed(context, { enabled, op, limit: opts.limit ?? (embedded ? 20 : 50) }, namesRef, runId);
  const names = useMemo(() => entityNames(feed.state.items), [feed.state.items]);
  useEffect(() => {
    namesRef.current = names;
  }, [names]);
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <EventHeader embedded={embedded} />
      <EventFeedBody
        ctx={context}
        enabled={enabled}
        feed={feed}
        names={names}
        catalog={catalog}
        automations={automations}
        embedded={embedded}
      />
    </section>
  );
}

function eventRoute(context: UiComponentContext, opts: UiEventsProps): readonly string[] {
  return !opts.embedded && context.route?.[0] === "events" ? context.route : [];
}
const eventOptions = (context: UiComponentContext) => (context.props ?? {}) as UiEventsProps;
export default function EventsView({ context, props }: UiReactComponentProps<UiEventsProps>): ReactElement {
  const opts = props ?? eventOptions(context);
  const catalog = useEventCatalog(context);
  const automations = useAutomationRules(context);
  const [, id, runId] = eventRoute(context, opts);
  if (id && runId === "trace" && id !== "run")
    return (
      <EventTrace key={id} context={context} id={id} operation={eventOperation(opts.operation)} catalog={catalog} />
    );
  if (id && !runId) {
    return (
      <EventDetail
        key={id}
        context={context}
        id={id}
        operation={eventOperation(opts.operation)}
        catalog={catalog}
        automations={automations}
      />
    );
  }
  return (
    <EventFeed
      key={runId ?? ""}
      context={context}
      opts={opts}
      runId={runId}
      catalog={catalog}
      automations={automations}
    />
  );
}
