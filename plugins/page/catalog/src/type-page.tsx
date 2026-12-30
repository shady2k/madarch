import { useState, type ReactElement } from "react";
import {
  type UiBadgeProps,
  type UiButtonProps,
  type UiCollectionMessageProps,
  type UiComponentContext,
  type UiDefinitionListItem,
  type UiDefinitionListProps,
  type UiSchemaViewProps,
  type UiTypeAuthoringGuideProps,
  type UiInlineContentProps,
  type UiPageHeaderProps,
  type UiRecordHeaderProps,
  type UiTabsProps,
  type UiTypographyProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { catalogTypeHref, entryHref, type CatalogEntry } from "./model.ts";
import { groupRelations, type CatalogRelation } from "./presentation.ts";
import { FieldsList, TypeActions } from "./record-parts.tsx";

const RELATION_PREVIEW_LIMIT = 5;
const MOBILE_RELATION_PREVIEW_LIMIT = 4;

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
  const items = passportItems(entry);
  const actions = TypeActions({ context, entry });
  return (
    <div
      className="flex min-w-0 flex-col gap-1 border-b border-line pb-1.5 min-[741px]:flex-row min-[741px]:items-center min-[741px]:justify-between min-[741px]:gap-x-4 min-[741px]:gap-y-1"
      data-testid="type-passport"
    >
      <dl className="m-0 flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5 text-[11px] leading-snug min-[741px]:flex-1 min-[741px]:gap-x-4 min-[741px]:text-meta">
        {items.map((item) => (
          <div key={item.id} className="flex min-w-0 max-w-full items-baseline gap-1">
            <dt className="shrink-0 whitespace-nowrap text-muted">{String(item.label)}:</dt>
            <dd className={item.mono ? "m-0 break-all font-mono text-ink min-[741px]:break-words" : "m-0 text-ink"}>
              {String(item.value)}
            </dd>
          </div>
        ))}
      </dl>
      {actions ? <div className="shrink-0 self-start min-[741px]:self-auto">{actions}</div> : null}
    </div>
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
  readonly href?: string;
  readonly roleLabel?: string;
}

function relationTargetsOf(rel: CatalogRelation): readonly { readonly prefix?: string; readonly label: string }[] {
  if (rel.targets?.length) return rel.targets;
  return (rel.targetTypes ?? []).map((label) => ({ label }));
}

function toRelationDisplayItem(
  rel: CatalogRelation,
  target: { readonly prefix?: string; readonly label: string },
  roleLabel: string | undefined,
  entriesByPrefix: ReadonlyMap<string, CatalogEntry> | undefined,
  pages: UiComponentContext["pages"],
): RelationDisplayItem {
  const token = target.prefix ?? target.label;
  const href = target.prefix ? catalogTypeHref(pages, entriesByPrefix?.get(target.prefix)) : undefined;
  return {
    key: `${rel.id}:${rel.direction}:${token}:${roleLabel ?? ""}`,
    label: target.label,
    ...(href ? { href } : {}),
    ...(roleLabel ? { roleLabel } : {}),
  };
}

function relationDisplayItems(
  items: readonly CatalogRelation[],
  entriesByPrefix: ReadonlyMap<string, CatalogEntry> | undefined,
  pages: UiComponentContext["pages"],
): readonly RelationDisplayItem[] {
  const seen = new Set<string>();
  const out: RelationDisplayItem[] = [];
  for (const rel of items) {
    const roleLabel = relationRoleLabel(rel.role);
    for (const target of relationTargetsOf(rel)) {
      const dedupeKey = `${target.prefix ?? target.label}:${roleLabel ?? ""}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      out.push(toRelationDisplayItem(rel, target, roleLabel, entriesByPrefix, pages));
    }
  }
  return out;
}

const RELATION_LINK_CLASS =
  "min-w-0 max-w-full justify-start truncate text-left text-meta font-normal leading-[18px] !text-ink hover:!text-ink";

function RelationItemRow({
  context,
  item,
  hiddenMobile,
}: {
  readonly context: UiComponentContext;
  readonly item: RelationDisplayItem;
  readonly hiddenMobile: boolean;
}): ReactElement {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const Button = context.component<UiButtonProps>("ui.button");
  const rowClass = hiddenMobile
    ? "hidden min-w-0 items-center justify-between gap-2 text-meta leading-[18px] min-[741px]:flex"
    : "flex min-w-0 items-center justify-between gap-2 text-meta leading-[18px]";
  return (
    <li className={rowClass}>
      {item.href ? (
        <Button href={item.href} variant="link" underline="hover" size="content" className={RELATION_LINK_CLASS}>
          {item.label}
        </Button>
      ) : (
        <span className="min-w-0 truncate text-ink">{item.label}</span>
      )}
      {item.roleLabel ? (
        <span className="shrink-0">
          <Badge variant="neutral">{item.roleLabel}</Badge>
        </span>
      ) : null}
    </li>
  );
}

function RelationItemsList({
  context,
  items,
  expanded,
}: {
  readonly context: UiComponentContext;
  readonly items: readonly RelationDisplayItem[];
  readonly expanded: boolean;
}): ReactElement {
  if (!items.length) return <p className="m-0 text-meta text-muted">{t("relations-group-empty")}</p>;
  return (
    <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
      {items.map((item, index) => (
        <RelationItemRow
          key={item.key}
          context={context}
          item={item}
          hiddenMobile={!expanded && index >= MOBILE_RELATION_PREVIEW_LIMIT}
        />
      ))}
    </ul>
  );
}

const RELATION_COL_CLASS =
  "-m-4 flex min-w-0 flex-col gap-1 px-2.5 py-1.5 min-[741px]:gap-1 min-[741px]:px-3 min-[741px]:py-1.5";
const TYPE_PAGE_CLASS = "cat-preview flex min-w-0 flex-col gap-1.5 text-body text-ink min-[741px]:gap-2";
const TYPE_SECTION_CLASS = "flex min-w-0 flex-col gap-0.5 min-[741px]:gap-1";

function RelationGroupToggle({
  context,
  id,
  count,
  expanded,
  onToggle,
}: {
  readonly context: UiComponentContext;
  readonly id: "required" | "outgoing" | "incoming";
  readonly count: number;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const cls =
    "h-auto self-start !px-0 py-0 text-[11px] font-medium leading-tight text-secondary hover:text-ink min-[741px]:text-meta";
  return (
    <Button
      variant="ghost"
      size="content"
      className={cls}
      data-testid={`type-relations-${id}-toggle`}
      onClick={onToggle}
    >
      {expanded ? t("relations-collapse") : t("relations-show-all", { count })}
    </Button>
  );
}

function RelationGroupColumn(p: {
  readonly context: UiComponentContext;
  readonly id: "required" | "outgoing" | "incoming";
  readonly items: readonly CatalogRelation[];
  readonly entriesByPrefix?: ReadonlyMap<string, CatalogEntry>;
}): ReactElement {
  const [expanded, setExpanded] = useState(false);
  const Badge = p.context.component<UiBadgeProps>("ui.badge");
  const displayItems = relationDisplayItems(p.items, p.entriesByPrefix, p.context.pages);
  const overflow = displayItems.length > RELATION_PREVIEW_LIMIT;
  const mobileOverflow = displayItems.length > MOBILE_RELATION_PREVIEW_LIMIT;
  const visible = overflow && !expanded ? displayItems.slice(0, RELATION_PREVIEW_LIMIT) : displayItems;
  const toggle = mobileOverflow ? (
    <RelationGroupToggle
      context={p.context}
      id={p.id}
      count={displayItems.length}
      expanded={expanded}
      onToggle={() => {
        setExpanded((value) => !value);
      }}
    />
  ) : null;
  return (
    <div data-testid={`type-relations-${p.id}`} className={RELATION_COL_CLASS}>
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-meta font-semibold text-ink">{relationGroupTitle(p.id)}</span>
        <span className="shrink-0">
          <Badge variant="neutral">{displayItems.length}</Badge>
        </span>
      </div>
      <RelationItemsList context={p.context} items={visible} expanded={expanded} />
      {toggle ? <div className={overflow ? "flex pt-0.5" : "flex pt-0.5 min-[741px]:hidden"}>{toggle}</div> : null}
    </div>
  );
}

function RelationGroups({
  context,
  relations,
  entriesByPrefix,
}: {
  readonly context: UiComponentContext;
  readonly relations: CatalogEntry["relations"];
  readonly entriesByPrefix?: ReadonlyMap<string, CatalogEntry>;
}): ReactElement {
  if (!relations.length) {
    if (context.hasReactComponent?.("ui.collection-message") === true) {
      const Message = context.component<UiCollectionMessageProps>("ui.collection-message");
      return <Message kind="empty" text={t("no-relations")} />;
    }
    return <p className="m-0 text-small text-muted">{t("no-relations")}</p>;
  }
  const Card = context.component("ui.card");
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 min-[741px]:grid-cols-3" data-testid="type-relation-groups">
      {groupRelations(relations).map((group) => (
        <Card
          key={group.id}
          className="overflow-hidden"
          content={
            <RelationGroupColumn
              context={context}
              id={group.id}
              items={group.items}
              {...(entriesByPrefix ? { entriesByPrefix } : {})}
            />
          }
        />
      ))}
    </div>
  );
}

function TypeTabs({
  context,
  entry,
}: {
  readonly context: UiComponentContext;
  readonly entry: CatalogEntry;
}): ReactElement | null {
  if (context.hasReactComponent?.("ui.tabs") !== true) return null;
  const Tabs = context.component<UiTabsProps>("ui.tabs");
  const recordsHref = entryHref(entry);
  const items = [
    ...(recordsHref ? [{ id: "records", label: t("records"), href: recordsHref }] : []),
    { id: "about", label: t("about-type"), active: true },
  ];
  return (
    <Tabs
      items={items}
      activeId="about"
      testId="type-page-tabs"
      label={entry.label}
      compact
      className="min-[741px]:border-b-0"
    />
  );
}

function TypeHeader({
  context,
  entry,
}: {
  readonly context: UiComponentContext;
  readonly entry: CatalogEntry;
}): ReactElement {
  const tabs = TypeTabs({ context, entry });
  const headerNode =
    context.hasReactComponent?.("ui.record-header") === true
      ? (() => {
          const RecordHeader = context.component<UiRecordHeaderProps>("ui.record-header");
          return <RecordHeader title={entry.label} titleStyle="sans" className="!mb-0 shrink-0" />;
        })()
      : (() => {
          const Header = context.component<UiPageHeaderProps>("ui.page-header");
          return <Header title={entry.label} titleStyle="sans" className="!mb-0 shrink-0" inlineActions />;
        })();
  return (
    <div className="flex min-w-0 flex-col gap-1 min-[741px]:flex-row min-[741px]:items-center min-[741px]:justify-between min-[741px]:gap-3">
      {headerNode}
      {tabs}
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
  const Typography = context.hasReactComponent?.("ui.typography")
    ? context.component<UiTypographyProps>("ui.typography")
    : undefined;
  const InlineContent = context.hasReactComponent?.("ui.inline-content")
    ? context.component<UiInlineContentProps>("ui.inline-content")
    : undefined;
  const about = InlineContent ? <InlineContent source={aboutText} inline /> : aboutText;
  if (Typography) {
    return (
      <Typography variant="paragraph" tone="secondary" className="m-0 max-w-[var(--prose)] leading-snug">
        {about}
      </Typography>
    );
  }
  return <p className="m-0 max-w-[var(--prose)] text-body leading-snug text-secondary">{aboutText}</p>;
}

function TypeSources({ context, entry }: { readonly context: UiComponentContext; readonly entry: CatalogEntry }) {
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const Button = context.component<UiButtonProps>("ui.button");
  if (!entry.catalogSources?.length) return null;
  return (
    <section className={TYPE_SECTION_CLASS} data-testid="catalog-type-sources">
      <Header variant="section" titleStyle="sans" title={t("type-sources")} className="!mb-0" />
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {entry.catalogSources.map((source) => (
          <li key={source.id} className="min-w-0 break-words">
            {source.href ? (
              <Button href={source.href} variant="link" size="content" target="_blank" rel="noopener noreferrer">
                {source.document}
              </Button>
            ) : (
              source.document
            )}
            <p className="m-0 text-meta text-muted">
              {[
                source.details,
                t(source.kind === "defined" ? "source-defined" : "source-adapted"),
                source.internal ? t("source-internal") : undefined,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function authoringHintLabel(entry: CatalogEntry, path: string): string {
  return entry.authoringGuideLabels?.[path] ?? entry.fields.find((field) => field.name === path)?.label ?? path;
}

function toAuthoringGuideProps(entry: CatalogEntry): UiTypeAuthoringGuideProps {
  const guide = entry.authoringGuide;
  const fillTips = guide
    ? Object.entries(guide.hints).map(([path, description]) => ({
        id: path,
        label: authoringHintLabel(entry, path),
        description,
      }))
    : [];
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
    ...(fillTips.length ? { fillTips } : {}),
    ...(guide?.avoid.length ? { avoid: guide.avoid } : {}),
    ...(guide?.example ? { example: guide.example } : {}),
    ...(sources.length ? { sources } : {}),
    fillTitle: t("how-to-fill"),
    avoidTitle: t("authoring-avoid"),
    exampleTitle: t("authoring-example"),
    sourcesTitle: t("type-sources"),
    testId: "catalog-authoring-guide",
    sourcesTestId: "catalog-type-sources",
  };
}

function TypeAuthoringGuide({
  context,
  entry,
  guide,
}: {
  readonly context: UiComponentContext;
  readonly entry: CatalogEntry;
  readonly guide: NonNullable<CatalogEntry["authoringGuide"]>;
}): ReactElement {
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const DefinitionList = context.component<UiDefinitionListProps>("ui.definition-list");
  return (
    <section className={TYPE_SECTION_CLASS} data-testid="catalog-authoring-guide">
      <Header variant="section" titleStyle="sans" title={t("how-to-fill")} className="!mb-0" />
      <DefinitionList
        items={Object.entries(guide.hints).map(([path, hint]) => ({
          id: path,
          label: authoringHintLabel(entry, path),
          value: hint,
        }))}
      />
      <Header variant="section" titleStyle="sans" title={t("authoring-avoid")} className="!mb-0" />
      <ul className="m-0 flex min-w-0 list-disc flex-col gap-1 ps-5">
        {guide.avoid.map((text) => (
          <li key={text}>
            <TypeAboutText context={context} aboutText={text} />
          </li>
        ))}
      </ul>
      <Header variant="section" titleStyle="sans" title={t("authoring-example")} className="!mb-0" />
      <TypeAboutText context={context} aboutText={guide.example} />
    </section>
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
  const entriesByPrefix = allEntries ? new Map(allEntries.map((item) => [item.prefix, item])) : undefined;
  return (
    <section className={TYPE_PAGE_CLASS} data-testid="catalog-type-page">
      <div className={TYPE_SECTION_CLASS}>
        <TypeHeader context={context} entry={entry} />
        <TypeAboutText context={context} aboutText={entry.about} />
        <TypeMetadataRow context={context} entry={entry} />
      </div>
      <section className={TYPE_SECTION_CLASS}>
        <Header variant="section" titleStyle="sans" title={t("relations")} className="!mb-0" />
        <RelationGroups
          context={context}
          relations={entry.relations}
          {...(entriesByPrefix ? { entriesByPrefix } : {})}
        />
      </section>
      <section className={TYPE_SECTION_CLASS}>
        <Header variant="section" titleStyle="sans" title={t("fields")} className="!mb-0" />
        <FieldsList context={context} fields={entry.fields} />
      </section>
      {(entry.authoringGuide || entry.catalogSources?.length) &&
      context.hasReactComponent?.("ui.type-authoring-guide") === true ? (
        (() => {
          const Guide = context.component<UiTypeAuthoringGuideProps>("ui.type-authoring-guide");
          return <Guide {...toAuthoringGuideProps(entry)} />;
        })()
      ) : (
        <>
          {entry.authoringGuide ? (
            <TypeAuthoringGuide context={context} entry={entry} guide={entry.authoringGuide} />
          ) : null}
          <TypeSources context={context} entry={entry} />
        </>
      )}
      <TypeSchemaSection context={context} entry={entry} {...(entriesByPrefix ? { entriesByPrefix } : {})} />
    </section>
  );
}
