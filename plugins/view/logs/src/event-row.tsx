import { localization } from "@madarch/contract-i18n";
import type { ReactElement } from "react";
import { hashHref, type UiBadgeProps, type UiBadgeVariant, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { edgeOf, isRelation } from "./names.ts";

export type EventItem = { seq: number; id: string; topic: string; occurredAt: string; payload?: unknown } & Partial<
  Record<"entityType" | "entityId" | "actor" | "summary", string>
>;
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
  const lang = localization()?.language() || undefined;
  return Number.isFinite(ms)
    ? new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short" }).format(new Date(ms))
    : iso;
};
const rawLabel = (i: EventItem) => i.summary ?? i.entityId ?? i.topic;
function edgeTitle(i: EventItem, names?: ReadonlyMap<string, string>) {
  const e = edgeOf(i);
  return e
    ? `${e.rel.replaceAll("_", " ")}: ${names?.get(e.fromId) ?? e.fromId} → ${names?.get(e.toId) ?? e.toId}`
    : "";
}
function entityTitle(i: EventItem, names?: ReadonlyMap<string, string>) {
  const rel = edgeTitle(i, names);
  if (rel) return rel;
  const id = i.entityId;
  return (!isRelation(i.topic) && id && (!i.summary || i.summary === id) ? names?.get(id) : undefined) ?? rawLabel(i);
}
function entityHref(ctx: UiComponentContext, item: EventItem) {
  const op = item.entityType ? `${item.entityType}.list` : "";
  return item.entityId && op && ctx.operations.some((o) => o.name === op)
    ? hashHref("collection", op, item.entityId)
    : undefined;
}
function EventMeta({ ctx, item, raw }: { ctx: UiComponentContext; item: EventItem; raw?: string }): ReactElement {
  const [Badge, entry] = [ctx.component<UiBadgeProps>("ui.badge"), TOPICS[item.topic]];
  const badge = (
    <Badge variant={entry ? entry[1] : "neutral"} status>
      {entry ? entry[0]() : item.topic}
    </Badge>
  );
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 break-words [overflow-wrap:anywhere] text-meta text-muted">
      {badge}
      {item.entityType ? <Badge variant="outline">{item.entityType}</Badge> : null}
      {item.actor ? <span className="min-w-0 [overflow-wrap:anywhere]">{item.actor}</span> : null}
      <time dateTime={item.occurredAt}>{formatTime(item.occurredAt)}</time>
      {raw ? <span className="min-w-0 font-mono [overflow-wrap:anywhere]">{raw}</span> : null}
    </div>
  );
}
type RowProps = { context: UiComponentContext; item: EventItem; names?: ReadonlyMap<string, string> };
export function EventRow({ context, item, names }: RowProps): ReactElement {
  const Card = context.component("ui.card");
  const Disclosure = context.component<{ readonly label: string; readonly children?: ReactElement }>("ui.disclosure");
  const [href, title, raw] = [entityHref(context, item), entityTitle(item, names), rawLabel(item)];
  const body = (
    <div className="flex min-w-0 flex-col gap-2">
      <EventMeta ctx={context} item={item} {...(raw !== title ? { raw } : {})} />
      {item.payload ? (
        <Disclosure label={t("details")}>
          <pre className="m-0 max-w-full overflow-x-auto text-code">{JSON.stringify(item.payload, null, 2)}</pre>
        </Disclosure>
      ) : null}
    </div>
  );
  return <Card title={title} {...(href ? { href } : {})} content={body} />;
}
