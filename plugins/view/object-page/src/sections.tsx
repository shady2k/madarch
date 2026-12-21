import { enumLabel } from "@madarch/contract-i18n";
import { t } from "./messages.ts";
import { type ReactElement } from "react";
import {
  record,
  text,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiPageHeaderProps,
} from "@madarch/contract-ui";

export type CollectionPresentation = NonNullable<UiComponentContext["operations"][number]["collection"]>;
export type Detail = NonNullable<CollectionPresentation["detail"]>;

function hasProvenance(entity: Readonly<Record<string, unknown>>): boolean {
  const prov = record(entity.provenance);
  const keys = ["source", "commit", "verifiedAt", "verified_at", "origin"];
  return keys.some((k) => typeof entity[k] === "string" || typeof prov?.[k] === "string");
}

const FIELD_LABELS = new Map<string, () => string>([
  ["status", () => t("field-status")],
  ["priority", () => t("field-priority")],
  ["kind", () => t("field-kind")],
  ["name", () => t("field-name")],
  ["title", () => t("field-title")],
  ["description", () => t("field-description")],
  ["body", () => t("field-body")],
  ["summary", () => t("field-summary")],
  ["context", () => t("field-context")],
  ["decision", () => t("field-decision")],
  ["consequences", () => t("field-consequences")],
  ["rationale", () => t("field-rationale")],
  ["statement", () => t("field-statement")],
  ["criterion", () => t("field-criterion")],
  ["goal", () => t("field-goal")],
  ["preconditions", () => t("field-preconditions")],
  ["postconditions", () => t("field-postconditions")],
]);

function fieldLabel(name: string): string | undefined {
  return FIELD_LABELS.get(name)?.();
}

interface FieldsProps {
  readonly context: UiComponentContext;
  readonly entity: Readonly<Record<string, unknown>>;
  readonly skip: readonly (string | undefined)[];
  readonly metadata: CollectionPresentation;
  readonly owner: string;
}

function FormattedFields({
  context,
  fields,
}: {
  readonly context: UiComponentContext;
  readonly fields: readonly { name: string; format: string; source: string }[];
}): ReactElement {
  const ReadingContent = context.component("ui.reading-content");
  const DiagramFrame = context.component("ui.diagram-frame");
  return (
    <>
      {fields.map(({ name, format, source }) => (
        <section key={name} className="max-w-[var(--prose)]">
          <h2 className="text-section">{fieldLabel(name) ?? t("formatted-content")}</h2>
          {format === "mermaid" ? (
            <DiagramFrame title={fieldLabel(name) ?? t("formatted-content")} format={format} source={source} />
          ) : (
            <ReadingContent source={source} format={format} />
          )}
        </section>
      ))}
    </>
  );
}

function classifyFields(p: FieldsProps) {
  const { entity, skip, metadata, owner } = p;
  const readable = Object.entries(entity).filter(([name]) => !skip.includes(name));
  const formatted: { name: string; format: string; source: string }[] = [];
  const items: { id: string; label: string; value: string }[] = [];
  const technical: Record<string, unknown> = {};
  for (const [name, value] of readable) {
    const format = metadata.fields?.[name];
    const label = fieldLabel(name);
    if (format && typeof value === "string") formatted.push({ name, format, source: value });
    else if (label && typeof value === "string")
      items.push({ id: name, label, value: enumLabel(owner, metadata.locales, value) });
    else technical[name] = value;
  }
  return { items, formatted, technical };
}

export function ObjectFields(p: FieldsProps): ReactElement {
  const { context } = p;
  const Disclosure = context.component("ui.disclosure");
  const DefinitionList = context.component("ui.definition-list");
  const { items, formatted, technical } = classifyFields(p);
  return (
    <div className="flex flex-col gap-3">
      {items.length ? <DefinitionList items={items} /> : null}
      <FormattedFields context={context} fields={formatted} />
      {Object.keys(technical).length ? (
        <Disclosure label={t("technical-details")}>
          <pre className="m-0 overflow-x-auto font-mono text-small text-ink">{text(technical)}</pre>
        </Disclosure>
      ) : null}
    </div>
  );
}

export function ObjectProvenance({
  context,
  entity,
}: {
  readonly context: UiComponentContext;
  readonly entity: Readonly<Record<string, unknown>>;
}): ReactElement | null {
  if (!hasProvenance(entity)) return null;
  const ProvenanceBadge = context.component("ui.provenance-badge");
  const provenance = { ...record(entity.provenance), ...entity };
  return (
    <ProvenanceBadge
      source={provenance.source}
      commit={provenance.commit}
      verifiedAt={provenance.verifiedAt}
      verified_at={provenance.verified_at}
    />
  );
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
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const Button = context.component<UiButtonProps>("ui.button");
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Breadcrumb = context.component("ui.breadcrumb");
  const actions = canEdit ? (
    <Button type="button" variant="outline" size="default" onClick={onToggleEdit}>
      {editing ? t("hide-editor") : t("edit")}
    </Button>
  ) : undefined;
  return (
    <PageHeader
      title={title}
      badge={status ? <Badge>{status}</Badge> : undefined}
      breadcrumbs={
        <Breadcrumb
          items={[{ label: t("home"), href: "#" }, { label, path: ["collection", operation] }, { label: title }]}
        />
      }
      actions={actions}
    />
  );
}
