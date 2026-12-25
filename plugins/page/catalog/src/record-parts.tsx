import type { ReactElement } from "react";
import {
  staticCollection,
  type UiActionBindingProps,
  type UiCollectionViewProps,
  type UiComponentContext,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { entryHref, type CatalogEntry } from "./model.ts";

export function FieldsList({
  context,
  fields,
}: {
  readonly context: UiComponentContext;
  readonly fields: CatalogEntry["fields"];
}): ReactElement {
  const Collection = context.component<UiCollectionViewProps>("ui.collection-view");
  const rows = fields.map(({ name, label, kind }) => ({ id: name, name, label, kind }));
  const base = staticCollection({ entityKind: "page", id: "catalog-fields" }, rows, [
    { key: "label", label: t("fields") },
  ]);
  return (
    <Collection
      {...base}
      presentation="fields"
      fieldHeading={{
        labelField: "label",
        keyField: "name",
        typeField: "kind",
        testId: "catalog-fields",
      }}
      empty={{ title: t("no-fields"), testId: "catalog-fields-empty" }}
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
      className="shrink-0"
      variant="default"
      size="default"
      label={t("open-records")}
      testId="open-records"
    />
  );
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
