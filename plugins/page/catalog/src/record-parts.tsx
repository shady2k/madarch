import type { ReactElement, ReactNode } from "react";
import {
  staticCollection,
  type UiActionBindingProps,
  type UiButtonProps,
  type UiCollectionViewProps,
  type UiComponentContext,
  type UiFieldHeadingProps,
  type UiRecordTrailProps,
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
  if (context.hasReactComponent?.("ui.field-heading") === true) {
    if (!fields.length) {
      return (
        <p data-testid="catalog-fields-empty" className="m-0 text-small text-muted">
          {t("no-fields")}
        </p>
      );
    }
    const FieldHeading = context.component<UiFieldHeadingProps>("ui.field-heading");
    return (
      <ul data-testid="catalog-fields" className="m-0 flex list-none flex-col gap-2 p-0">
        {fields.map(({ name, label, kind }) => (
          <li key={name} className="min-w-0">
            <FieldHeading label={label} type={kind} />
          </li>
        ))}
      </ul>
    );
  }
  const Collection = context.component<UiCollectionViewProps>("ui.collection-view");
  const rows = fields.map(({ name, label, kind }) => ({ id: name, label, kind }));
  return (
    <Collection
      {...staticCollection({ entityKind: "page", id: "catalog-fields" }, rows, [
        { key: "label", label: t("fields") },
        { key: "kind", label: t("schema-column-format") },
      ])}
      empty={{ title: t("no-fields") }}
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
