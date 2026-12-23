import { t } from "./messages.ts";
import { CopyableKeyCell, TableHeaderRow } from "./table-cells.tsx";
import { cellVisibility, readConfig, recordId, type TablePresentation, type TableRowActions } from "./table-config.ts";
import { MobileRecordList, RecordOpenButton, renderBadgeOrText } from "./table-views.tsx";
import { useMemo, useSyncExternalStore, type ReactElement } from "react";
import {
  cn,
  objectHrefForOperation,
  text,
  type UiButtonProps,
  type UiComponentContext,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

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
}
const tableOpt = (c: RowOpts): RowOpts => ({
  presentation: c.presentation,
  ...(c.operation ? { operation: c.operation } : {}),
  ...(c.idField ? { idField: c.idField } : {}),
  ...(c.keyColumn ? { keyColumn: c.keyColumn } : {}),
  ...(c.density ? { density: c.density } : {}),
  ...(c.onInspect ? { onInspect: c.onInspect } : {}),
  ...(c.onOpen ? { onOpen: c.onOpen } : {}),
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
  const link = href ? (
    <a href={href} className="break-words text-ink underline-offset-2 hover:underline">
      {p.label}
    </a>
  ) : (
    <span className="break-words text-ink">{p.label}</span>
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
          inspect({ row: p.row, column: p.column, value: p.value });
        }}
      >
        {t("details")}
      </Button>
    </div>
  );
}
function renderPrimary(p: CellProps, label: string): ReactElement | undefined {
  const id = p.isPrimary ? recordId(p.row, p.idField) : undefined;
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

function TableCellValue(p: CellProps): ReactElement | string {
  const label = text(p.value);
  if (p.keyColumn && p.column === p.keyColumn && label) {
    return (
      <CopyableKeyCell context={p.context} value={label}>
        {p.onOpen ? renderPrimary(p, label) : undefined}
      </CopyableKeyCell>
    );
  }
  const primary = renderPrimary(p, label);
  if (primary) return primary;
  const content = renderBadgeOrText(p.context, p.operation, p.column, label, p.presentation);
  if (!p.onInspect || !label) return content;
  const Button = p.context.component<UiButtonProps>("ui.button");
  const inspect = p.onInspect;
  return (
    <Button
      type="button"
      variant="ghost"
      size="content"
      className="max-w-full cursor-pointer text-left hover:underline"
      onClick={() => {
        inspect({ row: p.row, column: p.column, value: p.value });
      }}
    >
      {content}
    </Button>
  );
}
interface TableRowProps extends RowOpts {
  readonly context: UiComponentContext;
  readonly row: Record<string, unknown>;
  readonly columns: readonly string[];
}
function TableDataRow({ context, row, columns, ...opt }: TableRowProps): ReactElement {
  const title = opt.presentation.titleField;
  const primary = opt.onOpen && title && columns.includes(title) ? title : columns[0];
  return (
    <tr className="transition-colors hover:bg-[var(--surface-hover)]">
      {columns.map((column, colIdx) => (
        <td
          key={column}
          className={cn(
            opt.density === "compact" ? "px-2 py-1 align-top text-ink md:px-3" : "px-2 py-2 align-top text-ink md:px-3",
            colIdx === 0 ? "min-w-0 break-words" : "whitespace-normal md:whitespace-nowrap",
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
            {...opt}
          />
        </td>
      ))}
    </tr>
  );
}
function headerPropsOf(cfg: ReturnType<typeof readConfig>) {
  return {
    columns: cfg.columns,
    stickyHeader: cfg.stickyHeader,
    mobileColumns: cfg.presentation.mobileColumns,
    ...(cfg.operation ? { operation: cfg.operation } : {}),
    ...(cfg.columnLabels ? { columnLabels: cfg.columnLabels } : {}),
    ...(cfg.sort ? { sort: cfg.sort } : {}),
    ...(cfg.sortableColumns ? { sortableColumns: cfg.sortableColumns } : {}),
    ...(cfg.onSort ? { onSort: cfg.onSort } : {}),
  };
}

export default function TableComponent({ context }: UiReactComponentProps): ReactElement {
  const cfg = useMemo(() => readConfig(context), [context]);
  const isDesktop = useIsDesktop();
  if (!cfg.rows.length) return <p className="m-0 text-small text-muted">{cfg.emptyMessage}</p>;
  const opt = tableOpt(cfg);
  if (!isDesktop) return <MobileRecordList context={context} columns={cfg.columns} rows={cfg.rows} {...opt} />;
  return (
    <div className="ui-table-wrap flex min-w-0 w-full max-w-full flex-col gap-2">
      <div className={cn(TABLE_SCROLL, cfg.stickyHeader && "max-h-[65dvh] overflow-y-auto")}>
        <table className="ui-table w-full border-collapse text-left text-small" data-density={cfg.density}>
          <TableHeaderRow context={context} {...headerPropsOf(cfg)} />
          <tbody className="divide-y divide-line">
            {cfg.rows.map((row, rowIdx) => (
              <TableDataRow key={String(rowIdx)} context={context} row={row} columns={cfg.columns} {...opt} />
            ))}
          </tbody>
        </table>
      </div>
      <span className="text-meta text-muted">{t("records", { count: cfg.rows.length })}</span>
    </div>
  );
}
