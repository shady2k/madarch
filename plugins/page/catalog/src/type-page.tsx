import type { ReactElement } from "react";
import {
  catalogTypeLocation,
  hashHref,
  type UiBadgeProps,
  type UiCollectionMessageProps,
  type UiComponentContext,
  type UiDefinitionListItem,
  type UiDefinitionListProps,
  type UiDiagramFrameProps,
  type UiInlineContentProps,
  type UiPageHeaderProps,
  type UiRecordHeaderProps,
  type UiTypographyProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { CatalogEntry } from "./model.ts";
import { groupRelations, type CatalogRelation } from "./presentation.ts";
import { FieldsList, TypeActions, TypeTrail } from "./record-parts.tsx";

function passportItems(entry: CatalogEntry): UiDefinitionListItem[] {
  return [
    { id: "area", label: t("passport-area"), value: entry.areaLabel },
    { id: "type", label: t("passport-type"), value: entry.prefix, mono: true },
    ...(entry.idPrefix ? [{ id: "prefix", label: t("passport-prefix"), value: entry.idPrefix, mono: true }] : []),
    ...(entry.keyFields?.length
      ? [{ id: "key", label: t("passport-key"), value: entry.keyFields.join(", "), mono: true }]
      : []),
    ...(entry.ownerRelation
      ? [{ id: "owner", label: t("passport-owner"), value: entry.ownerRelation, mono: true }]
      : []),
    ...(entry.count !== undefined ? [{ id: "records", label: t("passport-records"), value: String(entry.count) }] : []),
    { id: "fields", label: t("passport-fields"), value: String(entry.fields.length) },
    { id: "relations", label: t("passport-relations"), value: String(entry.relations.length) },
  ];
}

function TypePassport({
  context,
  entry,
}: {
  readonly context: UiComponentContext;
  readonly entry: CatalogEntry;
}): ReactElement {
  const items = passportItems(entry);
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  if (context.hasReactComponent?.("ui.definition-list") === true) {
    const DefinitionList = context.component<UiDefinitionListProps>("ui.definition-list");
    return (
      <section className="flex min-w-0 flex-col gap-2" data-testid="type-passport">
        <Header variant="section" titleStyle="sans" title={t("passport")} className="!mb-0" />
        <DefinitionList items={items} variant="compact" />
      </section>
    );
  }
  return (
    <section className="flex min-w-0 flex-col gap-2" data-testid="type-passport">
      <Header variant="section" titleStyle="sans" title={t("passport")} className="!mb-0" />
      <dl className="m-0 flex flex-wrap items-baseline gap-x-5 gap-y-1.5 rounded-[var(--radius-card)] border border-line bg-[var(--surface-subtle)] px-3 py-2 text-meta">
        {items.map((item) => (
          <div key={item.id} className="flex min-w-0 items-baseline gap-1.5">
            <dt className="shrink-0 text-muted">{String(item.label)}:</dt>
            <dd className={item.mono ? "m-0 break-all font-mono text-ink" : "m-0 break-words text-ink"}>
              {String(item.value)}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function relationRoleLabel(role: CatalogRelation["role"]): string | undefined {
  if (role === "required") return t("relation-required");
  if (role === "managed") return t("relation-managed");
  if (role === "key-only") return t("relation-key-only");
  return undefined;
}

function relationGroupTitle(id: "required" | "outgoing" | "incoming"): string {
  if (id === "required") return t("relations-required");
  if (id === "outgoing") return t("relations-outgoing");
  return t("relations-incoming");
}

interface RelationDisplayItem {
  readonly key: string;
  readonly label: string;
  readonly roleLabel?: string;
}

function relationDisplayItems(items: readonly CatalogRelation[]): readonly RelationDisplayItem[] {
  const seen = new Set<string>();
  const out: RelationDisplayItem[] = [];
  for (const rel of items) {
    const roleLabel = relationRoleLabel(rel.role);
    const labels = rel.targetTypes && rel.targetTypes.length > 0 ? rel.targetTypes : [rel.label];
    for (const label of labels) {
      const dedupeKey = `${label}:${roleLabel ?? ""}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      out.push({
        key: `${rel.id}:${rel.direction}:${label}:${roleLabel ?? ""}`,
        label,
        ...(roleLabel ? { roleLabel } : {}),
      });
    }
  }
  return out;
}

function RelationBadgesList({
  context,
  items,
}: {
  readonly context: UiComponentContext;
  readonly items: readonly RelationDisplayItem[];
}): ReactElement {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  if (!items.length) return <p className="m-0 text-meta text-muted">{t("relations-group-empty")}</p>;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {items.map((item) => (
        <div key={item.key} className="inline-flex flex-wrap items-center gap-1">
          <Badge variant="outline">{item.label}</Badge>
          {item.roleLabel ? <Badge variant="neutral">{item.roleLabel}</Badge> : null}
        </div>
      ))}
    </div>
  );
}

function RelationGroupCard({
  context,
  id,
  items,
}: {
  readonly context: UiComponentContext;
  readonly id: "required" | "outgoing" | "incoming";
  readonly items: readonly CatalogRelation[];
}): ReactElement {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const displayItems = relationDisplayItems(items);
  const inner = (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="text-meta font-semibold text-ink">{relationGroupTitle(id)}</span>
        <Badge variant="neutral">{displayItems.length}</Badge>
      </div>
      <RelationBadgesList context={context} items={displayItems} />
    </>
  );
  if (context.hasReactComponent?.("ui.card") === true) {
    const Card = context.component<{ readonly className?: string; readonly content?: unknown }>("ui.card");
    return (
      <div data-testid={`type-relations-${id}`} className="min-w-0">
        <Card className="h-full" content={inner} />
      </div>
    );
  }
  return (
    <div data-testid={`type-relations-${id}`} className="flex min-w-0 flex-col gap-2 rounded-[var(--radius-card)] p-3">
      {inner}
    </div>
  );
}

function RelationGroups({
  context,
  relations,
}: {
  readonly context: UiComponentContext;
  readonly relations: CatalogEntry["relations"];
}): ReactElement {
  if (!relations.length) {
    if (context.hasReactComponent?.("ui.collection-message") === true) {
      const Message = context.component<UiCollectionMessageProps>("ui.collection-message");
      return <Message kind="empty" text={t("no-relations")} />;
    }
    return <p className="m-0 text-small text-muted">{t("no-relations")}</p>;
  }
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 min-[741px]:grid-cols-3" data-testid="type-relation-groups">
      {groupRelations(relations).map((group) => (
        <RelationGroupCard key={group.id} context={context} id={group.id} items={group.items} />
      ))}
    </div>
  );
}

function SchemaDiagram({
  context,
  entry,
}: {
  readonly context: UiComponentContext;
  readonly entry: CatalogEntry;
}): ReactElement | null {
  if (!entry.schemaDiagram || context.hasReactComponent?.("ui.diagram-frame") !== true) return null;
  const Frame = context.component<UiDiagramFrameProps>("ui.diagram-frame");
  return (
    <section className="flex min-w-0 flex-col gap-2" data-testid="type-schema-diagram">
      <Frame
        title={t("schema-diagram")}
        format="mermaid"
        source={entry.schemaDiagram}
        {...(entry.schemaDiagrams && entry.schemaDiagrams.length > 0
          ? { engines: entry.schemaDiagrams, defaultEngine: "mermaid" }
          : {})}
      />
    </section>
  );
}

function TypeHeader({
  context,
  entry,
}: {
  readonly context: UiComponentContext;
  readonly entry: CatalogEntry;
}): ReactElement {
  const actions = TypeActions({ context, entry });
  const backHref = catalogTypeLocation(context.pages, entry.listOp)?.areaHref ?? hashHref("catalog");
  const trailItems = [{ label: t("title"), href: backHref }, { label: entry.label }];
  if (context.hasReactComponent?.("ui.record-header") === true) {
    const RecordHeader = context.component<UiRecordHeaderProps>("ui.record-header");
    return (
      <RecordHeader
        title={entry.label}
        titleStyle="sans"
        className="!mb-0"
        trail={trailItems}
        {...(actions ? { actions } : {})}
      />
    );
  }
  const trail = TypeTrail({ context, items: trailItems });
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  return (
    <Header
      title={entry.label}
      titleStyle="sans"
      className="!mb-0"
      {...(trail !== undefined ? { breadcrumbs: trail } : {})}
      {...(actions ? { actions } : {})}
    />
  );
}

export function CatalogTypePage({
  context,
  entry,
}: {
  readonly context: UiComponentContext;
  readonly entry: CatalogEntry;
}): ReactElement {
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const Typography = context.hasReactComponent?.("ui.typography")
    ? context.component<UiTypographyProps>("ui.typography")
    : undefined;
  const InlineContent = context.hasReactComponent?.("ui.inline-content")
    ? context.component<UiInlineContentProps>("ui.inline-content")
    : undefined;
  const about = InlineContent ? <InlineContent source={entry.about} inline /> : entry.about;
  return (
    <section className="cat-preview flex min-w-0 flex-col gap-5 text-body text-ink" data-testid="catalog-type-page">
      <div className="flex min-w-0 flex-col gap-3">
        <TypeHeader context={context} entry={entry} />
        {Typography ? (
          <Typography variant="paragraph" tone="secondary" className="m-0 max-w-[var(--prose)]">
            {about}
          </Typography>
        ) : (
          <p className="m-0 max-w-[var(--prose)] text-body text-secondary">{entry.about}</p>
        )}
      </div>
      <TypePassport context={context} entry={entry} />
      <section className="flex min-w-0 flex-col gap-2">
        <Header variant="section" titleStyle="sans" title={t("relations")} className="!mb-0" />
        <RelationGroups context={context} relations={entry.relations} />
      </section>
      <section className="flex min-w-0 flex-col gap-2">
        <Header variant="section" titleStyle="sans" title={t("fields")} className="!mb-0" />
        <FieldsList context={context} fields={entry.fields} />
      </section>
      {entry.schemaDiagram ? <SchemaDiagram context={context} entry={entry} /> : null}
    </section>
  );
}
