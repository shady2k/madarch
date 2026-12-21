import { t } from "./messages.ts";
import { useEffect, useRef, type ReactElement } from "react";
import {
  cn,
  type UiBadgeProps,
  type UiComponentContext,
  type UiIconProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { readCardProps, type CardBadgeItem, type CardListItem, type CardProps } from "./card-props.ts";

function ChildHost({ elements }: { readonly elements: readonly HTMLElement[] }): ReactElement | null {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.replaceChildren(...elements);
  }, [elements]);
  return elements.length ? <div ref={ref} className="ui-card-children" /> : null;
}

function CardHeader({ context, card }: { readonly context: UiComponentContext; readonly card: CardProps }) {
  if (!card.title && !card.badge) return null;
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const titleCls = cn(
    "m-0 min-w-0 break-words [overflow-wrap:anywhere] font-semibold text-ink [font-family:var(--font-serif)]",
    card.variant === "map" ? "text-[16px] leading-[1.35]" : "text-section",
  );
  const linkCls = "break-words [overflow-wrap:anywhere] text-ink no-underline hover:underline";
  const heading = card.href ? (
    <a href={card.href} className={linkCls}>
      {card.title}
    </a>
  ) : (
    card.title
  );
  return (
    <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
      {card.title ? <h3 className={titleCls}>{heading}</h3> : null}
      {card.badge ? <Badge variant="outline">{card.badge}</Badge> : null}
    </div>
  );
}

function CardBadges({
  context,
  badges,
}: {
  readonly context: UiComponentContext;
  readonly badges: readonly CardBadgeItem[];
}): ReactElement | null {
  if (!badges.length) return null;
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const badgeNode = (item: CardBadgeItem) => <Badge variant={item.variant ?? "outline"}>{item.label}</Badge>;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      {badges.map((item, idx) =>
        item.href ? (
          <a key={`${item.label}-${String(idx)}`} href={item.href} className="no-underline">
            {badgeNode(item)}
          </a>
        ) : (
          <span key={`${item.label}-${String(idx)}`}>{badgeNode(item)}</span>
        ),
      )}
    </div>
  );
}

function ItemLabel({ item, map }: { readonly item: CardListItem; readonly map: boolean }): ReactElement {
  const cls = cn("break-words [overflow-wrap:anywhere]", map ? "text-[15px] leading-[1.4]" : "text-small");
  const link = item.href ? (
    <a href={item.href} className={cn(cls, "text-ink no-underline hover:underline")}>
      {item.label}
    </a>
  ) : (
    <span className={cls}>{item.label}</span>
  );
  const descCls = "mt-0.5 block break-words [overflow-wrap:anywhere] text-[13px] leading-[1.4] text-muted";
  return (
    <div className="min-w-0 flex-1">
      <span className={cn("min-w-0 break-words [overflow-wrap:anywhere]", map ? "text-[15px]" : "text-small")}>
        {link}
        {item.meta ? <span className={cn("text-muted", map && "text-[13px]")}>{` ${item.meta}`}</span> : null}
      </span>
      {item.description ? <span className={descCls}>{item.description}</span> : null}
    </div>
  );
}

function CardItems({
  context,
  items,
  emptyMessage,
  map,
}: {
  readonly context: UiComponentContext;
  readonly items: readonly CardListItem[];
  readonly emptyMessage?: string;
  readonly map: boolean;
}): ReactElement {
  if (!items.length) return <p className="m-0 text-small text-muted">{emptyMessage ?? t("no-records")}</p>;
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const Icon = map ? context.component<UiIconProps>("ui.icon") : undefined;
  return (
    <ul className="m-0 list-none divide-y divide-line p-0">
      {items.map((item, idx) => (
        <li
          key={`${item.label}-${String(idx)}`}
          className={map ? "py-2 first:pt-0 last:pb-0" : "py-1.5 first:pt-0 last:pb-0"}
        >
          <div className={cn("flex min-w-0 justify-between gap-2", map ? "items-center" : "flex-wrap items-baseline")}>
            <ItemLabel item={item} map={map} />
            {item.badge ? <Badge variant="outline">{item.badge}</Badge> : null}
            {Icon && item.href ? (
              <Icon name="chevron-right" size={14} className="shrink-0 text-muted" decorative />
            ) : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

function CardMeta({ context, card }: { readonly context: UiComponentContext; readonly card: CardProps }) {
  return (
    <>
      {card.description ? (
        <p className="m-0 break-words [overflow-wrap:anywhere] text-small text-secondary">{card.description}</p>
      ) : null}
      {card.meta ? (
        <span className="min-w-0 break-words [overflow-wrap:anywhere] text-meta text-muted">{card.meta}</span>
      ) : null}
      {card.badges ? <CardBadges context={context} badges={card.badges} /> : null}
    </>
  );
}

function CardBody({
  context,
  card,
  elements,
}: {
  context: UiComponentContext;
  card: CardProps;
  elements: readonly HTMLElement[];
}): ReactElement {
  const itemProps = card.emptyMessage ? { emptyMessage: card.emptyMessage } : {};
  return (
    <div className="flex min-w-0 flex-col gap-2 px-4 pb-4 pt-3">
      {card.items ? (
        <CardItems context={context} items={card.items} map={card.variant === "map"} {...itemProps} />
      ) : null}
      {card.content ?? null}
      <ChildHost elements={elements} />
    </div>
  );
}

export default function CardComponent({ context }: UiReactComponentProps): ReactElement {
  const card = readCardProps(context);
  const elements = [...(card.element ? [card.element] : []), ...(context.children ?? [])];
  const hasBody = Boolean(card.items || card.content || elements.length);
  const cls =
    "ui-card min-w-0 max-w-full rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] shadow-[var(--shadow-low)]";
  return (
    <section className={cls}>
      <div className={hasBody ? "flex min-w-0 flex-col gap-1 px-4 pt-4" : "flex min-w-0 flex-col gap-1 px-4 py-4"}>
        <CardHeader context={context} card={card} />
        <CardMeta context={context} card={card} />
      </div>
      {hasBody ? <CardBody context={context} card={card} elements={elements} /> : null}
    </section>
  );
}
