import { t } from "./messages.ts";
import { cellVisibility, readConfig, type TableInspectEvent } from "./table-config.ts";
import { MobileRecordList, renderBadgeOrText, TableHeaderRow } from "./table-views.tsx";
import { useMemo, useSyncExternalStore, type ReactElement } from "react";
import {
  cn,
  hashHref,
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

const tableOpt = (operation?: string, idField?: string, onInspect?: (s: TableInspectEvent) => void) => ({
  ...(operation ? { operation } : {}),
  ...(idField ? { idField } : {}),
  ...(onInspect ? { onInspect } : {}),
});

const TABLE_SCROLL =
  "table-scroll w-full max-w-full min-w-0 overflow-x-auto overscroll-x-contain rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)]";

interface TableCellProps {
  readonly context: UiComponentContext;
  readonly column: string;
  readonly value: unknown;
  readonly isPrimary: boolean;
  readonly singleColumn: boolean;
  readonly row: Record<string, unknown>;
  readonly operation?: string;
  readonly idField?: string;
  readonly onInspect?: (selection: TableInspectEvent) => void;
}

function PrimaryCell(
  p: TableCellProps & { readonly id: string; readonly op: string; readonly label: string },
): ReactElement {
  const link = (
    <a href={hashHref("collection", p.op, p.id)} className="break-words text-ink underline-offset-2 hover:underline">
      {p.label}
    </a>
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

function TableCellValue(p: TableCellProps): ReactElement | string {
  const label = text(p.value);
  const id = p.isPrimary && p.operation && p.idField ? p.row[p.idField] : undefined;
  if (typeof id === "string" && p.operation) return <PrimaryCell {...p} id={id} op={p.operation} label={label} />;
  const content = renderBadgeOrText(p.context, p.operation, p.column, label);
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

interface TableRowProps {
  readonly context: UiComponentContext;
  readonly row: Record<string, unknown>;
  readonly columns: readonly string[];
  readonly operation?: string;
  readonly idField?: string;
  readonly onInspect?: (selection: TableInspectEvent) => void;
}

function TableDataRow({ context, row, columns, operation, idField, onInspect }: TableRowProps): ReactElement {
  return (
    <tr className="transition-colors hover:bg-[var(--surface-hover)]">
      {columns.map((column, colIdx) => (
        <td
          key={column}
          className={cn(
            "px-2 py-2 align-top text-ink md:px-3",
            colIdx === 0 ? "min-w-0 break-words" : "whitespace-normal md:whitespace-nowrap",
            cellVisibility(column, colIdx),
          )}
        >
          <TableCellValue
            context={context}
            column={column}
            value={row[column]}
            isPrimary={colIdx === 0}
            singleColumn={columns.length === 1}
            row={row}
            {...(operation ? { operation } : {})}
            {...(idField ? { idField } : {})}
            {...(onInspect ? { onInspect } : {})}
          />
        </td>
      ))}
    </tr>
  );
}

export default function TableComponent({ context }: UiReactComponentProps): ReactElement {
  const { columns, columnLabels, rows, operation, idField, emptyMessage, stickyHeader, onInspect } = useMemo(
    () => readConfig(context),
    [context],
  );
  const isDesktop = useIsDesktop();
  if (!rows.length) return <p className="m-0 text-small text-muted">{emptyMessage}</p>;
  const opt = tableOpt(operation, idField, onInspect);
  if (!isDesktop) return <MobileRecordList context={context} columns={columns} rows={rows} {...opt} />;
  return (
    <div className="ui-table-wrap flex min-w-0 w-full max-w-full flex-col gap-2">
      <div className={cn(TABLE_SCROLL, stickyHeader && "max-h-[65dvh] overflow-y-auto")}>
        <table className="ui-table w-full border-collapse text-left text-small">
          <TableHeaderRow
            context={context}
            columns={columns}
            stickyHeader={stickyHeader}
            {...(operation ? { operation } : {})}
            {...(columnLabels ? { columnLabels } : {})}
          />
          <tbody className="divide-y divide-line">
            {rows.map((row, rowIdx) => (
              <TableDataRow key={String(rowIdx)} context={context} row={row} columns={columns} {...opt} />
            ))}
          </tbody>
        </table>
      </div>
      <span className="text-meta text-muted">{t("records", { count: rows.length })}</span>
    </div>
  );
}
