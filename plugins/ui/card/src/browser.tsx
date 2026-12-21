import { t } from "./messages.ts";
import { useEffect, useRef, type ReactElement } from "react";
import { type UiBadgeProps, type UiComponentContext, type UiReactComponentProps } from "@madarch/contract-ui";
import { readCardProps, type CardBadgeItem, type CardListItem, type CardProps } from "./card-props.ts";

function ChildHost({ elements }: { readonly elements: readonly HTMLElement[] }): ReactElement | null {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.replaceChildren(...elements);
  }, [elements]);
  return elements.length ? <div ref={ref} className="ui-card-children" /> : null;
}

function CardHeader({
  context,
  card,
}: {
  readonly context: UiComponentContext;
  readonly card: CardProps;
}): ReactElement | null {
  if (!card.title && !card.badge) return null;
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      {card.title ? (
        <h3 className="m-0 text-section font-semibold text-ink [font-family:var(--font-serif)]">
          {card.href ? (
            <a href={card.href} className="text-ink no-underline hover:underline">
              {card.title}
            </a>
          ) : (
            card.title
          )}
        </h3>
      ) : null}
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
  return (
    <div className="flex flex-wrap items-center gap-1">
      {badges.map((item, idx) =>
        item.href ? (
          <a key={`${item.label}-${String(idx)}`} href={item.href} className="no-underline">
            <Badge variant={item.variant ?? "outline"}>{item.label}</Badge>
          </a>
        ) : (
          <Badge key={`${item.label}-${String(idx)}`} variant={item.variant ?? "outline"}>
            {item.label}
          </Badge>
        ),
      )}
    </div>
  );
}

function CardItems({
  context,
  items,
  emptyMessage,
}: {
  readonly context: UiComponentContext;
  readonly items: readonly CardListItem[];
  readonly emptyMessage?: string;
}): ReactElement {
  if (!items.length) {
    return <p className="m-0 text-small text-muted">{emptyMessage ?? t("no-records")}</p>;
  }
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return (
    <ul className="m-0 list-none divide-y divide-line p-0">
      {items.map((item, idx) => (
        <li key={`${item.label}-${String(idx)}`} className="py-1.5 first:pt-0 last:pb-0">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="min-w-0 break-words text-small">
              {item.href ? (
                <a href={item.href} className="text-ink no-underline hover:underline">
                  {item.label}
                </a>
              ) : (
                <span>{item.label}</span>
              )}
              {item.meta ? <span className="text-muted">{` ${item.meta}`}</span> : null}
            </span>
            {item.badge ? <Badge variant="outline">{item.badge}</Badge> : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

function CardMeta({ context, card }: { readonly context: UiComponentContext; readonly card: CardProps }): ReactElement {
  return (
    <>
      {card.description ? (
        <p className="m-0 break-words [overflow-wrap:anywhere] text-small text-secondary">{card.description}</p>
      ) : null}
      {card.meta ? <span className="text-meta text-muted">{card.meta}</span> : null}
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
    <div className="flex flex-col gap-2 px-4 pb-4 pt-3">
      {card.items ? <CardItems context={context} items={card.items} {...itemProps} /> : null}
      {card.content ?? null}
      <ChildHost elements={elements} />
    </div>
  );
}

export default function CardComponent({ context }: UiReactComponentProps): ReactElement {
  const card = readCardProps(context);
  const elements = [...(card.element ? [card.element] : []), ...(context.children ?? [])];
  const hasBody = Boolean(card.items || card.content || elements.length);
  return (
    <section className="ui-card rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] shadow-[var(--shadow-low)]">
      <div className={hasBody ? "flex flex-col gap-1 px-4 pt-4" : "flex flex-col gap-1 px-4 py-4"}>
        <CardHeader context={context} card={card} />
        <CardMeta context={context} card={card} />
      </div>
      {hasBody ? <CardBody context={context} card={card} elements={elements} /> : null}
    </section>
  );
}
