import { record, type UiComponentContext } from "@madarch/contract-ui";
import type { ChartDay, ChartKind, ChartMatrix, ChartNode, ChartRow } from "./types.ts";

const KIND_ALIASES: Readonly<Record<string, ChartKind>> = {
  "chart-bar": "bar",
  "chart-stacked-bar": "stacked",
  "chart-progress": "progress",
  "chart-calendar": "calendar",
  "activity-calendar": "activity",
  "chart-heatmap": "heatmap",
  "chart-sparkline": "sparkline",
  "chart-sunburst": "sunburst",
  "chart-treemap": "treemap",
  "fact-chart": "fact",
};
const KINDS: ReadonlySet<string> = new Set([
  "bar",
  "progress",
  "stacked",
  "calendar",
  "activity",
  "heatmap",
  "sparkline",
  "sunburst",
  "treemap",
  "fact",
]);
export function strProp(props: UiComponentContext["props"], key: string, fallback: string): string {
  const value = props?.[key];
  return typeof value === "string" && value.trim() ? value : fallback;
}
function textField(obj: Record<string, unknown>, key: string): string | undefined {
  const value = obj[key];
  return typeof value === "string" ? value : undefined;
}
function numberField(obj: Record<string, unknown>, key: string): number | undefined {
  const value = obj[key];
  return typeof value === "number" ? value : undefined;
}
export function normalizeKind(raw: unknown): ChartKind {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "bar";
  const alias = KIND_ALIASES[value];
  if (alias) return alias;
  return KINDS.has(value) ? (value as ChartKind) : "bar";
}
function parseRow(entry: unknown): ChartRow | undefined {
  const row = record(entry);
  if (!row || typeof row.label !== "string" || typeof row.value !== "number" || !Number.isFinite(row.value)) {
    return undefined;
  }
  return { label: row.label, value: Math.max(0, row.value) };
}
export function parseRows(raw: unknown): readonly ChartRow[] {
  const list = record(raw)?.rows ?? record(raw)?.items ?? raw;
  return Array.isArray(list) ? list.map(parseRow).filter((r): r is ChartRow => r !== undefined) : [];
}
export function resolveMax(rawMax: unknown, rows: readonly ChartRow[]): number {
  if (typeof rawMax === "number" && Number.isFinite(rawMax) && rawMax > 0) return rawMax;
  return rows.reduce((top, row) => Math.max(top, row.value), 0);
}
function parseDay(entry: unknown): ChartDay | undefined {
  const day = record(entry);
  if (!day) return undefined;
  const date = textField(day, "date");
  const count = numberField(day, "count");
  if (date === undefined || count === undefined || !Number.isFinite(count)) return undefined;
  return { date, count: Math.max(0, count) };
}
export function parseDays(raw: unknown): readonly ChartDay[] {
  return Array.isArray(raw) ? raw.map(parseDay).filter((day): day is ChartDay => day !== undefined) : [];
}
export function parseValues(raw: unknown): readonly number[] {
  const list = record(raw)?.values ?? raw;
  return Array.isArray(list)
    ? list.filter((value): value is number => typeof value === "number" && Number.isFinite(value))
    : [];
}
function strings(raw: unknown): readonly string[] {
  return Array.isArray(raw) ? raw.filter((value): value is string => typeof value === "string") : [];
}
function numbers(raw: unknown): readonly number[] {
  return Array.isArray(raw)
    ? raw.filter((value): value is number => typeof value === "number" && Number.isFinite(value))
    : [];
}
export function parseMatrix(raw: unknown): ChartMatrix | undefined {
  const matrix = record(raw);
  if (!matrix) return undefined;
  const rows = strings(matrix.rows);
  const cols = strings(matrix.cols);
  if (rows.length === 0 || cols.length === 0) return undefined;
  const values = Array.isArray(matrix.values) ? matrix.values.map(numbers) : [];
  return { rows, cols, values };
}
function nodeValue(raw: unknown): number | undefined {
  return typeof raw === "number" && Number.isFinite(raw) ? Math.max(0, raw) : undefined;
}
function nodeChildren(raw: unknown): readonly ChartNode[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(parseNode).filter((child): child is ChartNode => child !== undefined);
}
function parseNode(raw: unknown): ChartNode | undefined {
  const node = record(raw);
  const label = typeof node?.label === "string" ? node.label.trim() : "";
  if (!label) return undefined;
  const value = nodeValue(node?.value);
  const children = nodeChildren(node?.children);
  return {
    label,
    ...(value === undefined ? {} : { value }),
    ...(children.length > 0 ? { children } : {}),
  };
}
export function parseNodes(raw: unknown): readonly ChartNode[] {
  const list = record(raw)?.nodes ?? raw;
  return Array.isArray(list) ? list.map(parseNode).filter((node): node is ChartNode => node !== undefined) : [];
}
export function hasNodeValues(nodes: readonly ChartNode[]): boolean {
  return nodes.some((node) => (node.value ?? 0) > 0 || (node.children !== undefined && hasNodeValues(node.children)));
}
export function missingLabels(nodes: readonly ChartNode[]): readonly string[] {
  const out: string[] = [];
  for (const node of nodes) {
    const children = node.children;
    if (node.value === undefined && (children === undefined || children.length === 0)) out.push(node.label);
    if (children !== undefined && children.length > 0) out.push(...missingLabels(children));
  }
  return out;
}
export function rowsToNodes(rows: readonly ChartRow[]): readonly ChartNode[] {
  return rows.map((row) => ({ label: row.label, value: row.value }));
}
