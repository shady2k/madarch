import { useEffect, useRef, type ReactElement } from "react";
import { hashHref, record, type UiReactComponentProps } from "@madarch/contract-ui";
import { Badge, InlineGroup, Metadata, Paragraph, SectionTitle, Stack, TextLink, cn } from "@madarch/ui-primitives";

interface CardProps {
  readonly title: string;
  readonly description?: string;
  readonly meta?: string;
  readonly badge?: string;
  readonly href?: string;
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);

function pickStr(
  props: Readonly<Record<string, unknown>> | undefined,
  data: Readonly<Record<string, unknown>> | undefined,
  key: string,
): string | undefined {
  return str(props?.[key]) ?? str(data?.[key]);
}

function resolveHref(
  props: Readonly<Record<string, unknown>> | undefined,
  data: Readonly<Record<string, unknown>> | undefined,
): string | undefined {
  const path = Array.isArray(props?.path) ? props.path.filter((p): p is string => typeof p === "string") : [];
  return path.length ? hashHref(...path) : pickStr(props, data, "href");
}

function readCardProps(context: UiReactComponentProps["context"]): CardProps {
  const data = record(context.data);
  const props = context.props;
  const fields: Partial<Record<keyof CardProps, string>> = {};
  for (const key of ["description", "meta", "badge"] as const) {
    const val = pickStr(props, data, key);
    if (val) fields[key] = val;
  }
  const href = resolveHref(props, data);
  if (href) fields.href = href;
  return { title: pickStr(props, data, "title") ?? "Untitled", ...fields };
}

function ChildHost({ elements }: { readonly elements: readonly HTMLElement[] }): ReactElement | null {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.replaceChildren(...elements);
  }, [elements]);
  return elements.length ? <div ref={ref} /> : null;
}

export default function CardComponent({ context }: UiReactComponentProps): ReactElement {
  const card = readCardProps(context);
  return (
    <section
      className={cn(
        "ui-card record-section rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-4 shadow-[var(--shadow-low)]",
        card.href && "transition-colors hover:bg-[var(--surface-hover)]",
      )}
    >
      <Stack gap={2}>
        <InlineGroup gap={2} className="items-baseline justify-between">
          <SectionTitle>
            {card.href ? (
              <TextLink href={card.href} className="no-underline hover:underline">
                {card.title}
              </TextLink>
            ) : (
              card.title
            )}
          </SectionTitle>
          {card.badge ? <Badge variant="outline">{card.badge}</Badge> : null}
        </InlineGroup>
        {card.description ? <Paragraph className="text-small text-secondary">{card.description}</Paragraph> : null}
        {card.meta ? <Metadata>{card.meta}</Metadata> : null}
        {context.children?.length ? <ChildHost elements={context.children} /> : null}
      </Stack>
    </section>
  );
}
