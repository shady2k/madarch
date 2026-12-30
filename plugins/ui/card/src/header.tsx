import type { ReactElement, ReactNode } from "react";
import { cn, type UiBadgeProps, type UiComponentContext, type UiInlineContentProps } from "@madarch/contract-ui";
import type { CardBadgeItem, CardProps } from "./card-props.ts";

export type CardHostProps = { readonly context: UiComponentContext; readonly card: CardProps };

export function renderInlineText(context: UiComponentContext, value: string): ReactNode {
  if (!context.hasReactComponent?.("ui.inline-content")) return value;
  const InlineContent = context.component<UiInlineContentProps>("ui.inline-content");
  return <InlineContent source={value} className="[font-size:inherit] [line-height:inherit] [color:inherit]" />;
}

export function hasCardHead(card: CardProps): boolean {
  return Boolean(card.title || card.badge || card.description || card.meta || card.badges?.length);
}

function headingText(context: UiComponentContext, card: CardProps) {
  const content = card.title ? renderInlineText(context, card.title) : null;
  if (!card.href) return content;
  return (
    <a href={card.href} className="break-words text-ink no-underline hover:underline">
      {content}
    </a>
  );
}

function cardTitleClass(variant: CardProps["variant"]): string {
  const size =
    variant === "reading" || variant === "map" ? "text-[16px] leading-[1.35]" : "text-h3 leading-[var(--fs-h3-line)]";
  return cn("m-0 min-w-0 break-words font-semibold text-ink [font-family:var(--font-sans)]", size);
}

export function CardHeader({ context, card }: CardHostProps): ReactElement | null {
  if (!card.title && !card.badge) return null;
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const cls = cn(
    "flex min-w-0 flex-wrap items-baseline justify-between gap-2",
    card.variant === "reading" && "border-b border-line pb-1.5",
  );
  return (
    <div className={cls}>
      {card.title ? <h3 className={cardTitleClass(card.variant)}>{headingText(context, card)}</h3> : null}
      {card.badge ? <Badge variant="outline">{card.badge}</Badge> : null}
    </div>
  );
}

function CardBadges({ context, badges }: { context: UiComponentContext; badges: readonly CardBadgeItem[] }) {
  if (!badges.length) return null;
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const render = (item: CardBadgeItem) => <Badge variant={item.variant ?? "outline"}>{item.label}</Badge>;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      {badges.map((item, idx) =>
        item.href ? (
          <a key={`${item.label}-${String(idx)}`} href={item.href} className="no-underline">
            {render(item)}
          </a>
        ) : (
          <span key={`${item.label}-${String(idx)}`}>{render(item)}</span>
        ),
      )}
    </div>
  );
}

export function CardMeta({ context, card }: CardHostProps): ReactElement {
  return (
    <>
      {card.description ? (
        <p className="m-0 break-words text-small text-secondary">{renderInlineText(context, card.description)}</p>
      ) : null}
      {card.meta ? <span className="min-w-0 break-words text-meta text-muted">{card.meta}</span> : null}
      {card.badges ? <CardBadges context={context} badges={card.badges} /> : null}
    </>
  );
}
