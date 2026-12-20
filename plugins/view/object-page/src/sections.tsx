import { t } from "./messages.ts";
import { useMemo, type ReactElement } from "react";
import { record, text, type UiComponentContext, type UiComponentNode } from "@madarch/contract-ui";
import { Badge, Button, InlineGroup, PageHeader, PageTitle, Preformatted, Stack } from "@madarch/ui-primitives";
import { SlotHost } from "./slot-host.tsx";

export type CollectionPresentation = NonNullable<UiComponentContext["operations"][number]["collection"]>;
export type Detail = NonNullable<CollectionPresentation["detail"]>;

function hasProvenance(entity: Readonly<Record<string, unknown>>): boolean {
  const prov = record(entity.provenance);
  const keys = ["source", "commit", "verifiedAt", "verified_at", "origin"];
  return keys.some((k) => typeof entity[k] === "string" || typeof prov?.[k] === "string");
}

function FieldSection({
  context,
  name,
  value,
  format,
}: {
  readonly context: UiComponentContext;
  readonly name: string;
  readonly value: unknown;
  readonly format?: string;
}): ReactElement {
  const node = useMemo<UiComponentNode>(() => {
    const isFormatted = Boolean(format && typeof value === "string");
    const props: Record<string, unknown> = { title: name };
    if (isFormatted && format && typeof value === "string") {
      props.element = context.renderBlock(format, value);
    } else if (typeof value === "string") {
      props.description = value;
    } else {
      props.content = <Preformatted>{text(value)}</Preformatted>;
    }
    return { componentId: "ui.card", instanceId: `object-field-${name}`, props };
  }, [context, name, value, format]);
  return <SlotHost context={context} node={node} />;
}

export function ObjectFields({
  context,
  entity,
  skip,
  formats,
}: {
  readonly context: UiComponentContext;
  readonly entity: Readonly<Record<string, unknown>>;
  readonly skip: readonly (string | undefined)[];
  readonly formats: Readonly<Record<string, string>>;
}): ReactElement {
  return (
    <Stack gap={3}>
      {Object.entries(entity)
        .filter(([name]) => !skip.includes(name))
        .map(([name, value]) => {
          const format = Object.hasOwn(formats, name) ? formats[name] : undefined;
          return (
            <FieldSection key={name} context={context} name={name} value={value} {...(format ? { format } : {})} />
          );
        })}
    </Stack>
  );
}

export function ObjectProvenance({
  context,
  entity,
}: {
  readonly context: UiComponentContext;
  readonly entity: Readonly<Record<string, unknown>>;
}): ReactElement | null {
  const show = hasProvenance(entity);
  const node = useMemo<UiComponentNode>(
    () => ({
      componentId: "ui.provenance-badge",
      instanceId: "object-provenance",
      props: {
        ...(typeof entity.source === "string" ? { source: entity.source } : {}),
        ...(typeof entity.commit === "string" ? { commit: entity.commit } : {}),
        ...(typeof entity.verifiedAt === "string" ? { verifiedAt: entity.verifiedAt } : {}),
        ...(typeof entity.verified_at === "string" ? { verifiedAt: entity.verified_at } : {}),
      },
    }),
    [entity],
  );
  return show ? <SlotHost context={context} node={node} /> : null;
}

interface ObjectHeaderProps {
  readonly context: UiComponentContext;
  readonly operation: string;
  readonly label: string;
  readonly title: string;
  readonly status?: string;
  readonly canEdit: boolean;
  readonly editing: boolean;
  readonly onToggleEdit: () => void;
}

export function ObjectHeader(p: ObjectHeaderProps): ReactElement {
  const { context, operation, label, title, status, canEdit, editing, onToggleEdit } = p;
  const breadcrumbNode = useMemo<UiComponentNode>(
    () => ({
      componentId: "ui.breadcrumb",
      instanceId: `object-crumb-${operation}`,
      props: { items: [{ label: t("home"), href: "#" }, { label, path: ["collection", operation] }, { label: title }] },
    }),
    [operation, label, title],
  );
  return (
    <PageHeader>
      <SlotHost context={context} node={breadcrumbNode} />
      <InlineGroup gap={3} className="items-center justify-between">
        <InlineGroup gap={2} className="items-center">
          <PageTitle>{title}</PageTitle>
          {status ? <Badge>{status}</Badge> : null}
        </InlineGroup>
        {canEdit ? (
          <Button type="button" variant="outline" size="default" onClick={onToggleEdit}>
            {editing ? t("hide-editor") : t("edit")}
          </Button>
        ) : null}
      </InlineGroup>
    </PageHeader>
  );
}
