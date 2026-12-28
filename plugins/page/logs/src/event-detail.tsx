import { localization, recordTitle } from "@madarch/contract-i18n";
import { useEffect, useState, type ReactElement } from "react";
import {
  hashHref,
  objectHrefForOperation,
  record,
  type UiAlertProps,
  type UiButtonProps,
  type UiCodeFrameProps,
  type UiComponentContext,
  type UiDisclosureProps,
  type UiPageHeaderProps,
  type UiSkeletonProps,
  type UiTechnicalTextProps,
} from "@madarch/contract-ui";
import { toFeedItem, type EventItem, type FeedItem, type EventCatalog } from "./event-row.tsx";
import { asRows } from "./feed-data.ts";
import { receiptResponseLabel, t } from "./messages.ts";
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

function CodeBlock({
  context,
  code,
  title,
}: {
  context: UiComponentContext;
  code: string;
  title: string;
}): ReactElement {
  if (context.hasReactComponent?.("ui.code-frame")) {
    const CodeFrame = context.component<UiCodeFrameProps>("ui.code-frame");
    return <CodeFrame code={code} title={title} language="json" />;
  }
  if (context.hasReactComponent?.("ui.technical-text")) {
    const TechnicalText = context.component<UiTechnicalTextProps>("ui.technical-text");
    return <TechnicalText className="max-w-full p-3">{code}</TechnicalText>;
  }
  return <pre className="m-0 max-w-full overflow-x-auto p-3 font-mono text-code">{code}</pre>;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const truncatedNotice = (originalBytes: unknown) =>
  t("response-truncated").replace("{size}", typeof originalBytes === "number" ? formatBytes(originalBytes) : "—");

function receiptResponseMeta(event: EventItem): { code: string; notice?: string } | null {
  if (event.topic !== "operation.receipt") return null;
  const response = record(record(event.payload)?.response);
  if (!response || !Object.hasOwn(response, "body")) return null;
  const truncated = response.truncated === true;
  const code = truncated && typeof response.body === "string" ? response.body : JSON.stringify(response.body, null, 2);
  return truncated ? { code, notice: truncatedNotice(response.originalBytes) } : { code };
}

export function ResponseCard({
  context,
  event,
}: {
  context: UiComponentContext;
  event: EventItem;
}): ReactElement | null {
  const meta = receiptResponseMeta(event);
  if (!meta) return null;
  const Alert = context.component<UiAlertProps>("ui.alert");
  return (
    <section className="flex min-w-0 flex-col gap-2" data-testid="receipt-response-card">
      <h2 className="m-0 text-sm font-medium text-ink">{t("response-title")}</h2>
      {meta.notice ? <Alert>{meta.notice}</Alert> : null}
      <CodeBlock context={context} code={meta.code} title="json · response" />
    </section>
  );
}

function EventPayload({ context, event }: { context: UiComponentContext; event: EventItem }): ReactElement {
  return <CodeBlock context={context} code={JSON.stringify(event, null, 2)} title={t("technical-json")} />;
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
  const hasResponseBody =
    event.topic === "operation.receipt" && Object.hasOwn(record(record(event.payload)?.response) ?? {}, "body");
  return (
    <section className="flex min-w-0 flex-col gap-4">
      <PageHeader title={item.title} description={item.progress ?? item.badge.label} actions={back} />
      <EventSummary item={item} response={hasResponseBody ? undefined : receiptResponseLabel(event)} />
      <ResponseCard context={context} event={event} />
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
  const event = items[0];
  if (!event)
    return (
      <>
        <PageHeader title={t("details")} actions={back} />
        <Alert>{t("event-unavailable")}</Alert>
      </>
    );
  return <EventCard context={context} event={event} names={names} back={back} catalog={catalog} />;
}
