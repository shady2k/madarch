import type { ReactElement, ReactNode } from "react";
import {
  cn,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReactComponentProps,
  type UiTabsProps,
  type UiAutomationWorkspaceProps,
  type UiAutomationWorkspaceTab,
} from "@madarch/contract-ui";

function WorkspaceTabs({
  context,
  tabs,
  activeTab,
  onSelectTab,
  title,
}: {
  readonly context: UiComponentContext;
  readonly tabs: readonly UiAutomationWorkspaceTab[];
  readonly activeTab: string | undefined;
  readonly onSelectTab: ((id: string) => void) | undefined;
  readonly title: string;
}): ReactElement | null {
  if (!tabs.length) return null;
  const Tabs = context.component<UiTabsProps>("ui.tabs");
  return (
    <Tabs
      activeId={activeTab ?? tabs[0]?.id ?? ""}
      label={title}
      items={tabs.map((tab) => ({ id: tab.id, label: tab.label }))}
      onSelect={(id) => onSelectTab?.(id)}
    />
  );
}

export default function AutomationWorkspacePlugin({
  context,
  props,
}: UiReactComponentProps<UiAutomationWorkspaceProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiAutomationWorkspaceProps;
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const tabs = raw.tabs ?? [];
  return (
    <section
      data-testid={raw.testId ?? "automation-workspace"}
      className={cn("ui-automation-workspace mx-auto w-full min-w-0", raw.className)}
    >
      <PageHeader
        title={raw.title}
        inlineActions
        titleStyle="sans"
        className="mb-0"
        {...(raw.actions ? { actions: raw.actions } : {})}
      >
        <WorkspaceTabs
          context={context}
          tabs={tabs}
          activeTab={raw.activeTab}
          onSelectTab={raw.onSelectTab}
          title={raw.title}
        />
      </PageHeader>
      {raw.header as ReactNode}
      {raw.notice as ReactNode}
      {raw.children as ReactNode}
    </section>
  );
}
