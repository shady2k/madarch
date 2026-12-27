import type { ReactElement, ReactNode } from "react";
import {
  type UiCollectionViewProps,
  type UiComponentContext,
  type UiViewDescriptionProps,
  type UiViewInspectorProps,
  type UiViewSelectorProps,
  type UiViewToolsProps,
  type UiViewToolPanel,
  type ViewSpec,
} from "@madarch/contract-ui";
import { SaveAsBar } from "./save-bar.tsx";

export type ToolPanel = UiViewToolPanel | null;

export function InspectorSlot(p: {
  readonly context: UiComponentContext;
  readonly raw: UiCollectionViewProps;
  readonly settings: ViewSpec;
  readonly columns: readonly string[];
  readonly section: "columns" | "view";
  readonly onPreview: (patch: Partial<ViewSpec>) => void;
  readonly onClose: () => void;
}): ReactElement {
  const ViewInspector = p.context.component<UiViewInspectorProps>("ui.view-inspector");
  return (
    <ViewInspector
      section={p.section}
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
  readonly inlineActions?: ReactNode;
  readonly onTogglePanel: (next: Exclude<ToolPanel, null>) => void;
}): ReactElement {
  const ViewTools = p.context.component<UiViewToolsProps>("ui.view-tools");
  const onSearch = (text: string) => {
    p.raw.onIntent({ kind: "search", text });
  };
  return (
    <ViewTools
      search={p.raw.state.search}
      {...(p.raw.searchPlaceholder ? { searchPlaceholder: p.raw.searchPlaceholder } : {})}
      shownCount={p.raw.data.rows.length}
      totalCount={p.raw.data.total}
      activePanel={p.panel}
      hasFilters={p.settings.filter !== undefined}
      hasSort={p.settings.sort !== undefined}
      hasGroup={p.settings.groupBy !== undefined}
      display={p.settings.display ?? "table"}
      onDisplayChange={(display) => {
        p.raw.onIntent({ kind: "preview", settings: { ...p.settings, display } });
      }}
      {...(p.inlineActions ? { actions: p.inlineActions } : {})}
      onSearch={onSearch}
      onTogglePanel={p.onTogglePanel}
    />
  );
}

function hasActiveViewSettings(settings: ViewSpec): boolean {
  return settings.filter !== undefined || settings.sort !== undefined || settings.groupBy !== undefined;
}

function shouldDescribeView(
  raw: UiCollectionViewProps,
  settings: ViewSpec,
  activeView: UiCollectionViewProps["views"][number] | undefined,
): boolean {
  if (!raw.active && !activeView) return false;
  return hasActiveViewSettings(settings);
}

function viewDescription(
  p: Pick<CollectionHeaderProps, "raw" | "settings" | "columns">,
  activeView: UiCollectionViewProps["views"][number] | undefined,
): UiViewDescriptionProps | undefined {
  if (!shouldDescribeView(p.raw, p.settings, activeView)) return undefined;
  return {
    ...(activeView?.title ? { title: activeView.title } : {}),
    settings: p.settings,
    columns: p.columns,
    fields: p.raw.fields,
    ...(activeView?.isDefault !== undefined ? { isDefault: activeView.isDefault } : {}),
  };
}

interface CollectionHeaderProps {
  readonly context: UiComponentContext;
  readonly raw: UiCollectionViewProps;
  readonly stream?: ReactNode;
  readonly settings: ViewSpec;
  readonly columns: readonly string[];
  readonly panel: ToolPanel;
  readonly saving: boolean;
  readonly onToggleSave: () => void;
  readonly onTogglePanel: (next: Exclude<ToolPanel, null>) => void;
}

function selectorDescription(p: CollectionHeaderProps): Pick<UiViewSelectorProps, "description" | "hideDefaultBadge"> {
  const active = p.raw.views.find(({ ref }) => ref.id === p.raw.active?.id);
  if (p.raw.hideViewDescription || (p.raw.data.systemView && active?.isDefault)) return { hideDefaultBadge: true };
  const description = viewDescription(p, active);
  return description ? { description } : {};
}

function HeaderSelector(p: CollectionHeaderProps & { readonly hideViewActions?: boolean }): ReactElement {
  const ViewSelector = p.context.component<UiViewSelectorProps>("ui.view-selector");
  return (
    <ViewSelector
      views={p.raw.views}
      {...selectorDescription(p)}
      {...(p.raw.active ? { active: p.raw.active } : {})}
      actions={
        <>
          {p.stream}
          {p.hideViewActions ? null : p.raw.viewActions}
        </>
      }
      {...(p.raw.showSingleView ? { showSingleView: true } : {})}
      canSave={p.raw.allowed.some((k) => k === "save-as")}
      canAbout={p.raw.allowed.some((k) => k === "about")}
      busy={p.raw.state.busy}
      onSelect={(ref) => {
        p.raw.onIntent({ kind: "select-view", ref });
      }}
      onSaveAs={p.onToggleSave}
      onAbout={() => {
        p.raw.onIntent({ kind: "about" });
      }}
    />
  );
}

export function CollectionHeader(p: CollectionHeaderProps): ReactElement {
  const onSave = (title: string) => {
    p.onToggleSave();
    p.raw.onIntent({ kind: "save-as", title, settings: { ...p.settings, columns: p.columns } });
  };
  const hideViewActions = Boolean(p.raw.empty?.action && p.raw.data.rows.length === 0);
  const inlineCreate = Boolean(p.raw.hideViewDescription && p.raw.viewActions);
  const showInlineActions = inlineCreate && !hideViewActions;
  return (
    <>
      {inlineCreate ? null : <HeaderSelector {...p} hideViewActions={hideViewActions} />}
      {p.saving ? <SaveAsBar context={p.context} onSave={onSave} onCancel={p.onToggleSave} /> : null}
      <ToolsRow
        context={p.context}
        raw={p.raw}
        settings={p.settings}
        panel={p.panel}
        {...(showInlineActions ? { inlineActions: p.raw.viewActions as ReactNode } : {})}
        onTogglePanel={p.onTogglePanel}
      />
    </>
  );
}
