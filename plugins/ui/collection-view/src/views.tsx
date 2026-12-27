import type { ReactElement } from "react";
import { declaredValueLabel, localization, recordTitle } from "@madarch/contract-i18n";
import {
  text,
  type JsonValue,
  type ObjectRef,
  type RowsResult,
  type UiButtonProps,
  type UiCollectionMessageProps,
  type UiCollectionViewProps,
  type UiComponentContext,
  type UiEntityRowProps,
  type ViewDensity,
  type ViewSpec,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { FieldsView } from "./fields.tsx";

type Row = Readonly<Record<string, JsonValue>>;

const rowRef = (row: Row, data: RowsResult): ObjectRef | undefined => {
  const idVal = row[data.idField ?? "id"];
  return typeof idVal === "string" && idVal && data.entityKind ? { entityKind: data.entityKind, id: idVal } : undefined;
};
const rowLabel = (row: Row, data: RowsResult, cols: readonly string[]): string =>
  recordTitle("ui.collection-view", text(row[data.titleField ?? cols[0] ?? ""]), row[data.idField ?? "id"]);

function displayGroupValue(
  context: Pick<UiComponentContext, "operations">,
  operation: string | undefined,
  groupField: string,
  rawValue: string,
): string {
  if (!rawValue) return t("ungrouped");
  const descriptor = operation ? context.operations.find(({ name }) => name === operation) : undefined;
  if (!descriptor?.collection?.enumFields?.includes(groupField)) return rawValue;
  return declaredValueLabel(descriptor.owner, descriptor.collection.locales, rawValue);
}

function groupRows(
  context: Pick<UiComponentContext, "operations">,
  operation: string | undefined,
  rows: readonly Row[],
  groupField: string,
): readonly (readonly [string, readonly Row[]])[] {
  const map = new Map<string, Row[]>();
  for (const row of rows) {
    const k = displayGroupValue(context, operation, groupField, text(row[groupField]));
    const bucket = map.get(k) ?? [];
    bucket.push(row);
    map.set(k, bucket);
  }
  return [...map.entries()];
}

function EmptyCopy({ context }: { readonly context: UiComponentContext }): ReactElement {
  if (context.hasReactComponent?.("ui.collection-message")) {
    const Message = context.component<UiCollectionMessageProps>("ui.collection-message");
    return <Message kind="empty" text={t("empty")} />;
  }
  return <p className="m-0 text-small text-muted">{t("empty")}</p>;
}

function RowEntityLink(p: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly openable: boolean;
  readonly open: () => void;
}): ReactElement {
  const EntityRow = p.context.component<UiEntityRowProps>("ui.entity-row");
  return <EntityRow label={p.label} {...(p.openable ? { onOpen: p.open } : {})} />;
}

function RowButtonLink(p: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly open: () => void;
}): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <Button type="button" variant="link" size="content" className="text-left text-small text-ink" onClick={p.open}>
      {p.label}
    </Button>
  );
}

function RowLink(p: {
  readonly context: UiComponentContext;
  readonly row: Row;
  readonly data: RowsResult;
  readonly columns: readonly string[];
  readonly canOpen: boolean;
  readonly onOpen: (ref: ObjectRef) => void;
}): ReactElement {
  const ref = rowRef(p.row, p.data);
  const label = rowLabel(p.row, p.data, p.columns);
  const openable = Boolean(ref && p.canOpen);
  const open = () => {
    if (ref) p.onOpen(ref);
  };
  if (p.context.hasReactComponent?.("ui.entity-row")) {
    return <RowEntityLink context={p.context} label={label} openable={openable} open={open} />;
  }
  return openable ? (
    <RowButtonLink context={p.context} label={label} open={open} />
  ) : (
    <span className="text-small text-ink">{label}</span>
  );
}

interface GroupedProps {
  readonly context: UiComponentContext;
  readonly data: RowsResult;
  readonly columns: readonly string[];
  readonly groupField: string;
  readonly density: ViewDensity;
  readonly canOpen: boolean;
  readonly onOpen: (ref: ObjectRef) => void;
}

function BoardView(p: GroupedProps): ReactElement {
  if (!p.data.rows.length) return <EmptyCopy context={p.context} />;
  const pad = p.density === "compact" ? "p-2" : "p-3";
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-3" data-testid="collection-board" data-density={p.density}>
      {groupRows(p.context, p.data.operation, p.data.rows, p.groupField).map(([group, rows]) => (
        <div key={group} className="flex flex-col gap-2 rounded-[var(--radius-card)] border border-line p-2">
          <div className="flex items-center justify-between text-meta font-semibold text-muted">
            <span>{group}</span>
            <span>{rows.length}</span>
          </div>
          {rows.map((row, idx) => (
            <div key={String(idx)} className={`rounded-[var(--radius-control)] border border-line ${pad}`}>
              <RowLink
                context={p.context}
                row={row}
                data={p.data}
                columns={p.columns}
                canOpen={p.canOpen}
                onOpen={p.onOpen}
              />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function TreeRow({ p, row }: { readonly p: GroupedProps; readonly row: Row }): ReactElement {
  const gap = p.density === "compact" ? "py-0.5" : "py-1.5";
  return (
    <li className={gap}>
      <RowLink context={p.context} row={row} data={p.data} columns={p.columns} canOpen={p.canOpen} onOpen={p.onOpen} />
    </li>
  );
}

function TreeView(p: GroupedProps): ReactElement {
  if (!p.data.rows.length) return <EmptyCopy context={p.context} />;
  return (
    <div
      className="flex flex-col gap-2 rounded-[var(--radius-card)] border border-line p-3"
      data-testid="collection-tree"
      data-density={p.density}
    >
      {groupRows(p.context, p.data.operation, p.data.rows, p.groupField).map(([group, rows]) => (
        <div key={group} className="flex flex-col gap-1">
          <div className="text-meta font-semibold text-muted">{`${group} (${String(rows.length)})`}</div>
          <ul className="m-0 list-none space-y-0.5 pl-4">
            {rows.map((row, idx) => (
              <TreeRow key={String(idx)} p={p} row={row} />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

interface ContentProps {
  readonly context: UiComponentContext;
  readonly raw: UiCollectionViewProps;
  readonly settings: ViewSpec;
  readonly columns: readonly string[];
  readonly onSort: (field: string) => void;
}

const columnWidthProps = (raw: UiCollectionViewProps) => (raw.columnWidths ? { columnWidths: raw.columnWidths } : {});

const mobileLayoutProps = (raw: UiCollectionViewProps) => ({
  ...(raw.mobileColumns ? { mobileColumns: raw.mobileColumns } : {}),
  ...(raw.mobileHeaderColumns ? { mobileHeaderColumns: raw.mobileHeaderColumns } : {}),
  ...(raw.mobileFooterColumns ? { mobileFooterColumns: raw.mobileFooterColumns } : {}),
});

function rowControlProps(raw: ContentProps["raw"]) {
  return {
    ...(raw.rowControls ? { rowControls: raw.rowControls } : {}),
    ...mobileLayoutProps(raw),
    ...columnWidthProps(raw),
    ...(raw.badgeColumns ? { badgeColumns: raw.badgeColumns } : {}),
    ...(raw.statusIcons ? { statusIcons: true } : {}),
    ...(raw.showStatusLabels ? { showStatusLabels: true } : {}),
    ...(raw.statusVariants ? { statusVariants: raw.statusVariants } : {}),
    ...(raw.compact ? { compact: true } : {}),
  };
}

function tableTitleField(titleField: string | undefined, columns: readonly string[]): string | undefined {
  return titleField && columns.includes(titleField) ? titleField : undefined;
}

function rowSetContractProps(
  data: RowsResult,
  raw: UiCollectionViewProps,
): { operation?: string; badgeColumns?: readonly string[] } {
  const out: { operation?: string; badgeColumns?: readonly string[] } = {};
  if (data.operation) out.operation = data.operation;
  if (data.badgeColumns?.length && !raw.badgeColumns) out.badgeColumns = data.badgeColumns;
  return out;
}

function daySeparators(rows: readonly Row[], field: string): readonly (string | null)[] {
  const format = new Intl.DateTimeFormat(localization()?.language() || undefined, { dateStyle: "long" });
  let last: string | undefined;
  return rows.map((row) => {
    const raw = text(row[field]);
    const ms = Date.parse(raw);
    const label = Number.isFinite(ms) ? format.format(ms) : raw || t("ungrouped");
    if (label === last) return null;
    last = label;
    return label;
  });
}

function tableRows(context: Pick<UiComponentContext, "operations">, raw: UiCollectionViewProps, groupBy?: string) {
  const { rows } = raw.data;
  if (groupBy) {
    const groups = groupRows(context, raw.data.operation, rows, groupBy);
    return {
      rows: groups.flatMap(([, members]) => members),
      separators: groups.flatMap(([name, members]) => members.map((_, index) => (index === 0 ? name : null))),
    };
  }
  return { rows, separators: raw.groupByDay ? daySeparators(rows, raw.groupByDay) : undefined };
}

function TableSlot(p: ContentProps): ReactElement {
  const Table = p.context.component("ui.table");
  const { raw, settings } = p;
  const { entityKind, titleField } = raw.data;
  const onOpen =
    entityKind && raw.allowed.includes("open")
      ? (id: string) => {
          raw.onIntent({ kind: "open", ref: { entityKind, id } });
        }
      : undefined;
  return (
    <Table
      {...tableRows(p.context, raw, settings.groupBy)}
      hideRecordCount={!raw.hideChrome}
      titleField={tableTitleField(titleField, p.columns)}
      onOpen={onOpen}
      columns={p.columns}
      columnLabels={Object.fromEntries(raw.fields.map((f) => [f.key, f.label]))}
      idField={raw.data.idField ?? "id"}
      keyColumn={raw.data.keyField}
      labelListFields={raw.data.labelListFields}
      {...rowSetContractProps(raw.data, raw)}
      density={settings.density ?? "normal"}
      sort={settings.sort}
      sortableColumns={raw.fields.filter((f) => f.sortable).map((f) => f.key)}
      onSort={raw.allowed.includes("preview") ? p.onSort : undefined}
      {...rowControlProps(raw)}
    />
  );
}

function RowsView(p: ContentProps): ReactElement {
  const display = p.settings.display;
  if (display !== "board" && display !== "tree") return <TableSlot {...p} />;
  const shared = {
    context: p.context,
    data: p.raw.data,
    columns: p.columns,
    groupField: p.settings.groupBy ?? p.columns[1] ?? p.columns[0] ?? "id",
    density: p.settings.density ?? "normal",
    canOpen: p.raw.allowed.includes("open"),
    onOpen: (ref: ObjectRef) => {
      p.raw.onIntent({ kind: "open", ref });
    },
  };
  return display === "board" ? <BoardView {...shared} /> : <TreeView {...shared} />;
}

export function ContentView(p: ContentProps): ReactElement {
  if (p.raw.presentation === "fields") return <FieldsView context={p.context} raw={p.raw} />;
  if (p.raw.presentation !== "log") return <RowsView {...p} />;
  const LogViewer = p.context.component("ui.log-viewer");
  return <LogViewer entries={p.raw.data.rows} />;
}
