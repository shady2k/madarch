import type { ReactElement, ReactNode } from "react";
import {
  staticCollection,
  type UiActionBindingProps,
  type UiButtonProps,
  type UiCollectionViewProps,
  type UiComponentContext,
  type UiRecordTrailProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { entryHref, type CatalogEntry } from "./model.ts";

const CATALOG_FIELD_HEADING = {
  labelField: "label",
  keyField: "name",
  typeField: "kind",
  rulesField: "rules",
  testId: "catalog-fields",
} as const;

export function FieldsList({
  context,
  fields,
}: {
  readonly context: UiComponentContext;
  readonly fields: CatalogEntry["fields"];
}): ReactElement {
  const Collection = context.component<UiCollectionViewProps>("ui.collection-view");
  const heading = context.hasReactComponent?.("ui.field-heading") === true;
  const rows = fields.map(({ name, label, kind, rules }) => ({
    id: name,
    name,
    label,
    kind,
    rules: rules?.length ? [...rules] : [],
  }));
  const columns = [
    { key: "label", label: t("schema-column-field") },
    { key: "kind", label: t("schema-column-format") },
    { key: "rules", label: t("schema-column-rules") },
  ];
  const base = staticCollection({ entityKind: "page", id: "catalog-fields" }, rows, columns);
  const headingProps = heading ? { presentation: "fields" as const, fieldHeading: CATALOG_FIELD_HEADING } : {};
  return (
    <Collection
      {...base}
      {...headingProps}
      empty={{ title: t("no-fields"), ...(heading ? { testId: "catalog-fields-empty" } : {}) }}
    />
  );
}

function OpenRecordsAction({
  context,
  href,
}: {
  readonly context: UiComponentContext;
  readonly href: string;
}): ReactElement {
  if (context.hasReactComponent?.("ui.action-binding") === true) {
    const ActionBinding = context.component<UiActionBindingProps>("ui.action-binding");
    return (
      <ActionBinding
        href={href}
        className="shrink-0"
        variant="default"
        size="default"
        label={t("open-records")}
        testId="open-records"
      />
    );
  }
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button href={href} className="shrink-0" data-testid="open-records">
      {t("open-records")}
    </Button>
  );
}

export function TypeTrail({
  context,
  items,
}: {
  readonly context: UiComponentContext;
  readonly items: readonly { readonly label: string; readonly href?: string }[];
}): ReactNode {
  if (context.hasReactComponent?.("ui.record-trail") === true) {
    const Trail = context.component<UiRecordTrailProps>("ui.record-trail");
    return <Trail items={items} />;
  }
  if (context.hasReactComponent?.("ui.breadcrumb") === true) {
    const Breadcrumb = context.component("ui.breadcrumb");
    return <Breadcrumb items={items} />;
  }
  return undefined;
}

export function TypeActions({
  context,
  entry,
}: {
  readonly context: UiComponentContext;
  readonly entry: CatalogEntry;
}): ReactElement | undefined {
  const href = entryHref(entry);
  return href ? <OpenRecordsAction context={context} href={href} /> : undefined;
}
