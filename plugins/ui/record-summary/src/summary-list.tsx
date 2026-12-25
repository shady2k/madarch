import type { ReactElement, ReactNode } from "react";
import {
  type UiComponentContext,
  type UiDefinitionListItem,
  type UiDefinitionListProps,
  type UiFieldHeadingProps,
  type UiPageHeaderProps,
  type UiRecordSummaryItem,
  type UiRecordSummaryProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined);

function fieldLabel(context: UiComponentContext, item: UiRecordSummaryItem, hasFieldHeading: boolean): ReactNode {
  if (!hasFieldHeading) return item.label;
  const Heading = context.component<UiFieldHeadingProps>("ui.field-heading");
  const fieldKey = item.fieldKey ?? item.field;
  const copyValue = item.copyValue ?? item.keyValue;
  return (
    <Heading
      label={item.label}
      {...(fieldKey ? { fieldKey } : {})}
      {...(item.type ? { type: item.type } : {})}
      {...(copyValue ? { copyValue } : {})}
    />
  );
}

function definitionItems(
  context: UiComponentContext,
  items: readonly UiRecordSummaryItem[],
  hasFieldHeading: boolean,
): readonly UiDefinitionListItem[] {
  return items.map((item) => ({
    id: item.id,
    label: fieldLabel(context, item, hasFieldHeading),
    value: item.value as ReactNode,
    ...(item.mono ? { mono: true } : {}),
  }));
}

export function SummaryList({
  context,
  items,
  variant,
  hasFieldHeading,
}: {
  readonly context: UiComponentContext;
  readonly items: readonly UiRecordSummaryItem[];
  readonly variant: "default" | "compact" | "rows";
  readonly hasFieldHeading: boolean;
}): ReactElement {
  const DefinitionList = context.component<UiDefinitionListProps>("ui.definition-list");
  return <DefinitionList items={definitionItems(context, items, hasFieldHeading)} variant={variant} />;
}

function summaryTitle(raw: UiRecordSummaryProps, items: readonly UiRecordSummaryItem[]): string | undefined {
  return str(raw.title) ?? (items.length ? t("properties") : undefined);
}

export function PrimarySection({
  context,
  raw,
  items,
  variant,
  hasFieldHeading,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiRecordSummaryProps;
  readonly items: readonly UiRecordSummaryItem[];
  readonly variant: "default" | "compact" | "rows";
  readonly hasFieldHeading: boolean;
}): ReactElement | null {
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const title = summaryTitle(raw, items);
  if (!items.length) return title ? <Header variant="section" title={title} /> : null;
  return (
    <>
      {title ? <Header variant="section" title={title} /> : null}
      <SummaryList context={context} items={items} variant={variant} hasFieldHeading={hasFieldHeading} />
    </>
  );
}
