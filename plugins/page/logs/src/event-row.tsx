import type { Audit } from "@madarch/contract-audit";
import { messages } from "@madarch/contract-i18n";
import {
  hashHref,
  objectHrefForOperation,
  record,
  type UiBadgeVariant,
  type UiComponentContext,
} from "@madarch/contract-ui";
import { parseReceipt } from "./categories.ts";
import { t } from "./messages.ts";
import { edgeOf, isRelation } from "./names.ts";

type Seq = number | string;
export type EventItem = {
  seq: Seq;
  id: string;
  topic: string;
  occurredAt: string;
  payload?: unknown;
  audit?: Pick<Audit, "actor" | "via" | "causedBy">;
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
const TOPICS: Readonly<Record<string, readonly [() => string, UiBadgeVariant]>> = {
  "entity.created": [() => t("topic-created"), "code"],
  "entity.updated": [() => t("topic-updated"), "arch"],
  "entity.deleted": [() => t("topic-deleted"), "attention"],
  "relation.created": [() => t("topic-relation-created"), "code"],
  "relation.deleted": [() => t("topic-relation-deleted"), "attention"],
  "graph.supported": [() => t("topic-supported"), "proc"],
  "graph.revoked": [() => t("topic-revoked"), "attention"],
  "automation.queued": [() => t("topic-automation-queued"), "neutral"],
  "operation.receipt": [() => t("topic-operation-receipt"), "neutral"],
};
const OUTCOMES: Readonly<Record<string, () => string>> = {
  committed: () => t("outcome-committed"),
  failed: () => t("outcome-failed"),
  denied: () => t("outcome-denied"),
  rolled_back: () => t("outcome-rolled_back"),
  unknown: () => t("outcome-unknown"),
};
const ERROR_OUTCOMES = new Set(["failed", "denied", "rolled_back"]);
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
function receiptTitle(ctx: UiComponentContext, item: EventItem): string | undefined {
  const receipt = parseReceipt(item);
  if (!receipt) return undefined;
  const opLabel = receipt.operation ? operationTitle(ctx, receipt.operation) : t("topic-operation-receipt");
  const outLabel = receipt.outcome ? (OUTCOMES[receipt.outcome]?.() ?? receipt.outcome) : undefined;
  return outLabel ? `${opLabel} (${outLabel})` : opLabel;
}
function resolvedEntityTitle(i: EventItem, names?: Names): string | undefined {
  const id = i.entityId;
  return !isRelation(i.topic) && id && (!i.summary || i.summary === id) ? names?.get(id) : undefined;
}
function entityTitle(ctx: UiComponentContext, i: EventItem, names?: Names) {
  return receiptTitle(ctx, i) ?? (edgeTitle(i, names) || resolvedEntityTitle(i, names) || rawLabel(i));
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
function badgeFor(item: EventItem): { label: string; variant: UiBadgeVariant; status: boolean } {
  const entry = TOPICS[item.topic];
  const receipt = parseReceipt(item);
  const variant: UiBadgeVariant =
    receipt?.outcome && ERROR_OUTCOMES.has(receipt.outcome) ? "attention" : entry ? entry[1] : "neutral";
  return { label: entry ? entry[0]() : item.topic, variant, status: true };
}
function eventActor(item: EventItem) {
  const audit = item.audit;
  if (typeof audit?.actor.name !== "string" || typeof audit.via !== "string") return actorLabel(item.actor);
  return `${audit.actor.id === "local" ? t("actor-local-owner") : audit.actor.name} · ${audit.via}`;
}
function eventMeta(item: EventItem) {
  const cause = item.audit?.causedBy?.eventId;
  const id = `${t("event-id")}: ${item.id} (#${String(item.seq)})`;
  return typeof cause === "string" ? `${id} · ${t("cause-event")}: ${cause}` : id;
}
export function toFeedItem(ctx: UiComponentContext, item: EventItem, names?: Names) {
  const href = entityHref(ctx, item);
  const title = entityTitle(ctx, item, names);
  const raw = item.topic === "operation.receipt" ? title : rawLabel(item);
  const actor = eventActor(item);
  const meta = eventMeta(item);
  return {
    id: `${item.id}-${String(item.seq)}`,
    title,
    occurredAt: item.occurredAt,
    badge: badgeFor(item),
    meta,
    ...(href ? { href } : {}),
    ...(item.entityType ? { tag: entityTypeLabel(ctx, item.entityType) } : {}),
    ...(actor ? { actor } : {}),
    ...(raw !== title ? { raw } : {}),
    ...(item.payload !== undefined ? { payload: item.payload } : {}),
  };
}
const opt = (value: string, label: string) => ({ value, label });
export const topicFacets = () => [
  {
    id: "topic",
    label: t("filter-topic"),
    options: [
      opt("entity.created", t("topic-created")),
      opt("entity.updated", t("topic-updated")),
      opt("entity.deleted", t("topic-deleted")),
      opt("relation.created", t("topic-relation-created")),
      opt("relation.deleted", t("topic-relation-deleted")),
      opt("operation.receipt", t("topic-operation-receipt")),
    ],
  },
];
