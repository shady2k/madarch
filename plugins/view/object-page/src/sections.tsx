import { useEffect, useRef, type ReactElement } from "react";
import { hashHref, text, type UiComponentContext } from "@madarch/contract-ui";
import {
  Badge,
  Button,
  InlineGroup,
  PageHeader,
  PageTitle,
  Paragraph,
  Preformatted,
  SectionTitle,
  Stack,
  TextLink,
} from "@madarch/ui-primitives";

export type CollectionPresentation = NonNullable<UiComponentContext["operations"][number]["collection"]>;
export type Detail = NonNullable<CollectionPresentation["detail"]>;

function DomSlot({ create }: { readonly create: () => HTMLElement }): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.replaceChildren(create());
  }, [create]);
  return <div ref={ref} />;
}

function FieldSection({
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

export function ObjectFields({
  entity,
  skip,
  formats,
  renderBlock,
}: {
  readonly entity: Readonly<Record<string, unknown>>;
  readonly skip: readonly (string | undefined)[];
  readonly formats: Readonly<Record<string, string>>;
  readonly renderBlock: UiComponentContext["renderBlock"];
}): ReactElement {
  return (
    <Stack gap={3}>
      {Object.entries(entity)
        .filter(([name]) => !skip.includes(name))
        .map(([name, value]) => {
          const format = Object.hasOwn(formats, name) ? formats[name] : undefined;
          return (
            <FieldSection
              key={name}
              name={name}
              value={value}
              {...(format ? { format } : {})}
              renderBlock={renderBlock}
            />
          );
        })}
    </Stack>
  );
}

export function ObjectHeader({
  operation,
  label,
  title,
  status,
  canEdit,
  editing,
  onToggleEdit,
}: {
  readonly operation: string;
  readonly label: string;
  readonly title: string;
  readonly status?: string;
  readonly canEdit: boolean;
  readonly editing: boolean;
  readonly onToggleEdit: () => void;
}): ReactElement {
  return (
    <PageHeader>
      <TextLink href={hashHref("collection", operation)} className="text-small text-muted no-underline">
        {label}
      </TextLink>
      <InlineGroup gap={3} className="items-center justify-between">
        <InlineGroup gap={2} className="items-center">
          <PageTitle>{title}</PageTitle>
          {status ? <Badge>{status}</Badge> : null}
        </InlineGroup>
        {canEdit ? (
          <Button type="button" variant="outline" size="default" onClick={onToggleEdit}>
            {editing ? "Скрыть редактор" : "Редактировать"}
          </Button>
        ) : null}
      </InlineGroup>
    </PageHeader>
  );
}
