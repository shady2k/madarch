import type { ReactElement, ReactNode } from "react";
import type {
  UiBreadcrumbItem,
  UiComponentContext,
  UiRecordHeaderProps,
  UiTypeDefinitionProps,
} from "@madarch/contract-ui";

const str = (value: string | undefined): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;

function normalizeTrail(raw: UiTypeDefinitionProps["trail"]): readonly UiBreadcrumbItem[] | undefined {
  if (!raw?.length) return undefined;
  const items = raw
    .map((item): UiBreadcrumbItem | undefined => {
      if (typeof item === "string") return item.trim() ? { label: item } : undefined;
      return str(item.label) ? item : undefined;
    })
    .filter((item): item is UiBreadcrumbItem => item !== undefined);
  return items.length ? items : undefined;
}

function headerFields(raw: UiTypeDefinitionProps) {
  const titleStyle: NonNullable<UiRecordHeaderProps["titleStyle"]> = raw.titleStyle ?? "sans";
  return {
    titleStyle,
    ...(raw.badge !== undefined ? { badge: raw.badge } : {}),
    ...(raw.metadata !== undefined ? { metadata: raw.metadata } : {}),
    ...(raw.actions !== undefined ? { actions: raw.actions } : {}),
  };
}

function RecordHeaderView({
  context,
  raw,
  trail,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiTypeDefinitionProps;
  readonly trail: readonly UiBreadcrumbItem[] | undefined;
}): ReactElement {
  const RecordHeader = context.component<UiRecordHeaderProps>("ui.record-header");
  return (
    <RecordHeader title={raw.title ?? ""} className="!mb-0" {...(trail ? { trail } : {})} {...headerFields(raw)} />
  );
}

export function DefinitionHeader({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiTypeDefinitionProps;
}): ReactNode {
  if (raw.header !== undefined) return raw.header as ReactNode;
  if (!raw.title) return null;
  return <RecordHeaderView context={context} raw={raw} trail={normalizeTrail(raw.trail)} />;
}
