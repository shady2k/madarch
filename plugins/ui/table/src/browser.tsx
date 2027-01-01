import { recordTitle } from "@madarch/contract-i18n";
import { LayoutTable } from "./layout.tsx";
import { t } from "./messages.ts";
import { CopyableKeyCell, TableHeaderRow } from "./table-cells.tsx";
import {
  cellVisibility,
  formatCellValue,
  isLabelListColumn,
  readConfig,
  recordId,
  type TablePresentation,
  type TableRowActions,
} from "./table-config.ts";
import {
  MobileRecordList,
  RecordOpenButton,
  renderBadgeOrText,
  renderInlineText,
  RowActions,
  RowSwitch,
} from "./table-views.tsx";
import { Fragment, useMemo, useSyncExternalStore, type ReactElement } from "react";
import {
  cn,
  objectHrefForOperation,
  text,
  type JsonValue,
  type UiButtonProps,
  type UiCollectionRowControls,
  type UiComponentContext,
  type UiReactComponentProps,
  type UiTableLayoutProps,
} from "@madarch/contract-ui";
import type { TableConfigValue } from "./table-config.ts";

const DESKTOP_MEDIA = "(min-width: 700px)";
const getIsDesktop = () =>
  typeof window === "undefined" || typeof window.matchMedia !== "function" || window.matchMedia(DESKTOP_MEDIA).matches;
function subscribeDesktop(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const mql = window.matchMedia(DESKTOP_MEDIA);
  mql.addEventListener("change", onChange);
  return () => {
    mql.removeEventListener("change", onChange);
  };
}
const useIsDesktop = () => useSyncExternalStore(subscribeDesktop, getIsDesktop, () => true);

interface RowOpts extends TableRowActions {
  readonly operation?: string;
  readonly idField?: string;
  readonly keyColumn?: string;
  readonly density?: "normal" | "compact";
  readonly presentation: TablePresentation;
  readonly rowControls?: (row: Readonly<Record<string, JsonValue>>) => UiCollectionRowControls | undefined;
}
const tableOpt = (c: RowOpts): RowOpts => ({
  presentation: c.presentation,
  ...(c.operation ? { operation: c.operation } : {}),
  ...(c.idField ? { idField: c.idField } : {}),
  ...(c.keyColumn ? { keyColumn: c.keyColumn } : {}),
  ...(c.density ? { density: c.density } : {}),
  ...(c.onInspect ? { onInspect: c.onInspect } : {}),
  ...(c.onOpen ? { onOpen: c.onOpen } : {}),
  ...(c.rowControls ? { rowControls: c.rowControls } : {}),
});
const TABLE_SCROLL =
  "table-scroll w-full max-w-full min-w-0 overflow-x-auto overscroll-x-contain rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)]";

interface CellProps extends RowOpts {
  readonly context: UiComponentContext;
  readonly column: string;
  readonly value: unknown;
  readonly isPrimary: boolean;
  readonly singleColumn: boolean;
  readonly row: Record<string, unknown>;
}
function PrimaryCell(
  p: CellProps & { readonly id: string; readonly op: string; readonly label: string },
): ReactElement {
  const href = objectHrefForOperation(p.context.operations, p.op, p.id);
  const label = renderInlineText(p.context, p.label);
  const link = href ? (
    <a href={href} className="break-words text-ink underline-offset-2 hover:underline">
      {label}
    </a>
  ) : (
    <span className="break-words text-ink">{label}</span>
  );
  if (!p.onInspect || !p.singleColumn) return link;
  const Button = p.context.component<UiButtonProps>("ui.button");
  const inspect = p.onInspect;
  return (
    <div className="flex items-center justify-between gap-2">
      {link}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="shrink-0"
        onClick={() => {
          inspect({
            row: p.row as Record<string, TableConfigValue>,
            column: p.column,
            value: p.value as TableConfigValue,
          });
        }}
      >
        {t("details")}
      </Button>
    </div>
  );
}
function renderPrimary(p: CellProps, label: string): ReactElement | undefined {
  const id = p.isPrimary ? recordId(p.row as Record<string, TableConfigValue>, p.idField) : undefined;
  if (!id) return undefined;
  if (p.onOpen)
    return (
      <RecordOpenButton
        context={p.context}
        id={id}
        label={label}
        className="max-w-full whitespace-normal break-words text-left text-ink"
        onOpen={p.onOpen}
      />
    );
  return p.operation ? <PrimaryCell {...p} id={id} op={p.operation} label={label} /> : undefined;
}

function renderControlTitleEl(
  context: UiComponentContext,
  label: string,
  controls: UiCollectionRowControls,
): ReactElement {
  const content = renderInlineText(context, label);
  if (controls.onOpen) {
    const Button = context.component<UiButtonProps>("ui.button");
    return (
      <Button
        type="button"
        variant="ghost"
        size="content"
        className="justify-start text-left !font-semibold !text-ink hover:underline"
        onClick={controls.onOpen}
      >
        {content}
      </Button>
    );
  }
  if (controls.href) {
    const Button = context.component<UiButtonProps>("ui.button");
    return (
      <Button
        href={controls.href}
        variant="ghost"
        size="content"
        className="justify-start text-left !font-semibold !text-ink hover:underline"
      >
        {content}
      </Button>
    );
  }
  return <span className="break-words font-semibold text-ink">{content}</span>;
}

function ControlTitle(p: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly controls: UiCollectionRowControls;
}): ReactElement {
  const { context, label, controls } = p;
  return (
    <div className="flex min-w-0 items-center gap-3">
      {controls.toggle ? <RowSwitch context={context} toggle={controls.toggle} /> : null}
      <div className="min-w-0 flex-1">
        {renderControlTitleEl(context, label, controls)}
        {controls.subtitle ? (
          <div className="break-words text-meta text-secondary">{renderInlineText(context, controls.subtitle)}</div>
        ) : null}
      </div>
    </div>
  );
}

const hasTitleControls = (c?: UiCollectionRowControls): c is UiCollectionRowControls =>
  Boolean(c && (c.toggle || c.onOpen || c.href || c.subtitle));

function InspectCellValue(p: CellProps & { readonly label: string }): ReactElement | string {
  const content = renderBadgeOrText(p.context, p.operation, p.column, p.label, p.presentation);
  if (!p.onInspect || !p.label) return content;
  const Button = p.context.component<UiButtonProps>("ui.button");
  const inspect = p.onInspect;
  return (
    <Button
      type="button"
      variant="ghost"
      size="content"
      className="max-w-full cursor-pointer text-left hover:underline"
      onClick={() => {
        inspect({
          row: p.row as Record<string, TableConfigValue>,
          column: p.column,
          value: p.value as TableConfigValue,
        });
      }}
    >
      {content}
    </Button>
  );
}

function tableCellLabel(p: CellProps): string {
  const label = formatCellValue(
    p.value as TableConfigValue,
    isLabelListColumn(p.context, p.operation, p.column, p.presentation.labelListFields),
  );
  return p.column === p.presentation.titleField
    ? recordTitle("ui.table", label, recordId(p.row as Record<string, TableConfigValue>, p.idField))
    : label;
}

function renderKeyCell(p: CellProps, label: string): ReactElement | undefined {
  if (!p.keyColumn || p.column !== p.keyColumn || !label) return undefined;
  const rawKey = text(p.value);
  return (
    <CopyableKeyCell context={p.context} value={rawKey || label} label={label}>
      {p.onOpen ? renderPrimary(p, label) : undefined}
    </CopyableKeyCell>
  );
}

function TableCellValue(
  p: CellProps & { readonly controls?: UiCollectionRowControls | undefined },
): ReactElement | string {
  const label = tableCellLabel(p);
  if (p.isPrimary && hasTitleControls(p.controls)) {
    return <ControlTitle context={p.context} label={label} controls={p.controls} />;
  }
  const keyCell = renderKeyCell(p, label);
  if (keyCell) return keyCell;
  const primary = renderPrimary(p, label);
  if (primary) return primary;
  return <InspectCellValue {...p} label={label} />;
}
interface TableRowProps extends RowOpts {
  readonly context: UiComponentContext;
  readonly row: Record<string, unknown>;
  readonly columns: readonly string[];
  readonly hasActions: boolean;
  readonly controls?: UiCollectionRowControls | undefined;
}
function primaryColumn(columns: readonly string[], opt: RowOpts): string | undefined {
  const title = opt.presentation.titleField;
  return title && columns.includes(title) ? title : columns[0];
}

function TableActionCell({
  context,
  pad,
  controls,
}: {
  readonly context: UiComponentContext;
  readonly pad: string;
  readonly controls?: UiCollectionRowControls | undefined;
}): ReactElement {
  return (
    <td className={cn(pad, "w-px whitespace-nowrap")}>
      {controls?.actions?.length ? <RowActions context={context} actions={controls.actions} /> : null}
    </td>
  );
}

function columnSizingClass(column: string, colIdx: number, primary: string | undefined, opt: RowOpts): string {
  if (opt.keyColumn && column === opt.keyColumn) return "whitespace-nowrap";
  if (opt.presentation.badgeColumns.has(column.toLowerCase())) return "whitespace-normal";
  if (opt.presentation.columnWidths?.[column]) return "whitespace-normal break-words";
  if (column === primary || colIdx === 0) return "min-w-[14rem] max-w-[28rem] whitespace-normal break-words";
  return "min-w-[8rem] max-w-[24rem] whitespace-normal break-words";
}

function TableDataRow({ context, row, columns, hasActions, controls, ...opt }: TableRowProps): ReactElement {
  const primary = primaryColumn(columns, opt);
  const pad =
    opt.density === "compact"
      ? "px-2 py-1 align-middle text-secondary md:px-3"
      : "px-2 py-2 align-middle text-secondary md:px-3";
  return (
    <tr
      data-testid={controls?.testId}
      className="transition-colors hover:bg-[var(--surface-hover)] focus-within:bg-[var(--surface-hover)]"
    >
      {columns.map((column, colIdx) => (
        <td
          key={column}
          className={cn(
            pad,
            columnSizingClass(column, colIdx, primary, opt),
            cellVisibility(column, colIdx, opt.presentation.mobileColumns),
          )}
        >
          <TableCellValue
            context={context}
            column={column}
            value={row[column]}
            isPrimary={column === primary}
            singleColumn={columns.length === 1}
            row={row}
            controls={controls}
            {...opt}
          />
        </td>
      ))}
      {hasActions ? <TableActionCell context={context} pad={pad} controls={controls} /> : null}
    </tr>
  );
}
function headerPropsOf(cfg: ReturnType<typeof readConfig>, hasActions: boolean) {
  return {
    columns: cfg.columns,
    stickyHeader: cfg.stickyHeader,
    mobileColumns: cfg.presentation.mobileColumns,
    hasActions,
    ...(cfg.actionsLabel ? { actionsLabel: cfg.actionsLabel } : {}),
    ...(cfg.operation ? { operation: cfg.operation } : {}),
    ...(cfg.columnLabels ? { columnLabels: cfg.columnLabels } : {}),
    ...(cfg.sort ? { sort: cfg.sort } : {}),
    ...(cfg.sortableColumns ? { sortableColumns: cfg.sortableColumns } : {}),
    ...(cfg.onSort ? { onSort: cfg.onSort } : {}),
  };
}

function TableSeparator({ label, span }: { label: string; span: number }) {
  return (
    <tr>
      <td colSpan={span}>
        <h2 className="m-0 px-2 py-2 text-small font-semibold text-secondary" data-testid="collection-day">
          {label}
        </h2>
      </td>
    </tr>
  );
}

function DesktopRows({
  context,
  cfg,
  opt,
  hasActions,
  controls,
}: {
  context: UiComponentContext;
  cfg: ReturnType<typeof readConfig>;
  opt: RowOpts;
  hasActions: boolean;
  controls: readonly (UiCollectionRowControls | undefined)[];
}) {
  return (
    <tbody className="divide-y divide-line">
      {cfg.rows.map((row, rowIdx) => {
        const separator = cfg.separators[rowIdx];
        return (
          <Fragment key={cfg.separators.length ? (recordId(row, cfg.idField) ?? String(rowIdx)) : String(rowIdx)}>
            {typeof separator === "string" ? (
              <TableSeparator label={separator} span={cfg.columns.length + Number(hasActions)} />
            ) : null}
            <TableDataRow
              context={context}
              row={row}
              columns={cfg.columns}
              hasActions={hasActions}
              controls={controls[rowIdx]}
              {...opt}
            />
          </Fragment>
        );
      })}
    </tbody>
  );
}

export default function TableComponent({ context, props }: UiReactComponentProps<UiTableLayoutProps>): ReactElement {
  return props?.layout ? <LayoutTable {...props.layout} /> : <RecordTable context={context} />;
}

const mobileListProps = (context: UiComponentContext, cfg: ReturnType<typeof readConfig>) => ({
  context,
  columns: cfg.columns,
  rows: cfg.rows,
  separators: cfg.separators,
  ...(cfg.columnLabels ? { columnLabels: cfg.columnLabels } : {}),
});

function RecordTable({ context }: Pick<UiReactComponentProps, "context">): ReactElement {
  const cfg = useMemo(() => readConfig(context), [context]);
  const isDesktop = useIsDesktop();
  if (!cfg.rows.length) return <p className="m-0 text-small text-muted">{cfg.emptyMessage}</p>;
  const opt = tableOpt(cfg);
  if (cfg.summaryList || !isDesktop)
    return <MobileRecordList {...mobileListProps(context, cfg)} {...opt} summary={cfg.summaryList} />;
  const rowControlsList = cfg.rows.map((row) => cfg.rowControls?.(row as Readonly<Record<string, JsonValue>>));
  const hasActions = rowControlsList.some((c) => Boolean(c?.actions?.length));
  return (
    <div
      className={cn("ui-table-wrap flex min-w-0 w-full flex-col gap-2", cfg.compact ? "max-w-[760px]" : "max-w-full")}
    >
      <div className={cn(TABLE_SCROLL, cfg.stickyHeader && "max-h-[65dvh] overflow-y-auto")}>
        <table className="ui-table w-full border-collapse text-left text-small" data-density={cfg.density}>
          <colgroup>
            {cfg.columns.map((column) => (
              <col
                key={column}
                style={
                  cfg.presentation.columnWidths?.[column] ? { width: cfg.presentation.columnWidths[column] } : undefined
                }
              />
            ))}
            {hasActions ? <col className="w-px" /> : null}
          </colgroup>
          <TableHeaderRow context={context} {...headerPropsOf(cfg, hasActions)} />
          <DesktopRows context={context} cfg={cfg} opt={opt} hasActions={hasActions} controls={rowControlsList} />
        </table>
      </div>
      {cfg.hideRecordCount ? null : (
        <span className="text-meta text-muted">{t("records", { count: cfg.rows.length })}</span>
      )}
    </div>
  );
}
