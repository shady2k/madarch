import { messages } from "@madarch/contract-i18n";
import { hashHref, type UiBadgeVariant, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { edgeOf, isRelation } from "./names.ts";

type Seq = number | string;
export type EventItem = { seq: Seq; id: string; topic: string; occurredAt: string; payload?: unknown } & Partial<
  Record<"entityType" | "entityId" | "actor" | "summary", string>
>;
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
};
const localeTitle = (owner: string, locales: Readonly<Record<string, Readonly<Record<string, string>>>>) =>
  locales.en?.title ? messages(`entity.${owner}`, locales)("title") : undefined;
function entityTypeLabel(ctx: UiComponentContext, entityType: string): string {
  const op = ctx.operations.find((o) => o.name === `${entityType}.list`);
  const col = op?.collection;
  if (!op || !col) return entityType;
  return (col.locales ? localeTitle(op.owner, col.locales) : undefined) ?? col.label;
}
const rawLabel = (i: EventItem) => i.summary ?? i.entityId ?? i.topic;
function edgeTitle(i: EventItem, names?: Names) {
  const e = edgeOf(i);
  return e
    ? `${e.rel.replaceAll("_", " ")}: ${names?.get(e.fromId) ?? e.fromId} → ${names?.get(e.toId) ?? e.toId}`
    : "";
}
function entityTitle(i: EventItem, names?: Names) {
  const id = i.entityId;
  const resolved = !isRelation(i.topic) && id && (!i.summary || i.summary === id) ? names?.get(id) : undefined;
  return edgeTitle(i, names) || resolved || rawLabel(i);
}
function entityHref(ctx: UiComponentContext, item: EventItem) {
  const op = item.entityType ? `${item.entityType}.list` : "";
  return item.entityId && op && ctx.operations.some((o) => o.name === op)
    ? hashHref("collection", op, item.entityId)
    : undefined;
}
export function toFeedItem(ctx: UiComponentContext, item: EventItem, names?: Names) {
  const href = entityHref(ctx, item);
  const title = entityTitle(item, names);
  const [raw, entry] = [rawLabel(item), TOPICS[item.topic]];
  return {
    id: `${item.id}-${String(item.seq)}`,
    title,
    occurredAt: item.occurredAt,
    badge: { label: entry ? entry[0]() : item.topic, variant: entry ? entry[1] : "neutral", status: true },
    meta: `${t("event-id")}: ${item.id} (#${String(item.seq)})`,
    ...(href ? { href } : {}),
    ...(item.entityType ? { tag: entityTypeLabel(ctx, item.entityType) } : {}),
    ...(item.actor ? { actor: item.actor } : {}),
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
    ],
  },
];
