import type { ReactElement, ReactNode } from "react";
import type {
  UiBreadcrumbItem,
  UiBreadcrumbProps,
  UiComponentContext,
  UiPageHeaderProps,
  UiRecordHeaderProps,
  UiTypeDefinitionProps,
} from "@madarch/contract-ui";

const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined);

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

function PlainHeader({ raw }: { readonly raw: UiTypeDefinitionProps }): ReactElement {
  return (
    <header data-slot="header" className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h1 className="m-0 break-words text-h1 font-semibold text-ink">{raw.title}</h1>
        {raw.actions !== undefined ? <div>{raw.actions as ReactNode}</div> : null}
      </div>
    </header>
  );
}

function PageHeaderView({
  context,
  raw,
  trail,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiTypeDefinitionProps;
  readonly trail: readonly UiBreadcrumbItem[] | undefined;
}): ReactElement {
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  let breadcrumbs: ReactNode;
  if (trail && context.hasReactComponent?.("ui.breadcrumb") === true) {
    const Breadcrumb = context.component<UiBreadcrumbProps>("ui.breadcrumb");
    breadcrumbs = <Breadcrumb items={trail} />;
  }
  return (
    <Header
      title={raw.title ?? ""}
      className="!mb-0"
      {...headerFields(raw)}
      {...(breadcrumbs !== undefined ? { breadcrumbs } : {})}
    />
  );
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
  const trail = normalizeTrail(raw.trail);
  if (context.hasReactComponent?.("ui.record-header") === true) {
    return <RecordHeaderView context={context} raw={raw} trail={trail} />;
  }
  if (context.hasReactComponent?.("ui.page-header") !== true) return <PlainHeader raw={raw} />;
  return <PageHeaderView context={context} raw={raw} trail={trail} />;
}
