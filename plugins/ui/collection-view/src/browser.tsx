import { localization } from "@madarch/contract-i18n";
import { useState, type ReactElement, type ReactNode } from "react";
import {
  type QuerySort,
  type UiButtonProps,
  type UiCollectionMessageProps,
  type UiCollectionViewProps,
  type UiComponentContext,
  type UiReactComponentProps,
  type ViewSpec,
} from "@madarch/contract-ui";
import { CollectionHeader, InspectorSlot, type ToolPanel } from "./header.tsx";
import { LiveBufferBar, LiveStreamToggle } from "./live-controls.tsx";
import { FilterPanel, GroupPanel, SortPanel } from "./panels.tsx";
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

interface SubPanelProps {
  readonly context: UiComponentContext;
  readonly raw: UiCollectionViewProps;
  readonly settings: ViewSpec;
  readonly panel: ToolPanel;
  readonly onReplace: (next: ViewSpec) => void;
}

function GroupSettings(p: SubPanelProps): ReactElement {
  const { groupBy, ...settings } = p.settings;
  return (
    <GroupPanel
      context={p.context}
      fields={p.raw.fields}
      groupBy={groupBy ?? ""}
      onChange={(field) => {
        p.onReplace(field ? { ...settings, groupBy: field } : settings);
      }}
    />
  );
}

function ActiveSubPanel(p: SubPanelProps): ReactElement | null {
  if (p.panel === "filters") {
    if (p.raw.filterPanel) {
      return (
        <div
          className="rounded-[var(--radius-card)] border border-line bg-[var(--surface-soft)] p-3"
          data-testid="collection-filter-panel"
        >
          {p.raw.filterPanel as ReactNode}
        </div>
      );
    }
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
  return p.panel === "group" ? <GroupSettings {...p} /> : null;
}

interface BodyProps {
  readonly context: UiComponentContext;
  readonly raw: UiCollectionViewProps;
  readonly settings: ViewSpec;
  readonly columns: readonly string[];
  readonly inspector: "columns" | "view" | null;
  readonly emit: (patch: Partial<ViewSpec>) => void;
  readonly onClose: () => void;
}

function emptyActionNode(context: UiComponentContext, empty: NonNullable<UiCollectionViewProps["empty"]>): ReactNode {
  if (empty.action) return empty.action as ReactNode;
  if (!empty.reset) return undefined;
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button type="button" variant="outline" size="sm" onClick={empty.reset}>
      {t("reset-filters")}
    </Button>
  );
}

function MessageEmpty({
  context,
  empty,
}: {
  readonly context: UiComponentContext;
  readonly empty: NonNullable<UiCollectionViewProps["empty"]>;
}): ReactElement {
  const Message = context.component<UiCollectionMessageProps>("ui.collection-message");
  const action = emptyActionNode(context, empty);
  return (
    <Message
      kind="empty"
      title={empty.title}
      className="items-center justify-center rounded-[var(--radius-card)] border border-line px-4 py-12 text-center"
      {...(empty.description ? { description: empty.description } : {})}
      testId={empty.testId ?? "collection-empty"}
      {...(action ? { action } : {})}
    />
  );
}

function CollectionEmpty({
  context,
  empty,
}: {
  context: UiComponentContext;
  empty: NonNullable<UiCollectionViewProps["empty"]>;
}) {
  if (context.hasReactComponent?.("ui.collection-message")) {
    return <MessageEmpty context={context} empty={empty} />;
  }
  const action = emptyActionNode(context, empty);
  return (
    <div
      role="status"
      className="flex flex-col items-center justify-center gap-2 rounded-[var(--radius-card)] border border-line px-4 py-12 text-center"
      {...(empty.testId ? { "data-testid": empty.testId } : {})}
    >
      <p className="m-0 text-body font-medium text-ink">{empty.title}</p>
      {empty.description ? <p className="m-0 text-small text-secondary">{empty.description}</p> : null}
      {action ? <div className="mt-1">{action}</div> : null}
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
    <div className="relative min-w-0">
      <div className="min-w-0">
        {raw.empty && !raw.data.rows.length ? (
          <CollectionEmpty context={p.context} empty={raw.empty} />
        ) : (
          <ContentView context={p.context} raw={raw} settings={settings} columns={p.columns} onSort={onSort} />
        )}
        {raw.pagination ? <CursorMore context={p.context} raw={raw} /> : <PaginationBar {...pageProps} />}
      </div>
      {p.inspector ? (
        <div
          className="absolute inset-x-0 top-0 z-30 md:inset-x-auto md:right-0 md:w-[322px]"
          data-testid="view-inspector-overlay"
        >
          <InspectorSlot {...inspProps} section={p.inspector} />
        </div>
      ) : null}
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
function localizeFields(input: UiCollectionViewProps): UiCollectionViewProps {
  const language = localization()?.language().split("-")[0] ?? "en";
  return {
    ...input,
    fields: input.fields.map((field) => ({ ...field, label: field.labels?.[language] ?? field.label })),
  };
}

export default function CollectionViewComponent({
  context,
  props,
}: UiReactComponentProps<UiCollectionViewProps>): ReactElement {
  const raw = localizeFields((props ?? context.props) as UiCollectionViewProps);
  const s = useCollectionUiState(raw);
  const inspector = s.panel === "columns" || s.panel === "view" ? s.panel : null;
  return (
    <div className="ui-collection-view flex min-w-0 flex-col gap-3 pb-4" data-testid="collection-view">
      {raw.hideChrome ? <LiveStreamToggle context={context} raw={raw} /> : null}
      {raw.columnsOnly ? <ColumnsButton context={context} state={s} /> : null}
      {!raw.hideChrome ? (
        <>
          <CollectionHeader
            context={context}
            raw={raw}
            stream={<LiveStreamToggle context={context} raw={raw} />}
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
      <LiveBufferBar context={context} raw={raw} />
      <CollectionBody
        context={context}
        raw={raw}
        settings={s.settings}
        columns={s.columns}
        inspector={inspector}
        emit={s.emit}
        onClose={s.closePanel}
      />
    </div>
  );
}
