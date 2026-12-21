import type { ReactElement } from "react";
import { hashHref, type UiBadgeProps, type UiBadgeVariant, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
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
  return Number.isFinite(ms)
    ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(ms))
    : iso;
};
function entityHref(ctx: UiComponentContext, item: EventItem): string | undefined {
  if (!item.entityType || !item.entityId) return undefined;
  const op = `${item.entityType}.list`;
  return ctx.operations.some((o) => o.name === op) ? hashHref("collection", op, item.entityId) : undefined;
}
function EventMeta({ ctx, item }: { readonly ctx: UiComponentContext; readonly item: EventItem }): ReactElement {
  const Badge = ctx.component<UiBadgeProps>("ui.badge");
  const entry = TOPICS[item.topic];
  return (
    <div className="flex flex-wrap items-center gap-2 text-meta text-muted">
      <Badge variant={entry ? entry[1] : "neutral"} status>
        {entry ? entry[0]() : item.topic}
      </Badge>
      {item.entityType ? <Badge variant="outline">{item.entityType}</Badge> : null}
      {item.actor ? <span>{item.actor}</span> : null}
      <time dateTime={item.occurredAt}>{formatTime(item.occurredAt)}</time>
    </div>
  );
}
export function EventRow({
  context,
  item,
}: {
  readonly context: UiComponentContext;
  readonly item: EventItem;
}): ReactElement {
  const [Card, Disclosure] = [
    context.component("ui.card"),
    context.component<{ readonly label: string; readonly children?: ReactElement }>("ui.disclosure"),
  ];
  const href = entityHref(context, item);
  const body = (
    <div className="flex flex-col gap-2">
      <EventMeta ctx={context} item={item} />
      {item.payload ? (
        <Disclosure label={t("details")}>
          <pre className="m-0 overflow-x-auto text-code">{JSON.stringify(item.payload, null, 2)}</pre>
        </Disclosure>
      ) : null}
    </div>
  );
  return <Card title={item.summary ?? item.entityId ?? item.topic} {...(href ? { href } : {})} content={body} />;
}
