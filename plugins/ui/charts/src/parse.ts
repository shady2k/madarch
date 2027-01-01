import type { JsonValue, UiComponentContext } from "@madarch/contract-ui";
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
type Json = JsonValue;
type JsonObject = { readonly [key: string]: Json };

function obj(raw: Json | undefined): JsonObject | undefined {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as JsonObject) : undefined;
}
function list(raw: Json | undefined): readonly Json[] | undefined {
  return Array.isArray(raw) ? (raw as readonly Json[]) : undefined;
}
function finite(raw: Json | undefined): number | undefined {
  return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
}
export function strProp(props: UiComponentContext["props"], key: string, fallback: string): string {
  const value = props?.[key];
  return typeof value === "string" && value.trim() ? value : fallback;
}
export function normalizeKind(raw: Json | undefined): ChartKind {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "bar";
  const alias = KIND_ALIASES[value];
  if (alias) return alias;
  return KINDS.has(value) ? (value as ChartKind) : "bar";
}
function parseRow(entry: Json): ChartRow | undefined {
  const row = obj(entry);
  const label = row?.label;
  const value = finite(row?.value);
  if (typeof label !== "string" || value === undefined) return undefined;
  return { label, value: Math.max(0, value) };
}
export function parseRows(raw: Json | undefined): readonly ChartRow[] {
  const box = obj(raw);
  const items = list(box?.rows ?? box?.items ?? raw);
  return (items ?? []).map(parseRow).filter((r): r is ChartRow => r !== undefined);
}
export function resolveMax(rawMax: Json | undefined, rows: readonly ChartRow[]): number {
  if (typeof rawMax === "number" && Number.isFinite(rawMax) && rawMax > 0) return rawMax;
  return rows.reduce((top, row) => Math.max(top, row.value), 0);
}
function parseDay(entry: Json): ChartDay | undefined {
  const day = obj(entry);
  const date = day?.date;
  const count = finite(day?.count);
  if (typeof date !== "string" || count === undefined) return undefined;
  return { date, count: Math.max(0, count) };
}
export function parseDays(raw: Json | undefined): readonly ChartDay[] {
  return (list(raw) ?? []).map(parseDay).filter((day): day is ChartDay => day !== undefined);
}
function numbers(raw: Json | undefined): readonly number[] {
  return (list(raw) ?? []).flatMap((value) => {
    const n = finite(value);
    return n === undefined ? [] : [n];
  });
}
export function parseValues(raw: Json | undefined): readonly number[] {
  return numbers(obj(raw)?.values ?? raw);
}
function strings(raw: Json | undefined): readonly string[] {
  return (list(raw) ?? []).filter((value): value is string => typeof value === "string");
}
export function parseMatrix(raw: Json | undefined): ChartMatrix | undefined {
  const matrix = obj(raw);
  if (!matrix) return undefined;
  const rows = strings(matrix.rows);
  const cols = strings(matrix.cols);
  if (rows.length === 0 || cols.length === 0) return undefined;
  return { rows, cols, values: (list(matrix.values) ?? []).map(numbers) };
}
function nodeChildren(raw: Json | undefined): readonly ChartNode[] {
  return (list(raw) ?? []).map(parseNode).filter((child): child is ChartNode => child !== undefined);
}
function nodeValue(raw: Json | undefined): number | undefined {
  const found = finite(raw);
  return found === undefined ? undefined : Math.max(0, found);
}
function parseNode(raw: Json): ChartNode | undefined {
  const node = obj(raw);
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
export function parseNodes(raw: Json | undefined): readonly ChartNode[] {
  const items = list(obj(raw)?.nodes ?? raw);
  return (items ?? []).map(parseNode).filter((node): node is ChartNode => node !== undefined);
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
