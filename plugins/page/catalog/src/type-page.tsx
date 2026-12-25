import type { ReactElement } from "react";
import {
  catalogTypeLocation,
  hashHref,
  type UiBadgeProps,
  type UiComponentContext,
  type UiDiagramFrameProps,
  type UiInlineContentProps,
  type UiPageHeaderProps,
  type UiRecordHeaderProps,
  type UiTypeDefinitionProps,
  type UiTypographyProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { CatalogEntry } from "./model.ts";
import { FieldsList, TypeActions, TypeTrail } from "./record-parts.tsx";

function RelationBadges({
  context,
  relations,
}: {
  readonly context: UiComponentContext;
  readonly relations: CatalogEntry["relations"];
}): ReactElement {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const seen = new Set<string>();
  const labels = relations
    .map((rel) => rel.label)
    .filter((label) => {
      if (seen.has(label)) return false;
      seen.add(label);
      return true;
    });
  if (!labels.length) return <p className="m-0 text-small text-muted">{t("no-relations")}</p>;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {labels.map((label) => (
        <Badge key={label} variant="outline">
          {label}
        </Badge>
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
      <Frame title={t("schema-diagram")} format="mermaid" source={entry.schemaDiagram} />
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

function TypeDefinitionView({
  context,
  entry,
  actions,
}: {
  readonly context: UiComponentContext;
  readonly entry: CatalogEntry;
  readonly actions: ReactElement | undefined;
}): ReactElement {
  const TypeDefinition = context.component<UiTypeDefinitionProps>("ui.type-definition");
  const backHref = catalogTypeLocation(context.pages, entry.listOp)?.areaHref ?? hashHref("catalog");
  return (
    <TypeDefinition
      title={entry.label}
      titleStyle="sans"
      trail={[{ label: t("title"), href: backHref }, { label: entry.label }]}
      actions={actions}
      about={entry.about}
      fieldsTitle={t("fields")}
      fields={<FieldsList context={context} fields={entry.fields} />}
      relationsTitle={t("relations")}
      relations={<RelationBadges context={context} relations={entry.relations} />}
      {...(entry.schemaDiagram ? { schemaDiagram: entry.schemaDiagram } : {})}
      schemaTitle={t("schema-diagram")}
      testId="catalog-type-page"
    />
  );
}

function TypeFallback({ context, entry }: { readonly context: UiComponentContext; readonly entry: CatalogEntry }) {
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const Typography = context.hasReactComponent?.("ui.typography")
    ? context.component<UiTypographyProps>("ui.typography")
    : undefined;
  const InlineContent = context.hasReactComponent?.("ui.inline-content")
    ? context.component<UiInlineContentProps>("ui.inline-content")
    : undefined;
  const about = InlineContent ? <InlineContent source={entry.about} inline /> : entry.about;
  return (
    <section className="cat-preview min-w-0 text-body text-ink" data-testid="catalog-type-page">
      <TypeHeader context={context} entry={entry} />
      {Typography ? (
        <Typography variant="paragraph" tone="secondary" className="mt-3 max-w-[var(--prose)]">
          {about}
        </Typography>
      ) : (
        <p className="m-0 mt-3 max-w-[var(--prose)] text-body text-secondary">{entry.about}</p>
      )}
      <div className="mt-5 grid min-w-0 grid-cols-1 gap-5 min-[741px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <section className="flex min-w-0 flex-col gap-2">
          <Header variant="section" titleStyle="sans" title={t("fields")} className="!mb-0" />
          <FieldsList context={context} fields={entry.fields} />
        </section>
        <section className="flex min-w-0 flex-col gap-2">
          <Header variant="section" titleStyle="sans" title={t("relations")} className="!mb-0" />
          <RelationBadges context={context} relations={entry.relations} />
        </section>
      </div>
      {entry.schemaDiagram ? <SchemaDiagram context={context} entry={entry} /> : null}
    </section>
  );
}

export function CatalogTypePage({
  context,
  entry,
}: {
  readonly context: UiComponentContext;
  readonly entry: CatalogEntry;
}): ReactElement {
  if (context.hasReactComponent?.("ui.type-definition") === true) {
    return <TypeDefinitionView context={context} entry={entry} actions={TypeActions({ context, entry })} />;
  }
  return <TypeFallback context={context} entry={entry} />;
}
