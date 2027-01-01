import { eventsTraceOperation, graphOperation, type EventTraceSpan } from "@madarch/contract-graph/operations";
import { localization, lookupLabel, lookupRecordTitle } from "@madarch/contract-i18n";
import { useEffect, useMemo, useState, type ReactElement, type ReactNode } from "react";
import {
  hashHref,
  record,
  route as currentRoute,
  type UiAlertProps,
  type UiBadgeProps,
  type UiBadgeVariant,
  type UiButtonProps,
  type UiCodeFrameProps,
  type UiComponentContext,
  type UiCopyKeyProps,
  type UiDefinitionListProps,
  type UiDisclosureProps,
  type UiPageHeaderProps,
  type UiPageLoadingProps,
  type UiTechnicalTextProps,
  type UiTypographyProps,
  type TraceTreeProps,
} from "@madarch/contract-ui";
import {
  eventHeading,
  eventRecordLabel,
  recordHref,
  resultTone,
  toFeedItem,
  type AutomationTitles,
  type EventItem,
  type FeedItem,
  type EventCatalog,
} from "./event-row.tsx";
import { formatEventJson } from "./json-format.ts";
import { asRows } from "./feed-types.ts";
import { parseReceipt } from "./receipt.ts";
import {
  actorKindLabel,
  outcomeLabel,
  receiptResponseDetail,
  receiptResponseLabel,
  type ReceiptResponseDetail,
  receiptValidationIssues,
  t,
  type ReceiptValidationIssue,
} from "./messages.ts";
import { edgeOf, entityNames } from "./names.ts";

function useEvent(context: UiComponentContext, operation: string, id: string) {
  const [items, setItems] = useState<readonly EventItem[]>();
  useEffect(() => {
    const abort = new AbortController();
    const signal = AbortSignal.any([context.signal, abort.signal]);
    void context.invoke(operation, { id, limit: 1, technical: true }, signal).then(
      (raw) => {
        if (!signal.aborted) setItems(asRows(record(raw)));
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
    if (
      context.objectRouteAvailable === false ||
      !context.operations.some((op) => op.name === graphOperation.show.name)
    )
      return;
    const abort = new AbortController();
    const signal = AbortSignal.any([context.signal, abort.signal]);
    void graphOperation.show
      .call({ invoke: (name, input) => context.invoke(name, input, signal) }, { id, include: [] })
      .then(
        (node) => {
          if (!signal.aborted && node.status === "found") setHref(recordHref(context, node.type, id));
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
function EventValidationIssues({
  context,
  issues,
}: {
  context: UiComponentContext;
  issues: readonly ReceiptValidationIssue[];
}) {
  if (!issues.length) return null;
  const Typography = context.hasReactComponent?.("ui.typography")
    ? context.component<UiTypographyProps>("ui.typography")
    : undefined;
  const title = t("receipt-issues");
  return (
    <section className="flex min-w-0 flex-col gap-2" data-testid="event-validation-issues">
      {Typography ? (
        <Typography variant="small-title">{title}</Typography>
      ) : (
        <p className="m-0 text-small text-ink">{title}</p>
      )}
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {issues.map((issue, index) => (
          <li key={`${issue.path}-${String(index)}`} className="flex min-w-0 flex-col gap-1">
            <div className="flex min-w-0 flex-wrap items-baseline gap-2 text-small">
              <code className="min-w-0 break-all font-mono text-code">{issue.path}</code>
              <span className="text-muted">{issue.code}</span>
            </div>
            <p className="m-0 break-words">{issue.message}</p>
            <p className="m-0 break-words text-muted">
              {t("receipt-issue-fix")}: {issue.fix}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

type PreciseOptions = Intl.DateTimeFormatOptions & { fractionalSecondDigits?: 1 | 2 | 3 };
function preciseTime(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const when = Date.parse(iso);
  if (!Number.isFinite(when)) return iso;
  const options: PreciseOptions = {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
  };
  return new Intl.DateTimeFormat(localization()?.language() || undefined, options).format(when);
}

function operationIdOf(event: EventItem): string | undefined {
  const payload = record(event.payload);
  const operation = parseReceipt(event)?.operation ?? payload?.operation;
  return typeof operation === "string" && operation ? operation : undefined;
}

function sameRoute(a: readonly string[] | undefined, b: readonly string[]): boolean {
  return Boolean(a && a.length === b.length && a.every((part, index) => part === b[index]));
}

function tabKeyOf(context: UiComponentContext): string | undefined {
  if (!context.route || !sameRoute(context.route, currentRoute())) return undefined;
  return context.activeTab?.key ?? hashHref(...context.route);
}

function hasMeasuredDuration(item: FeedItem): boolean {
  return Boolean(item.duration && item.duration !== t("not-measured"));
}

function KpiCards({ context, item, event }: { context: UiComponentContext; item: FeedItem; event: EventItem }) {
  const Card = context.component("ui.card");
  const causedBy = item.causedBy !== "—" ? t("kpi-caused-by", { name: item.causedBy }) : undefined;
  const duration = hasMeasuredDuration(item) ? item.duration : undefined;
  const cards = [
    ...(duration ? [{ label: t("column-duration"), value: duration }] : []),
    { label: t("kpi-author"), value: item.author || t("via-unknown"), note: causedBy },
    { label: t("kpi-via"), value: item.via || t("via-unknown") },
    { label: t("kpi-time"), value: preciseTime(event.occurredAt) ?? item.time },
  ];
  const gridClass =
    cards.length === 4 ? "grid grid-cols-2 gap-2 lg:grid-cols-4" : "grid grid-cols-1 gap-2 sm:grid-cols-3";
  return (
    <div className={gridClass} data-testid="event-kpi">
      {cards.map(({ label, value, note }) => (
        <Card
          key={label}
          variant="tile"
          title={label}
          description={value}
          {...(note ? { content: <span className="text-caption text-secondary">{note}</span> } : {})}
        />
      ))}
    </div>
  );
}

const endpointTitle = (names: ReadonlyMap<string, string>, id: string) =>
  lookupRecordTitle(names.get(id), id) ?? t("related-record");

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
      {item.href && !item.domain ? (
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

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const truncatedNotice = (originalBytes: number | undefined) =>
  t("response-truncated", { size: originalBytes === undefined ? "—" : formatBytes(originalBytes) });

function receiptResponseMeta(event: EventItem): { code: string; notice?: string } | null {
  if (event.topic !== "operation.receipt") return null;
  const response = record(record(event.payload)?.response);
  if (!response || !Object.hasOwn(response, "body")) return null;
  const { body, originalBytes } = response;
  if (response.truncated !== true) return { code: JSON.stringify(body, null, 2) };
  return {
    code: typeof body === "string" ? body : JSON.stringify(body, null, 2),
    notice: truncatedNotice(typeof originalBytes === "number" ? originalBytes : undefined),
  };
}

export function ResponseCard({
  context,
  event,
  embedded = false,
}: {
  context: UiComponentContext;
  event: EventItem;
  embedded?: boolean;
}): ReactElement | null {
  const meta = receiptResponseMeta(event);
  if (!meta) return null;
  const Alert = context.component<UiAlertProps>("ui.alert");
  const CodeFrame = context.component<UiCodeFrameProps>("ui.code-frame");
  return (
    <section className="flex min-w-0 flex-col gap-2" data-testid="receipt-response-card">
      {embedded ? null : <h2 className="m-0 text-sm font-medium text-ink">{t("response-title")}</h2>}
      {meta.notice ? <Alert variant="warning">{meta.notice}</Alert> : null}
      <CodeFrame code={meta.code} title="json · response" language="json" copy={meta.code} wrap />
    </section>
  );
}

function EventPayload({ context, event }: { context: UiComponentContext; event: EventItem }): ReactElement {
  const { formatted, raw } = formatEventJson(JSON.stringify(event, null, 2));
  if (context.hasReactComponent?.("ui.code-frame")) {
    const CodeFrame = context.component<UiCodeFrameProps>("ui.code-frame");
    return <CodeFrame code={formatted} language="json" copy={raw} wrap />;
  }
  if (context.hasReactComponent?.("ui.technical-text")) {
    const TechnicalText = context.component<UiTechnicalTextProps>("ui.technical-text");
    return <TechnicalText className="max-w-full p-3">{formatted}</TechnicalText>;
  }
  return <pre className="m-0 max-w-full overflow-x-auto p-3 font-mono text-code">{formatted}</pre>;
}

type DefinitionRow = { readonly id: string; readonly label: string; readonly value: ReactNode };

function PrincipalPill({ context, value }: { context: UiComponentContext; value: string }) {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return <Badge variant="neutral">{value}</Badge>;
}

function principalRow(event: EventItem, context: UiComponentContext): DefinitionRow | undefined {
  const principal = event.audit?.effectivePrincipal;
  if (!principal) return undefined;
  const permissions = principal.scope.permissions;
  const principalId = principal.id === "local" ? t("actor-local-owner") : principal.id;
  const Disclosure = context.component<UiDisclosureProps>("ui.disclosure");
  return {
    id: "principal",
    label: t("principal"),
    value: (
      <div className="flex min-w-0 flex-col gap-2">
        <span className="flex flex-wrap gap-1">
          <PrincipalPill context={context} value={principalId} />
        </span>
        {permissions.length > 0 ? (
          <Disclosure appearance="plain" label={t("principal-permissions", { count: permissions.length })}>
            <span className="flex flex-wrap gap-1 pt-1" data-testid="event-permissions-list">
              {permissions.map((permission) => (
                <PrincipalPill key={permission} context={context} value={permission} />
              ))}
            </span>
          </Disclosure>
        ) : null}
      </div>
    ),
  };
}

function actorRowValue(event: EventItem, context: UiComponentContext, item: FeedItem): ReactNode {
  const actor = event.audit?.actor;
  if (!actor) return item.author;
  const kindLabel = actorKindLabel(actor.kind);
  return (
    <span className="flex flex-wrap items-center gap-1">
      <span>{item.author}</span>
      {kindLabel && kindLabel !== item.author ? <PrincipalPill context={context} value={kindLabel} /> : null}
    </span>
  );
}

function identityRows(event: EventItem, context: UiComponentContext, item: FeedItem): DefinitionRow[] {
  const rows: DefinitionRow[] = [
    { id: "actor", label: t("column-author"), value: actorRowValue(event, context, item) },
    { id: "caused-by", label: t("column-caused-by"), value: item.causedBy },
  ];
  if (event.workspaceId) {
    rows.push({
      id: "workspace",
      label: t("workspace"),
      value: <PrincipalPill context={context} value={event.workspaceId} />,
    });
  }
  const principal = principalRow(event, context);
  if (principal) rows.push(principal);
  if (event.audit?.causedBy) {
    rows.push({ id: "cause", label: t("cause-event"), value: event.audit.causedBy.eventId });
  }
  return rows;
}

function stringField(values: object, key: string): string | undefined {
  const value = record(values)?.[key];
  return typeof value === "string" ? value : undefined;
}

function receiptContextFields(payload: Parameters<typeof stringField>[0]) {
  return {
    runId: stringField(payload, "runId"),
    traceId: stringField(payload, "traceId"),
    spanId: stringField(payload, "spanId"),
    parentSpanId: stringField(payload, "parentSpanId"),
  };
}
type ReceiptContextFields = ReturnType<typeof receiptContextFields>;

function payloadRows(event: EventItem, payload: ReceiptContextFields): DefinitionRow[] {
  const entries: Array<[string, string, string | undefined]> = [
    ["run-id", t("run-id"), event.audit?.runId ?? payload.runId],
    ["trace", t("trace"), payload.traceId],
    ["span", t("span"), payload.spanId],
    ["parent-span", t("parent-span"), payload.parentSpanId],
  ];
  return entries.flatMap(([id, label, value]) => (value ? [{ id, label, value }] : []));
}

function ReceiptContext({
  context,
  event,
  item,
  payload,
}: {
  context: UiComponentContext;
  event: EventItem;
  item: FeedItem;
  payload: ReceiptContextFields;
}) {
  const List = context.component<UiDefinitionListProps>("ui.definition-list");
  const Button = context.component<UiButtonProps>("ui.button");
  const rows = [...identityRows(event, context, item), ...payloadRows(event, payload)];
  const showSpan = typeof payload.spanId === "string" && traceAvailable(context);
  return (
    <>
      <List variant="rows" items={rows} />
      {showSpan && (
        <Button variant="outline" size="sm" href={hashHref("events", event.id, "trace")}>
          {t("open-span")}
        </Button>
      )}
    </>
  );
}

function RequestCard({
  context,
  operation,
  args,
  argsCopy,
}: {
  context: UiComponentContext;
  operation: string | undefined;
  args: string;
  argsCopy: string;
}) {
  const Card = context.component("ui.card");
  const List = context.component<UiDefinitionListProps>("ui.definition-list");
  const Code = context.component<UiCodeFrameProps>("ui.code-frame");
  return (
    <Card
      title={t("request")}
      badges={[{ label: "safeArgs", variant: "neutral" }]}
      content={
        <div className="flex min-w-0 flex-col gap-3">
          <List variant="compact" items={[{ id: "operation", label: t("operation"), value: operation ?? "—" }]} />
          <Code title="json · safeArgs" language="json" code={args} copy={argsCopy} wrap />
        </div>
      }
    />
  );
}

function ContextCard({
  context,
  event,
  item,
  payload,
}: {
  context: UiComponentContext;
  event: EventItem;
  item: FeedItem;
  payload: ReceiptContextFields;
}) {
  const Card = context.component("ui.card");
  return (
    <Card
      title={t("context")}
      content={
        <div className="flex min-w-0 flex-col gap-3">
          <ReceiptContext context={context} event={event} item={item} payload={payload} />
        </div>
      }
    />
  );
}

function AuditContextCard({ context, event, item }: { context: UiComponentContext; event: EventItem; item: FeedItem }) {
  const Card = context.component("ui.card");
  const List = context.component<UiDefinitionListProps>("ui.definition-list");
  return <Card title={t("context")} content={<List variant="rows" items={identityRows(event, context, item)} />} />;
}

const SKIP_PAYLOAD_KEYS = new Set([
  "id",
  "entityType",
  "kind",
  "version",
  "revokedAt",
  "relationType",
  "fromId",
  "toId",
  "ownerApproval",
  "coverageGap",
  "changedFields",
  "changedTextFields",
  "translationChanged",
]);

function formatPayloadArray(items: readonly (string | number)[]): string | undefined {
  return items.length > 0 ? items.map(String).join(", ") : undefined;
}

function formatPayloadScalar(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    return formatPayloadArray(value.filter((entry) => typeof entry === "string" || typeof entry === "number"));
  }
  if (typeof value === "string") return value.trim() ? value : undefined;
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  if (typeof value === "boolean") return value ? t("change-yes") : t("change-no");
  return undefined;
}

function changedFieldsOf(payload: Record<string, unknown> | undefined): readonly string[] {
  const raw = payload?.changedFields ?? payload?.changedTextFields;
  return Array.isArray(raw)
    ? raw.filter((field): field is string => typeof field === "string" && field.trim().length > 0)
    : [];
}

function relatedPayloadRow(
  context: UiComponentContext,
  id: string,
  rowId: string,
  labelKey: "change-from" | "change-to",
  names: ReadonlyMap<string, string>,
): DefinitionRow {
  return {
    id: rowId,
    label: t(labelKey),
    value: <RelatedRecord context={context} id={id} label={endpointTitle(names, id)} />,
  };
}

function knownPayloadRows(
  context: UiComponentContext,
  payload: Record<string, unknown>,
  names: ReadonlyMap<string, string>,
): DefinitionRow[] {
  const rows: DefinitionRow[] = [];
  const version = payload.version !== undefined ? formatPayloadScalar(payload.version) : undefined;
  if (version) rows.push({ id: "version", label: t("change-version"), value: version });
  const revokedAt = stringField(payload, "revokedAt");
  if (revokedAt)
    rows.push({ id: "revoked-at", label: t("change-revoked-at"), value: preciseTime(revokedAt) ?? revokedAt });
  const relationType = stringField(payload, "relationType");
  if (relationType) rows.push({ id: "relation-type", label: t("change-relation-type"), value: relationType });
  const fromId = stringField(payload, "fromId");
  if (fromId) rows.push(relatedPayloadRow(context, fromId, "from-id", "change-from", names));
  const toId = stringField(payload, "toId");
  if (toId) rows.push(relatedPayloadRow(context, toId, "to-id", "change-to", names));
  return rows;
}

function boolFlagRows(payload: Record<string, unknown>): DefinitionRow[] {
  const rows: DefinitionRow[] = [];
  if (typeof payload.ownerApproval === "boolean") {
    rows.push({
      id: "owner-approval",
      label: t("change-owner-approval"),
      value: formatPayloadScalar(payload.ownerApproval) ?? "",
    });
  }
  if (typeof payload.coverageGap === "boolean") {
    rows.push({
      id: "coverage-gap",
      label: t("change-coverage-gap"),
      value: formatPayloadScalar(payload.coverageGap) ?? "",
    });
  }
  return rows;
}

function extraPayloadRows(payload: object): DefinitionRow[] {
  const extras: DefinitionRow[] = [];
  for (const [key, value] of Object.entries(payload)) {
    if (SKIP_PAYLOAD_KEYS.has(key)) continue;
    const formatted = formatPayloadScalar(value);
    if (formatted) extras.push({ id: `payload-${key}`, label: key, value: formatted });
    if (extras.length >= 8) break;
  }
  return extras;
}

function domainRecordRow(context: UiComponentContext, item: FeedItem, event: EventItem): DefinitionRow | undefined {
  const recordLabel = eventRecordLabel(item) || event.summary || event.entityId;
  if (!recordLabel) return undefined;
  const Button = context.component<UiButtonProps>("ui.button");
  return {
    id: "record",
    label: t("change-record"),
    value: item.href ? (
      <Button variant="outline" size="sm" href={item.href}>
        {recordLabel}
      </Button>
    ) : (
      <span className="break-words">{recordLabel}</span>
    ),
  };
}

function changedFieldsRow(
  context: UiComponentContext,
  fields: readonly string[],
  type: string | undefined,
): DefinitionRow | undefined {
  if (fields.length === 0) return undefined;
  const op = context.operations.find((entry) => entry.entityType === type && entry.collection);
  const fieldLabel = (field: string) =>
    (op && lookupLabel(op.owner, op.collection?.locales, `field-${encodeURIComponent(field)}`)) ?? field;
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return {
    id: "changed-fields",
    label: t("change-fields"),
    value: (
      <span className="flex flex-wrap gap-1">
        {fields.map((field) => (
          <Badge key={field} variant="neutral">
            {fieldLabel(field)}
          </Badge>
        ))}
      </span>
    ),
  };
}

function domainChangeRows(
  context: UiComponentContext,
  event: EventItem,
  item: FeedItem,
  names: ReadonlyMap<string, string>,
): DefinitionRow[] {
  const payload = record(event.payload);
  const rows: DefinitionRow[] = [];
  const rec = domainRecordRow(context, item, event);
  if (rec) rows.push(rec);
  const entityType = item.tag ?? event.entityType;
  if (entityType) rows.push({ id: "entity-type", label: t("change-entity-type"), value: entityType });
  const changed = changedFieldsRow(context, changedFieldsOf(payload), event.entityType);
  if (changed) rows.push(changed);
  if (payload)
    rows.push(...knownPayloadRows(context, payload, names), ...boolFlagRows(payload), ...extraPayloadRows(payload));
  return rows;
}

function DomainChangeCard({
  context,
  event,
  item,
  names,
}: {
  context: UiComponentContext;
  event: EventItem;
  item: FeedItem;
  names: ReadonlyMap<string, string>;
}) {
  const Card = context.component("ui.card");
  const List = context.component<UiDefinitionListProps>("ui.definition-list");
  const rows = domainChangeRows(context, event, item, names);
  if (rows.length === 0) return null;
  return (
    <section data-testid="event-domain-change">
      <Card title={t("change-summary")} content={<List variant="rows" items={rows} />} />
    </section>
  );
}

function responseHttpStatus(kind: string | undefined): number | undefined {
  // Confirmed web HTTP contract: plugins/interface/web/src/http.ts returns 422 for PublicOperationError("validation").
  return kind === "validation" ? 422 : undefined;
}

function responseBadgeLabel(outcome: string | undefined, httpStatus: number | undefined): string {
  const base = outcome ?? "committed";
  return base !== "committed" && httpStatus !== undefined ? `${base} · ${String(httpStatus)}` : base;
}

function responseAlertVariant(outcome: string | undefined, isValidation: boolean): "default" | "warning" | "problem" {
  if (isValidation) return "problem";
  if (!outcome || outcome === "committed") return "default";
  return outcome === "aborted" ? "warning" : "problem";
}

function responseAlertProps(
  event: EventItem,
  outcome: string | undefined,
  kind: string | undefined,
  issues: readonly ReceiptValidationIssue[],
): { readonly variant: "default" | "warning" | "problem"; readonly title: string } {
  const isValidation = kind === "validation" || issues.length > 0;
  const fallback = isValidation ? t("response-validation") : outcome ? outcomeLabel(outcome) : t("outcome-committed");
  return {
    variant: responseAlertVariant(outcome, isValidation),
    title: receiptResponseLabel(event) ?? fallback,
  };
}

function errorCategoryRow(context: UiComponentContext, kind: string, httpStatus: number | undefined): DefinitionRow {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return {
    id: "error-category",
    label: t("error-category"),
    value: (
      <span className="flex flex-wrap items-center gap-2">
        <Badge variant="neutral">{kind}</Badge>
        {httpStatus !== undefined ? <span className="text-muted">HTTP {String(httpStatus)}</span> : null}
      </span>
    ),
  };
}

function successMetaRows(context: UiComponentContext, kind?: string, outcome?: string): DefinitionRow[] {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const rows: DefinitionRow[] = [];
  if (kind)
    rows.push({ id: "response-kind", label: t("response-kind"), value: <Badge variant="neutral">{kind}</Badge> });
  if (outcome) {
    rows.push({
      id: "execution-outcome",
      label: t("execution-outcome"),
      value: (
        <span className="flex flex-wrap items-center gap-2">
          <Badge variant="neutral">{outcome}</Badge>
          <span className="text-secondary">{outcomeLabel(outcome)}</span>
        </span>
      ),
    });
  }
  return rows;
}

function responseMetaRows(
  context: UiComponentContext,
  outcome: string | undefined,
  kind: string | undefined,
  resultDigest: string | undefined,
  httpStatus: number | undefined,
): DefinitionRow[] {
  const CopyKey = context.component<UiCopyKeyProps>("ui.copy-key");
  const isError = outcome !== undefined && outcome !== "committed";
  const digestRow: DefinitionRow[] = resultDigest
    ? [{ id: "checksum", label: t("checksum"), value: <CopyKey value={resultDigest} /> }]
    : [];
  if (isError) return [...(kind ? [errorCategoryRow(context, kind, httpStatus)] : []), ...digestRow];
  return [...digestRow, ...successMetaRows(context, kind, outcome)];
}

type ResponseCardProps = {
  context: UiComponentContext;
  event: EventItem;
  outcome: string | undefined;
  kind: string | undefined;
  resultDigest: string | undefined;
  response: string;
  issues: readonly ReceiptValidationIssue[];
};

function ResponseDetailBody({
  context,
  detail,
  issues,
}: {
  context: UiComponentContext;
  detail: ReceiptResponseDetail | undefined;
  issues: readonly ReceiptValidationIssue[];
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {detail?.code ? (
        <span className="text-meta text-muted">
          {t("error-code")}: <code className="font-mono text-code">{detail.code}</code>
        </span>
      ) : null}
      {detail?.message ? (
        <p className="m-0 break-words font-mono text-code text-ink" data-testid="event-response-message">
          {detail.message}
        </p>
      ) : null}
      {issues.length ? <EventValidationIssues context={context} issues={issues} /> : null}
      {detail?.message ? null : <p className="m-0 text-small text-secondary">{t("response-note")}</p>}
    </div>
  );
}

function ReceiptResponseContent({
  context,
  event,
  alert,
  response,
  issues,
}: Pick<ResponseCardProps, "context" | "event" | "response" | "issues"> & {
  alert: { readonly variant: "default" | "warning" | "problem"; readonly title: string };
}) {
  const Alert = context.component<UiAlertProps>("ui.alert");
  const Code = context.component<UiCodeFrameProps>("ui.code-frame");
  if (receiptResponseMeta(event)) {
    return (
      <>
        {issues.length ? (
          <Alert variant={alert.variant} title={alert.title}>
            <EventValidationIssues context={context} issues={issues} />
          </Alert>
        ) : null}
        <ResponseCard context={context} event={event} embedded />
      </>
    );
  }
  return (
    <>
      <Alert variant={alert.variant} title={alert.title}>
        <ResponseDetailBody context={context} detail={receiptResponseDetail(event)} issues={issues} />
      </Alert>
      <Code title="json · response" language="json" code={response} copy={response} wrap />
    </>
  );
}

function ReceiptResponseCard({ context, event, outcome, kind, resultDigest, response, issues }: ResponseCardProps) {
  const Card = context.component("ui.card");
  const List = context.component<UiDefinitionListProps>("ui.definition-list");
  const httpStatus = responseHttpStatus(kind);
  const alert = responseAlertProps(event, outcome, kind, issues);
  const rows = responseMetaRows(context, outcome, kind, resultDigest, httpStatus);
  const badgeVariant = outcome && outcome !== "committed" ? "attention" : "code";
  return (
    <Card
      title={t("response")}
      badges={[{ label: responseBadgeLabel(outcome, httpStatus), variant: badgeVariant }]}
      content={
        <div className="flex min-w-0 flex-col gap-3">
          <ReceiptResponseContent context={context} event={event} alert={alert} response={response} issues={issues} />
          {rows.length ? <List variant="rows" items={rows} /> : null}
        </div>
      }
    />
  );
}

function responseJson(
  payload: Record<string, unknown>,
  kind: string | undefined,
  outcome: string | undefined,
  issues: readonly ReceiptValidationIssue[],
  detail?: ReceiptResponseDetail,
): string {
  return JSON.stringify(
    {
      ...(outcome !== undefined && { outcome }),
      ...(kind !== undefined && {
        response: {
          kind,
          ...(detail?.code ? { code: detail.code } : {}),
          ...(detail?.message ? { message: detail.message } : {}),
          ...(issues.length ? { issues } : {}),
        },
      }),
      resultDigest: payload.resultDigest,
    },
    null,
    2,
  );
}

function receiptOperation(event: EventItem, fallback: string | undefined): string | undefined {
  const receipt = parseReceipt(event);
  if (receipt?.operation) return receipt.operation;
  return fallback;
}

function ReceiptSections({ context, event, item }: { context: UiComponentContext; event: EventItem; item: FeedItem }) {
  if (event.topic !== "operation.receipt") return null;
  const payload = record(event.payload);
  if (!payload) return null;
  const args = formatEventJson(JSON.stringify(payload.args ?? null, null, 2));
  const outcome = parseReceipt(event)?.outcome;
  const kind = stringField(record(payload.response) ?? {}, "kind") || undefined;
  const resultDigest = stringField(payload, "resultDigest") || undefined;
  const issues = receiptValidationIssues(event);
  const detail = receiptResponseDetail(event);
  const response = responseJson(payload, kind, outcome, issues, detail);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <RequestCard
        context={context}
        operation={receiptOperation(event, stringField(payload, "operation"))}
        args={args.formatted}
        argsCopy={args.raw}
      />
      <ContextCard context={context} event={event} item={item} payload={receiptContextFields(payload)} />
      <ReceiptResponseCard
        context={context}
        event={event}
        outcome={outcome}
        kind={kind}
        resultDigest={resultDigest}
        response={response}
        issues={issues}
      />
    </div>
  );
}

function toTraceTreeSpan({ parentSpanId, errorType, errorCode, plugin, ...span }: EventTraceSpan) {
  return {
    ...span,
    ...(parentSpanId !== undefined ? { parentSpanId } : {}),
    ...(errorType !== undefined ? { errorType } : {}),
    ...(errorCode !== undefined ? { errorCode } : {}),
    ...(plugin !== undefined ? { plugin } : {}),
  };
}

function useTrace(context: UiComponentContext, id: string) {
  const [trace, setTrace] = useState<Pick<TraceTreeProps, "spans" | "complete">>();
  useEffect(() => {
    const abort = new AbortController();
    const signal = AbortSignal.any([context.signal, abort.signal]);
    const empty = { spans: [], complete: false };
    if (!traceAvailable(context)) {
      setTrace(empty);
      return;
    }
    void eventsTraceOperation
      .call({ invoke: (name, input) => context.invoke(name, input, signal) }, { eventId: id })
      .then(
        (result) => {
          if (!signal.aborted) setTrace({ ...result, spans: result.spans.map(toTraceTreeSpan) });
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

function traceTotal(spans: readonly { readonly startOffsetMs: number; readonly durationMs: number }[]): number {
  return spans.reduce((max, span) => Math.max(max, span.startOffsetMs + span.durationMs), 0);
}

function spanStatus(spans: readonly { readonly status: string }[]): "error" | "ok" {
  return spans.some((span) => span.status === "error") ? "error" : "ok";
}

function emptyTraceReason(event: EventItem | undefined, traceAvailable: boolean): string {
  if (!traceAvailable) return t("trace-reason-unavailable");
  if (!event) return t("trace-reason-no-link");
  if (event.topic !== "operation.receipt") return t("trace-reason-not-receipt");
  const payload = record(event.payload);
  if (typeof payload?.spanId !== "string" || typeof payload.traceId !== "string") return t("trace-reason-no-link");
  return t("trace-reason-empty-buffer");
}

function EmptyTrace({ context, id, reason }: { context: UiComponentContext; id: string; reason: string }) {
  const Card = context.component("ui.card");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Card
      title={t("no-spans-title")}
      content={
        <div className="flex min-w-0 flex-col gap-3">
          <p className="m-0 text-body text-secondary">{reason}</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" href={hashHref("events", id)}>
              {t("open-event-details")}
            </Button>
            <Button variant="ghost" href={hashHref("events")}>
              {t("back-to-events")}
            </Button>
          </div>
        </div>
      }
    />
  );
}

function TraceHeader({
  context,
  title,
  description,
  badge,
  metadata,
  actions,
}: {
  context: UiComponentContext;
  title: string;
  description?: string | undefined;
  badge?: ReactNode;
  metadata: ReactNode;
  actions?: ReactNode;
}) {
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  return (
    <Header
      title={title}
      {...(description !== undefined ? { description } : {})}
      badgePosition="above"
      badge={badge}
      metadata={metadata}
      actions={actions}
    />
  );
}

function durationLabel(spans: readonly TraceTreeProps["spans"][number][]): string {
  return new Intl.NumberFormat(localization()?.language(), {
    style: "unit",
    unit: "millisecond",
    maximumFractionDigits: 2,
  }).format(traceTotal(spans));
}

function FilledTraceBadge({
  context,
  spans,
  item,
}: {
  context: UiComponentContext;
  spans: readonly TraceTreeProps["spans"][number][];
  item: FeedItem | undefined;
}) {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const error = spanStatus(spans) === "error";
  const result = item?.result ?? (error ? t("result-error") : t("result-success"));
  return (
    <>
      <Badge variant={error ? "attention" : "code"}>{result}</Badge>
      <Badge variant="neutral">{t("trace-span-count", { count: String(spans.length) })}</Badge>
      <Badge variant="neutral">{durationLabel(spans)}</Badge>
    </>
  );
}

type FilledTraceHeaderProps = {
  context: UiComponentContext;
  title: string;
  description: string;
  spans: readonly TraceTreeProps["spans"][number][];
  item: FeedItem | undefined;
  traceId: string | undefined;
  when: string | undefined;
  id: string;
  trace: Pick<TraceTreeProps, "spans" | "complete">;
};
function FilledTraceHeader(props: FilledTraceHeaderProps) {
  const { context, title, description, spans, item, traceId, when, id, trace } = props;
  const Button = context.component<UiButtonProps>("ui.button");
  const CopyKey = context.component<UiCopyKeyProps>("ui.copy-key");
  const metadata = (
    <>
      {when ? <span>{when}</span> : null}
      {traceId ? <CopyKey value={`trc:${traceId}`} label={t("trace")} /> : null}
    </>
  );
  const actions = (
    <>
      <Button variant="outline" href={hashHref("events", id)}>
        {t("open-event")}
      </Button>
      <Button variant="outline" copyValue={JSON.stringify(trace, null, 2)}>
        {t("copy-trace-json")}
      </Button>
    </>
  );
  return (
    <TraceHeader
      context={context}
      title={title}
      description={description}
      badge={<FilledTraceBadge context={context} spans={spans} item={item} />}
      metadata={metadata}
      actions={actions}
    />
  );
}

function EmptyTraceHeader({
  context,
  loaded,
  operationId,
  event,
  when,
}: {
  context: UiComponentContext;
  loaded: boolean;
  operationId: string | undefined;
  event: EventItem | undefined;
  when: string | undefined;
}) {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const CopyKey = context.component<UiCopyKeyProps>("ui.copy-key");
  const badge = loaded ? (
    <>
      <Badge variant="neutral">{t("no-trace-chip")}</Badge>
      {operationId ? <Badge variant="neutral">{operationId}</Badge> : null}
    </>
  ) : undefined;
  const metadata = (
    <>
      {when ? <span>{when}</span> : null}
      {event ? <CopyKey value={event.id} label={t("receipt-id")} /> : null}
    </>
  );
  return (
    <TraceHeader
      context={context}
      title={loaded ? t("trace-unavailable") : t("trace")}
      badge={badge}
      metadata={metadata}
    />
  );
}

function traceIdOf(
  event: EventItem | undefined,
  trace: Pick<TraceTreeProps, "spans" | "complete"> | undefined,
): string | undefined {
  const payload = event ? record(event.payload) : undefined;
  if (typeof payload?.traceId === "string") return payload.traceId;
  return trace?.spans.find((span) => typeof span.traceId === "string")?.traceId;
}

type EventTraceProps = {
  context: UiComponentContext;
  id: string;
  operation?: string;
  catalog?: EventCatalog | undefined;
};
type FilledTraceViewProps = {
  context: UiComponentContext;
  id: string;
  title: string;
  description: string;
  spans: readonly TraceTreeProps["spans"][number][];
  trace: Pick<TraceTreeProps, "spans" | "complete">;
  event: EventItem | undefined;
  item: FeedItem | undefined;
  traceId: string | undefined;
  when: string | undefined;
};
function FilledTraceView(props: FilledTraceViewProps) {
  const { context, id, title, description, spans, trace, event, item, traceId, when } = props;
  const Tree = context.component<TraceTreeProps>("ui.trace-tree");
  return (
    <>
      <FilledTraceHeader
        context={context}
        title={title}
        description={description}
        spans={spans}
        item={item}
        traceId={traceId}
        when={when}
        id={id}
        trace={trace}
      />
      <Tree
        spans={trace.spans}
        complete={trace.complete}
        labels={traceLabels()}
        {...(event ? { startedAt: event.occurredAt } : {})}
        eventHref={hashHref("events", id)}
      />
    </>
  );
}

type PendingTraceViewProps = {
  context: UiComponentContext;
  id: string;
  trace: Pick<TraceTreeProps, "spans" | "complete"> | undefined;
  operationId: string | undefined;
  event: EventItem | undefined;
  eventsLoaded: boolean;
  when: string | undefined;
  available: boolean;
};
function PendingTraceView(props: PendingTraceViewProps) {
  const { context, id, trace, operationId, event, eventsLoaded, when, available } = props;
  const PageLoading = context.component<UiPageLoadingProps>("ui.page-loading");
  const loaded = trace !== undefined && eventsLoaded;
  return (
    <>
      <EmptyTraceHeader context={context} loaded={loaded} operationId={operationId} event={event} when={when} />
      {loaded ? (
        <EmptyTrace context={context} id={id} reason={emptyTraceReason(event, available)} />
      ) : (
        <PageLoading label={t("loading")} variant="strip" />
      )}
    </>
  );
}

function traceSpans(trace: Pick<TraceTreeProps, "spans" | "complete"> | undefined) {
  return trace?.spans ?? [];
}
function traceAvailable(context: UiComponentContext): boolean {
  return context.operations.some(({ name }) => name === eventsTraceOperation.name);
}
function traceOperationId(event: EventItem | undefined): string | undefined {
  return event ? operationIdOf(event) : undefined;
}
function traceFeedItem(
  context: UiComponentContext,
  event: EventItem | undefined,
  names: ReadonlyMap<string, string>,
  catalog: EventCatalog | undefined,
): FeedItem | undefined {
  return event ? toFeedItem(context, event, names, catalog) : undefined;
}
function traceTabTitle(
  trace: Pick<TraceTreeProps, "spans" | "complete"> | undefined,
  filled: boolean,
  traceId: string | undefined,
): string {
  if (!trace) return t("trace");
  if (!filled) return t("trace-unavailable");
  return traceId ? t("trace-tab", { traceId: traceId.slice(0, 8) }) : t("trace");
}

function useTraceTabTitle(
  context: UiComponentContext,
  trace: Pick<TraceTreeProps, "spans" | "complete"> | undefined,
  filled: boolean,
  traceId: string | undefined,
): void {
  const tabTitle = traceTabTitle(trace, filled, traceId);
  const tabKey = tabKeyOf(context);
  useEffect(() => {
    if (tabKey) context.setPageTitle?.(tabKey, tabTitle);
  }, [context.setPageTitle, tabKey, tabTitle]);
}
function traceWhen(event: EventItem | undefined): string | undefined {
  return preciseTime(event?.occurredAt);
}
function traceDescription(item: FeedItem | undefined, event: EventItem | undefined): string {
  return item?.title ?? traceOperationId(event) ?? t("operation");
}
export function EventTrace({ context, id, operation = "events.list", catalog }: EventTraceProps) {
  const trace = useTrace(context, id);
  const items = useEvent(context, operation, id);
  const names = useMemo(() => entityNames(items ?? EMPTY), [items]);
  const event = items?.[0];
  const item = traceFeedItem(context, event, names, catalog);
  const traceId = traceIdOf(event, trace);
  const spans = traceSpans(trace);
  const filled = spans.length > 0;
  useTraceTabTitle(context, trace, filled, traceId);
  const when = traceWhen(event);
  if (filled && trace) {
    return (
      <FilledTraceView
        context={context}
        id={id}
        title={t("trace")}
        description={traceDescription(item, event)}
        spans={spans}
        trace={trace}
        event={event}
        item={item}
        traceId={traceId}
        when={when}
      />
    );
  }
  return (
    <PendingTraceView
      context={context}
      id={id}
      trace={trace}
      operationId={traceOperationId(event)}
      event={event}
      eventsLoaded={items !== undefined}
      when={when}
      available={traceAvailable(context)}
    />
  );
}

const BADGE_VARIANTS = new Set<string>(["attention", "code", "arch", "proc", "neutral"]);
function resultBadgeVariant(label: string): UiBadgeVariant {
  const tone = resultTone()[label];
  return tone && BADGE_VARIANTS.has(tone) ? (tone as UiBadgeVariant) : "code";
}

function EventHeaderBadges({
  context,
  item,
  operationId,
}: {
  context: UiComponentContext;
  item: FeedItem;
  operationId: string | undefined;
}) {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const duration = hasMeasuredDuration(item) ? item.duration : undefined;
  const showResult = Boolean(item.result && item.result !== item.badge.label);
  return (
    <>
      <Badge variant={item.badge.variant}>{item.badge.label}</Badge>
      {showResult ? <Badge variant={resultBadgeVariant(item.result)}>{item.result}</Badge> : null}
      {operationId ? <Badge variant="neutral">{operationId}</Badge> : null}
      {duration ? <Badge variant="neutral">{duration}</Badge> : null}
    </>
  );
}

function EventCardHeader({
  context,
  event,
  item,
  operationId,
  back,
}: {
  context: UiComponentContext;
  event: EventItem;
  item: FeedItem;
  operationId: string | undefined;
  back: ReactElement;
}) {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const CopyKey = context.component<UiCopyKeyProps>("ui.copy-key");
  const idLabel = event.topic === "operation.receipt" ? t("receipt-id") : t("event-id");
  const description = !item.domain && item.code && item.title !== item.code ? { description: item.title } : {};
  return (
    <PageHeader
      title={eventHeading(item)}
      {...description}
      badgePosition="above"
      {...(!item.domain && { badge: <EventHeaderBadges context={context} item={item} operationId={operationId} /> })}
      metadata={
        <>
          <span>{preciseTime(event.occurredAt) ?? item.time}</span>
          {item.domain ? <span>{item.author}</span> : <CopyKey value={event.id} label={idLabel} />}
        </>
      }
      actions={back}
    />
  );
}

function EventContextSections({
  context,
  event,
  item,
  names,
}: {
  context: UiComponentContext;
  event: EventItem;
  item: FeedItem;
  names: ReadonlyMap<string, string>;
}) {
  if (event.topic === "operation.receipt") return <ReceiptSections context={context} event={event} item={item} />;
  return (
    <>
      <DomainChangeCard context={context} event={event} item={item} names={names} />
      {event.audit ? <AuditContextCard context={context} event={event} item={item} /> : null}
    </>
  );
}

function EventCard({
  context,
  event,
  names,
  back,
  catalog,
  automations,
}: {
  context: UiComponentContext;
  event: EventItem;
  names: ReadonlyMap<string, string>;
  back: ReactElement;
  catalog: EventCatalog | undefined;
  automations?: AutomationTitles | undefined;
}) {
  const Disclosure = context.component<UiDisclosureProps>("ui.disclosure");
  const item = toFeedItem(context, event, names, catalog, automations);
  const operationId = operationIdOf(event);
  return (
    <section className="flex min-w-0 flex-col gap-4">
      <EventCardHeader context={context} event={event} item={item} operationId={operationId} back={back} />
      {!item.domain ? <KpiCards context={context} item={item} event={event} /> : null}
      <EventContextSections context={context} event={event} item={item} names={names} />
      <EventLinks context={context} event={event} item={item} names={names} />
      <Disclosure label={t("technical-json")}>
        <EventPayload context={context} event={event} />
      </Disclosure>
    </section>
  );
}

type EventDetailProps = {
  context: UiComponentContext;
  id: string;
  operation: string;
  catalog: EventCatalog | undefined;
  automations?: AutomationTitles | undefined;
};
export function EventDetail({ context, id, operation, catalog, automations }: EventDetailProps) {
  const items = useEvent(context, operation, id);
  const names = useMemo(() => entityNames(items ?? EMPTY), [items]);
  const event = items?.[0];
  const item = event ? toFeedItem(context, event, names, catalog, automations) : undefined;
  const title = item ? eventHeading(item) : t("details");
  const tabKey = tabKeyOf(context);
  useEffect(() => {
    if (tabKey) context.setPageTitle?.(tabKey, title);
  }, [context.setPageTitle, tabKey, title]);
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Alert = context.component<UiAlertProps>("ui.alert");
  const Button = context.component<UiButtonProps>("ui.button");
  const PageLoading = context.component<UiPageLoadingProps>("ui.page-loading");
  const back = (
    <Button href={hashHref("events")} variant="outline">
      {t("all-events-short")}
    </Button>
  );
  if (!items) return <PageLoading label={t("loading")} variant="strip" />;
  if (!event)
    return (
      <>
        <PageHeader title={t("details")} actions={back} />
        <Alert>{t("event-unavailable")}</Alert>
      </>
    );
  return (
    <EventCard context={context} event={event} names={names} back={back} catalog={catalog} automations={automations} />
  );
}
