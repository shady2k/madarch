import type { ReactElement, ReactNode } from "react";
import {
  staticCollection,
  type UiActionBindingProps,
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
  purposeField: "purpose",
  hintField: "hint",
  testId: "catalog-fields",
} as const;

export function FieldsList({
  context,
  fields,
  hints,
}: {
  readonly context: UiComponentContext;
  readonly fields: CatalogEntry["fields"];
  readonly hints?: Readonly<Record<string, string>>;
}): ReactElement {
  const Collection = context.component<UiCollectionViewProps>("ui.collection-view");
  const heading = context.hasReactComponent?.("ui.field-heading") === true;
  const rows = fields.map(({ name, label, kind, rules, purpose }) => ({
    id: name,
    name,
    label,
    kind,
    rules: rules?.length ? [...rules] : [],
    purpose: purpose ?? "",
    hint: hints?.[name] ?? "",
  }));
  const columns = [
    { key: "label", label: t("schema-column-field") },
    { key: "kind", label: t("schema-column-format") },
    { key: "rules", label: t("schema-column-rules") },
    { key: "purpose", label: t("schema-column-purpose") },
    { key: "hint", label: t("how-to-fill") },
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
  const ActionBinding = context.component<UiActionBindingProps>("ui.action-binding");
  return (
    <ActionBinding
      href={href}
      className="shrink-0 min-h-0 px-2 py-0.5 text-[11px] leading-tight min-[741px]:px-2.5 min-[741px]:text-meta"
      variant="default"
      size="default"
      label={t("open-records")}
      testId="open-records"
    />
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
