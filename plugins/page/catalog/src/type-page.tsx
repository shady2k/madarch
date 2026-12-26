import type { ReactElement } from "react";
import {
  catalogTypeLocation,
  hashHref,
  type UiBadgeProps,
  type UiCollectionMessageProps,
  type UiComponentContext,
  type UiTypeDefinitionProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { CatalogEntry } from "./model.ts";
import { FieldsList, TypeActions } from "./record-parts.tsx";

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
  if (!labels.length) {
    const Message = context.component<UiCollectionMessageProps>("ui.collection-message");
    return <Message kind="empty" text={t("no-relations")} />;
  }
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

export function CatalogTypePage({
  context,
  entry,
}: {
  readonly context: UiComponentContext;
  readonly entry: CatalogEntry;
}): ReactElement {
  return <TypeDefinitionView context={context} entry={entry} actions={TypeActions({ context, entry })} />;
}
