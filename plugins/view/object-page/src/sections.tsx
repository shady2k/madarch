import { useEffect, useRef, type ReactElement } from "react";
import { text, type UiComponentContext } from "@madarch/contract-ui";
import { Paragraph, Preformatted, SectionTitle, Stack } from "@madarch/ui-primitives";

export type CollectionPresentation = NonNullable<UiComponentContext["operations"][number]["collection"]>;
export type Detail = NonNullable<CollectionPresentation["detail"]>;

function DomSlot({ create }: { readonly create: () => HTMLElement }): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.replaceChildren(create());
  }, [create]);
  return <div ref={ref} />;
}

export function FieldSection({
  name,
  value,
  format,
  renderBlock,
}: {
  name: string;
  value: unknown;
  format?: string;
  renderBlock: UiComponentContext["renderBlock"];
}): ReactElement {
  return (
    <section className="record-section rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-4">
      <Stack gap={1}>
        <SectionTitle>{name}</SectionTitle>
        {format && typeof value === "string" ? (
          <DomSlot create={() => renderBlock(format, value)} />
        ) : typeof value === "string" ? (
          <Paragraph className="text-small text-ink">{value}</Paragraph>
        ) : (
          <Preformatted>{text(value)}</Preformatted>
        )}
      </Stack>
    </section>
  );
}

export function RelationsHost({
  detail,
  response,
  context,
}: {
  detail: Detail;
  response: Record<string, unknown>;
  context: UiComponentContext;
}): ReactElement | null {
  const { outgoingField, incomingField } = detail;
  const ref = useRef<HTMLDivElement>(null);
  const outgoing = outgoingField ? response[outgoingField] : undefined;
  const incoming = incomingField ? response[incomingField] : undefined;
  useEffect(() => {
    if (!outgoingField && !incomingField) return;
    let active = true;
    const node = { componentId: "view.relations", instanceId: "object-relations", props: { outgoing, incoming } };
    void context.renderComponent(node, context.signal).then((el) => {
      if (active && ref.current) ref.current.replaceChildren(el);
    });
    return () => {
      active = false;
    };
  }, [context, outgoingField, incomingField, outgoing, incoming]);
  return outgoingField || incomingField ? <div ref={ref} /> : null;
}
