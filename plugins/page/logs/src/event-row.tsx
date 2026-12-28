import type { Audit } from "@madarch/contract-audit";
import {
  catalogTitle,
  localization,
  lookupLabel,
  metadataTitle,
  missingLabel,
  recordTitle,
} from "@madarch/contract-i18n";
import {
  hashHref,
  objectHrefForOperation,
  ownerPresentation,
  record,
  relationSources,
  resolveRelationLabel,
  type UiBadgeVariant,
  type UiComponentContext,
  type UiPresentation,
} from "@madarch/contract-ui";
import { parseReceipt } from "./receipt.ts";
import { actorKindLabel, outcomeLabel, viaLabel, t } from "./messages.ts";
import { edgeOf, isRelation } from "./names.ts";

type Seq = number | string;
export type EventItem = {
  seq: Seq;
  id: string;
  topic: string;
  occurredAt: string;
  payload?: unknown;
  progress?: unknown;
  audit?: Pick<Audit, "actor" | "via" | "causedBy" | "runId">;
} & Partial<Record<"entityType" | "entityId" | "actor" | "summary", string>>;
export function isEventItem(row: Record<string, unknown> | undefined): row is Record<string, unknown> & EventItem {
  return (
    row !== undefined &&
    (typeof row.seq === "string" ? /^\d+$/.test(row.seq) : Number.isInteger(row.seq)) &&
    ["id", "topic", "occurredAt"].every((key) => typeof row[key] === "string") &&
    ["entityType", "entityId", "actor", "summary"].every(
      (key) => row[key] === undefined || typeof row[key] === "string",
    )
  );
}
type Names = ReadonlyMap<string, string>;
export type EventCatalog = Readonly<Record<string, string>>;
const nonEmpty = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);
export function parseEventCatalog(raw: unknown): EventCatalog {
  const items = record(raw)?.items;
  if (!Array.isArray(items)) return {};
  const entries = (items as unknown[]).flatMap((entry) => {
    const row = record(entry);
    const topic = typeof row?.topic === "string" ? row.topic.trim() : "";
    return topic ? ([[topic, catalogTitle(topic, row, "page.logs")]] as const) : [];
  });
  return Object.fromEntries(entries);
}
const badgeVariant = (topic: string): UiBadgeVariant => {
  if (topic.endsWith(".deleted") || topic.endsWith(".revoked")) return "attention";
  if (topic.endsWith(".created")) return "code";
  if (topic.endsWith(".updated")) return "arch";
  if (topic.endsWith(".supported")) return "proc";
  return "neutral";
};
const ERROR_OUTCOMES = new Set(["failed", "denied", "rolled_back", "error"]);
const SYSTEM_ACTORS: Readonly<Record<string, () => string>> = {
  local: () => t("actor-local"),
};
function operationTitle(ctx: UiComponentContext, opName: string): string {
  const op = ctx.operations.find((o) => o.name === opName);
  return metadataTitle(op?.owner ?? "page.logs", opName, op?.locales);
}
function entityTypeLabel(ctx: UiComponentContext, entityType: string): string {
  if (entityType === "automation.run") return t("entity-automation-run");
  const op = ctx.operations.find((o) => o.name === `${entityType}.list`);
  return metadataTitle(op?.owner ?? "page.logs", entityType, op?.collection?.locales ?? op?.locales);
}
function actorLabel(actor?: string): string | undefined {
  return actor
    ? Object.hasOwn(SYSTEM_ACTORS, actor)
      ? SYSTEM_ACTORS[actor]?.()
      : recordTitle("page.logs", actor)
    : undefined;
}
function topicTitle(topic: string, catalog?: EventCatalog): string {
  if (!catalog) return t("loading");
  return (Object.hasOwn(catalog, topic) ? catalog[topic] : undefined) ?? missingLabel("page.logs", topic, "title");
}

function lookupPresentation(source: UiPresentation, key: string): string | undefined {
  return lookupLabel(source.namespace, source.locales, key);
}

function relationLabel(ctx: UiComponentContext, rel: string | undefined): string | undefined {
  if (!rel) return undefined;
  const sources = relationSources(ctx.operations);
  const unique = resolveRelationLabel(rel, lookupPresentation, {
    direction: "forward",
    sources,
    missing: () => "",
  });
  if (unique) return unique;
  const key = `rel-${encodeURIComponent(rel)}:forward`;
  const labels = new Set<string>();
  for (const op of ctx.operations) {
    const source = ownerPresentation(op);
    const label = source ? lookupPresentation(source, key) : undefined;
    if (label) labels.add(label);
  }
  return labels.size === 1 ? [...labels][0] : undefined;
}

function edgeEndpointsTitle(edge: { fromId: string; toId: string }, names?: Names): string | undefined {
  const fromName = names?.get(edge.fromId);
  const toName = names?.get(edge.toId);
  if (!fromName && !toName) return undefined;
  return t("relation-summary", {
    from: recordTitle("page.logs", fromName, edge.fromId),
    to: recordTitle("page.logs", toName, edge.toId),
  });
}

function edgeTitle(ctx: UiComponentContext, i: EventItem, names?: Names, catalog?: EventCatalog) {
  if (!isRelation(i.topic)) return undefined;
  const edge = edgeOf(i);
  const known = edge ? edgeEndpointsTitle(edge, names) : undefined;
  if (known) return known;
  const rel = edge?.rel ?? nonEmpty(record(i.payload)?.relationType);
  return relationLabel(ctx, rel) ?? topicTitle(i.topic, catalog);
}
function eventRecordTitle(id: string, raw: string | undefined, names?: Names) {
  const summary = nonEmpty(raw);
  return recordTitle("page.logs", summary && summary !== id ? summary : names?.get(id), id);
}
function entityTitle(ctx: UiComponentContext, i: EventItem, names?: Names, catalog?: EventCatalog) {
  if (i.topic === "operation.receipt") {
    const operation = parseReceipt(i)?.operation;
    return operation ? operationTitle(ctx, operation) : topicTitle(i.topic, catalog);
  }
  const relation = edgeTitle(ctx, i, names, catalog);
  if (relation) return relation;
  if (i.entityId) return eventRecordTitle(i.entityId, i.summary, names);
  return topicTitle(i.topic, catalog);
}
function runEventHref(item: EventItem): string | undefined {
  if (item.entityType !== "automation.run" || !item.entityId) return undefined;
  const ruleId = record(item.payload)?.ruleId;
  return typeof ruleId === "string" && ruleId ? hashHref("automations", ruleId, "runs", item.entityId) : undefined;
}
function entityHref(ctx: UiComponentContext, item: EventItem) {
  const op = item.entityType ? `${item.entityType}.list` : "";
  return (
    runEventHref(item) ?? (item.entityId && op ? objectHrefForOperation(ctx.operations, op, item.entityId) : undefined)
  );
}
function badgeFor(
  item: EventItem,
  catalog?: EventCatalog,
): { label: string; variant: UiBadgeVariant; status: boolean } {
  const receipt = parseReceipt(item);
  const variant: UiBadgeVariant =
    receipt?.outcome && ERROR_OUTCOMES.has(receipt.outcome) ? "attention" : badgeVariant(item.topic);
  return { label: topicTitle(item.topic, catalog), variant, status: true };
}
const SUCCESS_OUTCOMES = new Set(["committed", "success", "succeeded", "completed"]);
export function resultTone(): Record<string, string> {
  return Object.fromEntries<string>([
    ...[...ERROR_OUTCOMES].map((key) => [outcomeLabel(key), "attention"] as const),
    ...[...SUCCESS_OUTCOMES].map((key) => [outcomeLabel(key), "code"] as const),
  ]);
}
function eventActor(item: EventItem) {
  const actor = item.audit?.actor;
  if (!actor) return actorLabel(item.actor);
  if (actor.id === "local") return t("actor-local-owner");
  const kind = actorKindLabel(actor.kind);
  return actor.name && actor.name !== actor.kind && actor.name !== actor.id
    ? recordTitle("page.logs", actor.name, actor.id)
    : kind;
}
function formatTime(iso: string) {
  const ms = Date.parse(iso);
  return Number.isFinite(ms)
    ? new Intl.DateTimeFormat(localization()?.language() || undefined, { timeStyle: "short" }).format(ms)
    : iso;
}
function explicitOutcome(item: EventItem) {
  return parseReceipt(item)?.outcome ?? nonEmpty(record(item.payload)?.outcome);
}
function eventResult(item: EventItem) {
  const raw = explicitOutcome(item);
  if (raw) return outcomeLabel(raw);
  if (item.topic === "fill.chunk.completed" || /\.(queued|started)$/.test(item.topic)) return t("result-pending");
  return t("result-success");
}
function fillProgress(item: EventItem) {
  const chunk = item.topic === "fill.chunk.completed";
  const payload = record(item.payload);
  const progress = record(item.progress) ?? (chunk ? payload : undefined);
  return {
    chunk,
    runId: nonEmpty(progress?.runId) ?? item.audit?.runId ?? nonEmpty(payload?.runId),
    counters: progressLabel(progress),
  };
}
function progressLabel(progress?: Record<string, unknown>) {
  const [processed, total] = [progress?.processed, progress?.total];
  if (typeof processed !== "number" || typeof total !== "number") return undefined;
  return t("fill-progress").replace("{processed}", String(processed)).replace("{total}", String(total));
}
function eventOrigin(item: EventItem) {
  return {
    causeId: item.audit?.causedBy?.eventId,
    author: eventActor(item) ?? "",
    via: item.audit?.via ? viaLabel(item.audit.via) : "",
  };
}
export function toFeedItem(ctx: UiComponentContext, item: EventItem, names?: Names, catalog?: EventCatalog) {
  const { chunk, runId, counters } = fillProgress(item);
  const title = chunk ? t("fill-progress-title") : entityTitle(ctx, item, names, catalog);
  return {
    id: `${item.id}-${String(item.seq)}`,
    eventId: item.id,
    runId,
    ...eventOrigin(item),
    progress: counters,
    title,
    occurredAt: item.occurredAt,
    time: formatTime(item.occurredAt),
    result: eventResult(item),
    badge: badgeFor(item, catalog),
    href: entityHref(ctx, item),
    runHref: runEventHref(item),
    tag: item.entityType ? entityTypeLabel(ctx, item.entityType) : undefined,
  };
}
export type FeedItem = ReturnType<typeof toFeedItem>;
const opt = (value: string, label: string) => ({ value, label });
export const topicFacets = (catalog?: EventCatalog) => {
  const options = catalog ? Object.entries(catalog).map(([value, label]) => opt(value, label)) : [];
  if (!options.length) return [];
  return [
    {
      id: "topic",
      label: t("filter-topic"),
      options,
    },
  ];
};
