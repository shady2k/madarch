import { enumLabel, messages } from "@madarch/contract-i18n";
import { record, type UiComponentContext, type UiReactComponentProps } from "@madarch/contract-ui";
import { columnLabel, t } from "./messages.ts";

export interface TableInspectEvent {
  readonly row: Record<string, unknown>;
  readonly column: string;
  readonly value: unknown;
}

interface TableConfig {
  readonly columns: readonly string[];
  readonly columnLabels?: Readonly<Record<string, string>>;
  readonly rows: readonly Record<string, unknown>[];
  readonly operation?: string;
  readonly idField?: string;
  readonly emptyMessage: string;
  readonly stickyHeader: boolean;
  readonly onInspect?: (selection: TableInspectEvent) => void;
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

function parseLabels(raw: unknown): Readonly<Record<string, string>> | undefined {
  const map = record(raw);
  if (!map) return undefined;
  const entries = Object.entries(map).filter((entry): entry is [string, string] => typeof entry[1] === "string");
  return entries.length ? Object.fromEntries(entries) : undefined;
}

const optField = (key: "operation" | "idField", val: unknown) => {
  const s = optStr(val);
  return s ? { [key]: s } : {};
};

function entityFieldLabel(
  context: UiComponentContext,
  operation: string | undefined,
  column: string,
): string | undefined {
  const descriptor = context.operations.find(({ name }) => name === operation);
  const locales = descriptor?.collection?.locales;
  const fieldKey = `field-${column}`;
  return descriptor && locales?.en?.[fieldKey] ? messages(`entity.${descriptor.owner}`, locales)(fieldKey) : undefined;
}

export function headerLabel(
  context: UiComponentContext,
  operation: string | undefined,
  column: string,
  overrides?: Readonly<Record<string, string>>,
): string {
  return overrides?.[column] ?? entityFieldLabel(context, operation, column) ?? columnLabel(column) ?? column;
}

export function displayValue(context: UiComponentContext, operation: string | undefined, label: string): string {
  const descriptor = context.operations.find(({ name }) => name === operation);
  return descriptor ? enumLabel(descriptor.owner, descriptor.collection?.locales, label) : label;
}

export function readConfig(context: UiReactComponentProps["context"]): TableConfig {
  const props = context.props ?? {};
  const rows = parseRows(props.rows ?? context.data);
  const columnLabels = parseLabels(props.columnLabels);
  const onInspect = typeof props.onInspect === "function" ? (props.onInspect as TableConfig["onInspect"]) : undefined;
  return {
    columns: parseColumns(props.columns, rows),
    ...(columnLabels ? { columnLabels } : {}),
    rows,
    ...optField("operation", props.operation),
    ...optField("idField", props.idField),
    emptyMessage: optStr(props.emptyMessage) ?? t("no-matching-records"),
    stickyHeader: props.stickyHeader === true,
    ...(onInspect ? { onInspect } : {}),
  };
}
