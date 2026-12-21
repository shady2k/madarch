import { enumLabel, messages } from "@madarch/contract-i18n";
import { record, type UiBadgeVariant, type UiComponentContext, type UiReactComponentProps } from "@madarch/contract-ui";
import { columnLabel, t } from "./messages.ts";

export const BADGE_COLS = new Set(["status", "state", "priority", "severity", "kind", "type"]);
const MOBILE_KEEP = new Set(["status", "state", "priority"]);
const DONE_STATES = new Set(["done", "completed", "closed", "active", "verified", "approved"]);
const ACTIVE_STATES = new Set(["in_progress", "in_review", "open", "proposed", "review"]);
const RISK_STATES = new Set(["blocked", "rejected", "failed", "deprecated", "urgent", "critical", "p0", "high"]);
const KEY_STATES = new Set(["medium", "p1", "normal", "warning"]);

export function badgeVariant(value: string): UiBadgeVariant {
  const key = value.trim().toLowerCase();
  if (DONE_STATES.has(key)) return "code";
  if (ACTIVE_STATES.has(key)) return "arch";
  if (RISK_STATES.has(key)) return "attention";
  if (KEY_STATES.has(key)) return "key";
  return "neutral";
}

export function cellVisibility(column: string, colIdx: number): string {
  return colIdx === 0 || MOBILE_KEEP.has(column.toLowerCase()) ? "" : "hidden md:table-cell";
}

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
