import { enumLabel } from "@madarch/contract-i18n";
import { t } from "./messages.ts";
import { useMemo, type ReactElement } from "react";
import {
  cn,
  hashHref,
  record,
  text,
  type UiBadgeProps,
  type UiBadgeVariant,
  type UiComponentContext,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

interface TableConfig {
  readonly columns: readonly string[];
  readonly rows: readonly Record<string, unknown>[];
  readonly operation?: string;
  readonly idField?: string;
  readonly emptyMessage: string;
}

const optStr = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const BADGE_COLS = new Set(["status", "state", "priority", "severity", "kind", "type"]);
const MOBILE_KEEP = new Set(["status", "state", "priority"]);
const DONE_STATES = new Set(["done", "completed", "closed", "active", "verified", "approved"]);
const ACTIVE_STATES = new Set(["in_progress", "in_review", "open", "proposed", "review"]);
const RISK_STATES = new Set(["blocked", "rejected", "failed", "deprecated", "urgent", "critical", "p0", "high"]);
const KEY_STATES = new Set(["medium", "p1", "normal", "warning"]);

function parseRows(raw: unknown): readonly Record<string, unknown>[] {
  const list: unknown = record(raw)?.items ?? raw;
  return Array.isArray(list) ? list.map((item) => record(item) ?? { value: item }) : [];
}

function parseColumns(raw: unknown, rows: readonly Record<string, unknown>[]): readonly string[] {
  const cols = Array.isArray(raw) ? raw.filter((c): c is string => typeof c === "string" && c.length > 0) : [];
  return cols.length ? cols : rows[0] ? Object.keys(rows[0]) : [];
}

const optField = (key: "operation" | "idField", val: unknown) => {
  const s = optStr(val);
  return s ? { [key]: s } : {};
};

function readConfig(context: UiReactComponentProps["context"]): TableConfig {
  const props = context.props;
  const rows = parseRows(props?.rows ?? context.data);
  return {
    columns: parseColumns(props?.columns, rows),
    rows,
    ...optField("operation", props?.operation),
    ...optField("idField", props?.idField),
    emptyMessage: optStr(props?.emptyMessage) ?? t("no-matching-records"),
  };
}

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
}

function displayValue(context: UiComponentContext, operation: string | undefined, label: string): string {
  const descriptor = context.operations.find(({ name }) => name === operation);
  return descriptor ? enumLabel(descriptor.owner, descriptor.collection?.locales, label) : label;
}

function TableCellValue(p: TableCellProps): ReactElement | string {
  const { context, column, value, isPrimary, row, operation, idField } = p;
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
  if (label && BADGE_COLS.has(column.toLowerCase())) {
    const Badge = context.component<UiBadgeProps>("ui.badge");
    return (
      <Badge variant={badgeVariant(label)} status>
        {displayValue(context, operation, label)}
      </Badge>
    );
  }
  return label;
}

interface TableRowProps {
  readonly context: UiComponentContext;
  readonly row: Record<string, unknown>;
  readonly columns: readonly string[];
  readonly operation?: string;
  readonly idField?: string;
}

function TableDataRow({ context, row, columns, operation, idField }: TableRowProps): ReactElement {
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
          />
        </td>
      ))}
    </tr>
  );
}

export default function TableComponent({ context }: UiReactComponentProps): ReactElement {
  const { columns, rows, operation, idField, emptyMessage } = useMemo(() => readConfig(context), [context]);
  if (!rows.length) return <p className="m-0 text-small text-muted">{emptyMessage}</p>;
  return (
    <div className="ui-table-wrap flex flex-col gap-2">
      <div className="table-scroll overflow-x-auto rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)]">
        <table className="ui-table w-full border-collapse text-left text-small">
          <thead className="border-b border-line bg-[var(--surface-subtle)] text-meta uppercase tracking-wide text-muted">
            <tr>
              {columns.map((column, colIdx) => (
                <th key={column} scope="col" className={cn("px-3 py-2 font-medium", cellVisibility(column, colIdx))}>
                  {column}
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
              />
            ))}
          </tbody>
        </table>
      </div>
      <span className="text-meta text-muted">{t("records", { count: rows.length })}</span>
    </div>
  );
}
