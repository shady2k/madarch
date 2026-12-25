import type { ReactElement, ReactNode } from "react";
import {
  cn,
  type UiBreadcrumbItem,
  type UiBreadcrumbProps,
  type UiComponentContext,
  type UiEntityWorkspaceProps,
  type UiPageHeaderProps,
  type UiReactComponentProps,
  type UiRecordHeaderProps,
  type UiTabsProps,
} from "@madarch/contract-ui";

const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined);

function normalizeTrail(raw: UiEntityWorkspaceProps["trail"]): readonly UiBreadcrumbItem[] | undefined {
  if (!raw?.length) return undefined;
  const items = raw
    .map((item): UiBreadcrumbItem | undefined => {
      if (typeof item === "string") return item.trim() ? { label: item } : undefined;
      return str(item.label) ? item : undefined;
    })
    .filter((item): item is UiBreadcrumbItem => item !== undefined);
  return items.length ? items : undefined;
}

function WorkspaceHeaderFields(raw: UiEntityWorkspaceProps) {
  return {
    ...(raw.titleStyle ? { titleStyle: raw.titleStyle } : {}),
    ...(raw.badge !== undefined ? { badge: raw.badge } : {}),
    ...(raw.metadata !== undefined ? { metadata: raw.metadata } : {}),
    ...(raw.description ? { description: raw.description } : {}),
    ...(raw.titleControl !== undefined ? { titleControl: raw.titleControl } : {}),
    ...(raw.actions !== undefined ? { actions: raw.actions } : {}),
  };
}

function PlainHeader({ raw }: { readonly raw: UiEntityWorkspaceProps }): ReactElement {
  return (
    <header data-slot="header" className="flex min-w-0 flex-col gap-2">
      <h1 className="m-0 break-words text-h1 font-semibold text-ink">{raw.title}</h1>
      {raw.actions !== undefined ? <div>{raw.actions as ReactNode}</div> : null}
    </header>
  );
}

function PageHeaderView({
  context,
  raw,
  trail,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiEntityWorkspaceProps;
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
      {...WorkspaceHeaderFields(raw)}
      {...(breadcrumbs !== undefined ? { breadcrumbs } : {})}
    />
  );
}

function WorkspaceHeader({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiEntityWorkspaceProps;
}): ReactNode {
  if (raw.header !== undefined) return raw.header as ReactNode;
  if (!raw.title) return null;
  const trail = normalizeTrail(raw.trail);
  if (context.hasReactComponent?.("ui.record-header") === true) {
    const RecordHeader = context.component<UiRecordHeaderProps>("ui.record-header");
    return (
      <RecordHeader title={raw.title} className="!mb-0" {...(trail ? { trail } : {})} {...WorkspaceHeaderFields(raw)} />
    );
  }
  if (context.hasReactComponent?.("ui.page-header") !== true) return <PlainHeader raw={raw} />;
  return <PageHeaderView context={context} raw={raw} trail={trail} />;
}

function workspaceTabLabel(raw: UiEntityWorkspaceProps): string {
  return str(raw.tabsLabel) ?? str(raw.title) ?? "";
}

function WorkspaceTabs({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiEntityWorkspaceProps;
}): ReactNode {
  if (!raw.tabs?.length || context.hasReactComponent?.("ui.tabs") !== true) return null;
  const Tabs = context.component<UiTabsProps>("ui.tabs");
  return (
    <Tabs
      label={workspaceTabLabel(raw)}
      {...(raw.activeTab ? { activeId: raw.activeTab } : {})}
      items={raw.tabs}
      {...(raw.onSelectTab ? { onSelect: raw.onSelectTab } : {})}
    />
  );
}

function activeDefinitionTab(raw: UiEntityWorkspaceProps): boolean {
  return (
    Boolean(raw.tabs?.length) &&
    raw.activeTab !== undefined &&
    raw.activeTab !== "records" &&
    raw.definition !== undefined
  );
}
function WorkspaceRecords({ raw }: { readonly raw: UiEntityWorkspaceProps }): ReactElement {
  const records = raw.records ?? raw.children;
  const empty = str(raw.emptyMessage);
  return (
    <div data-slot="records" className="min-w-0">
      {records !== undefined ? (
        (records as ReactNode)
      ) : empty ? (
        <p className="m-0 text-small text-muted">{empty}</p>
      ) : null}
    </div>
  );
}

function WorkspaceContent({ raw }: { readonly raw: UiEntityWorkspaceProps }): ReactNode {
  if (activeDefinitionTab(raw)) {
    return <div data-slot="definition">{raw.definition as ReactNode}</div>;
  }
  const showDefinition = !raw.tabs?.length && raw.definition !== undefined;
  return (
    <>
      <WorkspaceRecords raw={raw} />
      {raw.record !== undefined ? (
        <div data-slot="record" className="min-w-0">
          {raw.record as ReactNode}
        </div>
      ) : null}
      {showDefinition ? (
        <div data-slot="definition" className="min-w-0">
          {raw.definition as ReactNode}
        </div>
      ) : null}
    </>
  );
}

export default function EntityWorkspacePlugin({
  context,
  props,
}: UiReactComponentProps<UiEntityWorkspaceProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiEntityWorkspaceProps;
  return (
    <section
      data-testid={str(raw.testId) ?? "entity-workspace"}
      className={cn("ui-entity-workspace flex min-w-0 flex-col gap-3", raw.className)}
    >
      <div data-slot="header" className="min-w-0">
        <WorkspaceHeader context={context} raw={raw} />
      </div>
      <div data-slot="tabs" className="min-w-0">
        <WorkspaceTabs context={context} raw={raw} />
      </div>
      <div data-slot="content" className="flex min-w-0 flex-col gap-4">
        <WorkspaceContent raw={raw} />
      </div>
    </section>
  );
}
