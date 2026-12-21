import { localization } from "@madarch/contract-i18n";
import type { ReactElement } from "react";
import { hashHref, type UiBadgeProps, type UiBadgeVariant, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { parseEdge } from "./names.ts";

export interface EventItem {
  readonly seq: number;
  readonly id: string;
  readonly topic: string;
  readonly entityType?: string;
  readonly entityId?: string;
  readonly actor?: string;
  readonly summary?: string;
  readonly payload?: unknown;
  readonly occurredAt: string;
}
const TOPICS: Readonly<Record<string, readonly [() => string, UiBadgeVariant]>> = {
  "entity.created": [() => t("topic-created"), "code"],
  "entity.updated": [() => t("topic-updated"), "arch"],
  "entity.deleted": [() => t("topic-deleted"), "attention"],
  "relation.created": [() => t("topic-relation-created"), "code"],
  "relation.deleted": [() => t("topic-relation-deleted"), "attention"],
  "graph.supported": [() => t("topic-supported"), "proc"],
  "graph.revoked": [() => t("topic-revoked"), "attention"],
};
const formatTime = (iso: string) => {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const lang = localization()?.language() || undefined;
  return new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short" }).format(new Date(ms));
};
function edgeTitle(item: EventItem, names?: ReadonlyMap<string, string>): string | undefined {
  const edge = parseEdge(item.summary) ?? parseEdge(item.entityId);
  if (!edge) return undefined;
  const from = names?.get(edge.fromId) ?? edge.fromId;
  const to = names?.get(edge.toId) ?? edge.toId;
  return `${edge.rel.replaceAll("_", " ")}: ${from} → ${to}`;
}
const rawLabel = (item: EventItem) => item.summary ?? item.entityId ?? item.topic;
const entityTitle = (item: EventItem, names?: ReadonlyMap<string, string>) => {
  const rel = edgeTitle(item, names);
  if (rel) return rel;
  const id = item.entityId;
  const byId = id && (!item.summary || item.summary === id) ? names?.get(id) : undefined;
  return byId ?? rawLabel(item);
};
function entityHref(ctx: UiComponentContext, item: EventItem) {
  const op = item.entityType ? `${item.entityType}.list` : "";
  return item.entityId && op && ctx.operations.some((o) => o.name === op)
    ? hashHref("collection", op, item.entityId)
    : undefined;
}
function EventMeta({ ctx, item }: { readonly ctx: UiComponentContext; readonly item: EventItem }): ReactElement {
  const Badge = ctx.component<UiBadgeProps>("ui.badge");
  const entry = TOPICS[item.topic];
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 break-words [overflow-wrap:anywhere] text-meta text-muted">
      <Badge variant={entry ? entry[1] : "neutral"} status>
        {entry ? entry[0]() : item.topic}
      </Badge>
      {item.entityType ? <Badge variant="outline">{item.entityType}</Badge> : null}
      {item.actor ? <span className="min-w-0 [overflow-wrap:anywhere]">{item.actor}</span> : null}
      <time dateTime={item.occurredAt}>{formatTime(item.occurredAt)}</time>
    </div>
  );
}
export function EventRow({
  context,
  item,
  names,
}: {
  readonly context: UiComponentContext;
  readonly item: EventItem;
  readonly names?: ReadonlyMap<string, string>;
}): ReactElement {
  const Card = context.component("ui.card");
  const Disclosure = context.component<{ readonly label: string; readonly children?: ReactElement }>("ui.disclosure");
  const href = entityHref(context, item);
  const body = (
    <div className="flex min-w-0 flex-col gap-2">
      <EventMeta ctx={context} item={item} />
      {item.payload ? (
        <Disclosure label={t("details")}>
          <pre className="m-0 max-w-full overflow-x-auto text-code">{JSON.stringify(item.payload, null, 2)}</pre>
        </Disclosure>
      ) : null}
    </div>
  );
  return <Card title={entityTitle(item, names)} {...(href ? { href } : {})} content={body} />;
}
