import { useMemo, type ReactElement } from "react";
import { hashHref, record, text, type UiReactComponentProps } from "@madarch/contract-ui";
import { Metadata, Paragraph, Stack, TextLink } from "@madarch/ui-primitives";

interface TableConfig {
  readonly columns: readonly string[];
  readonly rows: readonly Record<string, unknown>[];
  readonly operation?: string;
  readonly idField?: string;
  readonly emptyMessage: string;
}

const optStr = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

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
    emptyMessage: optStr(props?.emptyMessage) ?? "No matching records.",
  };
}

function TableCellValue({
  value,
  isPrimary,
  row,
  operation,
  idField,
}: {
  value: unknown;
  isPrimary: boolean;
  row: Record<string, unknown>;
  operation?: string;
  idField?: string;
}): ReactElement | string {
  const label = text(value);
  const id = isPrimary && operation && idField ? row[idField] : undefined;
  if (typeof id === "string" && operation) {
    return <TextLink href={hashHref("collection", operation, id)}>{label}</TextLink>;
  }
  return label;
}

export default function TableComponent({ context }: UiReactComponentProps): ReactElement {
  const { columns, rows, operation, idField, emptyMessage } = useMemo(() => readConfig(context), [context]);
  if (!rows.length) return <Paragraph className="text-small text-muted">{emptyMessage}</Paragraph>;
  return (
    <Stack gap={2} className="ui-table-wrap">
      <div className="table-scroll overflow-x-auto rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)]">
        <table className="ui-table w-full border-collapse text-left text-small">
          <thead className="border-b border-line bg-[var(--surface-subtle)] text-meta uppercase tracking-wide text-muted">
            <tr>
              {columns.map((column) => (
                <th key={column} scope="col" className="px-3 py-2 font-medium">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((row, rowIdx) => (
              <tr key={String(rowIdx)} className="transition-colors hover:bg-[var(--surface-hover)]">
                {columns.map((column, colIdx) => (
                  <td key={column} className="px-3 py-2 align-top text-ink">
                    <TableCellValue
                      value={row[column]}
                      isPrimary={colIdx === 0}
                      row={row}
                      {...(operation ? { operation } : {})}
                      {...(idField ? { idField } : {})}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Metadata>{`${String(rows.length)} records`}</Metadata>
    </Stack>
  );
}
