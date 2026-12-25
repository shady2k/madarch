import type { Audit } from "@madarch/contract-audit";
import { localization, messages } from "@madarch/contract-i18n";
import { hashHref, objectHrefForOperation, record, type UiBadgeVariant, type UiComponentContext } from "@madarch/contract-ui";
import { parseReceipt } from "./receipt.ts";
import { t } from "./messages.ts";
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
const localeTitleOf = (locales: Record<string, unknown> | undefined, lang: string) =>
  nonEmpty(record(locales?.[lang])?.title);
const localizedEventTitle = (topic: string, rawLocales: unknown): string => {
  const locales = record(rawLocales);
  const lang = localization()?.language().split("-")[0] ?? "en";
  return localeTitleOf(locales, lang) ?? localeTitleOf(locales, "en") ?? topic;
};
export function parseEventCatalog(raw: unknown): EventCatalog {
  const items = record(raw)?.items;
  if (!Array.isArray(items)) return {};
  const entries = (items as unknown[]).flatMap((entry) => {
    const row = record(entry);
    const topic = typeof row?.topic === "string" ? row.topic.trim() : "";
    return topic ? ([[topic, localizedEventTitle(topic, row?.locales)]] as const) : [];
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
const OUTCOMES: Readonly<Record<string, () => string>> = {
  failed: () => t("outcome-failed"),
  denied: () => t("outcome-denied"),
  rolled_back: () => t("outcome-rolled_back"),
  unknown: () => t("outcome-unknown"),
  success: () => t("result-success"),
  error: () => t("result-error"),
  running: () => t("result-pending"),
};
const ERROR_OUTCOMES = new Set(["failed", "denied", "rolled_back", "error"]);
const SYSTEM_ACTORS: Readonly<Record<string, () => string>> = {
  local: () => t("actor-local"),
};
const SYSTEM_ENTITY_TYPES: Readonly<Record<string, () => string>> = {
  "automation.run": () => t("entity-automation-run"),
};
const localeTitle = (owner: string, locales: Readonly<Record<string, Readonly<Record<string, string>>>>) =>
  locales.en?.title ? messages(`entity.${owner}`, locales)("title") : undefined;
function opLocaleTitle(op: {
  owner: string;
  name: string;
  locales?: Readonly<Record<string, Readonly<{ title: string }>>>;
}): string | undefined {
  return op.locales?.en?.title ? messages(`operation.${op.owner}.${op.name}`, op.locales)("title") : undefined;
}
function operationTitle(ctx: UiComponentContext, opName: string): string {
  const op = ctx.operations.find((o) => o.name === opName);
  return (op ? opLocaleTitle(op) : undefined) ?? opName;
}
function collectionLabel(
  owner: string,
  col: NonNullable<UiComponentContext["operations"][number]["collection"]>,
): string {
  return (col.locales ? localeTitle(owner, col.locales) : undefined) ?? col.label;
}
function entityTypeLabel(ctx: UiComponentContext, entityType: string): string {
  if (Object.hasOwn(SYSTEM_ENTITY_TYPES, entityType)) {
    const label = SYSTEM_ENTITY_TYPES[entityType]?.();
    if (label) return label;
  }
  const op = ctx.operations.find((o) => o.name === `${entityType}.list`);
  if (op?.collection) return collectionLabel(op.owner, op.collection);
  return (op ? opLocaleTitle(op) : undefined) ?? entityType;
}
function actorLabel(actor?: string): string | undefined {
  return actor ? (SYSTEM_ACTORS[actor]?.() ?? actor) : undefined;
}
const rawLabel = (i: EventItem) => i.summary ?? i.entityId ?? i.topic;
function edgeTitle(i: EventItem, names?: Names) {
  const e = edgeOf(i);
  return e
    ? `${e.rel.replaceAll("_", " ")}: ${names?.get(e.fromId) ?? e.fromId} → ${names?.get(e.toId) ?? e.toId}`
    : "";
}
const outcomeLabel = (outcome: string) => OUTCOMES[outcome]?.();
function receiptTitle(ctx: UiComponentContext, item: EventItem, catalog?: EventCatalog): string | undefined {
  const receipt = parseReceipt(item);
  if (!receipt) return undefined;
  const opLabel = receipt.operation ? operationTitle(ctx, receipt.operation) : (catalog?.[item.topic] ?? item.topic);
  return opLabel;
}
function resolvedEntityTitle(i: EventItem, names?: Names): string | undefined {
  const id = i.entityId;
  return !isRelation(i.topic) && id && (!i.summary || i.summary === id) ? names?.get(id) : undefined;
}
function entityTitle(ctx: UiComponentContext, i: EventItem, names?: Names, catalog?: EventCatalog) {
  return receiptTitle(ctx, i, catalog) ?? (edgeTitle(i, names) || resolvedEntityTitle(i, names) || rawLabel(i));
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
  return { label: catalog?.[item.topic] ?? item.topic, variant, status: true };
}
const SUCCESS_OUTCOMES = new Set(["committed", "success", "succeeded", "completed"]);
export function resultTone() {
  return Object.fromEntries(
    Object.entries(OUTCOMES).map(([key, label]) => [
      label(),
      ERROR_OUTCOMES.has(key) ? "attention" : SUCCESS_OUTCOMES.has(key) ? "code" : "neutral",
    ]),
  );
}
function eventActor(item: EventItem) {
  const audit = item.audit;
  if (typeof audit?.actor.name !== "string") return actorLabel(item.actor);
  return audit.actor.id === "local" ? t("actor-local-owner") : audit.actor.name;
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
  if (raw && SUCCESS_OUTCOMES.has(raw)) return t("result-success");
  if (raw) return outcomeLabel(raw) ?? t("outcome-unknown");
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
    via: item.audit?.via ?? "",
  };
}
export function toFeedItem(ctx: UiComponentContext, item: EventItem, names?: Names, catalog?: EventCatalog) {
  const { chunk, runId, counters } = fillProgress(item);
  const title = chunk ? t("fill-progress-title") : entityTitle(ctx, item, names, catalog);
  const raw = item.topic === "operation.receipt" ? title : rawLabel(item);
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
    tag: item.entityType ? entityTypeLabel(ctx, item.entityType) : undefined,
    raw: chunk || raw === title ? undefined : raw,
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
