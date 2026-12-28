import type { ReactElement, ReactNode } from "react";
import {
  cn,
  type UiBreadcrumbItem,
  type UiCollectionMessageProps,
  type UiComponentContext,
  type UiEntityWorkspaceProps,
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

function WorkspaceHeader({
  context,
  raw,
  inlineTabs,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiEntityWorkspaceProps;
  readonly inlineTabs: ReactNode;
}): ReactNode {
  if (raw.header !== undefined) return raw.header as ReactNode;
  if (!raw.title) return null;
  const trail = normalizeTrail(raw.trail);
  const RecordHeader = context.component<UiRecordHeaderProps>("ui.record-header");
  const fields = WorkspaceHeaderFields(raw);
  const hasInlineTabs = inlineTabs !== null;
  return (
    <RecordHeader
      title={raw.title}
      className={hasInlineTabs ? "!mb-0 border-b border-line" : "!mb-0"}
      {...(trail ? { trail } : {})}
      {...fields}
      {...(hasInlineTabs ? { actions: inlineTabs } : {})}
    />
  );
}

function workspaceTabLabel(raw: UiEntityWorkspaceProps): string {
  return str(raw.tabsLabel) ?? str(raw.title) ?? "";
}

function WorkspaceTabs({
  context,
  raw,
  className,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiEntityWorkspaceProps;
  readonly className?: string;
}): ReactNode {
  if (!raw.tabs?.length) return null;
  const Tabs = context.component<UiTabsProps>("ui.tabs");
  return (
    <Tabs
      label={workspaceTabLabel(raw)}
      {...(raw.activeTab ? { activeId: raw.activeTab } : {})}
      items={raw.tabs}
      {...(raw.onSelectTab ? { onSelect: raw.onSelectTab } : {})}
      {...(className ? { className } : {})}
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
function WorkspaceRecords({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiEntityWorkspaceProps;
}): ReactElement {
  const records = raw.records ?? raw.children;
  const empty = str(raw.emptyMessage);
  let content: ReactNode = null;
  if (records !== undefined) content = records as ReactNode;
  else if (empty) {
    const Message = context.component<UiCollectionMessageProps>("ui.collection-message");
    content = <Message kind="empty" text={empty} />;
  }
  return (
    <div data-slot="records" className="min-w-0">
      {content}
    </div>
  );
}

function WorkspaceContent({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiEntityWorkspaceProps;
}): ReactNode {
  if (activeDefinitionTab(raw)) {
    return <div data-slot="definition">{raw.definition as ReactNode}</div>;
  }
  const showDefinition = !raw.tabs?.length && raw.definition !== undefined;
  return (
    <>
      <WorkspaceRecords context={context} raw={raw} />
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

function shouldInlineTabs(raw: UiEntityWorkspaceProps): boolean {
  return raw.header === undefined && Boolean(raw.title) && Boolean(raw.tabs?.length) && raw.actions === undefined;
}

export default function EntityWorkspacePlugin({
  context,
  props,
}: UiReactComponentProps<UiEntityWorkspaceProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiEntityWorkspaceProps;
  const useInlineTabs = shouldInlineTabs(raw);
  const inlineTabs = useInlineTabs ? (
    <WorkspaceTabs context={context} raw={raw} className="flex-nowrap border-b-0" />
  ) : null;
  return (
    <section
      data-testid={str(raw.testId) ?? "entity-workspace"}
      className={cn("ui-entity-workspace flex min-w-0 flex-col gap-2", raw.className)}
    >
      <div data-slot="header" className="min-w-0">
        <WorkspaceHeader context={context} raw={raw} inlineTabs={inlineTabs} />
      </div>
      {useInlineTabs ? null : (
        <div data-slot="tabs" className="min-w-0">
          <WorkspaceTabs context={context} raw={raw} />
        </div>
      )}
      {raw.lead !== undefined && !activeDefinitionTab(raw) ? (
        <div data-slot="lead" className="min-w-0">
          {raw.lead as ReactNode}
        </div>
      ) : null}
      <div data-slot="content" className="flex min-w-0 flex-col gap-4">
        <WorkspaceContent context={context} raw={raw} />
      </div>
    </section>
  );
}
