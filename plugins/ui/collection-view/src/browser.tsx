import { localization, lookupLabel } from "@madarch/contract-i18n";
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from "react";
import {
  schemaPresentation,
  type QuerySort,
  type UiButtonProps,
  type UiCollectionMessageProps,
  type UiCollectionViewProps,
  type UiComponentContext,
  type UiIconProps,
  type UiReactComponentProps,
  type ViewSpec,
} from "@madarch/contract-ui";
import { BoardSummaryPanel } from "./board-summary.tsx";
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
  readonly boardSummaryOpen: boolean;
  readonly onCloseBoardSummary: () => void;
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

const EMPTY_STATE_CLASS =
  "min-h-[clamp(18rem,55dvh,32rem)] w-full flex-1 items-center justify-center gap-2 px-4 py-12 text-center";

function EmptyIcon({ context }: { readonly context: UiComponentContext }): ReactElement | null {
  if (!context.hasReactComponent?.("ui.icon")) return null;
  const Icon = context.component<UiIconProps>("ui.icon");
  return <Icon name="file-text" size={32} className="mb-1 text-muted" />;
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
  const testId = empty.testId ?? "collection-empty";
  return (
    <div className={`flex flex-col ${EMPTY_STATE_CLASS}`} data-testid={testId}>
      <EmptyIcon context={context} />
      <Message
        kind="empty"
        title={empty.title}
        className="items-center gap-2 text-center"
        {...(empty.description ? { description: empty.description } : {})}
        testId={`${testId}-message`}
        {...(action ? { action } : {})}
      />
    </div>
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
      className={`flex flex-col ${EMPTY_STATE_CLASS}`}
      {...(empty.testId ? { "data-testid": empty.testId } : {})}
    >
      <EmptyIcon context={context} />
      <p className="m-0 text-h2 leading-[var(--fs-h2-line)] font-semibold text-ink [font-family:var(--font-serif)]">
        {empty.title}
      </p>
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

function measureInspectorAnchor(body: HTMLDivElement | null, inspector: "columns" | "view") {
  if (!body) return { top: undefined, right: undefined, left: undefined, mobileRight: undefined };
  const bodyRect = body.getBoundingClientRect();
  const top = Math.max(0, Math.round(bodyRect.top));
  const left = bodyRect.width ? Math.max(0, Math.round(bodyRect.left)) : undefined;
  const mobileRight = bodyRect.width ? Math.max(0, Math.round(window.innerWidth - bodyRect.right)) : undefined;
  const trigger = body
    .closest("[data-testid='collection-view']")
    ?.querySelector<HTMLElement>(`[data-testid="view-tool-${inspector}"]`);
  const triggerRect = trigger?.getBoundingClientRect();
  const right =
    bodyRect.width && triggerRect?.width ? Math.max(0, Math.round(bodyRect.right - triggerRect.right)) : undefined;
  return { top, right, left, mobileRight };
}

function useInspectorAnchor(inspector: "columns" | "view" | null) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const [rightOffset, setRightOffset] = useState<number | undefined>(undefined);
  const [topOffset, setTopOffset] = useState<number | undefined>(undefined);
  const [leftOffset, setLeftOffset] = useState<number | undefined>(undefined);
  const [mobileRightOffset, setMobileRightOffset] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (!inspector) {
      setRightOffset(undefined);
      setTopOffset(undefined);
      setLeftOffset(undefined);
      setMobileRightOffset(undefined);
      return;
    }
    const update = () => {
      const next = measureInspectorAnchor(bodyRef.current, inspector);
      setTopOffset(next.top);
      setRightOffset(next.right);
      setLeftOffset(next.left);
      setMobileRightOffset(next.mobileRight);
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [inspector]);
  return { bodyRef, rightOffset, topOffset, leftOffset, mobileRightOffset };
}

function InspectorOverlay(p: {
  readonly rightOffset: number | undefined;
  readonly topOffset: number | undefined;
  readonly leftOffset: number | undefined;
  readonly mobileRightOffset: number | undefined;
  readonly children: ReactNode;
}): ReactElement {
  const style = {
    ...(p.rightOffset !== undefined ? { "--inspector-right": `${String(p.rightOffset)}px` } : {}),
    ...(p.topOffset !== undefined ? { "--inspector-top": `${String(p.topOffset)}px` } : {}),
    ...(p.leftOffset !== undefined ? { "--inspector-left": `${String(p.leftOffset)}px` } : {}),
    ...(p.mobileRightOffset !== undefined ? { "--inspector-mobile-right": `${String(p.mobileRightOffset)}px` } : {}),
  } as CSSProperties;
  return (
    <div
      style={style}
      className="fixed left-[var(--inspector-left,1rem)] right-[var(--inspector-mobile-right,1rem)] top-[var(--inspector-top,18rem)] z-40 max-h-[calc(100dvh-var(--inspector-top,18rem)-1rem)] overflow-y-auto md:absolute md:left-auto md:right-[var(--inspector-right,0px)] md:top-0 md:z-30 md:max-h-none md:w-[322px] md:overflow-visible"
      data-testid="view-inspector-overlay"
    >
      {p.children}
    </div>
  );
}

function BodyMain(p: {
  readonly context: UiComponentContext;
  readonly raw: UiCollectionViewProps;
  readonly settings: ViewSpec;
  readonly columns: readonly string[];
  readonly onSort: (field: string) => void;
  readonly pageProps: Parameters<typeof PaginationBar>[0];
}): ReactElement {
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      {p.raw.empty && !p.raw.data.rows.length ? (
        <CollectionEmpty context={p.context} empty={p.raw.empty} />
      ) : (
        <ContentView context={p.context} raw={p.raw} settings={p.settings} columns={p.columns} onSort={p.onSort} />
      )}
      {p.raw.pagination ? <CursorMore context={p.context} raw={p.raw} /> : <PaginationBar {...p.pageProps} />}
    </div>
  );
}

function CollectionBodyRow(p: {
  readonly context: UiComponentContext;
  readonly raw: UiCollectionViewProps;
  readonly settings: ViewSpec;
  readonly columns: readonly string[];
  readonly onSort: (field: string) => void;
  readonly pageProps: Parameters<typeof PaginationBar>[0];
  readonly boardSummaryOpen: boolean;
  readonly onCloseBoardSummary: () => void;
}): ReactElement {
  const showBoard = p.settings.display === "board" && p.raw.data.rows.length > 0 && p.boardSummaryOpen;
  const rowCls = showBoard
    ? "flex min-w-0 flex-1 flex-col gap-3 lg:flex-row lg:items-start"
    : "flex min-w-0 flex-1 flex-col";
  return (
    <div className={rowCls}>
      <BodyMain
        context={p.context}
        raw={p.raw}
        settings={p.settings}
        columns={p.columns}
        onSort={p.onSort}
        pageProps={p.pageProps}
      />
      {showBoard ? (
        <BoardSummaryPanel
          context={p.context}
          raw={p.raw}
          settings={p.settings}
          columns={p.columns}
          onClose={p.onCloseBoardSummary}
        />
      ) : null}
    </div>
  );
}

function CollectionBody(p: BodyProps): ReactElement {
  const { raw, settings } = p;
  const { bodyRef, rightOffset, topOffset, leftOffset, mobileRightOffset } = useInspectorAnchor(p.inspector);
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
    <div ref={bodyRef} className="relative flex min-w-0 flex-1 flex-col">
      <CollectionBodyRow
        context={p.context}
        raw={raw}
        settings={settings}
        columns={p.columns}
        onSort={onSort}
        pageProps={pageProps}
        boardSummaryOpen={p.boardSummaryOpen}
        onCloseBoardSummary={p.onCloseBoardSummary}
      />
      {p.inspector ? (
        <InspectorOverlay
          rightOffset={rightOffset}
          topOffset={topOffset}
          leftOffset={leftOffset}
          mobileRightOffset={mobileRightOffset}
        >
          <InspectorSlot {...inspProps} section={p.inspector} />
        </InspectorOverlay>
      ) : null}
    </div>
  );
}

function useCollectionUiState(raw: UiCollectionViewProps) {
  const [panel, setPanel] = useState<ToolPanel>(null);
  const [saving, setSaving] = useState(false);
  const [boardSummaryOpen, setBoardSummaryOpen] = useState(true);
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
  const closeBoardSummary = () => {
    setBoardSummaryOpen(false);
  };
  return {
    panel,
    saving,
    boardSummaryOpen,
    settings,
    columns,
    emit,
    replace,
    toggleSave,
    togglePanel,
    closePanel,
    closeBoardSummary,
  };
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
function lookupFieldLabel(
  fieldKey: string,
  descriptor: UiComponentContext["operations"][number] | undefined,
): string | undefined {
  const key = `field-${encodeURIComponent(fieldKey)}`;
  const plugin = descriptor ? `entity.${descriptor.owner}` : "ui.collection-view";
  return (
    lookupLabel(plugin, descriptor?.collection?.locales, key) ??
    lookupLabel(schemaPresentation.namespace, schemaPresentation.locales, key)
  );
}

function resolveFieldLabel(
  field: UiCollectionViewProps["fields"][number],
  language: string,
  descriptor: UiComponentContext["operations"][number] | undefined,
): string {
  const explicit = field.labels?.[language];
  if (explicit) return explicit;
  if (field.label && field.label !== field.key) return field.label;
  return lookupFieldLabel(field.key, descriptor) ?? field.label;
}

function localizeFields(input: UiCollectionViewProps, context: UiComponentContext): UiCollectionViewProps {
  const language = localization()?.language().split("-")[0] ?? "en";
  const opName = input.data.operation;
  const descriptor = opName ? context.operations.find(({ name }) => name === opName) : undefined;
  return {
    ...input,
    fields: input.fields.map((field) => ({ ...field, label: resolveFieldLabel(field, language, descriptor) })),
  };
}

function ChromeHeader(p: {
  readonly context: UiComponentContext;
  readonly raw: UiCollectionViewProps;
  readonly state: ReturnType<typeof useCollectionUiState>;
}): ReactElement | null {
  if (p.raw.hideChrome) return null;
  const { state: s } = p;
  return (
    <>
      <CollectionHeader
        context={p.context}
        raw={p.raw}
        stream={<LiveStreamToggle context={p.context} raw={p.raw} />}
        settings={s.settings}
        columns={s.columns}
        panel={s.panel}
        saving={s.saving}
        onToggleSave={s.toggleSave}
        onTogglePanel={s.togglePanel}
      />
      <ActiveSubPanel context={p.context} raw={p.raw} settings={s.settings} panel={s.panel} onReplace={s.replace} />
    </>
  );
}

export default function CollectionViewComponent({
  context,
  props,
}: UiReactComponentProps<UiCollectionViewProps>): ReactElement {
  const raw = localizeFields((props ?? context.props) as UiCollectionViewProps, context);
  const s = useCollectionUiState(raw);
  const inspector = s.panel === "columns" || s.panel === "view" ? s.panel : null;
  return (
    <div className="ui-collection-view flex min-w-0 flex-col gap-3 pb-4" data-testid="collection-view">
      {raw.hideChrome ? <LiveStreamToggle context={context} raw={raw} /> : null}
      {raw.columnsOnly ? <ColumnsButton context={context} state={s} /> : null}
      <ChromeHeader context={context} raw={raw} state={s} />
      <LiveBufferBar context={context} raw={raw} />
      <CollectionBody
        context={context}
        raw={raw}
        settings={s.settings}
        columns={s.columns}
        inspector={inspector}
        boardSummaryOpen={s.boardSummaryOpen}
        onCloseBoardSummary={s.closeBoardSummary}
        emit={s.emit}
        onClose={s.closePanel}
      />
    </div>
  );
}
