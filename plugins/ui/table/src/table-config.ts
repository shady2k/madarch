import { record, type UiReactComponentProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

interface TableConfig {
  readonly columns: readonly string[];
  readonly rows: readonly Record<string, unknown>[];
  readonly operation?: string;
  readonly idField?: string;
  readonly emptyMessage: string;
  readonly stickyHeader: boolean;
}

const optStr = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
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

export function readConfig(context: UiReactComponentProps["context"]): TableConfig {
  const props = context.props;
  const rows = parseRows(props?.rows ?? context.data);
  return {
    columns: parseColumns(props?.columns, rows),
    rows,
    ...optField("operation", props?.operation),
    ...optField("idField", props?.idField),
    emptyMessage: optStr(props?.emptyMessage) ?? t("no-matching-records"),
    stickyHeader: props?.stickyHeader === true,
  };
}
