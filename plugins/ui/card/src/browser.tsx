import { t } from "./messages.ts";
import { useEffect, useRef, type ReactElement } from "react";
import type { UiReactComponentProps } from "@madarch/contract-ui";
import {
  Badge,
  InlineGroup,
  ListItem,
  Metadata,
  Paragraph,
  PlainList,
  SectionTitle,
  Stack,
  Text,
  TextLink,
  cn,
} from "@madarch/ui-primitives";
import { readCardProps, type CardBadgeItem, type CardListItem, type CardProps } from "./card-props.ts";

function ChildHost({ elements }: { readonly elements: readonly HTMLElement[] }): ReactElement | null {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.replaceChildren(...elements);
  }, [elements]);
  return elements.length ? <div ref={ref} className="ui-card-children" /> : null;
}

function CardHeader({ card }: { readonly card: CardProps }): ReactElement | null {
  if (!card.title && !card.badge) return null;
  return (
    <InlineGroup gap={2} className="items-baseline justify-between">
      {card.title ? (
        <SectionTitle>
          {card.href ? (
            <TextLink href={card.href} className="no-underline hover:underline">
              {card.title}
            </TextLink>
          ) : (
            card.title
          )}
        </SectionTitle>
      ) : null}
      {card.badge ? <Badge variant="outline">{card.badge}</Badge> : null}
    </InlineGroup>
  );
}

function CardBadges({ badges }: { readonly badges: readonly CardBadgeItem[] }): ReactElement | null {
  if (!badges.length) return null;
  return (
    <InlineGroup gap={1} className="flex-wrap items-center">
      {badges.map((item, idx) =>
        item.href ? (
          <TextLink key={`${item.label}-${String(idx)}`} href={item.href} className="no-underline">
            <Badge variant={item.variant ?? "outline"}>{item.label}</Badge>
          </TextLink>
        ) : (
          <Badge key={`${item.label}-${String(idx)}`} variant={item.variant ?? "outline"}>
            {item.label}
          </Badge>
        ),
      )}
    </InlineGroup>
  );
}

function CardItems({
  items,
  emptyMessage,
}: {
  readonly items: readonly CardListItem[];
  readonly emptyMessage?: string;
}): ReactElement {
  if (!items.length) {
    return <Paragraph className="text-small text-muted">{emptyMessage ?? t("no-records")}</Paragraph>;
  }
  return (
    <PlainList className="divide-y divide-line">
      {items.map((item, idx) => (
        <ListItem key={`${item.label}-${String(idx)}`} className="py-1.5 first:pt-0 last:pb-0">
          <InlineGroup gap={2} className="items-baseline justify-between">
            <span className="min-w-0 break-words text-small">
              {item.href ? (
                <TextLink href={item.href} className="no-underline hover:underline">
                  {item.label}
                </TextLink>
              ) : (
                <Text>{item.label}</Text>
              )}
              {item.meta ? <Text className="text-muted">{` ${item.meta}`}</Text> : null}
            </span>
            {item.badge ? <Badge variant="outline">{item.badge}</Badge> : null}
          </InlineGroup>
        </ListItem>
      ))}
    </PlainList>
  );
}

function CardMeta({ card }: { readonly card: CardProps }): ReactElement {
  return (
    <>
      {card.description ? (
        <Paragraph className="break-words [overflow-wrap:anywhere] text-small text-secondary">
          {card.description}
        </Paragraph>
      ) : null}
      {card.meta ? <Metadata>{card.meta}</Metadata> : null}
      {card.badges ? <CardBadges badges={card.badges} /> : null}
    </>
  );
}

export default function CardComponent({ context }: UiReactComponentProps): ReactElement {
  const card = readCardProps(context);
  const elements = [...(card.element ? [card.element] : []), ...(context.children ?? [])];
  const itemProps = card.emptyMessage ? { emptyMessage: card.emptyMessage } : {};
  return (
    <section
      className={cn(
        "ui-card rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-4 shadow-[var(--shadow-low)]",
        card.href && "transition-colors hover:bg-[var(--surface-hover)]",
      )}
    >
      <Stack gap={2}>
        <CardHeader card={card} />
        <CardMeta card={card} />
        {card.items ? <CardItems items={card.items} {...itemProps} /> : null}
        {card.content ?? null}
        {elements.length ? <ChildHost elements={elements} /> : null}
      </Stack>
    </section>
  );
}
