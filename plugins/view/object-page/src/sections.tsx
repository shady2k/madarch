import { ObjectStatements } from "./statements.tsx";
import { ObjectProvenance } from "./summary-card.tsx";
import { enumLabel } from "@madarch/contract-i18n";
import { fieldLabel, t } from "./messages.ts";
import { type ReactNode, type ReactElement } from "react";
import {
  hashHref,
  record,
  text,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiPageHeaderProps,
} from "@madarch/contract-ui";

export type CollectionPresentation = NonNullable<UiComponentContext["operations"][number]["collection"]>;
export type Detail = NonNullable<CollectionPresentation["detail"]>;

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

function ObjectFields(p: FieldsProps): ReactElement {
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

interface ObjectHeaderProps {
  readonly context: UiComponentContext;
  readonly operation: string;
  readonly label: string;
  readonly title: string;
  readonly status?: string;
  readonly canEdit: boolean;
  readonly editing: boolean;
  readonly onToggleEdit: () => void;
  readonly children?: ReactNode;
}

export function ObjectHeader(p: ObjectHeaderProps): ReactElement {
  const { context, operation, label, title, status, canEdit, editing, onToggleEdit, children } = p;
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
      data-title-scale={operation === "milestone.list" ? "project" : undefined}
      badge={status ? <Badge>{status}</Badge> : undefined}
      breadcrumbs={<Breadcrumb items={[{ label: t("home"), href: "#" }, { label }]} />}
      actions={
        <>
          <a href={returnHref(operation)}>{t("back-to-list")}</a>
          {actions}
        </>
      }
    >
      {children}
    </PageHeader>
  );
}

function returnHref(operation: string): string {
  const previous = new URLSearchParams(location.hash.split("?")[1]).get("return");
  return previous?.startsWith("#collection/") ? previous : hashHref("collection", operation);
}

export function ObjectDetails(p: FieldsProps & { id: string; revision: number }): ReactElement {
  const { actors, participants, steps } = p.entity;
  const Sequence = p.context.component("ui.sequence-view");
  return (
    <>
      <ObjectProvenance context={p.context} entity={p.entity} />
      {steps != null && (participants ?? actors) != null && (
        <Sequence participants={participants ?? actors} steps={steps} />
      )}
      <ObjectFields {...p} />
      <ObjectStatements context={p.context} id={p.id} revision={p.revision} />
    </>
  );
}

export async function linkedRecord(context: UiComponentContext, id: string) {
  const operation = matchingCollection(context, id);
  if (!operation) return;
  const { detail, label } = operation.collection;
  if (!detail || !context.operations.some(({ name }) => name === detail.operation)) return;
  const response = record(await context.invoke(detail.operation, { [detail.inputField]: id }, context.signal));
  const entity = detail.entityField ? record(response?.[detail.entityField]) : response;
  return entity
    ? { href: hashHref("collection", operation.name, id), title: objectTitle(entity, detail.titleField, label) }
    : undefined;
}

function matchingCollection(context: UiComponentContext, id: string) {
  const namedId = id.startsWith("tsk-") ? id.replace(/^tsk-/, "task-") : id;
  return context.operations
    .flatMap(({ name, collection }) =>
      collection && namedId.startsWith(name.replace(/\.list$/, "-")) ? [{ name, collection }] : [],
    )
    .sort((a, b) => b.name.length - a.name.length)[0];
}

export function objectTitle(
  entity: Readonly<Record<string, unknown>>,
  field: string | undefined,
  fallback: string,
): string {
  const title = entity[field ?? "title"] ?? entity.name;
  return typeof title === "string" && title.trim() ? title : fallback;
}
