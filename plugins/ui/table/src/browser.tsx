import { t } from "./messages.ts";
import { displayValue, headerLabel, readConfig, type TableInspectEvent } from "./table-config.ts";
import { useMemo, type ReactElement } from "react";
import {
  cn,
  hashHref,
  text,
  type UiBadgeProps,
  type UiBadgeVariant,
  type UiButtonProps,
  type UiComponentContext,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

const TABLE_SCROLL =
  "table-scroll w-full max-w-full min-w-0 overflow-x-auto overscroll-x-contain rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)]";
const TABLE_HEAD = "border-b border-line bg-[var(--surface-subtle)] text-meta uppercase tracking-wide text-muted";

const BADGE_COLS = new Set(["status", "state", "priority", "severity", "kind", "type"]);
const MOBILE_KEEP = new Set(["status", "state", "priority"]);
const DONE_STATES = new Set(["done", "completed", "closed", "active", "verified", "approved"]);
const ACTIVE_STATES = new Set(["in_progress", "in_review", "open", "proposed", "review"]);
const RISK_STATES = new Set(["blocked", "rejected", "failed", "deprecated", "urgent", "critical", "p0", "high"]);
const KEY_STATES = new Set(["medium", "p1", "normal", "warning"]);

function badgeVariant(value: string): UiBadgeVariant {
  const key = value.trim().toLowerCase();
  if (DONE_STATES.has(key)) return "code";
  if (ACTIVE_STATES.has(key)) return "arch";
  if (RISK_STATES.has(key)) return "attention";
  if (KEY_STATES.has(key)) return "key";
  return "neutral";
}

function cellVisibility(column: string, colIdx: number): string {
  return colIdx === 0 || MOBILE_KEEP.has(column.toLowerCase()) ? "" : "hidden md:table-cell";
}

interface TableCellProps {
  readonly context: UiComponentContext;
  readonly column: string;
  readonly value: unknown;
  readonly isPrimary: boolean;
  readonly row: Record<string, unknown>;
  readonly operation?: string;
  readonly idField?: string;
  readonly onInspect?: (selection: TableInspectEvent) => void;
}

function renderCellContent(p: TableCellProps, label: string): ReactElement | string {
  if (label && BADGE_COLS.has(p.column.toLowerCase())) {
    const Badge = p.context.component<UiBadgeProps>("ui.badge");
    return (
      <Badge variant={badgeVariant(label)} status>
        {displayValue(p.context, p.operation, label)}
      </Badge>
    );
  }
  return label;
}

function TableCellValue(p: TableCellProps): ReactElement | string {
  const { context, column, value, isPrimary, row, operation, idField, onInspect } = p;
  const label = text(value);
  const id = isPrimary && operation && idField ? row[idField] : undefined;
  if (typeof id === "string" && operation) {
    return (
      <a
        href={hashHref("collection", operation, id)}
        className="break-words text-ink underline-offset-2 hover:underline"
      >
        {label}
      </a>
    );
  }
  const content = renderCellContent(p, label);
  if (!onInspect || !label) return content;
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button
      type="button"
      variant="ghost"
      size="content"
      className="max-w-full cursor-pointer text-left hover:underline"
      onClick={() => {
        onInspect({ row, column, value });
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
            "px-3 py-2 align-top text-ink",
            colIdx === 0 ? "min-w-0 break-words" : "whitespace-nowrap",
            cellVisibility(column, colIdx),
          )}
        >
          <TableCellValue
            context={context}
            column={column}
            value={row[column]}
            isPrimary={colIdx === 0}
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
  if (!rows.length) return <p className="m-0 text-small text-muted">{emptyMessage}</p>;
  return (
    <div className="ui-table-wrap flex min-w-0 w-full max-w-full flex-col gap-2">
      <div className={cn(TABLE_SCROLL, stickyHeader && "max-h-[65dvh] overflow-y-auto")}>
        <table className="ui-table w-full border-collapse text-left text-small">
          <thead className={cn(TABLE_HEAD, stickyHeader && "sticky top-0 z-10")}>
            <tr>
              {columns.map((column, colIdx) => (
                <th key={column} scope="col" className={cn("px-3 py-2 font-medium", cellVisibility(column, colIdx))}>
                  {headerLabel(context, operation, column, columnLabels)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((row, rowIdx) => (
              <TableDataRow
                key={String(rowIdx)}
                context={context}
                row={row}
                columns={columns}
                {...(operation ? { operation } : {})}
                {...(idField ? { idField } : {})}
                {...(onInspect ? { onInspect } : {})}
              />
            ))}
          </tbody>
        </table>
      </div>
      <span className="text-meta text-muted">{t("records", { count: rows.length })}</span>
    </div>
  );
}
