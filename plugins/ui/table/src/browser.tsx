import { enumLabel } from "@madarch/contract-i18n";
import { t } from "./messages.ts";
import { useMemo, type ReactElement } from "react";
import { hashHref, record, text, type UiReactComponentProps } from "@madarch/contract-ui";
import { Badge, Metadata, Paragraph, Stack, TextLink, cn, type BadgeVariant } from "@madarch/ui-primitives";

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
  if (Array.isArray(raw)) {
    const cols = raw.filter((c): c is string => typeof c === "string" && c.length > 0);
    if (cols.length) return cols;
  }
  return rows[0] ? Object.keys(rows[0]) : [];
}

function optField(key: "operation" | "idField", val: string | undefined) {
  return val ? { [key]: val } : {};
}

function readConfig(context: UiReactComponentProps["context"]): TableConfig {
  const props = context.props;
  const rows = parseRows(props?.rows ?? context.data);
  return {
    columns: parseColumns(props?.columns, rows),
    rows,
    ...optField("operation", optStr(props?.operation)),
    ...optField("idField", optStr(props?.idField)),
    emptyMessage: optStr(props?.emptyMessage) ?? t("no-matching-records"),
  };
}

function badgeVariant(value: string): BadgeVariant {
  const key = value.trim().toLowerCase();
  if (DONE_STATES.has(key)) return "code";
  if (ACTIVE_STATES.has(key)) return "arch";
  if (RISK_STATES.has(key)) return "attention";
  if (KEY_STATES.has(key)) return "key";
  return "neutral";
}

function cellVisibility(column: string, colIdx: number): string {
  const key = column.toLowerCase();
  if (colIdx === 0 || MOBILE_KEEP.has(key)) return "";
  return "hidden md:table-cell";
}

function TableCellValue({
  column,
  value,
  isPrimary,
  row,
  operation,
  idField,
  display,
}: {
  readonly column: string;
  readonly value: unknown;
  readonly isPrimary: boolean;
  readonly row: Record<string, unknown>;
  readonly operation?: string;
  readonly idField?: string;
  readonly display: (value: string) => string;
}): ReactElement | string {
  const label = text(value);
  const id = isPrimary && operation && idField ? row[idField] : undefined;
  if (typeof id === "string" && operation) {
    return (
      <TextLink href={hashHref("collection", operation, id)} className="break-words">
        {label}
      </TextLink>
    );
  }
  if (label && BADGE_COLS.has(column.toLowerCase())) {
    return (
      <Badge variant={badgeVariant(label)} status>
        {display(label)}
      </Badge>
    );
  }
  return label;
}

function TableDataRow({
  row,
  columns,
  operation,
  idField,
  display,
}: {
  readonly row: Record<string, unknown>;
  readonly columns: readonly string[];
  readonly operation?: string;
  readonly idField?: string;
  readonly display: (value: string) => string;
}): ReactElement {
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
            column={column}
            value={row[column]}
            isPrimary={colIdx === 0}
            row={row}
            display={display}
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
  const descriptor = context.operations.find(({ name }) => name === operation);
  const display = (value: string) =>
    descriptor ? enumLabel(descriptor.owner, descriptor.collection?.locales, value) : value;
  if (!rows.length) return <Paragraph className="text-small text-muted">{emptyMessage}</Paragraph>;
  return (
    <Stack gap={2} className="ui-table-wrap">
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
                row={row}
                columns={columns}
                display={display}
                {...(operation ? { operation } : {})}
                {...(idField ? { idField } : {})}
              />
            ))}
          </tbody>
        </table>
      </div>
      <Metadata>{t("records", { count: rows.length })}</Metadata>
    </Stack>
  );
}
