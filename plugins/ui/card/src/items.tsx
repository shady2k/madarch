import type { ReactElement } from "react";
import { cn, type UiBadgeProps, type UiComponentContext, type UiIconProps } from "@madarch/contract-ui";
import type { CardListItem, CardVariant } from "./card-props.ts";
import { renderInlineText } from "./header.tsx";
import { t } from "./messages.ts";

const READING_LINK_CLS =
  "flex min-w-0 items-center justify-between gap-2 rounded-[var(--radius-row)] px-1 py-0.5 text-ink no-underline transition-colors duration-150 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink";

function ItemContent({
  context,
  item,
  structured,
  linkLabel,
}: {
  readonly context: UiComponentContext;
  readonly item: CardListItem;
  readonly structured: boolean;
  readonly linkLabel: boolean;
}): ReactElement {
  const cls = cn("break-words", structured ? "text-[15px] font-medium leading-[1.4]" : "text-small font-medium");
  const labelContent = renderInlineText(context, item.label);
  const label =
    linkLabel && item.href ? (
      <a href={item.href} className={cn(cls, "text-ink no-underline hover:underline")}>
        {labelContent}
      </a>
    ) : (
      <span className={cls}>{labelContent}</span>
    );
  const descCls = "mt-0.5 block break-words text-[13px] leading-[1.4] text-muted";
  return (
    <span className="block min-w-0 flex-1">
      <span className={cn("block min-w-0 break-words", structured ? "text-[15px]" : "text-small")}>
        {label}
        {item.meta ? <span className={cn("text-muted", structured && "text-[13px]")}>{` ${item.meta}`}</span> : null}
      </span>
      {item.description ? <span className={descCls}>{renderInlineText(context, item.description)}</span> : null}
    </span>
  );
}

function itemExtras(context: UiComponentContext, item: CardListItem, marker?: "arrow-right" | "chevron-right") {
  const Badge = item.badge ? context.component<UiBadgeProps>("ui.badge") : undefined;
  const Icon = marker ? context.component<UiIconProps>("ui.icon") : undefined;
  return (
    <>
      {Badge && item.badge ? <Badge variant="outline">{item.badge}</Badge> : null}
      {Icon && marker ? <Icon name={marker} size={14} className="shrink-0 text-muted" decorative /> : null}
    </>
  );
}

function itemLiClass(reading: boolean, structured: boolean): string {
  if (reading) return "py-2 first:pt-1 last:pb-0.5";
  return structured ? "py-2 first:pt-0 last:pb-0" : "py-1.5 first:pt-0 last:pb-0";
}

function itemLeadingIcon(context: UiComponentContext, name: string | undefined): ReactElement | null {
  if (!name) return null;
  const Icon = context.component<UiIconProps>("ui.icon");
  return <Icon name={name} size={18} className="shrink-0 text-muted" decorative />;
}

function CardItemRow({
  context,
  item,
  variant,
}: {
  readonly context: UiComponentContext;
  readonly item: CardListItem;
  readonly variant: CardVariant | undefined;
}): ReactElement {
  const reading = variant === "reading";
  const structured = reading || variant === "map";
  const marker = structured && item.href ? (reading ? "arrow-right" : "chevron-right") : undefined;
  const iconEl = itemLeadingIcon(context, item.icon);
  const extras = itemExtras(context, item, marker);
  const liCls = itemLiClass(reading, structured);
  if (structured && item.href) {
    return (
      <li className={liCls}>
        <a href={item.href} className={READING_LINK_CLS}>
          {iconEl}
          <ItemContent context={context} item={item} structured linkLabel={false} />
          {extras}
        </a>
      </li>
    );
  }
  const rowCls = cn("flex min-w-0 justify-between gap-2", structured ? "items-center" : "flex-wrap items-baseline");
  return (
    <li className={liCls}>
      <div className={rowCls}>
        {iconEl}
        <ItemContent context={context} item={item} structured={structured} linkLabel />
        {extras}
      </div>
    </li>
  );
}

export function CardItems({
  context,
  items,
  emptyMessage,
  variant,
  ordered,
}: {
  readonly context: UiComponentContext;
  readonly items: readonly CardListItem[];
  readonly emptyMessage?: string;
  readonly ordered: boolean;
  readonly variant?: CardVariant;
}): ReactElement {
  if (!items.length) return <p className="m-0 text-small text-muted">{emptyMessage ?? t("no-records")}</p>;
  const List = ordered ? "ol" : "ul";
  return (
    <List className={ordered ? "m-0 list-decimal pl-5" : "m-0 list-none divide-y divide-line p-0"}>
      {items.map((item, idx) => (
        <CardItemRow
          key={`${item.href ?? item.label}-${String(idx)}`}
          context={context}
          item={item}
          variant={variant}
        />
      ))}
    </List>
  );
}
