import { localization, recordTitle } from "@madarch/contract-i18n";
import { useEffect, useState, type ReactElement } from "react";
import {
  hashHref,
  objectHrefForOperation,
  record,
  type UiAlertProps,
  type TraceTreeProps,
  type UiBadgeProps,
  type UiCopyKeyProps,
  type UiDefinitionListProps,
  type UiDetailInspectorProps,
  type UiButtonProps,
  type UiCodeFrameProps,
  type UiComponentContext,
  type UiDisclosureProps,
  type UiPageHeaderProps,
  type UiSkeletonProps,
  type UiTechnicalTextProps,
} from "@madarch/contract-ui";
import { toFeedItem, type EventItem, type FeedItem, type EventCatalog } from "./event-row.tsx";
import { asRows } from "./feed-types.ts";
import { receiptResponseLabel, t, viaLabel } from "./messages.ts";
import { edgeOf, useEntityNames } from "./names.ts";

function useEvent(context: UiComponentContext, operation: string, id: string) {
  const [items, setItems] = useState<readonly EventItem[]>();
  useEffect(() => {
    const abort = new AbortController();
    const signal = AbortSignal.any([context.signal, abort.signal]);
    void context.invoke(operation, { id, limit: 1, technical: true }, signal).then(
      (raw) => {
        if (!signal.aborted) setItems(asRows(raw));
      },
      () => {
        if (!signal.aborted) setItems([]);
      },
    );
    return () => {
      abort.abort();
    };
  }, [context, id, operation]);
  return items;
}

function RelatedRecord({ context, id, label }: { context: UiComponentContext; id: string; label: string }) {
  const [href, setHref] = useState<string>();
  const Button = context.component<UiButtonProps>("ui.button");
  useEffect(() => {
    if (!context.objectRouteAvailable || !context.operations.some((op) => op.name === "graph.show")) return;
    const abort = new AbortController();
    const signal = AbortSignal.any([context.signal, abort.signal]);
    void context.invoke("graph.show", { id, include: [] }, signal).then(
      (raw) => {
        const type = record(raw)?.type;
        if (!signal.aborted && typeof type === "string") {
          setHref(objectHrefForOperation(context.operations, `${type}.list`, id));
        }
      },
      () => undefined,
    );
    return () => {
      abort.abort();
    };
  }, [context, id]);
  return href ? (
    <Button variant="outline" href={href}>
      {label}
    </Button>
  ) : (
    <span>{label}</span>
  );
}

const EMPTY: readonly EventItem[] = [];
function EventSummary({ item, response }: { item: FeedItem; response: string | undefined }) {
  const when = new Date(item.occurredAt);
  const fields = [
    [t("column-result"), item.result],
    [t("receipt-response"), response],
    [t("column-author"), item.author],
    [t("column-via"), item.via],
    [
      t("column-time"),
      Number.isFinite(when.getTime())
        ? new Intl.DateTimeFormat(localization()?.language(), { dateStyle: "medium", timeStyle: "short" }).format(when)
        : item.occurredAt,
    ],
  ];
  return (
    <dl className="grid gap-3 sm:grid-cols-2">
      {fields
        .filter(([, value]) => value)
        .map(([label, value]) => (
          <div key={label}>
            <dt className="text-muted">{label}</dt>
            <dd className="m-0 break-words">{value}</dd>
          </div>
        ))}
    </dl>
  );
}

const endpointTitle = (names: ReadonlyMap<string, string>, id: string) => recordTitle("page.logs", names.get(id), id);

function edgeEndpoints(event: EventItem): readonly string[] {
  const edge = edgeOf(event);
  return edge ? [edge.fromId, edge.toId] : [];
}

type EventLinksProps = Pick<Parameters<typeof EventCard>[0], "context" | "event" | "names"> & { item: FeedItem };
function EventLinks({ context, event, item, names }: EventLinksProps) {
  const Button = context.component<UiButtonProps>("ui.button");
  const endpoints = edgeEndpoints(event);
  return (
    <div className="flex flex-wrap gap-2">
      {item.href ? (
        <Button variant="outline" href={item.href}>
          {t("open-record")}
        </Button>
      ) : null}
      {endpoints.map((endpoint) => (
        <RelatedRecord key={endpoint} context={context} id={endpoint} label={endpointTitle(names, endpoint)} />
      ))}
      {item.causeId ? (
        <Button variant="outline" href={hashHref("events", item.causeId)}>
          {t("cause-event")}
        </Button>
      ) : null}
      {item.runId ? (
        <Button variant="outline" href={hashHref("events", "run", item.runId)}>
          {t("run-events")}
        </Button>
      ) : null}
    </div>
  );
}

function EventPayload({ context, event }: { context: UiComponentContext; event: EventItem }): ReactElement {
  const source = JSON.stringify(event, null, 2);
  if (context.hasReactComponent?.("ui.code-frame")) {
    const CodeFrame = context.component<UiCodeFrameProps>("ui.code-frame");
    return <CodeFrame code={source} language="json" />;
  }
  if (context.hasReactComponent?.("ui.technical-text")) {
    const TechnicalText = context.component<UiTechnicalTextProps>("ui.technical-text");
    return <TechnicalText className="max-w-full p-3">{source}</TechnicalText>;
  }
  return <pre className="m-0 max-w-full overflow-x-auto p-3 font-mono text-code">{source}</pre>;
}

function receiptContext(event: EventItem, payload: Record<string, unknown>) {
  return {
    [t("workspace")]: event.workspaceId,
    [t("column-author")]: event.audit?.actor.name,
    [t("column-via")]: toVia(event),
    [t("principal")]: event.audit?.effectivePrincipal,
    [t("cause-event")]: event.audit?.causedBy,
    [t("run-id")]: event.audit?.runId ?? payload.runId,
    [t("trace")]: payload.traceId ?? t("no-trace"),
    [t("span")]: payload.spanId,
    [t("parent-span")]: payload.parentSpanId,
  };
}
const toVia = (event: EventItem) => (event.audit?.via ? viaLabel(event.audit.via) : undefined);

function ReceiptContext({
  context,
  event,
  payload,
}: {
  context: UiComponentContext;
  event: EventItem;
  payload: Record<string, unknown>;
}) {
  const List = context.component<UiDefinitionListProps>("ui.definition-list");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <>
      <List
        variant="rows"
        items={Object.entries(receiptContext(event, payload))
          .filter(([, value]) => value != null)
          .map(([key, value]) => ({
            id: key,
            label: key,
            value: typeof value === "string" ? value : JSON.stringify(value),
          }))}
      />
      {typeof payload.spanId === "string" && context.operations.some(({ name }) => name === "events.trace") && (
        <Button variant="outline" href={hashHref("events", event.id, "trace")}>
          {t("open-span")}
        </Button>
      )}
    </>
  );
}
function ReceiptSections({ context, event }: { context: UiComponentContext; event: EventItem }) {
  const payload = event.topic === "operation.receipt" ? record(event.payload) : undefined;
  const Inspector = context.component<UiDetailInspectorProps>("ui.detail-inspector");
  const Code = context.component<UiCodeFrameProps>("ui.code-frame");
  const Copy = context.component<UiCopyKeyProps>("ui.copy-key");
  if (!payload) return null;
  const args = JSON.stringify(payload.args ?? null, null, 2);
  const kind = record(payload.response)?.kind;
  const response = JSON.stringify(
    {
      outcome: payload.outcome,
      ...(typeof kind === "string" && { response: { kind } }),
      resultDigest: payload.resultDigest,
    },
    null,
    2,
  );
  return (
    <>
      <Inspector title={t("request")} items={[]}>
        <Code
          title="json · safeArgs"
          language="json"
          code={args}
          actions={<Copy value={args} label={t("copy-json")} iconOnly />}
        />
      </Inspector>
      <Inspector title={t("context")} items={[]}>
        <ReceiptContext context={context} event={event} payload={payload} />
      </Inspector>
      <Inspector title={t("response")} items={[]}>
        <p>{t("response-note")}</p>
        <Code title="json · response" language="json" code={response} />
      </Inspector>
    </>
  );
}

function useTrace(context: UiComponentContext, id: string) {
  const [trace, setTrace] = useState<Pick<TraceTreeProps, "spans" | "complete">>();
  useEffect(() => {
    const abort = new AbortController();
    const signal = AbortSignal.any([context.signal, abort.signal]);
    const empty = { spans: [], complete: false };
    if (!context.operations.some(({ name }) => name === "events.trace")) {
      setTrace(empty);
      return;
    }
    void context.invoke("events.trace", { eventId: id }, signal).then(
      (result) => {
        if (!signal.aborted)
          setTrace(record(result) && Array.isArray(record(result)?.spans) ? (result as typeof trace) : empty);
      },
      () => {
        if (!signal.aborted) setTrace(empty);
      },
    );
    return () => {
      abort.abort();
    };
  }, [context, id]);
  return trace;
}
const traceLabels = () => ({
  empty: t("no-trace"),
  incomplete: t("trace-incomplete"),
  duration: t("column-duration"),
  self: t("span-self"),
  share: t("span-share"),
  error: t("span-error"),
  operation: t("span-operation"),
  child: t("span-child"),
});
export function EventTrace({ context, id }: { context: UiComponentContext; id: string }) {
  const trace = useTrace(context, id);
  const Tree = context.component<TraceTreeProps>("ui.trace-tree");
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const Button = context.component<UiButtonProps>("ui.button");
  const Skeleton = context.component<UiSkeletonProps>("ui.skeleton");
  return (
    <>
      <Header
        title={t("trace")}
        actions={
          <Button variant="outline" href={hashHref("events", id)}>
            {t("details")}
          </Button>
        }
      />
      {trace ? <Tree {...trace} labels={traceLabels()} /> : <Skeleton label={t("loading")} />}
    </>
  );
}

function EventCard({
  context,
  event,
  names,
  back,
  catalog,
}: {
  context: UiComponentContext;
  event: EventItem;
  names: ReadonlyMap<string, string>;
  back: ReactElement;
  catalog: EventCatalog | undefined;
}) {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Disclosure = context.component<UiDisclosureProps>("ui.disclosure");
  const item = toFeedItem(context, event, names, catalog);
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const CopyKey = context.component<UiCopyKeyProps>("ui.copy-key");
  return (
    <section className="flex min-w-0 flex-col gap-4">
      <PageHeader
        title={item.title}
        actions={back}
        badge={
          <>
            {item.mode && <Badge>{item.mode}</Badge>}
            {item.duration && <Badge>{item.duration}</Badge>}
          </>
        }
        metadata={<CopyKey value={event.id} />}
      />
      <EventSummary item={item} response={receiptResponseLabel(event)} />
      <ReceiptSections context={context} event={event} />
      <EventLinks context={context} event={event} item={item} names={names} />
      <Disclosure label={t("technical-json")}>
        <EventPayload context={context} event={event} />
      </Disclosure>
    </section>
  );
}

export function EventDetail({
  context,
  id,
  operation,
  catalog,
}: {
  context: UiComponentContext;
  id: string;
  operation: string;
  catalog: EventCatalog | undefined;
}) {
  const items = useEvent(context, operation, id);
  const names = useEntityNames(context, items ?? EMPTY, 0);
  const event = items?.[0];
  const title = event ? toFeedItem(context, event, names, catalog).title : undefined;
  const tabKey = context.activeTab?.key;
  useEffect(() => {
    if (tabKey && title) context.setPageTitle?.(tabKey, title);
  }, [context.setPageTitle, tabKey, title]);
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Alert = context.component<UiAlertProps>("ui.alert");
  const Button = context.component<UiButtonProps>("ui.button");
  const Skeleton = context.component<UiSkeletonProps>("ui.skeleton");
  const back = (
    <Button href={hashHref("events")} variant="outline">
      {t("all-events")}
    </Button>
  );
  if (!items) return <Skeleton label={t("loading")} />;
  if (!event)
    return (
      <>
        <PageHeader title={t("details")} actions={back} />
        <Alert>{t("event-unavailable")}</Alert>
      </>
    );
  return <EventCard context={context} event={event} names={names} back={back} catalog={catalog} />;
}
