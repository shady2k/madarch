import { useState, type ReactElement } from "react";
import {
  type UiBadgeProps,
  type UiButtonProps,
  type UiCollectionMessageProps,
  type UiComponentContext,
  type UiDefinitionListItem,
  type UiDiagramFrameProps,
  type UiInlineContentProps,
  type UiPageHeaderProps,
  type UiRecordHeaderProps,
  type UiTabsProps,
  type UiTypographyProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { entryHref, type CatalogEntry } from "./model.ts";
import { groupRelations, type CatalogRelation } from "./presentation.ts";
import { FieldsList, TypeActions } from "./record-parts.tsx";

const RELATION_PREVIEW_LIMIT = 8;
const MOBILE_RELATION_PREVIEW_LIMIT = 4;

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

function TypeMetadataRow({
  context,
  entry,
}: {
  readonly context: UiComponentContext;
  readonly entry: CatalogEntry;
}): ReactElement {
  const items = passportItems(entry);
  const mobileActions = TypeActions({ context, entry });
  return (
    <div
      className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-0.5 border-b border-line pb-1 min-[741px]:gap-x-4 min-[741px]:gap-y-1 min-[741px]:pb-1.5"
      data-testid="type-passport"
    >
      <dl className="m-0 flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0 text-[11px] leading-tight min-[741px]:flex-initial min-[741px]:gap-x-4 min-[741px]:gap-y-0.5 min-[741px]:text-meta min-[741px]:leading-snug">
        {items.map((item) => (
          <div key={item.id} className="flex min-w-0 items-baseline gap-1">
            <dt className="shrink-0 text-muted">{String(item.label)}:</dt>
            <dd className={item.mono ? "m-0 break-words font-mono text-ink" : "m-0 break-words text-ink"}>
              {String(item.value)}
            </dd>
          </div>
        ))}
      </dl>
      {mobileActions ? (
        <div className="shrink-0 min-[741px]:hidden [&_a]:min-h-0 [&_a]:px-2 [&_a]:py-0.5 [&_a]:text-[11px] [&_a]:leading-tight [&_button]:min-h-0 [&_button]:px-2 [&_button]:py-0.5 [&_button]:text-[11px] [&_button]:leading-tight">
          {mobileActions}
        </div>
      ) : null}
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
  readonly roleLabel?: string;
}

function relationDisplayItems(items: readonly CatalogRelation[]): readonly RelationDisplayItem[] {
  const seen = new Set<string>();
  const out: RelationDisplayItem[] = [];
  for (const rel of items) {
    const roleLabel = relationRoleLabel(rel.role);
    for (const label of rel.targetTypes ?? []) {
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
  expanded,
}: {
  readonly context: UiComponentContext;
  readonly items: readonly RelationDisplayItem[];
  readonly expanded: boolean;
}): ReactElement {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  if (!items.length) return <p className="m-0 text-meta text-muted">{t("relations-group-empty")}</p>;
  return (
    <div className="flex flex-wrap items-center gap-1">
      {items.map((item, index) => (
        <div
          key={item.key}
          className={
            !expanded && index >= MOBILE_RELATION_PREVIEW_LIMIT
              ? "hidden flex-wrap items-center gap-1 min-[741px]:inline-flex"
              : "inline-flex flex-wrap items-center gap-1"
          }
        >
          <Badge variant="outline">{item.label}</Badge>
          {item.roleLabel ? <Badge variant="neutral">{item.roleLabel}</Badge> : null}
        </div>
      ))}
    </div>
  );
}

const RELATION_COL_CLASS =
  "flex min-w-0 flex-col gap-0.5 px-2 py-1 min-[741px]:gap-1 min-[741px]:px-2.5 min-[741px]:py-1.5";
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
    "h-auto self-start px-0 py-0 text-[11px] font-medium leading-tight text-secondary hover:text-ink min-[741px]:text-meta";
  return (
    <Button variant="ghost" size="sm" className={cls} data-testid={`type-relations-${id}-toggle`} onClick={onToggle}>
      {expanded ? t("relations-collapse") : t("relations-show-all", { count })}
    </Button>
  );
}

function RelationGroupColumn({
  context,
  id,
  items,
}: {
  readonly context: UiComponentContext;
  readonly id: "required" | "outgoing" | "incoming";
  readonly items: readonly CatalogRelation[];
}): ReactElement {
  const [expanded, setExpanded] = useState(false);
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const displayItems = relationDisplayItems(items);
  const overflow = displayItems.length > RELATION_PREVIEW_LIMIT;
  const mobileOverflow = displayItems.length > MOBILE_RELATION_PREVIEW_LIMIT;
  const visible = overflow && !expanded ? displayItems.slice(0, RELATION_PREVIEW_LIMIT) : displayItems;
  const toggle = mobileOverflow ? (
    <RelationGroupToggle
      context={context}
      id={id}
      count={displayItems.length}
      expanded={expanded}
      onToggle={() => {
        setExpanded((value) => !value);
      }}
    />
  ) : null;
  return (
    <div data-testid={`type-relations-${id}`} className={RELATION_COL_CLASS}>
      <div className="flex items-center justify-between gap-1.5">
        <span className="min-w-0 whitespace-nowrap text-meta font-semibold text-ink">{relationGroupTitle(id)}</span>
        <div className="flex shrink-0 items-center gap-1.5">
          {toggle ? <span className="inline-flex min-[741px]:hidden">{toggle}</span> : null}
          <Badge variant="neutral">{displayItems.length}</Badge>
        </div>
      </div>
      <RelationBadgesList context={context} items={visible} expanded={expanded} />
      {overflow && toggle ? <div className="hidden min-[741px]:flex">{toggle}</div> : null}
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
    <div
      className="grid min-w-0 grid-cols-1 divide-y divide-line overflow-hidden rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] min-[741px]:grid-cols-[minmax(0,0.8fr)_minmax(0,1.6fr)_minmax(0,0.8fr)] min-[741px]:divide-x min-[741px]:divide-y-0"
      data-testid="type-relation-groups"
    >
      {groupRelations(relations).map((group) => (
        <RelationGroupColumn key={group.id} context={context} id={group.id} items={group.items} />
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
      className="min-[741px]:border-b-0 min-[741px]:[&_.ui-tabs-trigger]:min-h-0 min-[741px]:[&_.ui-tabs-trigger]:py-1 [&_.ui-tabs-trigger]:min-h-0 [&_.ui-tabs-trigger]:py-1"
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
  const actions = TypeActions({ context, entry });
  const desktopActions = actions ? <div className="hidden shrink-0 min-[741px]:flex">{actions}</div> : undefined;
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
      <div className="flex min-w-0 flex-col gap-1 min-[741px]:flex-row min-[741px]:items-center min-[741px]:gap-3">
        {headerNode}
        {tabs}
      </div>
      {desktopActions}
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

export function CatalogTypePage({
  context,
  entry,
}: {
  readonly context: UiComponentContext;
  readonly entry: CatalogEntry;
}): ReactElement {
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  return (
    <section className={TYPE_PAGE_CLASS} data-testid="catalog-type-page">
      <div className={TYPE_SECTION_CLASS}>
        <TypeHeader context={context} entry={entry} />
        <TypeAboutText context={context} aboutText={entry.about} />
        <TypeMetadataRow context={context} entry={entry} />
      </div>
      <section className={TYPE_SECTION_CLASS}>
        <Header variant="section" titleStyle="sans" title={t("relations")} className="!mb-0" />
        <RelationGroups context={context} relations={entry.relations} />
      </section>
      <section className={TYPE_SECTION_CLASS}>
        <Header variant="section" titleStyle="sans" title={t("fields")} className="!mb-0" />
        <FieldsList context={context} fields={entry.fields} />
      </section>
      {entry.schemaDiagram ? <SchemaDiagram context={context} entry={entry} /> : null}
    </section>
  );
}
