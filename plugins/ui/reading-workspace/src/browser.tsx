import type { ReactElement } from "react";
import {
  cn,
  type UiReactComponentProps,
  type UiReadingWorkspaceProps,
  type UiTabItem,
  type UiTabsProps,
} from "@madarch/contract-ui";
import { ActivePage, DetailsPanel } from "./details.tsx";
import { str, workspaceLabels } from "./labels.ts";
import { HistoryPanel, PagePanel, SearchPanel } from "./panels.tsx";
import { useWorkspace } from "./use-workspace.ts";

function PanelFor({
  context,
  raw,
  state,
  labels,
}: {
  readonly context: UiReactComponentProps<UiReadingWorkspaceProps>["context"];
  readonly raw: UiReadingWorkspaceProps;
  readonly state: ReturnType<typeof useWorkspace>;
  readonly labels: ReturnType<typeof workspaceLabels>;
}): ReactElement | null {
  const pages = Array.isArray(raw.pages) ? raw.pages : [];
  if (state.tab === "pages") {
    return (
      <PagePanel
        context={context}
        pages={pages}
        activeId={state.activePage?.id}
        empty={labels.emptyPages}
        onOpen={state.openPage}
      />
    );
  }
  if (state.tab === "search") {
    return (
      <SearchPanel
        context={context}
        pages={pages}
        activeId={state.activePage?.id}
        query={state.query}
        onQueryChange={state.setQuery}
        onOpen={state.openPage}
        labels={labels}
      />
    );
  }
  return state.tab === "history" ? (
    <HistoryPanel
      context={context}
      entries={state.history}
      pages={pages}
      empty={labels.emptyHistory}
      onOpen={state.openPage}
    />
  ) : null;
}

export default function ReadingWorkspacePlugin({
  context,
  props,
}: UiReactComponentProps<UiReadingWorkspaceProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiReadingWorkspaceProps;
  const pages = Array.isArray(raw.pages) ? raw.pages : [];
  const labels = workspaceLabels(raw);
  const state = useWorkspace(raw, pages);
  const Tabs = context.component<UiTabsProps>("ui.tabs");
  const tabs: UiTabItem[] = [
    { id: "pages", label: labels.pages },
    { id: "search", label: labels.search },
    { id: "history", label: labels.history },
  ];
  const testId = str(raw.testId) ?? str(raw["data-testid"]) ?? "reading-workspace";
  return (
    <div
      data-testid={testId}
      className={cn("ui-reading-workspace flex min-w-0 flex-col gap-4", raw.className)}
    >
      <Tabs items={tabs} activeId={state.tab} onSelect={state.selectTab} />
      <div className="grid min-w-0 grid-cols-1 gap-4 wide:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <PanelFor context={context} raw={raw} state={state} labels={labels} />
          <ActivePage context={context} page={state.activePage} />
        </div>
        <DetailsPanel context={context} raw={raw} page={state.activePage} labels={labels} />
      </div>
    </div>
  );
}
