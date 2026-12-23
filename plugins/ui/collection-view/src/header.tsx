import type { ReactElement } from "react";
import {
  type UiCollectionViewProps,
  type UiComponentContext,
  type UiViewInspectorProps,
  type UiViewSelectorProps,
  type UiViewToolsProps,
  type ViewSpec,
} from "@madarch/contract-ui";
import { SaveAsBar } from "./save-bar.tsx";

export type ToolPanel = "filters" | "sort" | "columns" | "view" | null;

export function InspectorSlot(p: {
  readonly context: UiComponentContext;
  readonly raw: UiCollectionViewProps;
  readonly settings: ViewSpec;
  readonly columns: readonly string[];
  readonly onPreview: (patch: Partial<ViewSpec>) => void;
  readonly onClose: () => void;
}): ReactElement {
  const ViewInspector = p.context.component<UiViewInspectorProps>("ui.view-inspector");
  return (
    <ViewInspector
      fields={p.raw.fields}
      visibleColumns={p.columns}
      display={p.settings.display ?? "table"}
      density={p.settings.density ?? "normal"}
      onChangeColumns={(columns) => {
        p.onPreview({ columns });
      }}
      onDisplayChange={(display) => {
        p.onPreview({ display });
      }}
      onDensityChange={(density) => {
        p.onPreview({ density });
      }}
      onReset={() => {
        p.raw.onIntent({ kind: "preview", settings: {} });
      }}
      onClose={p.onClose}
    />
  );
}

function ToolsRow(p: {
  readonly context: UiComponentContext;
  readonly raw: UiCollectionViewProps;
  readonly settings: ViewSpec;
  readonly panel: ToolPanel;
  readonly onTogglePanel: (next: Exclude<ToolPanel, null>) => void;
}): ReactElement {
  const ViewTools = p.context.component<UiViewToolsProps>("ui.view-tools");
  const onSearch = (text: string) => {
    p.raw.onIntent({ kind: "search", text });
  };
  return (
    <ViewTools
      search={p.raw.state.search}
      shownCount={p.raw.data.rows.length}
      totalCount={p.raw.data.total}
      activePanel={p.panel}
      hasFilters={p.settings.filter !== undefined}
      hasSort={p.settings.sort !== undefined}
      onSearch={onSearch}
      onTogglePanel={p.onTogglePanel}
    />
  );
}

export function CollectionHeader(p: {
  readonly context: UiComponentContext;
  readonly raw: UiCollectionViewProps;
  readonly settings: ViewSpec;
  readonly columns: readonly string[];
  readonly panel: ToolPanel;
  readonly saving: boolean;
  readonly onToggleSave: () => void;
  readonly onTogglePanel: (next: Exclude<ToolPanel, null>) => void;
}): ReactElement {
  const ViewSelector = p.context.component<UiViewSelectorProps>("ui.view-selector");
  const onSave = (title: string) => {
    p.onToggleSave();
    p.raw.onIntent({ kind: "save-as", title, settings: { ...p.settings, columns: p.columns } });
  };
  const onSelect = (ref: UiCollectionViewProps["views"][number]["ref"]) => {
    p.raw.onIntent({ kind: "select-view", ref });
  };
  const onAbout = () => {
    p.raw.onIntent({ kind: "about" });
  };
  return (
    <>
      <ViewSelector
        views={p.raw.views}
        {...(p.raw.active ? { active: p.raw.active } : {})}
        canSave={p.raw.allowed.some((k) => k === "save-as")}
        canAbout={p.raw.allowed.some((k) => k === "about")}
        busy={p.raw.state.busy}
        onSelect={onSelect}
        onSaveAs={p.onToggleSave}
        onAbout={onAbout}
      />
      {p.saving ? <SaveAsBar context={p.context} onSave={onSave} onCancel={p.onToggleSave} /> : null}
      <ToolsRow context={p.context} raw={p.raw} settings={p.settings} panel={p.panel} onTogglePanel={p.onTogglePanel} />
    </>
  );
}
