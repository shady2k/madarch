import { useEffect, useRef, type ReactElement } from "react";
import { cn, type UiBadgeProps, type UiComponentContext, type UiReactComponentProps } from "@madarch/contract-ui";
import { readCardProps, type CardBadgeItem, type CardProps } from "./card-props.ts";
import { CardItems } from "./items.tsx";

function ChildHost({ elements }: { readonly elements: readonly HTMLElement[] }): ReactElement | null {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.replaceChildren(...elements);
  }, [elements]);
  return elements.length ? <div ref={ref} className="ui-card-children" /> : null;
}

function headingText(card: CardProps) {
  if (!card.href) return card.title;
  return (
    <a href={card.href} className="break-words [overflow-wrap:anywhere] text-ink no-underline hover:underline">
      {card.title}
    </a>
  );
}

function cardTitleClass(variant: CardProps["variant"]): string {
  const reading = variant === "reading";
  const titleSize =
    reading || variant === "map"
      ? "text-[16px] leading-[1.35]"
      : "text-[length:var(--fs-h3)] leading-[var(--fs-h3-line)]";
  const family = reading ? "[font-family:var(--font-sans)]" : "[font-family:var(--font-serif)]";
  return cn("m-0 min-w-0 break-words [overflow-wrap:anywhere] font-semibold text-ink", family, titleSize);
}

function CardHeader({ context, card }: { readonly context: UiComponentContext; readonly card: CardProps }) {
  if (!card.title && !card.badge) return null;
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const wrapCls = cn(
    "flex min-w-0 flex-wrap items-baseline justify-between gap-2",
    card.variant === "reading" && "border-b border-line pb-1.5",
  );
  return (
    <div className={wrapCls}>
      {card.title ? <h3 className={cardTitleClass(card.variant)}>{headingText(card)}</h3> : null}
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
  const itemProps = {
    ...(card.emptyMessage ? { emptyMessage: card.emptyMessage } : {}),
    ...(card.variant ? { variant: card.variant } : {}),
  };
  return (
    <div className="flex min-w-0 flex-col gap-2 px-4 pb-4 pt-3">
      {card.items ? <CardItems context={context} items={card.items} {...itemProps} /> : null}
      {card.content ?? null}
      <ChildHost elements={elements} />
    </div>
  );
}

function ReadingCard({
  context,
  card,
  elements,
}: {
  readonly context: UiComponentContext;
  readonly card: CardProps;
  readonly elements: readonly HTMLElement[];
}): ReactElement {
  const itemProps = card.emptyMessage ? { emptyMessage: card.emptyMessage } : {};
  return (
    <section className={cn("ui-card-reading flex min-w-0 flex-col gap-2", card.className)} data-variant="reading">
      <CardHeader context={context} card={card} />
      <CardMeta context={context} card={card} />
      {card.items ? <CardItems context={context} items={card.items} variant="reading" {...itemProps} /> : null}
      {card.content ?? null}
      <ChildHost elements={elements} />
    </section>
  );
}

export default function CardComponent({ context }: UiReactComponentProps): ReactElement {
  const card = readCardProps(context);
  const elements = [...(card.element ? [card.element] : []), ...(context.children ?? [])];
  if (card.variant === "reading") return <ReadingCard context={context} card={card} elements={elements} />;
  const hasBody = Boolean(card.items || card.content || elements.length);
  const cls = cn(
    "ui-card min-w-0 max-w-full rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] shadow-[var(--shadow-low)]",
    card.className,
  );
  const headCls = hasBody ? "flex min-w-0 flex-col gap-1 px-4 pt-4" : "flex min-w-0 flex-col gap-1 px-4 py-4";
  return (
    <section className={cls}>
      <div className={headCls}>
        <CardHeader context={context} card={card} />
        <CardMeta context={context} card={card} />
      </div>
      {hasBody ? <CardBody context={context} card={card} elements={elements} /> : null}
    </section>
  );
}
