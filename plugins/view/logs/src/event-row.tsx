import { localization, messages } from "@madarch/contract-i18n";
import type { ReactElement } from "react";
import { hashHref, record, type UiBadgeProps, type UiBadgeVariant, type UiButtonProps } from "@madarch/contract-ui";
import type { UiComponentContext, UiSheetProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { edgeOf, isRelation } from "./names.ts";

export type EventItem = { seq: number; id: string; topic: string; occurredAt: string; payload?: unknown } & Partial<
  Record<"entityType" | "entityId" | "actor" | "summary", string>
>;
type Names = ReadonlyMap<string, string>;
type DayGroup = { key: string; iso: string; items: EventItem[] };
const TOPICS: Readonly<Record<string, readonly [() => string, UiBadgeVariant]>> = {
  "entity.created": [() => t("topic-created"), "code"],
  "entity.updated": [() => t("topic-updated"), "arch"],
  "entity.deleted": [() => t("topic-deleted"), "attention"],
  "relation.created": [() => t("topic-relation-created"), "code"],
  "relation.deleted": [() => t("topic-relation-deleted"), "attention"],
  "graph.supported": [() => t("topic-supported"), "proc"],
  "graph.revoked": [() => t("topic-revoked"), "attention"],
};
const fmtDate = (iso: string, opts: Intl.DateTimeFormatOptions) => {
  const ms = Date.parse(iso);
  const lang = localization()?.language() || undefined;
  return Number.isFinite(ms) ? new Intl.DateTimeFormat(lang, opts).format(new Date(ms)) : iso;
};
const pad = (n: number) => String(n).padStart(2, "0");
export const dayKey = (iso: string) => {
  const d = new Date(Date.parse(iso));
  return Number.isFinite(d.getTime()) ? `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` : iso;
};
export const formatDay = (iso: string) => fmtDate(iso, { dateStyle: "long" });
const formatFullTime = (iso: string) => fmtDate(iso, { dateStyle: "medium", timeStyle: "short" });
export function groupEventsByDay(items: readonly EventItem[]): DayGroup[] {
  const groups = new Map<string, DayGroup>();
  for (const item of items) {
    const key = dayKey(item.occurredAt);
    const group = groups.get(key) ?? { key, iso: item.occurredAt, items: [] };
    group.items.push(item);
    groups.set(key, group);
  }
  return [...groups.values()];
}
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
const hasPayload = (v: unknown) => {
  const rec = record(v);
  return v !== undefined && (!rec || Object.keys(rec).length > 0);
};
function EventMeta({
  ctx,
  item,
  raw,
  full,
}: {
  ctx: UiComponentContext;
  item: EventItem;
  raw?: string;
  full?: boolean;
}) {
  const [Badge, entry] = [ctx.component<UiBadgeProps>("ui.badge"), TOPICS[item.topic]];
  const timeText = full ? formatFullTime(item.occurredAt) : fmtDate(item.occurredAt, { timeStyle: "short" });
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 break-words [overflow-wrap:anywhere] text-meta text-secondary">
      <Badge variant={entry ? entry[1] : "neutral"} status>
        {entry ? entry[0]() : item.topic}
      </Badge>
      {item.entityType ? <Badge variant="outline">{entityTypeLabel(ctx, item.entityType)}</Badge> : null}
      {item.actor ? <span className="min-w-0 [overflow-wrap:anywhere]">{item.actor}</span> : null}
      <time dateTime={item.occurredAt} className="tabular-nums text-muted">
        {timeText}
      </time>
      {raw ? <span className="min-w-0 font-mono text-muted [overflow-wrap:anywhere]">{raw}</span> : null}
    </div>
  );
}
type RowProps = { context: UiComponentContext; item: EventItem; names?: Names; onInspect: (item: EventItem) => void };
export function EventRow({ context, item, names, onInspect }: RowProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const [href, title, raw] = [entityHref(context, item), entityTitle(item, names), rawLabel(item)];
  const cls = "min-w-0 break-words [overflow-wrap:anywhere] text-body font-medium text-ink";
  return (
    <li className="flex min-w-0 flex-col gap-2 border-b border-line py-2.5 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {href ? (
          <a href={href} className={`${cls} no-underline hover:underline`}>
            {title}
          </a>
        ) : (
          <span className={cls}>{title}</span>
        )}
        <EventMeta ctx={context} item={item} {...(raw !== title ? { raw } : {})} />
      </div>
      <Button
        variant="ghost"
        size="sm"
        className="w-fit shrink-0"
        onClick={() => {
          onInspect(item);
        }}
      >
        {t("details")}
      </Button>
    </li>
  );
}
const PayloadBlock = ({ value }: { value: unknown }) =>
  hasPayload(value) ? (
    <pre className="m-0 max-w-full overflow-x-auto rounded-[var(--radius-code)] bg-[var(--surface-code)] p-3 text-code">
      {JSON.stringify(value, null, 2)}
    </pre>
  ) : (
    <p className="m-0 text-small text-muted">{t("no-payload")}</p>
  );
export function EventDetailSheet({
  context,
  item,
  names,
  onClose,
}: Omit<RowProps, "onInspect"> & { onClose: () => void }): ReactElement {
  const [Sheet, Button] = [context.component<UiSheetProps>("ui.sheet"), context.component<UiButtonProps>("ui.button")];
  const [href, title, raw] = [entityHref(context, item), entityTitle(item, names), rawLabel(item)];
  return (
    <Sheet
      open
      side="right"
      variant="detail"
      title={title}
      closeLabel={t("close")}
      showCloseLabel
      className="sheet-overlay-subtle sm:!w-[min(420px,_92vw)]"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <div className="flex min-w-0 flex-col gap-3">
        <EventMeta ctx={context} item={item} full {...(raw !== title ? { raw } : {})} />
        <p className="m-0 break-all font-mono text-meta text-muted tabular-nums">{`${t("event-id")}: ${item.id} (#${String(item.seq)})`}</p>
        {href ? (
          <Button variant="outline" size="sm" className="w-fit" href={href} onClick={onClose}>
            {t("open-record")}
          </Button>
        ) : null}
        <PayloadBlock value={item.payload} />
      </div>
    </Sheet>
  );
}
