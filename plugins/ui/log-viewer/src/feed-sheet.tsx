import { localization } from "@madarch/contract-i18n";
import { useRef, useState, type ReactElement } from "react";
import {
  record,
  type UiBadgeProps,
  type UiBadgeVariant,
  type UiButtonProps,
  type UiComponentContext,
  type UiSheetProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

export interface FeedBadge {
  readonly label: string;
  readonly variant: UiBadgeVariant;
  readonly status?: boolean;
}

export interface FeedItem {
  readonly id: string;
  readonly title: string;
  readonly href?: string;
  readonly occurredAt: string;
  readonly badge?: FeedBadge;
  readonly tag?: string;
  readonly actor?: string;
  readonly raw?: string;
  readonly meta?: string;
  readonly payload?: unknown;
}

interface DayGroup {
  readonly key: string;
  readonly iso: string;
  readonly items: FeedItem[];
}

const fmtDate = (iso: string, opts: Intl.DateTimeFormatOptions): string => {
  const ms = Date.parse(iso);
  const lang = localization()?.language() || undefined;
  return Number.isFinite(ms) ? new Intl.DateTimeFormat(lang, opts).format(new Date(ms)) : iso;
};

const pad = (n: number): string => String(n).padStart(2, "0");

function dayKey(iso: string): string {
  const d = new Date(Date.parse(iso));
  return Number.isFinite(d.getTime()) ? `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` : iso;
}

export const formatDay = (iso: string): string => fmtDate(iso, { dateStyle: "long" });

export function groupByDay(items: readonly FeedItem[]): DayGroup[] {
  const groups = new Map<string, DayGroup>();
  for (const item of items) {
    const key = dayKey(item.occurredAt);
    const group = groups.get(key) ?? { key, iso: item.occurredAt, items: [] };
    group.items.push(item);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function hasPayload(value: unknown): boolean {
  const rec = record(value);
  return value !== undefined && (!rec || Object.keys(rec).length > 0);
}

function PayloadBlock({ value }: { readonly value: unknown }): ReactElement {
  if (!hasPayload(value)) return <p className="m-0 text-small text-muted">{t("no-payload")}</p>;
  return (
    <pre className="m-0 max-w-full overflow-x-auto rounded-[var(--radius-code)] border border-line bg-[var(--surface-code)] p-3 font-mono text-code text-ink">
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}

export function FeedMeta({
  context,
  item,
  full,
}: {
  readonly context: UiComponentContext;
  readonly item: FeedItem;
  readonly full?: boolean;
}): ReactElement {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const timeText = full
    ? fmtDate(item.occurredAt, { dateStyle: "medium", timeStyle: "short" })
    : fmtDate(item.occurredAt, { timeStyle: "short" });
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 break-words [overflow-wrap:anywhere] text-meta text-secondary">
      {item.badge ? (
        <Badge variant={item.badge.variant} status={Boolean(item.badge.status)}>
          {item.badge.label}
        </Badge>
      ) : null}
      {item.tag ? <Badge variant="outline">{item.tag}</Badge> : null}
      {item.actor ? <span className="min-w-0 [overflow-wrap:anywhere]">{item.actor}</span> : null}
      <time dateTime={item.occurredAt} className="tabular-nums text-muted">
        {timeText}
      </time>
      {item.raw ? <span className="min-w-0 font-mono text-muted [overflow-wrap:anywhere]">{item.raw}</span> : null}
    </div>
  );
}

export function useFeedInspect() {
  const [selected, setSelected] = useState<FeedItem>();
  const triggerRef = useRef<HTMLElement | null>(null);
  const inspect = (item: FeedItem, event?: unknown) => {
    const target = (event as { currentTarget?: unknown } | null)?.currentTarget;
    triggerRef.current = target instanceof HTMLElement ? target : null;
    setSelected(item);
  };
  const close = () => {
    setSelected(undefined);
  };
  const restore = (event: Event) => {
    const target = triggerRef.current;
    triggerRef.current = null;
    if (!target?.isConnected) return;
    event.preventDefault();
    target.focus({ preventScroll: true });
  };
  return { selected, inspect, close, restore };
}

type FeedDetailProps = {
  readonly context: UiComponentContext;
  readonly item: FeedItem | undefined;
  readonly onClose: () => void;
  readonly onCloseAutoFocus: (event: Event) => void;
};

export function FeedDetailSheet({ context, item, onClose, onCloseAutoFocus }: FeedDetailProps): ReactElement {
  const Sheet = context.component<UiSheetProps>("ui.sheet");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Sheet
      open={Boolean(item)}
      side="right"
      variant="detail"
      title={item?.title ?? t("details")}
      closeLabel={t("close")}
      showCloseLabel
      className="sheet-overlay-subtle sm:!w-[min(420px,_92vw)]"
      onCloseAutoFocus={onCloseAutoFocus}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {item ? (
        <div className="flex min-w-0 flex-col gap-3">
          <FeedMeta context={context} item={item} full />
          {item.meta ? <p className="m-0 break-all font-mono text-meta text-muted tabular-nums">{item.meta}</p> : null}
          {item.href ? (
            <Button variant="outline" size="sm" className="w-fit" href={item.href} onClick={onClose}>
              {t("open-record")}
            </Button>
          ) : null}
          <PayloadBlock value={item.payload} />
        </div>
      ) : null}
    </Sheet>
  );
}
