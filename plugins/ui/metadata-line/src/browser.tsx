import { createElement, type ReactElement, type ReactNode } from "react";
import {
  cn,
  type UiMetadataLineItem,
  type UiMetadataLineProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

function itemList(value: unknown): readonly UiMetadataLineItem[] {
  return Array.isArray(value) ? (value as readonly UiMetadataLineItem[]) : [];
}

function renderItem(item: UiMetadataLineItem, index: number): ReactElement {
  const label = item.label === "" ? null : `${item.label} `;
  return createElement(
    "span",
    { key: item.id ?? index, className: "ui-metadata-line-item text-meta text-muted" },
    label,
    item.value as ReactNode,
  );
}

export default function MetadataLineComponent({
  context,
  props,
}: UiReactComponentProps<UiMetadataLineProps>): ReactElement | null {
  const raw = (props ?? context.props ?? {}) as UiMetadataLineProps;
  const { items: rawItems, className, children, ...rest } = raw;
  const items = itemList(rawItems);
  if (items.length === 0 && children == null) return null;
  const testId = rest["data-testid"] ?? "header-metadata";
  return createElement(
    "div",
    {
      ...rest,
      "data-testid": testId,
      className: cn("ui-metadata-line flex flex-wrap items-baseline gap-x-3 gap-y-1", className),
    },
    ...items.map(renderItem),
    children as ReactNode,
  );
}
