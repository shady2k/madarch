import { linkFieldItems, type InlineLinkMap } from "./inline-links.tsx";
import { ObjectStatements } from "./statements.tsx";
import { displayLabel, t } from "./messages.ts";
import { returnHref } from "./return-href.ts";
import { classifyEntityFields, SystemMetadataStrip, TagBadges } from "./field-format.tsx";
import { type ReactNode, type ReactElement } from "react";
import {
  record,
  text,
  type UiBadgeProps,
  type UiBadgeVariant,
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
  readonly schema?: { readonly fields: readonly { readonly name: string; readonly kind: string }[] } | null;
  readonly inlineLinks?: InlineLinkMap;
}

const SECTION_HEADING =
  "m-0 text-h2 font-semibold leading-[var(--fs-h2-line)] text-ink [font-family:var(--font-serif)]";
function statusVariant(key: string | undefined, variants?: Readonly<Record<string, UiBadgeVariant>>): UiBadgeVariant {
  const mapped = key ? variants?.[key.trim().toLowerCase()] : undefined;
  return mapped === "code" || mapped === "attention" ? mapped : "proc";
}

function FormattedFields(p: {
  readonly context: UiComponentContext;
  readonly fields: readonly { name: string; format: string; source: string }[];
  readonly labelFor: (name: string) => string;
}): ReactElement {
  const ReadingContent = p.context.component("ui.reading-content");
  const DiagramFrame = p.context.component("ui.diagram-frame");
  const Sequence = p.context.component("ui.sequence-view");
  return (
    <>
      {p.fields.map(({ name, format, source }) => (
        <section
          key={name}
          className={format === "mermaid" || format === "sequence" ? "min-w-0" : "max-w-[var(--prose)]"}
        >
          <h2 className={SECTION_HEADING}>{p.labelFor(name)}</h2>
          {format === "mermaid" ? (
            <DiagramFrame title={p.labelFor(name)} format={format} source={source} />
          ) : format === "sequence" ? (
            <Sequence source={source} />
          ) : (
            <ReadingContent source={source} format={format} />
          )}
        </section>
      ))}
    </>
  );
}

function ObjectFields(p: FieldsProps): ReactElement {
  const { context } = p;
  const Disclosure = context.component("ui.disclosure");
  const DefinitionList = context.component("ui.definition-list");
  const { items, system, tags, formatted, technical } = classifyEntityFields(p);
  const linkedItems = linkFieldItems(items, p.inlineLinks);
  return (
    <div className="flex flex-col gap-3">
      <TagBadges context={context} tags={tags} label={displayLabel("tags", p)} />
      {linkedItems.length ? <DefinitionList items={linkedItems} /> : null}
      <FormattedFields
        context={context}
        fields={formatted}
        labelFor={(name) => displayLabel(name, p, t("formatted-content"))}
      />
      {system.length ? (
        <Disclosure label={t("record-details")}>
          <SystemMetadataStrip context={context} items={system} />
        </Disclosure>
      ) : null}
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
  readonly lead?: ReactNode;
  readonly status?: string;
  readonly statusKey?: string;
  readonly statusVariants?: Readonly<Record<string, UiBadgeVariant>>;
  readonly canEdit: boolean;
  readonly editing: boolean;
  readonly onToggleEdit: () => void;
  readonly children?: ReactNode;
  readonly extensionActions?: ReactNode;
}

export function ObjectHeader(p: ObjectHeaderProps): ReactElement {
  const { context, operation, label, title, status, statusKey, canEdit, editing, onToggleEdit, children } = p;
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
      variant="entity"
      title={title}
      {...(p.lead ? { lead: p.lead } : {})}
      badgePosition="above"
      badge={status ? <Badge variant={statusVariant(statusKey, p.statusVariants)}>{status}</Badge> : undefined}
      breadcrumbs={<Breadcrumb items={[{ label: t("home"), href: "#" }, { label }]} />}
      actions={
        <>
          <a href={returnHref(context, operation)}>{t("back-to-list")}</a>
          {actions}
          {p.extensionActions}
        </>
      }
    >
      {children}
    </PageHeader>
  );
}

export function ObjectDetails(p: FieldsProps & { id: string; revision: number }): ReactElement {
  const hasComp = p.context.hasReactComponent;
  const canShowStatements = Boolean(hasComp?.("ui.evidence-panel") && hasComp("ui.statement-link"));
  return (
    <>
      <ObjectProvenance context={p.context} entity={p.entity} />
      <ObjectFields {...p} />
      {canShowStatements ? <ObjectStatements context={p.context} id={p.id} revision={p.revision} /> : null}
    </>
  );
}

const PROVENANCE_KEYS: readonly string[] = ["source", "commit", "verifiedAt", "verified_at", "origin"];

function hasProvenance(entity: Readonly<Record<string, unknown>>): boolean {
  const prov = record(entity.provenance);
  return PROVENANCE_KEYS.some((k) => typeof entity[k] === "string" || typeof prov?.[k] === "string");
}

function ObjectProvenance(p: {
  readonly context: UiComponentContext;
  readonly entity: Readonly<Record<string, unknown>>;
}): ReactElement | null {
  if (!hasProvenance(p.entity)) return null;
  const ProvenanceBadge = p.context.component("ui.provenance-badge");
  const prov: Record<string, unknown> = { ...record(p.entity.provenance), ...p.entity };
  return <ProvenanceBadge {...Object.fromEntries(PROVENANCE_KEYS.slice(0, 4).map((k) => [k, prov[k]]))} />;
}

const TITLE_FALLBACKS = ["title", "name"] as const;

export function objectTitle(entity: Readonly<Record<string, unknown>>, field: string | undefined, fb: string): string {
  const keys = field ? [field, ...TITLE_FALLBACKS] : TITLE_FALLBACKS;
  for (const key of keys) {
    const value = entity[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return fb;
}
