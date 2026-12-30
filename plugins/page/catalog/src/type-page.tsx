import type { ReactElement } from "react";
import {
  type UiComponentContext,
  type UiDefinitionListItem,
  type UiDefinitionListProps,
  type UiInlineContentProps,
  type UiPageHeaderProps,
  type UiReadingLayoutProps,
  type UiRecordHeaderProps,
  type UiRelationRailGroup,
  type UiRelationRailProps,
  type UiSchemaViewProps,
  type UiTabsProps,
  type UiTypeAuthoringGuideProps,
  type UiTypographyProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { catalogTypeHref, entryHref, type CatalogEntry } from "./model.ts";
import { groupRelations } from "./presentation.ts";
import { FieldsList, TypeActions } from "./record-parts.tsx";

const TYPE_SECTION_CLASS = "flex min-w-0 flex-col gap-2";

function passportItems(entry: CatalogEntry): UiDefinitionListItem[] {
  return [
    { id: "area", label: t("passport-area"), value: entry.areaLabel },
    { id: "type", label: t("passport-type"), value: entry.prefix, mono: true },
    ...(entry.idPrefix ? [{ id: "prefix", label: t("passport-prefix"), value: entry.idPrefix, mono: true }] : []),
    ...(entry.keyFields?.length
      ? [{ id: "key", label: t("passport-key"), value: entry.keyFields.join(", "), mono: true }]
      : []),
    ...(entry.count !== undefined ? [{ id: "records", label: t("passport-records"), value: String(entry.count) }] : []),
    { id: "fields", label: t("passport-fields"), value: String(entry.fields.length) },
    { id: "relations", label: t("passport-relations"), value: String(entry.relations.length) },
  ];
}

function TypeMetadataRow({
  context,
  entry,
}: {
  readonly context: UiComponentContext;
  readonly entry: CatalogEntry;
}): ReactElement {
  const DefinitionList = context.component<UiDefinitionListProps>("ui.definition-list");
  const actions = TypeActions({ context, entry });
  return (
    <div
      className="flex min-w-0 flex-col gap-2 min-[741px]:flex-row min-[741px]:items-center min-[741px]:justify-between min-[741px]:gap-x-4"
      data-testid="type-passport"
    >
      <DefinitionList
        variant="compact"
        items={passportItems(entry)}
        className="min-w-0 flex-1 border-x-0 border-t-0 rounded-none bg-transparent px-0 py-1.5"
      />
      {actions ? <div className="shrink-0 self-start min-[741px]:self-auto">{actions}</div> : null}
    </div>
  );
}

function relationGroupTitle(id: "required" | "outgoing" | "incoming"): string {
  if (id === "required") return t("relations-required");
  if (id === "outgoing") return t("relations-outgoing");
  return t("relations-incoming");
}

function toRailGroups(
  entry: CatalogEntry,
  entriesByPrefix: ReadonlyMap<string, CatalogEntry> | undefined,
  pages: UiComponentContext["pages"],
): readonly UiRelationRailGroup[] {
  return groupRelations(entry.relations).map((group) => ({
    id: group.id,
    title: relationGroupTitle(group.id),
    empty: group.id === "required" ? t("relations-required-empty") : t("relations-group-empty"),
    items: group.items.map((rel) => {
      const targetHref = catalogTypeHref(pages, entriesByPrefix?.get(rel.target.prefix));
      const roleLabels = [
        ...(rel.required ? [t("relation-required")] : []),
        ...(rel.managed ? [t("relation-managed")] : []),
        ...(rel.keyOnly ? [t("relation-key-only")] : []),
      ];
      return {
        key: JSON.stringify([rel.from, rel.id, rel.to, rel.direction]),
        predicate: rel.label,
        targetLabel: rel.target.label,
        ...(targetHref ? { targetHref } : {}),
        direction: rel.direction,
        ...(roleLabels.length ? { roleLabels } : {}),
      };
    }),
  }));
}

function TypeHeader({
  context,
  entry,
}: {
  readonly context: UiComponentContext;
  readonly entry: CatalogEntry;
}): ReactElement {
  const backHref = catalogTypeHref(context.pages, entry);
  const backRootHref = backHref ? backHref.split("?")[0] : "#catalog";
  const recordsHref = entryHref(entry);
  const trailItems = [{ label: t("title"), href: backRootHref ?? "#catalog" }, { label: entry.label }];
  const RecordHeader = context.component<UiRecordHeaderProps>("ui.record-header");
  const Tabs = context.hasReactComponent?.("ui.tabs") ? context.component<UiTabsProps>("ui.tabs") : undefined;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <RecordHeader title={entry.label} titleStyle="sans" className="!mb-0" trail={trailItems} />
      {Tabs && recordsHref ? (
        <Tabs
          items={[
            { id: "records", label: t("tab-records"), href: recordsHref },
            { id: "about", label: t("tab-about"), active: true },
          ]}
          activeId="about"
          testId="type-page-tabs"
        />
      ) : null}
    </div>
  );
}

function TypeAboutText({
  context,
  aboutText,
}: {
  readonly context: UiComponentContext;
  readonly aboutText: string;
}): ReactElement {
  const Typography = context.component<UiTypographyProps>("ui.typography");
  const InlineContent = context.component<UiInlineContentProps>("ui.inline-content");
  return (
    <Typography variant="paragraph" tone="secondary" className="m-0 max-w-[var(--prose)] leading-snug">
      <InlineContent source={aboutText} inline />
    </Typography>
  );
}

function resolveDiagramEngines(
  context: UiComponentContext,
  entry: CatalogEntry,
  entriesByPrefix: ReadonlyMap<string, CatalogEntry> | undefined,
): UiSchemaViewProps["diagramEngines"] {
  if (!entry.schemaDiagrams || entry.schemaDiagrams.length === 0) return undefined;
  return entry.schemaDiagrams.map((engine) => ({
    ...engine,
    ...(engine.relationGroups?.length
      ? {
          relationGroups: engine.relationGroups.map((group) => ({
            ...group,
            targets: group.targets.map((target) => {
              const href = catalogTypeHref(context.pages, entriesByPrefix?.get(target.prefix));
              return { id: target.id, label: target.label, ...(href ? { href } : {}) };
            }),
          })),
        }
      : {}),
  }));
}

function TypeSchemaSection({
  context,
  entry,
  entriesByPrefix,
}: {
  readonly context: UiComponentContext;
  readonly entry: CatalogEntry;
  readonly entriesByPrefix?: ReadonlyMap<string, CatalogEntry>;
}): ReactElement | null {
  if (!entry.schemaDiagram || context.hasReactComponent?.("ui.schema-view") !== true) return null;
  const SchemaView = context.component<UiSchemaViewProps>("ui.schema-view");
  const diagramEngines = resolveDiagramEngines(context, entry, entriesByPrefix);
  return (
    <SchemaView
      diagram={entry.schemaDiagram}
      diagramTitle={t("schema-diagram")}
      diagramFormat="mermaid"
      onActivate={({ type, id }) => {
        if (type !== "node") return;
        const prefix = entry.schemaNodePrefixes?.get(id);
        const href = prefix ? catalogTypeHref(context.pages, entriesByPrefix?.get(prefix)) : undefined;
        if (href) window.location.hash = href;
      }}
      {...(diagramEngines ? { diagramEngines, diagramDefaultEngine: "mermaid" } : {})}
    />
  );
}

function toAuthoringGuideProps(entry: CatalogEntry, schemaNode: ReactElement | null): UiTypeAuthoringGuideProps {
  const guide = entry.authoringGuide;
  const sources = (entry.catalogSources ?? []).map((source) => ({
    id: source.id,
    title: source.document,
    ...(source.href ? { href: source.href } : {}),
    ...(source.details ? { description: source.details } : {}),
    note: [
      t(source.kind === "defined" ? "source-defined" : "source-adapted"),
      source.internal ? t("source-internal") : undefined,
    ]
      .filter(Boolean)
      .join(" · "),
  }));
  return {
    ...(guide?.avoid.length ? { avoid: guide.avoid } : {}),
    ...(guide?.example ? { example: guide.example } : {}),
    ...(schemaNode ? { schema: schemaNode } : {}),
    ...(sources.length ? { sources } : {}),
    avoidTitle: t("authoring-avoid"),
    exampleTitle: t("authoring-example"),
    sourcesTitle: t("type-sources"),
    testId: "catalog-authoring-guide",
    sourcesTestId: "catalog-type-sources",
  };
}

export function CatalogTypePage({
  context,
  entry,
  allEntries,
}: {
  readonly context: UiComponentContext;
  readonly entry: CatalogEntry;
  readonly allEntries?: readonly CatalogEntry[];
}): ReactElement {
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const ReadingLayout = context.component<UiReadingLayoutProps>("ui.reading-layout");
  const RelationRail = context.component<UiRelationRailProps>("ui.relation-rail");
  const AuthoringGuide = context.component<UiTypeAuthoringGuideProps>("ui.type-authoring-guide");
  const entriesByPrefix = allEntries ? new Map(allEntries.map((item) => [item.prefix, item])) : undefined;
  const schemaNode = TypeSchemaSection({ context, entry, ...(entriesByPrefix ? { entriesByPrefix } : {}) });
  const guideProps = toAuthoringGuideProps(entry, schemaNode);
  const hasGuide = Boolean(
    guideProps.avoid?.length || guideProps.example || guideProps.schema || guideProps.sources?.length,
  );
  const railGroups = toRailGroups(entry, entriesByPrefix, context.pages);

  return (
    <section className="min-w-0" data-testid="catalog-type-page">
      <ReadingLayout
        main={
          <>
            <div className={TYPE_SECTION_CLASS}>
              <TypeHeader context={context} entry={entry} />
              <TypeAboutText context={context} aboutText={entry.about} />
              <TypeMetadataRow context={context} entry={entry} />
            </div>
            <section className={TYPE_SECTION_CLASS}>
              <Header variant="section" titleStyle="sans" title={t("fields")} className="!mb-0" />
              <FieldsList
                context={context}
                fields={entry.fields}
                {...(entry.authoringGuide?.hints ? { hints: entry.authoringGuide.hints } : {})}
              />
            </section>
          </>
        }
        after={hasGuide ? <AuthoringGuide {...guideProps} /> : undefined}
        aside={
          <RelationRail
            title={t("relations")}
            expandLabel={t("relations-toggle-label")}
            collapseLabel={t("relations-hide")}
            groups={railGroups}
            testId="catalog-relation-rail"
          />
        }
      />
    </section>
  );
}
