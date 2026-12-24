import { useState, type ReactElement, type ReactNode } from "react";
import {
  type QuerySort,
  type UiButtonProps,
  type UiCollectionViewProps,
  type UiComponentContext,
  type UiReactComponentProps,
  type UiPageHeaderProps,
  type UiSheetProps,
  type ViewSpec,
} from "@madarch/contract-ui";
import { CollectionHeader, InspectorSlot, type ToolPanel } from "./header.tsx";
import { FilterPanel, SortPanel } from "./panels.tsx";
import { PaginationBar } from "./save-bar.tsx";
import { ContentView } from "./views.tsx";
import { t } from "./messages.ts";

function resolveColumns(raw: UiCollectionViewProps, settings: ViewSpec): readonly string[] {
  if (settings.columns?.length) return settings.columns;
  const fallback = raw.fields.slice(0, 6).map((f) => f.key);
  if (fallback.length) return fallback;
  return raw.data.rows[0] ? Object.keys(raw.data.rows[0]).slice(0, 6) : [];
}

function toggleSort(current: QuerySort | undefined, field: string): QuerySort {
  return current?.field === field
    ? { field, direction: current.direction === "asc" ? "desc" : "asc" }
    : { field, direction: "asc" };
}

function withoutFilter(spec: ViewSpec): ViewSpec {
  const { filter, ...rest } = spec;
  void filter;
  return rest;
}

function withoutSort(spec: ViewSpec): ViewSpec {
  const { sort, ...rest } = spec;
  void sort;
  return rest;
}

function ActiveSubPanel(p: {
  readonly context: UiComponentContext;
  readonly raw: UiCollectionViewProps;
  readonly settings: ViewSpec;
  readonly panel: ToolPanel;
  readonly onReplace: (next: ViewSpec) => void;
}): ReactElement | null {
  if (p.panel === "filters") {
    return (
      <FilterPanel
        context={p.context}
        fields={p.raw.fields}
        onApply={(filter) => {
          p.onReplace(filter ? { ...p.settings, filter } : withoutFilter(p.settings));
        }}
      />
    );
  }
  if (p.panel === "sort") {
    return (
      <SortPanel
        context={p.context}
        fields={p.raw.fields}
        {...(p.settings.sort ? { sort: p.settings.sort } : {})}
        onChange={(sort) => {
          p.onReplace(sort ? { ...p.settings, sort } : withoutSort(p.settings));
        }}
      />
    );
  }
  return null;
}

interface BodyProps {
  readonly context: UiComponentContext;
  readonly raw: UiCollectionViewProps;
  readonly settings: ViewSpec;
  readonly columns: readonly string[];
  readonly showInspector: boolean;
  readonly emit: (patch: Partial<ViewSpec>) => void;
  readonly onClose: () => void;
}

function CollectionEmpty({
  context,
  empty,
}: {
  context: UiComponentContext;
  empty: NonNullable<UiCollectionViewProps["empty"]>;
}) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div role="status" className="flex flex-col items-start gap-1.5 py-8">
      <p className="m-0 text-body font-medium text-ink">{empty.title}</p>
      {empty.description ? <p className="m-0 text-small text-secondary">{empty.description}</p> : null}
      {empty.reset ? (
        <Button type="button" variant="outline" size="sm" onClick={empty.reset}>
          {t("reset-filters")}
        </Button>
      ) : null}
    </div>
  );
}

function CursorMore({ context, raw }: Pick<BodyProps, "context" | "raw">) {
  const Button = context.component<UiButtonProps>("ui.button");
  const cursor = raw.pagination?.nextCursor;
  if (!cursor || !raw.allowed.includes("load-more")) return null;
  return (
    <Button
      type="button"
      variant="outline"
      className="mt-3 self-start"
      disabled={raw.state.busy}
      onClick={() => {
        raw.onIntent({ kind: "load-more", cursor });
      }}
    >
      {t("load-more")}
    </Button>
  );
}

function CollectionBody(p: BodyProps): ReactElement {
  const { raw, settings } = p;
  const onSort = (f: string) => {
    p.emit({ sort: toggleSort(settings.sort, f) });
  };
  const onPage = (offset: number) => {
    raw.onIntent({ kind: "page", offset });
  };
  const pageProps = {
    context: p.context,
    offset: raw.state.offset,
    limit: raw.state.limit,
    total: raw.data.total,
    busy: raw.state.busy,
    onPage,
  };
  const inspProps = { context: p.context, raw, settings, columns: p.columns, onPreview: p.emit, onClose: p.onClose };
  return (
    <div className="flex min-w-0 flex-col gap-3 md:flex-row md:items-start">
      <div className="min-w-0 flex-1">
        {raw.empty && !raw.data.rows.length ? (
          <CollectionEmpty context={p.context} empty={raw.empty} />
        ) : (
          <ContentView context={p.context} raw={raw} settings={settings} columns={p.columns} onSort={onSort} />
        )}
        {raw.pagination ? <CursorMore context={p.context} raw={raw} /> : <PaginationBar {...pageProps} />}
      </div>
      {p.showInspector ? <InspectorSlot {...inspProps} /> : null}
    </div>
  );
}

function useCollectionUiState(raw: UiCollectionViewProps) {
  const [panel, setPanel] = useState<ToolPanel>(null);
  const [saving, setSaving] = useState(false);
  const settings: ViewSpec = raw.data.view ?? {};
  const columns = resolveColumns(raw, settings);
  const emit = (patch: Partial<ViewSpec>) => {
    raw.onIntent({ kind: "preview", settings: { ...settings, ...patch } });
  };
  const replace = (next: ViewSpec) => {
    raw.onIntent({ kind: "preview", settings: next });
  };
  const toggleSave = () => {
    setSaving((v) => !v);
  };
  const togglePanel = (n: Exclude<ToolPanel, null>) => {
    setPanel((c) => (c === n ? null : n));
  };
  const closePanel = () => {
    setPanel(null);
  };
  return { panel, saving, settings, columns, emit, replace, toggleSave, togglePanel, closePanel };
}

function ListSettingsSheet({
  context,
  raw,
  state: s,
}: Pick<BodyProps, "context" | "raw"> & {
  readonly state: ReturnType<typeof useCollectionUiState>;
}) {
  const Sheet = context.component<UiSheetProps>("ui.sheet");
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  return (
    <Sheet
      open
      side="right"
      variant="detail"
      title={t("view-settings")}
      closeLabel={t("close")}
      onOpenChange={(open) => {
        if (!open) s.closePanel();
      }}
    >
      <Header variant="section" title={t("filters")} />
      <ActiveSubPanel context={context} raw={raw} settings={s.settings} panel="filters" onReplace={s.replace} />
      <Header variant="section" title={t("sort")} />
      <ActiveSubPanel context={context} raw={raw} settings={s.settings} panel="sort" onReplace={s.replace} />
      <InspectorSlot
        context={context}
        raw={raw}
        settings={s.settings}
        columns={s.columns}
        onPreview={s.emit}
        onClose={s.closePanel}
      />
    </Sheet>
  );
}

function ColumnsButton({
  context,
  state,
}: {
  readonly context: UiComponentContext;
  readonly state: ReturnType<typeof useCollectionUiState>;
}) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="self-end"
      aria-expanded={state.panel === "columns"}
      onClick={() => {
        state.togglePanel("columns");
      }}
    >
      {t("view-settings")}
    </Button>
  );
}

export default function CollectionViewComponent({
  context,
  props,
}: UiReactComponentProps<UiCollectionViewProps>): ReactElement {
  const raw = (props ?? context.props) as UiCollectionViewProps;
  const s = useCollectionUiState(raw);
  const showInspector = !raw.listPage && (s.panel === "columns" || s.panel === "view");
  return (
    <div className="ui-collection-view flex min-w-0 flex-col gap-3" data-testid="collection-view">
      {raw.columnsOnly ? <ColumnsButton context={context} state={s} /> : null}
      {!raw.hideChrome ? (
        <>
          <CollectionHeader
            context={context}
            raw={raw}
            settings={s.settings}
            columns={s.columns}
            panel={s.panel}
            saving={s.saving}
            onToggleSave={s.toggleSave}
            onTogglePanel={s.togglePanel}
          />
          <ActiveSubPanel context={context} raw={raw} settings={s.settings} panel={s.panel} onReplace={s.replace} />
        </>
      ) : null}
      {raw.listPage && s.panel === "view" ? <ListSettingsSheet context={context} raw={raw} state={s} /> : null}
      {raw.filterPanel as ReactNode}
      <CollectionBody
        context={context}
        raw={raw}
        settings={s.settings}
        columns={s.columns}
        showInspector={showInspector}
        emit={s.emit}
        onClose={s.closePanel}
      />
    </div>
  );
}
