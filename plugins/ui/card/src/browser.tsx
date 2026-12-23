import { useEffect, useRef, type ReactElement } from "react";
import { cn, type UiReactComponentProps } from "@madarch/contract-ui";
import { readCardProps, type CardRowItem } from "./card-props.ts";
import { CardHeader, CardMeta, hasCardHead, type CardHostProps } from "./header.tsx";
import { CardItems } from "./items.tsx";

type BodyProps = CardHostProps & { readonly elements: readonly HTMLElement[] };
type SectionVariant = "reading" | "soft" | "ruled";

const SECTION_STYLES: Readonly<
  Record<SectionVariant, { readonly tag: "section" | "div"; readonly className: string }>
> = {
  reading: { tag: "section", className: "ui-card-reading flex min-w-0 flex-col gap-2" },
  soft: {
    tag: "section",
    className: "ui-card-soft flex min-w-0 flex-col gap-2 rounded-[var(--radius-panel)] bg-[var(--surface-soft)] p-3",
  },
  ruled: { tag: "div", className: "ui-card-ruled flex min-w-0 flex-col gap-2 border-b border-line pb-2.5" },
};

function ChildHost({ elements }: { readonly elements: readonly HTMLElement[] }): ReactElement | null {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.replaceChildren(...elements);
  }, [elements]);
  return elements.length ? <div ref={ref} className="ui-card-children" /> : null;
}

function CardRows({ rows }: { readonly rows: readonly CardRowItem[] }): ReactElement {
  return (
    <ul className="m-0 list-none divide-y divide-line p-0">
      {rows.map((row) => (
        <li key={row.key} className={row.className}>
          {row.content}
        </li>
      ))}
    </ul>
  );
}

function CardContent({ context, card, elements }: BodyProps): ReactElement {
  const items = {
    ...(card.emptyMessage ? { emptyMessage: card.emptyMessage } : {}),
    ...(card.variant ? { variant: card.variant } : {}),
  };
  return (
    <>
      {card.items ? (
        <CardItems context={context} items={card.items} ordered={card.ordered === true} {...items} />
      ) : null}
      {card.rows ? <CardRows rows={card.rows} /> : null}
      {card.content ?? null}
      {card.actions ? <div className="flex min-w-0 flex-wrap gap-2">{card.actions}</div> : null}
      <ChildHost elements={elements} />
    </>
  );
}

function SectionCard({
  context,
  card,
  elements,
  variant,
}: BodyProps & { readonly variant: SectionVariant }): ReactElement {
  const { tag: Tag, className } = SECTION_STYLES[variant];
  return (
    <Tag className={cn(className, card.className)} data-variant={variant}>
      <CardHeader context={context} card={card} />
      <CardMeta context={context} card={card} />
      <CardContent context={context} card={card} elements={elements} />
    </Tag>
  );
}

function TileCard({ context, card, elements }: BodyProps): ReactElement {
  const hasHead = hasCardHead(card);
  const cls = cn(
    "ui-card min-w-0 max-w-full space-y-1 rounded-[var(--radius-row)] border border-line bg-[var(--surface-card)] p-1",
    card.className,
  );
  return (
    <div className={cls} data-variant="tile">
      {hasHead ? (
        <div className="flex min-w-0 flex-col gap-1">
          <CardHeader context={context} card={card} />
          <CardMeta context={context} card={card} />
        </div>
      ) : null}
      <CardContent context={context} card={card} elements={elements} />
    </div>
  );
}

function hasCardBody(card: BodyProps["card"], elements: BodyProps["elements"]): boolean {
  return Boolean(card.items || card.rows || card.content || card.actions || elements.length);
}

function DefaultCard({ context, card, elements }: BodyProps): ReactElement {
  const hasHead = hasCardHead(card);
  const hasBody = hasCardBody(card, elements);
  const cls = cn(
    "ui-card min-w-0 max-w-full rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] shadow-[var(--shadow-low)]",
    card.className,
  );
  const headCls = hasBody ? "flex min-w-0 flex-col gap-1 px-4 pt-4" : "flex min-w-0 flex-col gap-1 px-4 py-4";
  const bodyCls = hasHead ? "flex min-w-0 flex-col gap-2 px-4 pb-4 pt-3" : "flex min-w-0 flex-col gap-2 p-4";
  return (
    <section className={cls}>
      {hasHead ? (
        <div className={headCls}>
          <CardHeader context={context} card={card} />
          <CardMeta context={context} card={card} />
        </div>
      ) : null}
      {hasBody ? (
        <div className={bodyCls}>
          <CardContent context={context} card={card} elements={elements} />
        </div>
      ) : null}
    </section>
  );
}

export default function CardComponent({ context }: UiReactComponentProps): ReactElement {
  const card = readCardProps(context);
  const elements = [...(card.element ? [card.element] : []), ...(context.children ?? [])];
  if (card.variant === "reading" || card.variant === "soft" || card.variant === "ruled") {
    return <SectionCard context={context} card={card} elements={elements} variant={card.variant} />;
  }
  if (card.variant === "tile") return <TileCard context={context} card={card} elements={elements} />;
  return <DefaultCard context={context} card={card} elements={elements} />;
}
