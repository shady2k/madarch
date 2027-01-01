import { declaredValueLabel, localization, lookupLabel, missingLabel } from "@madarch/contract-i18n";
import {
  schemaPresentation,
  text,
  type JsonValue,
  type UiBadgeVariant,
  type UiCollectionRowControls,
  type UiComponentContext,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

const VARIANTS: Readonly<Record<string, UiBadgeVariant>> = {
  outline: "outline",
  solid: "solid",
  neutral: "neutral",
  arch: "arch",
  code: "code",
  proc: "proc",
  key: "key",
  attention: "attention",
};
type TableProp = JsonValue | ((...args: never[]) => void) | undefined;
type TableProps = Readonly<Record<string, TableProp>>;
export type TableRow = { readonly [key: string]: JsonValue };

function asRow(value: TableProp): TableRow | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as TableRow) : undefined;
}
const isBadgeVariant = (v: TableProp): v is UiBadgeVariant => typeof v === "string" && Object.hasOwn(VARIANTS, v);
const EMPTY_SET: ReadonlySet<string> = new Set();

export interface TablePresentation {
  readonly badgeColumns: ReadonlySet<string>;
  readonly labelListFields?: ReadonlySet<string>;
  readonly mobileColumns: ReadonlySet<string>;
  readonly mobileHeaderColumns?: ReadonlySet<string>;
  readonly mobileFooterColumns?: ReadonlySet<string>;
  readonly mobileLabeledRows?: boolean;
  readonly statusIcons: boolean;
  readonly showStatusLabels: boolean;
  readonly statusVariants: Readonly<Record<string, UiBadgeVariant>>;
  readonly columnWidths?: Readonly<Record<string, string>>;
  readonly titleField?: string;
}

export function badgeVariant(value: string, variants?: Readonly<Record<string, UiBadgeVariant>>): UiBadgeVariant {
  const mapped = variants?.[value.trim().toLowerCase()];
  return isBadgeVariant(mapped) ? mapped : "neutral";
}

export function cellVisibility(column: string, colIdx: number, mobileColumns: ReadonlySet<string> = EMPTY_SET): string {
  return colIdx === 0 || mobileColumns.has(column.toLowerCase()) ? "" : "hidden md:table-cell";
}

export interface TableInspectEvent {
  readonly row: TableRow;
  readonly column: string;
  readonly value: JsonValue | undefined;
}

export interface TableSort {
  readonly field: string;
  readonly direction: "asc" | "desc";
}

export interface TableRowActions {
  readonly onInspect?: (selection: TableInspectEvent) => void;
  readonly onOpen?: (id: string) => void;
}

function itemDisplayLabel(item: JsonValue): string | undefined {
  const obj = asRow(item);
  if (!obj) return undefined;
  for (const key of ["label", "name", "title"] as const) {
    const val = obj[key];
    if (typeof val === "string" && val.trim().length > 0) return val.trim();
  }
  return undefined;
}

export function isLabelListColumn(
  context: Pick<UiComponentContext, "operations">,
  operation: string | undefined,
  column: string,
  fields?: ReadonlySet<string>,
): boolean {
  if (fields) return fields.has(column.toLowerCase());
  if (!operation) return false;
  const descriptor = context.operations.find(({ name }) => name === operation);
  return descriptor?.collection?.labelListFields?.includes(column) === true;
}

function parseLabelList(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return undefined;
  try {
    const parsed = JSON.parse(trimmed) as JsonValue;
    if (!Array.isArray(parsed)) return undefined;
    const labels = (parsed as readonly JsonValue[]).map(itemDisplayLabel);
    return labels.every((label): label is string => label !== undefined) ? labels.join(", ") : undefined;
  } catch {
    return undefined;
  }
}

const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

function formatIsoDate(raw: string): string | undefined {
  if (!ISO_DATETIME.test(raw)) return undefined;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return undefined;
  return new Intl.DateTimeFormat(localization()?.language() || undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(ms);
}

export function formatCellValue(value: JsonValue | undefined, formatLabels = false): string {
  const raw = text(value);
  if (formatLabels) return parseLabelList(raw) ?? raw;
  return formatIsoDate(raw) ?? raw;
}

export function recordId(row: TableRow, idField?: string): string | undefined {
  const id = idField ? row[idField] : undefined;
  return typeof id === "string" && id ? id : undefined;
}

interface TableConfig extends TableRowActions {
  readonly columns: readonly string[];
  readonly columnLabels?: Readonly<Record<string, string>>;
  readonly rows: readonly TableRow[];
  readonly hideRecordCount: boolean;
  readonly separators: readonly JsonValue[];
  readonly operation?: string;
  readonly idField?: string;
  readonly keyColumn?: string;
  readonly density: "normal" | "compact";
  readonly sort?: TableSort;
  readonly sortableColumns?: ReadonlySet<string>;
  readonly onSort?: (field: string) => void;
  readonly emptyMessage: string;
  readonly stickyHeader: boolean;
  readonly presentation: TablePresentation;
  readonly rowControls?: (row: Readonly<Record<string, JsonValue>>) => UiCollectionRowControls | undefined;
  readonly compact: boolean;
  readonly summaryList: boolean;
  readonly actionsLabel?: string;
}

const optStr = (v: TableProp): string | undefined => (typeof v === "string" && v ? v : undefined);

function parseStringSet(raw: TableProp): ReadonlySet<string> {
  if (!Array.isArray(raw)) return EMPTY_SET;
  return new Set(
    (raw as readonly JsonValue[])
      .filter((v): v is string => typeof v === "string" && v.length > 0)
      .map((v) => v.toLowerCase()),
  );
}

function parseVariants(raw: TableProp): Readonly<Record<string, UiBadgeVariant>> {
  const map = asRow(raw);
  if (!map) return {};
  const entries = Object.entries(map).filter((entry): entry is [string, UiBadgeVariant] => isBadgeVariant(entry[1]));
  return Object.fromEntries(entries.map(([k, v]) => [k.toLowerCase(), v]));
}

function parseWidths(raw: TableProp): Readonly<Record<string, string>> {
  const map = asRow(raw);
  if (!map) return {};
  const entries = Object.entries(map).filter((entry): entry is [string, string] => typeof entry[1] === "string");
  return entries.length ? Object.fromEntries(entries) : {};
}

function parsePresentation(props: TableProps): TablePresentation {
  const titleField = optStr(props.titleField);
  return {
    badgeColumns: parseStringSet(props.badgeColumns),
    ...(Array.isArray(props.labelListFields) ? { labelListFields: parseStringSet(props.labelListFields) } : {}),
    mobileColumns: parseStringSet(props.mobileColumns),
    mobileHeaderColumns: parseStringSet(props.mobileHeaderColumns),
    mobileFooterColumns: parseStringSet(props.mobileFooterColumns),
    mobileLabeledRows: props.mobileLabeledRows === true,
    statusIcons: props.statusIcons === true,
    showStatusLabels: props.showStatusLabels === true,
    statusVariants: parseVariants(props.statusVariants),
    columnWidths: parseWidths(props.columnWidths),
    ...(titleField ? { titleField } : {}),
  };
}

function parseRows(raw: TableProp): readonly TableRow[] {
  const list: TableProp = asRow(raw)?.items ?? raw;
  return Array.isArray(list) ? (list as readonly JsonValue[]).map((item) => asRow(item) ?? { value: item }) : [];
}

function parseColumns(raw: TableProp, rows: readonly TableRow[]): readonly string[] {
  const cols = Array.isArray(raw)
    ? (raw as readonly JsonValue[]).filter((c): c is string => typeof c === "string" && c.length > 0)
    : [];
  return cols.length ? cols : rows[0] ? Object.keys(rows[0]) : [];
}

function parseLabels(raw: TableProp): Readonly<Record<string, string>> | undefined {
  const map = asRow(raw);
  if (!map) return undefined;
  const entries = Object.entries(map).filter((entry): entry is [string, string] => typeof entry[1] === "string");
  return entries.length ? Object.fromEntries(entries) : undefined;
}

const optField = (key: "operation" | "idField", val: TableProp) => {
  const s = optStr(val);
  return s ? { [key]: s } : {};
};

export function headerLabel(
  context: UiComponentContext,
  operation: string | undefined,
  column: string,
  overrides?: Readonly<Record<string, string>>,
): string {
  const descriptor = context.operations.find(({ name }) => name === operation);
  if (overrides?.[column]) return overrides[column];
  const plugin = descriptor ? `entity.${descriptor.owner}` : "ui.table";
  const key = `field-${encodeURIComponent(column)}`;
  return (
    lookupLabel(plugin, descriptor?.collection?.locales, key) ??
    lookupLabel(schemaPresentation.namespace, schemaPresentation.locales, key) ??
    missingLabel(plugin, key, "field")
  );
}

export function displayValue(
  context: Pick<UiComponentContext, "operations">,
  operation: string | undefined,
  column: string,
  value: string,
): string {
  const descriptor = context.operations.find(({ name }) => name === operation);
  if (!value || !descriptor?.collection?.enumFields?.includes(column)) return value;
  return declaredValueLabel(descriptor.owner, descriptor.collection.locales, value);
}

function parseSort(raw: TableProp): TableSort | undefined {
  const obj = asRow(raw);
  const field = optStr(obj?.field);
  const dir = obj?.direction;
  return field && (dir === "asc" || dir === "desc") ? { field, direction: dir } : undefined;
}

function parseSortProps(props: TableProps) {
  const sort = parseSort(props.sort);
  const sortableColumns = Array.isArray(props.sortableColumns) ? parseStringSet(props.sortableColumns) : undefined;
  const onSort = typeof props.onSort === "function" ? (props.onSort as TableConfig["onSort"]) : undefined;
  return {
    ...(sort ? { sort } : {}),
    ...(sortableColumns ? { sortableColumns } : {}),
    ...(onSort ? { onSort } : {}),
  };
}

function parseControlProps(props: TableProps) {
  const rowControls =
    typeof props.rowControls === "function" ? (props.rowControls as TableConfig["rowControls"]) : undefined;
  const actionsLabel = optStr(props.actionsLabel);
  return {
    ...(rowControls ? { rowControls } : {}),
    ...(actionsLabel ? { actionsLabel } : {}),
    compact: props.compact === true,
    summaryList: props.summaryList === true,
  };
}

function parseExtraProps(props: TableProps) {
  const columnLabels = parseLabels(props.columnLabels);
  const onInspect = typeof props.onInspect === "function" ? (props.onInspect as TableConfig["onInspect"]) : undefined;
  const onOpen = typeof props.onOpen === "function" ? (props.onOpen as TableConfig["onOpen"]) : undefined;
  const keyColumn = optStr(props.keyColumn);
  return {
    ...(onOpen ? { onOpen } : {}),
    ...(columnLabels ? { columnLabels } : {}),
    ...(keyColumn ? { keyColumn } : {}),
    ...(onInspect ? { onInspect } : {}),
    ...parseControlProps(props),
    density: props.density === "compact" ? ("compact" as const) : ("normal" as const),
  };
}

export function readConfig(context: UiReactComponentProps["context"]): TableConfig {
  const props = (context.props ?? {}) as TableProps;
  const rows = parseRows((props.rows ?? context.data) as TableProp);
  return {
    columns: parseColumns(props.columns, rows),
    rows,
    hideRecordCount: props.hideRecordCount === true,
    separators: Array.isArray(props.separators) ? (props.separators as readonly JsonValue[]) : [],
    ...optField("operation", props.operation),
    ...optField("idField", props.idField),
    ...parseExtraProps(props),
    ...parseSortProps(props),
    emptyMessage: optStr(props.emptyMessage) ?? t("no-matching-records"),
    stickyHeader: props.stickyHeader === true,
    presentation: parsePresentation(props),
  };
}
